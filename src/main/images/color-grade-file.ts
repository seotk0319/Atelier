import {
  applyColorSteps,
  basicPreset,
  storedColor,
  type ColorPreset
} from '../../shared/color-preset'
import { presetHash } from './color-presets'
import type Database from 'better-sqlite3'
import { randomUUID } from 'crypto'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync
} from 'fs'
import { basename, extname, isAbsolute, join, relative, resolve } from 'path'
import sharp from 'sharp'
import { measureColorMatch, type ColorMatchStats } from '../../shared/color-match'
import type { ColorGradeTarget } from '../../shared/types'

/**
 * 색감 보정 파일 처리 본체 (electron 비의존 — vitest에서 임시 폴더·node:sqlite로 직접 시험).
 *
 * 원칙:
 * - 늘 원본에서 계산한다(보정본에 다시 걸면 두 번 걸린다).
 * - 처음 걸 때 원본을 `_색감원본` 한곳에 복사해 두고(덮어쓰지 않음), 보정본은 임시 파일에 쓴 뒤 이름 바꾸기로 교체.
 * - 알파 채널을 건드리지 않고(premultiply 금지), PNG 글자 칸(tEXt·zTXt·iTXt)을 원본에서 옮겨 넣는다.
 * - 세기가 0이면 원본 바이트 그대로 되돌리기.
 * - 검열 보관본이 있거나 원본 없는 그림(보정본 인페인트/I2I 상속)은 건드리지 않는다.
 */

export const GRADE_ORIGINALS_DIR = '_색감원본'
export const DEFAULT_COLOR_GRADE_PERCENT = 40

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const PNG_TEXT_TYPES = new Set(['tEXt', 'zTXt', 'iTXt'])

export interface ColorGradeEnv {
  scenesRoot: () => string
  imagesRoot: () => string
  userData: () => string
  hasCensorBackup: (filePath: string) => boolean
}

export interface ImageGradeInfo {
  id: number
  filePath: string
  sceneId: number | null
  gradePercent: number | null
  presetId: string | null
  hasOriginal: boolean
  originalPath: string | null
  censored: boolean
}

export type GradeFileOutcome =
  | {
      status: 'applied'
      imageId: number
      filePath: string
      sceneId: number | null
      gradePercent: number | null
      presetId: string | null
      hasOriginal: boolean
      thumbnail: string
      revision: number
    }
  | {
      status: 'skipped'
      reason: 'censored' | 'no-original' | 'unchanged' | 'not-found'
    }

