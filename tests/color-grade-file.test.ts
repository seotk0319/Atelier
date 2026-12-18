import { fixtureStep } from './color-fixture'
import { applyColorSteps, basicPreset, type ColorPreset } from '../src/shared/color-preset'
import { presetHash } from '../src/main/images/color-presets'
import { colorGrade } from '../src/shared/color-grade'
import { colorMatch, measureColorMatch } from '../src/shared/color-match'
import type Database from 'better-sqlite3'
import { DatabaseSync } from 'node:sqlite'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import sharp from 'sharp'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  GRADE_ORIGINALS_DIR,
  applyPostGenerationGrade,
  collectSceneGradeTargets,
  ensureImageGradesTable,
  getImageGradeInfo,
  gradeImageFile,
  gradeImageBuffer,
  extractPngTextChunks,
  readPreviewSource,
  resolveGradeOriginalLocation,
  type ColorGradeEnv
} from '../src/main/images/color-grade-file'
import { metadataFromPng } from '../src/main/images/metadata'
import { countWorkspace } from '../src/main/backup/recovery'
import { sqliteShim } from './fixtures/sqlite-shim'

const custom: ColorPreset = { ...basicPreset, id: 'test', name: '시험', steps: [fixtureStep] }
let raw: DatabaseSync
let root = ''
let scenesDir = ''
let imagesDir = ''
let userDataDir = ''
const censoredPaths = new Set<string>()

const shim = (): Database.Database => sqliteShim(() => raw)

vi.mock('electron', () => ({ app: { getPath: () => userDataDir }, BrowserWindow: {}, dialog: {} }))
vi.mock('../src/main/db', () => ({ getDb: () => shim() }))
vi.mock('../src/main/images/storage', async () => {
  const { join: j } = await import('path')
  return {
    scenesRoot: () => scenesDir,
    imagesRoot: () => imagesDir,
    hasCensorBackup: (p: string) => censoredPaths.has(p),
    libraryRoot: () => j(userDataDir, 'library'),
    scenePresetDir: (p: string | null) => j(scenesDir, p ?? '기본'),
    sceneDir: (p: string | null, s: string) => j(scenesDir, p ?? '기본', s)
  }
})

function env(): ColorGradeEnv {
  return {
    scenesRoot: () => scenesDir,
    imagesRoot: () => imagesDir,
    userData: () => userDataDir,
    hasCensorBackup: (p) => censoredPaths.has(p)
  }
}

const W = 64
const H = 48

function makePatternRgba(): Buffer {
  const buf = Buffer.alloc(W * H * 4)
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const p = (y * W + x) * 4
      buf[p] = 60 + ((x * 7 + y * 3) % 180)
      buf[p + 1] = 50 + ((x * 5 + y * 11) % 190)
      buf[p + 2] = 70 + ((x * 13 + y * 2) % 170)
      // 0·1·254·255를 포함한 다양한 알파값 (스텔스 LSB 보존 확인 포함)
      buf[p + 3] = (x * 5 + y * 3) % 256
    }
  }
  return buf
}

// 테스트용 PNG tEXt 청크 생성
const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()