/** DB 판(user_version)을 올리지 않고 작은 보조 표만 만든다 (27GB 본 DB 통백업 방지) */
export function ensureImageGradesTable(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS image_grades (
      image_id INTEGER PRIMARY KEY REFERENCES images(id) ON DELETE CASCADE,
      percent INTEGER NOT NULL,
      match_percent INTEGER NOT NULL DEFAULT 0,
      original_path TEXT
    )
  `)
  const columns = db.prepare('PRAGMA table_info(image_grades)').all() as { name: string }[]
  if (!columns.some((column) => column.name === 'match_percent')) {
    db.exec('ALTER TABLE image_grades ADD COLUMN match_percent INTEGER NOT NULL DEFAULT 0')
  }
  for (const name of ['preset_id', 'preset_hash']) {
    if (!columns.some((column) => column.name === name))
      db.exec('ALTER TABLE image_grades ADD COLUMN ' + name + ' TEXT')
  }
}

export function clampGradePercent(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_COLOR_GRADE_PERCENT
  return Math.max(0, Math.min(100, Math.round(value)))
}

export function parseColorGradePercent(
  raw: string | null | undefined,
  fallback = DEFAULT_COLOR_GRADE_PERCENT
): number {
  if (raw == null || raw.trim() === '') return fallback
  const n = Number(raw)
  return Number.isFinite(n) ? clampGradePercent(n) : fallback
}

/** Windows 경로 대소문자 차이를 무시하고 target이 dir 아래에 있는지 판정 */
export function isInsideDir(dir: string, target: string): boolean {
  const norm = (p: string): string => {
    const r = resolve(p)
    return process.platform === 'win32' ? r.toLowerCase() : r
  }
  const rel = relative(norm(dir), norm(target))
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

/** 원본 보관 자리 결정 (하나의 함수에서만 정한다) */
export function resolveGradeOriginalLocation(input: {
  imageId: number
  filePath: string
  sceneId: number | null
  scenesRoot: string
  imagesRoot: string
  userData: string
}): { primaryDir: string; fallbackDir: string; fileName: string } {
  const fileName = `${input.imageId}_${basename(input.filePath)}`
  const fallbackDir = join(input.userData, 'grade-originals')
  if (isInsideDir(input.userData, input.filePath)) {
    return { primaryDir: fallbackDir, fallbackDir, fileName }
  }
  if (input.sceneId != null || isInsideDir(input.scenesRoot, input.filePath)) {
    return { primaryDir: join(input.scenesRoot, GRADE_ORIGINALS_DIR), fallbackDir, fileName }
  }
  return { primaryDir: join(input.imagesRoot, GRADE_ORIGINALS_DIR), fallbackDir, fileName }
}

/** PNG 버퍼에서 tEXt·zTXt·iTXt 원시 청크(길이+종류+본문+CRC)를 바이트 그대로 꺼낸다 */
export function extractPngTextChunks(buf: Buffer): Buffer[] {
  const chunks: Buffer[] = []
  if (buf.length < 8 || !buf.subarray(0, 8).equals(PNG_SIG)) return chunks
  let off = 8
  while (off + 12 <= buf.length) {
    const len = buf.readUInt32BE(off)
    const end = off + 12 + len
    if (end > buf.length) break
    const type = buf.toString('ascii', off + 4, off + 8)
    if (PNG_TEXT_TYPES.has(type)) {
      chunks.push(Buffer.from(buf.subarray(off, end)))
    }
    if (type === 'IEND') break
    off = end
  }
  return chunks
}

/** 재인코딩된 PNG의 IHDR 바로 뒤에 원시 글자 청크들을 그대로 삽입한다 */
export function injectPngTextChunks(png: Buffer, chunks: readonly Buffer[]): Buffer {
  if (chunks.length === 0) return png
  if (png.length < 20 || !png.subarray(0, 8).equals(PNG_SIG)) return png
  if (png.toString('ascii', 12, 16) !== 'IHDR') return png
  const ihdrEnd = 8 + 12 + png.readUInt32BE(8)
  if (ihdrEnd > png.length) return png
  return Buffer.concat([png.subarray(0, ihdrEnd), ...chunks, png.subarray(ihdrEnd)])
}

async function decodeOriginal(
  originalBuf: Buffer
): Promise<{ rawPixels: Uint8Array; channels: 3 | 4; info: { width: number; height: number } }> {
  const { data, info } = await sharp(originalBuf)
    .toColourspace('srgb')
    .raw()
    .toBuffer({ resolveWithObject: true })

  let rawPixels: Uint8Array = data
  let channels: 3 | 4
  if (info.channels === 3 || info.channels === 4) {
    channels = info.channels
  } else if (info.channels === 1) {
    const rgb = new Uint8Array(info.width * info.height * 3)
    for (let i = 0, p = 0; i < data.length; i++, p += 3) {
      rgb[p] = data[i]
      rgb[p + 1] = data[i]
      rgb[p + 2] = data[i]
    }
    rawPixels = rgb
    channels = 3
  } else if (info.channels === 2) {
    const rgba = new Uint8Array(info.width * info.height * 4)
    for (let i = 0, p = 0; i + 1 < data.length; i += 2, p += 4) {
      rgba[p] = data[i]
      rgba[p + 1] = data[i]
      rgba[p + 2] = data[i]
      rgba[p + 3] = data[i + 1]
    }
    rawPixels = rgba
    channels = 4
  } else {
    throw new Error(`지원하지 않는 채널 수입니다 (${info.channels})`)
  }

  return { rawPixels, channels, info }
}
// 미리보기와 저장 모두 원본에서 같은 크기와 커널로 측정한다.
async function sampleMatchStats(
  data: Uint8Array,
  width: number,
  height: number,
  channels: 3 | 4
): Promise<ColorMatchStats | null> {
  const sample = await sharp(data, { raw: { width, height, channels } })
    .resize(256, 256, { fit: 'inside', withoutEnlargement: true })
    .raw()
    .toBuffer()
  return measureColorMatch(sample, channels)
}

/**
 * 원본 이미지 버퍼에 색감 보정을 적용해 같은 형식의 버퍼를 돌려준다.
 * - 알파를 건드리지 않는다 (straight RGBA 그대로 디코드·인코드).
 * - PNG는 tEXt·zTXt·iTXt 청크를 원본에서 옮겨 넣는다.
 * - WebP는 무손실(lossless + exact)로 써 화질·알파(스텔스 메타)를 잃지 않는다.
 */
export async function gradeImageBuffer(
  originalBuf: Buffer,
  fileExt: string,
  { percent, preset = basicPreset }: { percent: number; preset?: ColorPreset }
): Promise<Buffer> {
  const pct = clampGradePercent(percent)
  if (pct === 0) return Buffer.from(originalBuf)

  const ext = fileExt.toLowerCase()
  const { rawPixels, channels, info } = await decodeOriginal(originalBuf)
  const stats = preset.steps.some((step) => step.type === 'match')
    ? await sampleMatchStats(rawPixels, info.width, info.height, channels)
    : null
  const graded = applyColorSteps(rawPixels, channels, preset, pct, stats, info)
  const image = sharp(Buffer.from(graded.buffer, graded.byteOffset, graded.byteLength), {
    raw: { width: info.width, height: info.height, channels }
  })

  if (ext === '.webp') {
    return image.webp({ lossless: true, exact: true }).toBuffer()
  }
  if (ext === '.jpg' || ext === '.jpeg') {
    return image.jpeg({ quality: 95 }).toBuffer()
  }

  const encoded = await image.png({ compressionLevel: 6 }).toBuffer()
  const textChunks = extractPngTextChunks(originalBuf)
  return injectPngTextChunks(encoded, textChunks)
}

/** 임시 파일에 쓴 뒤 이름을 바꿔 중간 실패 시 기존 파일이 깨지지 않게 한다 */
export function atomicWriteFile(filePath: string, data: Buffer): void {
  const tmp = `${filePath}.${randomUUID()}.tmp`
  try {
    writeFileSync(tmp, data)
    renameSync(tmp, filePath)
  } finally {
    rmSync(tmp, { force: true })
  }
}

/** 원본을 보관 자리에 복사(덮어쓰지 않음). 주 자리에 못 쓰면 fallbackDir로 떨어뜨린다 */
function ensureOriginalBackup(
  sourceFilePath: string,
  primaryDir: string,
  fallbackDir: string,
  fileName: string
): { path: string; created: boolean } {
  const tryCopyTo = (dir: string): { path: string; created: boolean } => {
    mkdirSync(dir, { recursive: true })
    const dest = join(dir, fileName)
    if (existsSync(dest)) return { path: dest, created: false }
    const tmp = `${dest}.${randomUUID()}.tmp`
    try {
      copyFileSync(sourceFilePath, tmp)
      if (existsSync(dest)) {
        rmSync(tmp, { force: true })
        return { path: dest, created: false }
      }
      renameSync(tmp, dest)
      return { path: dest, created: true }
    } finally {
      rmSync(tmp, { force: true })
    }
  }

  try {
    return tryCopyTo(primaryDir)
  } catch (err) {
    if (primaryDir === fallbackDir) throw err
    return tryCopyTo(fallbackDir)
  }
}

/** 보관 원본 삭제 (best-effort) */
export function unlinkGradeOriginal(originalPath: string | null | undefined): void {
  if (!originalPath) return
  try {
    unlinkSync(originalPath)
  } catch {
    // 이미 없거나 접근 불가면 무시
  }
}

/** 그림 파일과 보관 원본을 함께 지우는 공용 함수 (best-effort) */
export function removeImageFiles(filePath: string, gradeOriginalPath?: string | null): void {
  try {
    unlinkSync(filePath)
  } catch {
    // 파일이 이미 없으면 무시
  }
  unlinkGradeOriginal(gradeOriginalPath)
}

interface ImageGradeRow {
  id: number
  file_path: string
  scene_id: number | null
  percent: number | null
  match_percent: number | null
  preset_id: string | null
  preset_hash: string | null
  original_path: string | null
  has_grade_row: number
}

function queryImageGradeRow(db: Database.Database, filePath: string): ImageGradeRow | undefined {
  return db
    .prepare(
      `SELECT i.id, i.file_path, i.scene_id, g.percent, g.match_percent,g.preset_id,g.preset_hash, g.original_path,
              CASE WHEN g.image_id IS NOT NULL THEN 1 ELSE 0 END AS has_grade_row
       FROM images i
       LEFT JOIN image_grades g ON g.image_id = i.id
       WHERE i.file_path = ?`
    )
    .get(filePath) as ImageGradeRow | undefined
}

export function getImageGradeInfo(
  db: Database.Database,
  filePath: string,
  hasCensorBackup: (p: string) => boolean
): ImageGradeInfo | null {
  const row = queryImageGradeRow(db, filePath)
  if (!row) return null
  const hasGradeRow = row.has_grade_row === 1
  return {
    id: row.id,
    filePath: row.file_path,
    sceneId: row.scene_id,
    ...storedColor(row),
    hasOriginal: !hasGradeRow || row.original_path != null,
    originalPath: row.original_path,
    censored: hasCensorBackup(row.file_path)
  }
}

/** 원본 이미지 경로 조회 (보정된 그림이고 실제 파일이 있을 때만 경로 반환) */
export function getGradeOriginalPath(db: Database.Database, filePath: string): string | null {
  const row = db
    .prepare(
      `SELECT g.original_path
       FROM images i
       JOIN image_grades g ON g.image_id = i.id
       WHERE i.file_path = ?`
    )
    .get(filePath) as { original_path: string | null } | undefined
  if (!row?.original_path || !existsSync(row.original_path)) return null
  return row.original_path
}

/**
 * 인페인트·I2I 결과에 부모 그림의 색감 보정 기록을 물려준다.
 * - 부모가 보정된 그림이면 같은 프리셋·해시·세기, original_path = NULL 로 기록 (다시 걸지 않음).
 * - 부모를 모르거나 보정 안 된 그림이면 아무것도 기록하지 않는다.
 */
export function recordInheritedGrade(
  db: Database.Database,
  imageId: number,
  sourceFilePath: string | null | undefined
): ReturnType<typeof storedColor> | null {
  if (!sourceFilePath) return null
  const parent = db
    .prepare(
      'SELECT g.percent,g.match_percent,g.preset_id,g.preset_hash FROM images i JOIN image_grades g ON g.image_id=i.id WHERE i.file_path=?'
    )
    .get(sourceFilePath) as ImageGradeRow | undefined
  if (!parent || !(parent.percent || parent.match_percent)) return null
  db.prepare(
    'INSERT OR REPLACE INTO image_grades(image_id,percent,match_percent,preset_id,preset_hash,original_path) VALUES(?,?,?,?,?,NULL)'
  ).run(imageId, parent.percent, parent.match_percent, parent.preset_id, parent.preset_hash)
  return storedColor(parent)
}

async function makeThumbnail(buf: Buffer): Promise<Buffer> {
  return sharp(buf)
    .resize(512, 512, { fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 82 })
    .toBuffer()
}

/**
 * 파일 한 장에 색감 보정을 걸거나 되돌린다 (세기 0 → 되돌리기).
 * DB의 images·image_grades·image_blobs·library_images를 함께 갱신한다.
 */
export async function gradeImageFile(
  db: Database.Database,
  env: ColorGradeEnv,
  filePath: string,
  percent: number,
  preset: ColorPreset = basicPreset
): Promise<GradeFileOutcome> {
  const row = queryImageGradeRow(db, filePath)
  if (!row) return { status: 'skipped', reason: 'not-found' }

  if (env.hasCensorBackup(row.file_path)) {
    return { status: 'skipped', reason: 'censored' }
  }

  const hasGradeRow = row.has_grade_row === 1
  if (hasGradeRow && row.original_path == null) {
    return { status: 'skipped', reason: 'no-original' }
  }

  const pct = clampGradePercent(percent)
  const hash = presetHash(preset)
  if (pct === 0) {
    if (!hasGradeRow) return { status: 'skipped', reason: 'unchanged' }
    const origPath = row.original_path!
    if (!existsSync(origPath)) {
      throw new Error('보관된 원본 파일을 찾을 수 없어요')
    }
    const originalBuf = readFileSync(origPath)
    const thumbnail = await makeThumbnail(originalBuf)
    atomicWriteFile(row.file_path, originalBuf)

    const update = db.transaction(() => {
      db.prepare('DELETE FROM image_grades WHERE image_id = ?').run(row.id)
      db.prepare('UPDATE image_blobs SET thumbnail = ? WHERE image_id = ?').run(thumbnail, row.id)
      db.prepare('UPDATE library_images SET thumbnail = ? WHERE file_path = ?').run(
        thumbnail,
        row.file_path
      )
    })
    update()

    unlinkGradeOriginal(origPath)

    return {
      status: 'applied',
      imageId: row.id,
      filePath: row.file_path,
      sceneId: row.scene_id,
      gradePercent: null,
      presetId: null,
      hasOriginal: false,
      thumbnail: thumbnail.toString('base64'),
      revision: Date.now()
    }
  }

  // 프리셋 도입 전 보정 기록은 기본과 같은 식을 썼다.
  const storedHash =
    row.preset_id === null && row.preset_hash === null && row.match_percent === 0
      ? presetHash(basicPreset)
      : row.preset_hash
  // 프리셋·해시·세기가 모두 같으면 다시 계산하지 않는다 (일괄을 다시 돌릴 때 새 그림만 처리)
  if (
    hasGradeRow &&
    row.percent === pct &&
    !row.match_percent &&
    (row.preset_id ?? 'basic') === preset.id &&
    storedHash === hash &&
    existsSync(row.file_path)
  ) {
    return { status: 'skipped', reason: 'unchanged' }
  }

  // 적용 또는 세기 변경 — 늘 원본에서 계산
  let originalPath: string
  let createdBackup = false
  if (hasGradeRow && row.original_path) {
    if (!existsSync(row.original_path)) {
      throw new Error('보관된 원본 파일을 찾을 수 없어요')
    }
    originalPath = row.original_path
  } else {
    if (!existsSync(row.file_path)) {
      throw new Error('원본 그림 파일을 찾을 수 없어요')
    }
    const loc = resolveGradeOriginalLocation({
      imageId: row.id,
      filePath: row.file_path,
      sceneId: row.scene_id,
      scenesRoot: env.scenesRoot(),
      imagesRoot: env.imagesRoot(),
      userData: env.userData()
    })
    const backup = ensureOriginalBackup(
      row.file_path,
      loc.primaryDir,
      loc.fallbackDir,
      loc.fileName
    )
    originalPath = backup.path
    createdBackup = backup.created
  }

  let gradedBuf: Buffer
  let thumbnail: Buffer
  try {
    const originalBuf = readFileSync(originalPath)
    gradedBuf = await gradeImageBuffer(originalBuf, extname(row.file_path), {
      percent: pct,
      preset
    })
    thumbnail = await makeThumbnail(gradedBuf)
    atomicWriteFile(row.file_path, gradedBuf)
  } catch (err) {
    // 본 파일을 바꾸기 전에 실패했고 방금 백업을 만들었다면 정리
    if (createdBackup) unlinkGradeOriginal(originalPath)
    throw err
  }

  const update = db.transaction(() => {
    db.prepare(
      'INSERT OR REPLACE INTO image_grades (image_id, percent,preset_id,preset_hash,original_path) VALUES (?,?,?,?,?)'
    ).run(row.id, pct, preset.id, hash, originalPath)
    db.prepare('UPDATE image_blobs SET thumbnail = ? WHERE image_id = ?').run(thumbnail, row.id)
    db.prepare('UPDATE library_images SET thumbnail = ? WHERE file_path = ?').run(
      thumbnail,
      row.file_path
    )
  })
  update()

  return {
    status: 'applied',
    imageId: row.id,
    filePath: row.file_path,
    sceneId: row.scene_id,
    gradePercent: pct,
    presetId: preset.id,
    hasOriginal: true,
    thumbnail: thumbnail.toString('base64'),
    revision: Date.now()
  }
}

/** 미리보기용 원본 축소 PNG 읽기 (보정된 그림이면 보관 원본에서 읽는다) */
export async function readPreviewSource(
  db: Database.Database,
  env: ColorGradeEnv,
  filePath: string,
  maxSide = 960
): Promise<{
  matchStats: ColorMatchStats | null
  base64: string
  width: number
  height: number
  gradePercent: number | null
  presetId: string | null
  hasOriginal: boolean
  censored: boolean
}> {
  const row = queryImageGradeRow(db, filePath)
  const hasGradeRow = row?.has_grade_row === 1
  const hasOriginal = !hasGradeRow || (row?.original_path != null && existsSync(row.original_path))
  const censored = env.hasCensorBackup(filePath)

  // 보정된 그림이고 보관 원본이 있으면 원본에서 읽는다
  const readFrom =
    hasGradeRow && row?.original_path && existsSync(row.original_path)
      ? row.original_path
      : filePath
  const { rawPixels, channels, info: original } = await decodeOriginal(readFileSync(readFrom))
  const side = Math.min(960, maxSide)
  const [matchStats, { data, info }] = await Promise.all([
    sampleMatchStats(rawPixels, original.width, original.height, channels),
    sharp(rawPixels, { raw: { width: original.width, height: original.height, channels } })
      .resize(side, side, { fit: 'inside', withoutEnlargement: true })
      .png({ compressionLevel: 3 })
      .toBuffer({ resolveWithObject: true })
  ])
  return {
    matchStats,
    base64: data.toString('base64'),
    width: info.width,
    height: info.height,
    ...(row ? storedColor(row) : { gradePercent: null, presetId: null }),
    hasOriginal,
    censored
  }
}

/** 일괄 적용 대상 수집 (생성 중인 씬 제외) */
export function collectSceneGradeTargets(
  db: Database.Database,
  env: ColorGradeEnv,
  sceneIds: number[],
  busySceneIds: ReadonlySet<number>
): {
  all: ColorGradeTarget[]
  favorites: ColorGradeTarget[]
  busySceneIds: number[]
} {
  const busy: number[] = []
  const allowed: number[] = []
  for (const id of sceneIds) {
    if (busySceneIds.has(id)) busy.push(id)
    else allowed.push(id)
  }
  if (allowed.length === 0) {
    return { all: [], favorites: [], busySceneIds: busy }
  }
  const ph = allowed.map(() => '?').join(',')
  const rows = db
    .prepare(
      `SELECT i.id, i.file_path, i.scene_id, i.favorite, g.percent, g.match_percent,g.preset_id,g.preset_hash, g.original_path,
              CASE WHEN g.image_id IS NOT NULL THEN 1 ELSE 0 END AS has_grade_row
       FROM images i
       LEFT JOIN image_grades g ON g.image_id = i.id
       WHERE i.scene_id IN (${ph})
       ORDER BY i.scene_id ASC, i.favorite DESC, i.id DESC`
    )
    .all(...allowed) as {
    id: number
    file_path: string
    scene_id: number
    favorite: number
    percent: number | null
    match_percent: number | null
    preset_id: string | null
    preset_hash: string | null
    original_path: string | null
    has_grade_row: number
  }[]

  const order = new Map(allowed.map((id, idx) => [id, idx]))
  rows.sort((a, b) => (order.get(a.scene_id) ?? 0) - (order.get(b.scene_id) ?? 0))

  const all: ColorGradeTarget[] = rows.map((r) => {
    const hasGradeRow = r.has_grade_row === 1
    return {
      id: r.id,
      filePath: r.file_path,
      sceneId: r.scene_id,
      favorite: r.favorite === 1,
      ...storedColor(r),
      hasOriginal: !hasGradeRow || r.original_path != null,
      censored: env.hasCensorBackup(r.file_path)
    }
  })
  return {
    all,
    favorites: all.filter((item) => item.favorite),
    busySceneIds: busy
  }
}

/**
 * 생성 직후 자동 색감 보정 또는 인페인트·I2I 보정 상태 상속 처리.
 * - 원본 그림(source)이 있는 I2I·인페인트: 픽셀을 다시 보정하지 않고, 부모가 보정된 그림이면 같은 %·원본 없음으로만 기록.
 * - 글로만 뽑은 결과(t2i·씬): 켜진 필터만 순서대로 자동 적용. 실패해도 예외를 던지지 않고 로그만.
 */
export async function applyPostGenerationGrade(opts: {
  db: Database.Database
  env: ColorGradeEnv
  imageId: number
  filePath: string
  hasSource: boolean
  sourceFilePath?: string | null
  autoEnabled: boolean
  autoPercent: number
  preset?: ColorPreset
}): Promise<{
  thumbnail?: string
  gradePercent: number | null
  presetId: string | null
  gradeHasOriginal: boolean
}> {
  if (opts.hasSource) {
    try {
      const inherited = recordInheritedGrade(opts.db, opts.imageId, opts.sourceFilePath)
      return {
        gradePercent: inherited?.gradePercent ?? null,
        presetId: inherited?.presetId ?? null,
        gradeHasOriginal: false
      }
    } catch (err) {
      console.error('색감 보정 상속 기록 실패:', opts.filePath, err)
      return { gradePercent: null, presetId: null, gradeHasOriginal: false }
    }
  }
  const pct = opts.autoEnabled ? clampGradePercent(opts.autoPercent) : 0
  if (pct === 0) {
    return { gradePercent: null, presetId: null, gradeHasOriginal: false }
  }
  try {
    const outcome = await gradeImageFile(opts.db, opts.env, opts.filePath, pct, opts.preset)
    if (outcome.status === 'applied') {
      return {
        thumbnail: outcome.thumbnail,
        gradePercent: outcome.gradePercent,
        presetId: outcome.presetId,
        gradeHasOriginal: outcome.hasOriginal
      }
    }
  } catch (err) {
    console.error('자동 색감 보정 실패:', opts.filePath, err)
  }
  return { gradePercent: null, presetId: null, gradeHasOriginal: false }
}