function crc32(bytes: Buffer): number {
  let c = 0xffffffff
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function makeTextChunk(keyword: string, value: string): Buffer {
  const data = Buffer.concat([
    Buffer.from(keyword, 'latin1'),
    Buffer.from([0]),
    Buffer.from(value, 'latin1')
  ])
  const type = Buffer.from('tEXt', 'ascii')
  const out = Buffer.alloc(12 + data.length)
  out.writeUInt32BE(data.length, 0)
  type.copy(out, 4)
  data.copy(out, 8)
  out.writeUInt32BE(crc32(Buffer.concat([type, data])), 8 + data.length)
  return out
}

async function makeSyntheticPngWithMetadata(): Promise<{ png: Buffer; rgba: Buffer }> {
  const rgba = makePatternRgba()
  const basePng = await sharp(rgba, { raw: { width: W, height: H, channels: 4 } })
    .png()
    .toBuffer()
  const comment = JSON.stringify({
    prompt: '1girl, classroom, sunlight',
    uc: 'lowres, bad anatomy',
    seed: 123456,
    steps: 28,
    scale: 5.5,
    sampler: 'k_euler_ancestral',
    width: W,
    height: H
  })
  const chunks = [
    makeTextChunk('Software', 'NovelAI'),
    makeTextChunk('Source', 'NovelAI Diffusion V4.5 4BDE2A90'),
    makeTextChunk('Description', '1girl, classroom, sunlight'),
    makeTextChunk('Comment', comment)
  ]
  const ihdrEnd = 8 + 12 + basePng.readUInt32BE(8)
  const png = Buffer.concat([basePng.subarray(0, ihdrEnd), ...chunks, basePng.subarray(ihdrEnd)])
  return { png, rgba }
}

async function makeSyntheticWebp(): Promise<{ webp: Buffer; rgba: Buffer }> {
  const rgba = makePatternRgba()
  const webp = await sharp(rgba, { raw: { width: W, height: H, channels: 4 } })
    .webp({ lossless: true, exact: true })
    .toBuffer()
  return { webp, rgba }
}

function insertImageRow(opts: {
  filePath: string
  bytes: Buffer
  sceneId?: number | null
  favorite?: boolean
  kind?: string
}): number {
  mkdirSync(join(opts.filePath, '..'), { recursive: true })
  writeFileSync(opts.filePath, opts.bytes)
  const id = Number(
    raw
      .prepare(
        'INSERT INTO images (file_path, kind, seed, scene_id, favorite) VALUES (?, ?, ?, ?, ?)'
      )
      .run(
        opts.filePath,
        opts.kind ?? (opts.sceneId != null ? 'scene' : 't2i'),
        42,
        opts.sceneId ?? null,
        opts.favorite ? 1 : 0
      ).lastInsertRowid
  )
  raw
    .prepare('INSERT INTO image_blobs (image_id, thumbnail, payload_json) VALUES (?, ?, ?)')
    .run(id, Buffer.from('thumb'), '{}')
  return id
}

describe('색감 보정 파일 처리 (color-grade-file)', () => {
  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'atelier-cg-'))
    scenesDir = join(root, 'scenes')
    imagesDir = join(root, 'images')
    userDataDir = join(root, 'userData')
    mkdirSync(scenesDir, { recursive: true })
    mkdirSync(imagesDir, { recursive: true })
    mkdirSync(userDataDir, { recursive: true })

    raw = new DatabaseSync(join(root, 'test.db'))
    raw.exec('PRAGMA foreign_keys = ON')
    const { migrateDatabase } = await import('../src/main/db/migrate')
    const { migrations } = await import('../src/main/db/migrations')
    migrateDatabase(shim(), migrations, { backupDir: join(root, 'backups') })
    ensureImageGradesTable(shim())
  })

  beforeEach(() => {
    censoredPaths.clear()
  })

  afterAll(() => {
    raw.close()
    rmSync(root, { recursive: true, force: true })
  })

  it('일괄 적용은 선택한 프리셋과 세기로 모두 바꾼다', async () => {
    const { applyColorGradeBatch, colorPresets } =
      await import('../src/main/images/color-grade-service')
    colorPresets().import(JSON.stringify(custom))
    const { png } = await makeSyntheticPngWithMetadata()
    const filePaths = [20, 70].map((n) => join(imagesDir, 'bulk-' + n + '.png'))
    for (const filePath of filePaths) {
      insertImageRow({ filePath, bytes: png })
      await gradeImageFile(shim(), env(), filePath, 40)
    }
    const run = (percent: number): ReturnType<typeof applyColorGradeBatch> =>
      applyColorGradeBatch({
        filePaths,
        percent,
        presetId: custom.id,
        jobId: 'bulk',
        onProgress: vi.fn(),
        onImageUpdated: vi.fn(),
        getBusySceneIds: () => new Set()
      })
    expect(await run(80)).toMatchObject({ applied: 2 })
    for (const path of filePaths)
      expect(readFileSync(path)).toEqual(
        await gradeImageBuffer(png, '.png', { percent: 80, preset: custom })
      )
    expect(await run(0)).toMatchObject({ applied: 2 })
    for (const path of filePaths) expect(readFileSync(path)).toEqual(png)
  })

  it.each([null, 'basic', 'custom'])(
    '저장 설정 %s · 기본 30과 파일 선택, 이전 설정 무시',
    async (selection) => {
      const { setSetting } = await import('../src/main/db/settings')
      const { applyPostGenerationGradeForSaved, colorPresets } =
        await import('../src/main/images/color-grade-service')
      const { png } = await makeSyntheticPngWithMetadata()
      const filePath = join(imagesDir, 'auto-' + selection + '.png')
      const imageId = insertImageRow({ filePath, bytes: png })
      setSetting('color_grade_auto', '1')
      setSetting('color_grade_percent', '30')
      setSetting('color_match_auto', '1')
      setSetting('color_match_percent', '100')
      if (selection) setSetting('color_preset', selection)
      else raw.prepare("DELETE FROM settings WHERE key='color_preset'").run()
      const preset = selection === 'custom' ? { ...custom, id: selection } : basicPreset
      if (selection === 'custom') colorPresets().import(JSON.stringify(preset))
      expect(
        await applyPostGenerationGradeForSaved({
          filePath,
          imageId,
          hasSource: false,
          onPresetMissing: () => {
            throw new Error('잘못된 경고')
          }
        })
      ).toMatchObject({ gradePercent: 30, presetId: preset.id })
      expect(readFileSync(filePath)).toEqual(
        await gradeImageBuffer(png, '.png', { percent: 30, preset })
      )
    }
  )
  it('없는 파일과 잘못된 파일은 자동 적용 없이 원본을 유지하고 세션에서 한 번만 알린다', async () => {
    const { setSetting } = await import('../src/main/db/settings')
    const { applyPostGenerationGradeForSaved, colorPresets } =
      await import('../src/main/images/color-grade-service')
    const { png } = await makeSyntheticPngWithMetadata()
    const onPresetMissing = vi.fn()
    setSetting('color_grade_auto', '1')
    setSetting('color_grade_percent', '30')
    const catalog = colorPresets()
    const path = join(catalog.folder, 'invalid.json')
    mkdirSync(catalog.folder, { recursive: true })
    writeFileSync(path, JSON.stringify({ ...custom, id: 'invalid', steps: [{ type: 'bad' }] }))
    catalog.reload()
    for (const selection of ['missing', 'invalid']) {
      setSetting('color_preset', selection)
      const filePath = join(imagesDir, selection + '.png')
      const imageId = insertImageRow({ filePath, bytes: png })
      expect(
        await applyPostGenerationGradeForSaved({
          filePath,
          imageId,
          hasSource: false,
          onPresetMissing
        })
      ).toMatchObject({ gradePercent: null, presetId: null })
      expect(readFileSync(filePath)).toEqual(png)
      expect(onPresetMissing).toHaveBeenCalledTimes(1)
      expect(
        raw.prepare('SELECT percent FROM image_grades WHERE image_id=?').get(imageId)
      ).toBeUndefined()
    }
  })
  it('회전 EXIF가 있는 JPEG의 출력 크기가 맞추기 세기와 무관하다', async () => {
    const jpeg = await sharp(makePatternRgba(), { raw: { width: W, height: H, channels: 4 } })
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer()
    expect((await sharp(jpeg).metadata()).orientation).toBe(6)
    for (const preset of [custom, basicPreset])
      for (const percent of [0, 100]) {
        const buf = await gradeImageBuffer(jpeg, '.jpg', { percent, preset })
        expect(await sharp(buf).metadata()).toMatchObject({ width: W, height: H })
      }
  })

  it('큰 RGB 원본의 256px 통계를 미리보기와 실제 맞추기에 공유한다', async () => {
    const width = 512,
      height = 320
    const rgb = Buffer.alloc(width * height * 3)
    for (let i = 0; i < rgb.length; i++) rgb[i] = (i * 19) % 253
    const src = sharp(rgb, { raw: { width, height, channels: 3 } })
    const png = await src.png().toBuffer()
    const sample = await src.clone().resize(256, 256, { fit: 'inside' }).raw().toBuffer()
    const stats = measureColorMatch(sample, 3)
    const file = join(imagesDir, 'large.png')
    insertImageRow({ filePath: file, bytes: png })
    const preview = await readPreviewSource(shim(), env(), file, 120)
    expect(preview.width).toBe(120)
    const small = await sharp(Buffer.from(preview.base64, 'base64')).ensureAlpha().raw().toBuffer()
    expect(preview.matchStats).toEqual(stats)
    expect(preview.matchStats).not.toEqual(measureColorMatch(small, 4))
    for (const percent of [30, 100]) {
      expect(
        Buffer.from(applyColorSteps(small, 4, custom, percent, preview.matchStats, preview)).equals(
          colorMatch(small, 4, percent, stats, fixtureStep, preview)
        )
      ).toBe(true)
    }
    const result = await gradeImageBuffer(png, '.png', { percent: 100, preset: custom })
    expect(
      (await sharp(result).raw().toBuffer()).equals(
        colorMatch(rgb, 3, 100, stats, fixtureStep, { width, height })
      )
    ).toBe(true)
  })

  it('기존 보정 표에 맞추기 열을 한 번만 추가하고 기존 값과 DB 판을 보존한다', () => {
    const db = new DatabaseSync(':memory:')
    try {
      db.exec(
        'PRAGMA user_version=24; CREATE TABLE image_grades(image_id INTEGER PRIMARY KEY,percent INTEGER NOT NULL,original_path TEXT); INSERT INTO image_grades VALUES(7,40,NULL)'
      )
      const conn = sqliteShim(() => db)
      ensureImageGradesTable(conn)
      ensureImageGradesTable(conn)
      expect(
        db.prepare('SELECT percent,match_percent,preset_id,preset_hash FROM image_grades').get()
      ).toMatchObject({
        percent: 40,
        match_percent: 0,
        preset_id: null,
        preset_hash: null
      })
      expect(db.prepare('PRAGMA user_version').get()).toMatchObject({ user_version: 24 })
    } finally {
      db.close()
    }
  })

  it.each([0, 30, 100])('기본과 다단계 %i의 화소와 메타데이터', async (percent) => {
    const { png, rgba } = await makeSyntheticPngWithMetadata()
    for (const preset of [
      basicPreset,
      custom,
      { ...custom, steps: [...custom.steps, ...basicPreset.steps] }
    ]) {
      const result = await gradeImageBuffer(png, '.png', { percent, preset })
      let expected: Uint8Array = rgba
      for (const step of preset.steps)
        expected =
          step.type === 'grade'
            ? colorGrade(expected, 4, percent)
            : colorMatch(expected, 4, percent, measureColorMatch(expected, 4), fixtureStep, {
                width: W,
                height: H
              })
      expect((await sharp(result).raw().toBuffer()).equals(expected)).toBe(true)
      expect(extractPngTextChunks(result)).toEqual(extractPngTextChunks(png))
      if (!percent) expect(result).toEqual(png)
    }
  })
  it('ID나 단계 변경 시 원본에서 다시 계산하고 같으면 건너뛴다', async () => {
    const { png } = await makeSyntheticPngWithMetadata()
    const filePath = join(imagesDir, 'changes.png')
    insertImageRow({ filePath, bytes: png })
    for (const preset of [basicPreset, { ...basicPreset, id: custom.id }, custom]) {
      expect(await gradeImageFile(shim(), env(), filePath, 70, preset)).toMatchObject({
        status: 'applied',
        presetId: preset.id
      })
      expect(readFileSync(filePath)).toEqual(
        await gradeImageBuffer(png, '.png', { percent: 70, preset })
      )
      expect(await gradeImageFile(shim(), env(), filePath, 70, preset)).toMatchObject({
        reason: 'unchanged'
      })
    }
  })
  it('0.5.0 맞추기 해시이면 같은 세기도 원본에서 다시 처리한다', async () => {
    const { png } = await makeSyntheticPngWithMetadata()
    const filePath = join(imagesDir, 'old-hash.png')
    const id = insertImageRow({ filePath, bytes: png })
    await gradeImageFile(shim(), env(), filePath, 100, custom)
    raw
      .prepare('UPDATE image_grades SET preset_hash=? WHERE image_id=?')
      .run('83d82d7fe6a86fcc1dfe7d113feae70d8b903fca24462eddbc491f2f0c0780b0', id)
    expect(await gradeImageFile(shim(), env(), filePath, 100, custom)).toMatchObject({
      status: 'applied'
    })
    expect(await gradeImageFile(shim(), env(), filePath, 100, custom)).toMatchObject({
      reason: 'unchanged'
    })
  })
  it.each([0, 60])(
    '기존 맞추기 %i 기록은 재적용하고 기본은 같은 세기에서 건너뛴다',
    async (match) => {
      const { png } = await makeSyntheticPngWithMetadata()
      const filePath = join(imagesDir, 'legacy-' + match + '.png')
      const id = insertImageRow({ filePath, bytes: png })
      await gradeImageFile(shim(), env(), filePath, 30)
      raw
        .prepare(
          'UPDATE image_grades SET percent=?,match_percent=?,preset_id=NULL,preset_hash=NULL WHERE image_id=?'
        )
        .run(match ? 0 : 30, match, id)
      expect(getImageGradeInfo(shim(), filePath, () => false)).toMatchObject({
        gradePercent: match || 30,
        presetId: match ? null : 'basic'
      })
      expect(await gradeImageFile(shim(), env(), filePath, match || 30)).toMatchObject(
        match
          ? { status: 'applied', presetId: 'basic' }
          : { status: 'skipped', reason: 'unchanged' }
      )
      expect(readFileSync(filePath)).toEqual(
        await gradeImageBuffer(png, '.png', { percent: match || 30 })
      )
    }
  )
  it.each([30, 80])(
    '자동 프리셋 %i를 상속하고 자식 파일에는 다시 적용하지 않는다',
    async (grade) => {
      const { png } = await makeSyntheticPngWithMetadata()
      const parent = join(imagesDir, 'parent-' + grade + '.png')
      const parentId = insertImageRow({ filePath: parent, bytes: png })
      const settings = {
        db: shim(),
        env: env(),
        autoEnabled: grade > 0,
        autoPercent: grade,
        preset: custom
      }
      expect(
        await applyPostGenerationGrade({
          ...settings,
          filePath: parent,
          imageId: parentId,
          hasSource: false
        })
      ).toMatchObject({ gradePercent: grade, presetId: custom.id, gradeHasOriginal: true })
      const child = join(imagesDir, 'child-' + grade + '.png')
      const childId = insertImageRow({ filePath: child, bytes: png })
      expect(
        await applyPostGenerationGrade({
          ...settings,
          filePath: child,
          imageId: childId,
          hasSource: true,
          sourceFilePath: parent,
          preset: basicPreset
        })
      ).toMatchObject({ gradePercent: grade, presetId: custom.id, gradeHasOriginal: false })
      expect(readFileSync(child).equals(png)).toBe(true)
      expect(
        raw
          .prepare(
            'SELECT percent,preset_id,preset_hash,original_path FROM image_grades WHERE image_id=?'
          )
          .get(childId)
      ).toMatchObject({
        percent: grade,
        preset_id: custom.id,
        preset_hash: presetHash(custom),
        original_path: null
      })
    }
  )

  it('40%를 두 번 걸어도 한 번 건 결과와 같고, 40% 뒤 70%는 처음부터 70%와 같다', async () => {
    const { png } = await makeSyntheticPngWithMetadata()
    const fileA = join(imagesDir, 'twice.png')
    const fileB = join(imagesDir, 'direct70.png')
    insertImageRow({ filePath: fileA, bytes: png })
    insertImageRow({ filePath: fileB, bytes: png })

    const first40 = await gradeImageFile(shim(), env(), fileA, 40)
    expect(first40.status).toBe('applied')
    const afterFirst40 = readFileSync(fileA)

    // 같은 세기를 다시 걸면 계산하지 않고 건너뛴다 (파일 그대로)
    const second40 = await gradeImageFile(shim(), env(), fileA, 40)
    expect(second40).toEqual({ status: 'skipped', reason: 'unchanged' })
    expect(readFileSync(fileA).equals(afterFirst40)).toBe(true)

    // 다른 세기를 거쳐 40%로 돌아와도 원본에서 계산하므로 처음 40%와 같다
    await gradeImageFile(shim(), env(), fileA, 50)
    const back40 = await gradeImageFile(shim(), env(), fileA, 40)
    expect(back40.status).toBe('applied')
    const pixBack = await sharp(readFileSync(fileA)).raw().toBuffer()
    const pixFirst = await sharp(afterFirst40).raw().toBuffer()
    expect(pixBack.equals(pixFirst)).toBe(true)

    // 40% 뒤 70% vs 처음부터 70%
    await gradeImageFile(shim(), env(), fileA, 70)
    await gradeImageFile(shim(), env(), fileB, 70)
    const pixA = await sharp(readFileSync(fileA)).raw().toBuffer()
    const pixB = await sharp(readFileSync(fileB)).raw().toBuffer()
    expect(pixA.equals(pixB)).toBe(true)
  })

  it('되돌리기(세기 0)를 하면 원본과 바이트가 같고 기록·보관 원본이 지워진다', async () => {
    const { png } = await makeSyntheticPngWithMetadata()
    const filePath = join(imagesDir, 'revert.png')
    const id = insertImageRow({ filePath, bytes: png })

    const graded = await gradeImageFile(shim(), env(), filePath, 40)
    expect(graded.status).toBe('applied')
    const origPath = join(imagesDir, GRADE_ORIGINALS_DIR, `${id}_revert.png`)
    expect(existsSync(origPath)).toBe(true)
    expect(readFileSync(filePath).equals(png)).toBe(false)

    const reverted = await gradeImageFile(shim(), env(), filePath, 0)
    expect(reverted.status).toBe('applied')
    if (reverted.status === 'applied') {
      expect(reverted.gradePercent).toBeNull()
      expect(reverted.hasOriginal).toBe(false)
    }
    expect(readFileSync(filePath).equals(png)).toBe(true)
    expect(existsSync(origPath)).toBe(false)
    expect(raw.prepare('SELECT 1 FROM image_grades WHERE image_id = ?').get(id)).toBeUndefined()
  })

  it('RGBA PNG는 알파가 화소마다 그대로이고 글자 칸(tEXt) 메타데이터가 보정본에 남는다', async () => {
    const { png, rgba } = await makeSyntheticPngWithMetadata()
    const metaBefore = await metadataFromPng(png)
    expect(metaBefore).not.toBeNull()

    const filePath = join(imagesDir, 'meta-alpha.png')
    insertImageRow({ filePath, bytes: png })
    const res = await gradeImageFile(shim(), env(), filePath, 40)
    expect(res.status).toBe('applied')

    const gradedBuf = readFileSync(filePath)
    const decoded = await sharp(gradedBuf).raw().toBuffer({ resolveWithObject: true })
    expect(decoded.info.channels).toBe(4)
    for (let i = 0; i < W * H; i++) {
      expect(decoded.data[i * 4 + 3]).toBe(rgba[i * 4 + 3])
    }

    const metaAfter = await metadataFromPng(gradedBuf)
    expect(metaAfter).toEqual(metaBefore)
  })

  it('RGBA WebP는 무손실로 다시 써서 알파가 화소마다 그대로다', async () => {
    const { webp, rgba } = await makeSyntheticWebp()
    const filePath = join(imagesDir, 'alpha.webp')
    insertImageRow({ filePath, bytes: webp })

    const res = await gradeImageFile(shim(), env(), filePath, 40)
    expect(res.status).toBe('applied')

    const decoded = await sharp(readFileSync(filePath)).raw().toBuffer({ resolveWithObject: true })
    expect(decoded.info.channels).toBe(4)
    for (let i = 0; i < W * H; i++) {
      expect(decoded.data[i * 4 + 3]).toBe(rgba[i * 4 + 3])
    }
  })

  it('원본 보관 자리는 씬·일반·앱 데이터 폴더에 따라 정해진 규칙을 따른다', () => {
    const sceneLoc = resolveGradeOriginalLocation({
      imageId: 10,
      filePath: join(scenesDir, '프리셋', '씬1', 'a.png'),
      sceneId: 5,
      scenesRoot: scenesDir,
      imagesRoot: imagesDir,
      userData: userDataDir
    })
    expect(sceneLoc.primaryDir).toBe(join(scenesDir, GRADE_ORIGINALS_DIR))
    expect(sceneLoc.fileName).toBe('10_a.png')

    const mainLoc = resolveGradeOriginalLocation({
      imageId: 11,
      filePath: join(imagesDir, '2026-12-10', 'b.png'),
      sceneId: null,
      scenesRoot: scenesDir,
      imagesRoot: imagesDir,
      userData: userDataDir
    })
    expect(mainLoc.primaryDir).toBe(join(imagesDir, GRADE_ORIGINALS_DIR))
    expect(mainLoc.fileName).toBe('11_b.png')

    const unsavedLoc = resolveGradeOriginalLocation({
      imageId: 12,
      filePath: join(userDataDir, 'unsaved-images', 'c.png'),
      sceneId: 5,
      scenesRoot: scenesDir,
      imagesRoot: imagesDir,
      userData: userDataDir
    })
    expect(unsavedLoc.primaryDir).toBe(join(userDataDir, 'grade-originals'))
    expect(unsavedLoc.fileName).toBe('12_c.png')
  })

  it('그림을 지우면 보관 원본도 지워지고, deleteFile=false는 보관 원본을 남긴다', async () => {
    const repo = await import('../src/main/scenes/repo')
    const { png } = await makeSyntheticPngWithMetadata()

    const pathDel = join(imagesDir, 'del-both.png')
    const idDel = insertImageRow({ filePath: pathDel, bytes: png })
    await gradeImageFile(shim(), env(), pathDel, 40)
    const origDel = join(imagesDir, GRADE_ORIGINALS_DIR, `${idDel}_del-both.png`)
    expect(existsSync(origDel)).toBe(true)

    repo.deleteImage(idDel, true)
    expect(existsSync(pathDel)).toBe(false)
    expect(existsSync(origDel)).toBe(false)

    const pathKeep = join(imagesDir, 'keep-file.png')
    const idKeep = insertImageRow({ filePath: pathKeep, bytes: png })
    await gradeImageFile(shim(), env(), pathKeep, 40)
    const origKeep = join(imagesDir, GRADE_ORIGINALS_DIR, `${idKeep}_keep-file.png`)
    expect(existsSync(origKeep)).toBe(true)

    repo.deleteImage(idKeep, false)
    expect(existsSync(pathKeep)).toBe(true)
    expect(existsSync(origKeep)).toBe(true)
  })

  it('씬을 다른 프리셋으로 옮겨 경로가 바뀌어도 원본으로 되돌리기가 된다', async () => {
    const repo = await import('../src/main/scenes/repo')
    const { png } = await makeSyntheticPngWithMetadata()
    const presetA = repo.createPreset('프리셋A')
    const presetB = repo.createPreset('프리셋B')
    const sceneId = repo.createScene(presetA, '씬_이동')

    const oldPath = join(scenesDir, '프리셋A', '씬_이동', 'shot.png')
    const id = insertImageRow({ filePath: oldPath, bytes: png, sceneId })

    await gradeImageFile(shim(), env(), oldPath, 40)
    const origPath = join(scenesDir, GRADE_ORIGINALS_DIR, `${id}_shot.png`)
    expect(existsSync(origPath)).toBe(true)

    const moved = repo.bulkMove([sceneId], presetB)
    expect(moved).toEqual({ moved: 1, failed: 0 })

    const newPath = join(scenesDir, '프리셋B', '씬_이동', 'shot.png')
    expect(existsSync(newPath)).toBe(true)
    expect(existsSync(oldPath)).toBe(false)

    const reverted = await gradeImageFile(shim(), env(), newPath, 0)
    expect(reverted.status).toBe('applied')
    expect(readFileSync(newPath).equals(png)).toBe(true)
    expect(existsSync(origPath)).toBe(false)
  })

  it('검열 보관본이 있는 그림과 원본 없음 그림은 건너뛰고 생성 중인 씬은 일괄에서 제외된다', async () => {
    const repo = await import('../src/main/scenes/repo')
    const { png } = await makeSyntheticPngWithMetadata()
    const presetId = repo.createPreset('일괄프리셋')
    const scene1 = repo.createScene(presetId, '일괄씬1')
    const sceneBusy = repo.createScene(presetId, '생성중씬')

    const normalPath = join(scenesDir, '일괄프리셋', '일괄씬1', 'normal.png')
    const censoredPath = join(scenesDir, '일괄프리셋', '일괄씬1', 'censored.png')
    const inheritedPath = join(scenesDir, '일괄프리셋', '일괄씬1', 'inherited.png')
    const busyPath = join(scenesDir, '일괄프리셋', '생성중씬', 'busy.png')

    insertImageRow({ filePath: normalPath, bytes: png, sceneId: scene1, favorite: true })
    insertImageRow({ filePath: censoredPath, bytes: png, sceneId: scene1, favorite: true })
    const inhId = insertImageRow({
      filePath: inheritedPath,
      bytes: png,
      sceneId: scene1,
      favorite: false
    })
    insertImageRow({ filePath: busyPath, bytes: png, sceneId: sceneBusy, favorite: true })

    censoredPaths.add(censoredPath)
    // 보정된 normalPath를 부모로 인페인트 상속 기록
    await gradeImageFile(shim(), env(), normalPath, 40)
    await applyPostGenerationGrade({
      db: shim(),
      env: env(),
      imageId: inhId,
      filePath: inheritedPath,
      hasSource: true,
      sourceFilePath: normalPath,
      autoEnabled: true,
      autoPercent: 40
    })

    // 검열 그림: 적용·되돌리기 모두 건너뜀
    expect(await gradeImageFile(shim(), env(), censoredPath, 40)).toEqual({
      status: 'skipped',
      reason: 'censored'
    })
    expect(await gradeImageFile(shim(), env(), censoredPath, 0)).toEqual({
      status: 'skipped',
      reason: 'censored'
    })
    expect(readFileSync(censoredPath).equals(png)).toBe(true)

    // 원본 없음 그림: 적용·되돌리기 모두 건너뜀
    expect(await gradeImageFile(shim(), env(), inheritedPath, 60)).toEqual({
      status: 'skipped',
      reason: 'no-original'
    })
    expect(await gradeImageFile(shim(), env(), inheritedPath, 0)).toEqual({
      status: 'skipped',
      reason: 'no-original'
    })
    expect(readFileSync(inheritedPath).equals(png)).toBe(true)

    // 일괄 대상 수집: 생성 중 씬 제외, 상태 플래그 정확
    const collected = collectSceneGradeTargets(
      shim(),
      env(),
      [scene1, sceneBusy],
      new Set([sceneBusy])
    )
    expect(collected.busySceneIds).toEqual([sceneBusy])
    expect(collected.all.map((t) => t.filePath).sort()).toEqual(
      [normalPath, censoredPath, inheritedPath].sort()
    )
    expect(collected.favorites.map((t) => t.filePath).sort()).toEqual(
      [normalPath, censoredPath].sort()
    )
    const inhTarget = collected.all.find((t) => t.filePath === inheritedPath)!
    expect(inhTarget.gradePercent).toBe(40)
    expect(inhTarget.hasOriginal).toBe(false)
    const cenTarget = collected.all.find((t) => t.filePath === censoredPath)!
    expect(cenTarget.censored).toBe(true)
  })

  it('자동이 꺼져 있으면 저장 결과가 바이트까지 같고, 켜져 있으면 글 생성만 보정한다', async () => {
    const { png } = await makeSyntheticPngWithMetadata()

    // 자동 OFF: 바이트 동일 + 기록 없음
    const offPath = join(imagesDir, 'auto-off.png')
    const offId = insertImageRow({ filePath: offPath, bytes: png })
    const offRes = await applyPostGenerationGrade({
      db: shim(),
      env: env(),
      imageId: offId,
      filePath: offPath,
      hasSource: false,
      autoEnabled: false,
      autoPercent: 40
    })
    expect(offRes.gradePercent).toBeNull()
    expect(readFileSync(offPath).equals(png)).toBe(true)
    expect(raw.prepare('SELECT 1 FROM image_grades WHERE image_id = ?').get(offId)).toBeUndefined()

    // 자동 ON: 글 생성 보정됨
    const onPath = join(imagesDir, 'auto-on.png')
    const onId = insertImageRow({ filePath: onPath, bytes: png })
    const onRes = await applyPostGenerationGrade({
      db: shim(),
      env: env(),
      imageId: onId,
      filePath: onPath,
      hasSource: false,
      autoEnabled: true,
      autoPercent: 40
    })
    expect(onRes.gradePercent).toBe(40)
    expect(onRes.gradeHasOriginal).toBe(true)
    expect(readFileSync(onPath).equals(png)).toBe(false)

    // 보정 안 된 그림에서 나온 I2I: 자동 ON이어도 보정 안 하고 기록도 없음
    const i2iUngradedPath = join(imagesDir, 'i2i-ungraded.png')
    const i2iUngradedId = insertImageRow({ filePath: i2iUngradedPath, bytes: png, kind: 'i2i' })
    const i2iUngradedRes = await applyPostGenerationGrade({
      db: shim(),
      env: env(),
      imageId: i2iUngradedId,
      filePath: i2iUngradedPath,
      hasSource: true,
      sourceFilePath: offPath,
      autoEnabled: true,
      autoPercent: 40
    })
    expect(i2iUngradedRes.gradePercent).toBeNull()
    expect(readFileSync(i2iUngradedPath).equals(png)).toBe(true)

    // 보정된 그림에서 나온 I2I: 픽셀 안 건드리고 같은 %·원본 없음으로만 기록
    const i2iGradedPath = join(imagesDir, 'i2i-graded.png')
    const i2iGradedId = insertImageRow({ filePath: i2iGradedPath, bytes: png, kind: 'i2i' })
    const i2iGradedRes = await applyPostGenerationGrade({
      db: shim(),
      env: env(),
      imageId: i2iGradedId,
      filePath: i2iGradedPath,
      hasSource: true,
      sourceFilePath: onPath,
      autoEnabled: true,
      autoPercent: 40
    })
    expect(i2iGradedRes.gradePercent).toBe(40)
    expect(i2iGradedRes.gradeHasOriginal).toBe(false)
    expect(readFileSync(i2iGradedPath).equals(png)).toBe(true)
  })

  it('image_grades 표가 있어도 백업·복구 집계가 정상 동작하고 DB user_version은 바뀌지 않는다', async () => {
    const { migrations } = await import('../src/main/db/migrations')
    const version = shim().pragma('user_version', { simple: true })
    expect(version).toBe(migrations.length)
    const counts = countWorkspace(shim())
    expect(counts.history).toBeGreaterThan(0)
  })
})
