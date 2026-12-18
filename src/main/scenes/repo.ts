import { storedColor } from '../../shared/color-preset'
import { BrowserWindow, dialog } from 'electron'
import { readFileSync, unlinkSync, writeFileSync } from 'fs'
import { isAbsolute, relative } from 'path'
import JSZip from 'jszip'
import type {
  BaseRef,
  CharacterOrderEntry,
  ListFolder,
  Scene,
  SceneImage,
  ScenePreset
} from '../../shared/types'
import { getDb } from '../db'
import { normalizeSceneSeed } from '../../shared/scene-seed'
import { parseBaseRefs, sceneOrPresetRefs, serializeBaseRefs } from '../../shared/base-refs'
import { libraryRoot, sceneDir, scenePresetDir } from '../images/storage'
import { removeImageFiles, unlinkGradeOriginal } from '../images/color-grade-file'
import { relocateSceneImages, removeIfEmpty, type RelocateResult } from './relocate'
import {
  planSceneZipEntries,
  sanitizeZipName,
  uniqueZipName,
  type SceneZipSource,
  type ZipEntry
} from './zip-plan'

interface Row {
  id: number
  preset_id: number
  name: string
  prompt: string
  negative_prompt: string
  width: number
  height: number
  reserve_count: number
  seed: number | null
  base_refs?: string | null
}

function toScene(
  r: Row & {
    image_count: number
    thumb_path?: string | null
    has_favorite?: number
  }
): Scene {
  return {
    id: r.id,
    presetId: r.preset_id,
    name: r.name,
    prompt: r.prompt,
    negativePrompt: r.negative_prompt,
    width: r.width,
    height: r.height,
    reserveCount: r.reserve_count,
    seed: r.seed ?? null,
    thumbnail: '',
    thumbnailPath: r.thumb_path ?? '',
    imageCount: r.image_count,
    hasFavorite: r.has_favorite === 1,
    baseRefs: parseBaseRefs(r.base_refs)
  }
}

// ── 프리셋 ──────────────────────────────────────────────
export function listPresets(): ScenePreset[] {
  const rows = getDb()
    .prepare(
      'SELECT id, name, default_width AS defaultWidth, default_height AS defaultHeight, character_ids, folder_id AS folderId, base_refs FROM scene_presets ORDER BY sort_order, id'
    )
    .all() as (Omit<ScenePreset, 'characterIds' | 'baseRefs'> & {
    character_ids: string | null
    base_refs: string | null
  })[]
  return rows.map(({ character_ids, base_refs, ...r }) => {
    let characterIds: number[] | null = null
    try {
      characterIds = character_ids ? (JSON.parse(character_ids) as number[]) : null
    } catch {
      // 깨진 JSON은 바인드 없음으로
    }
    return { ...r, characterIds, baseRefs: parseBaseRefs(base_refs) }
  })
}

/** 프리셋 기준 레퍼 (null·빈 목록 = 지우기) */
export function setPresetBaseRefs(id: number, refs: BaseRef[] | null): boolean {
  return (
    getDb()
      .prepare('UPDATE scene_presets SET base_refs = ? WHERE id = ?')
      .run(serializeBaseRefs(refs), id).changes > 0
  )
}

/** 씬 기준 레퍼 (null·빈 목록 = 지우기 → 프리셋 것을 따른다) */
export function setSceneBaseRefs(id: number, refs: BaseRef[] | null): boolean {
  return (
    getDb()
      .prepare('UPDATE gen_scenes SET base_refs = ? WHERE id = ?')
      .run(serializeBaseRefs(refs), id).changes > 0
  )
}

/** 이 씬을 뽑을 때 실을 기준 레퍼 — 씬 것이 있으면 씬 것, 없으면 프리셋 것. 없거나 모르는 씬이면 null */
export function resolveSceneBaseRefs(sceneId: number): BaseRef[] | null {
  const row = getDb()
    .prepare(
      `SELECT s.base_refs AS scene_refs, p.base_refs AS preset_refs
       FROM gen_scenes s LEFT JOIN scene_presets p ON p.id = s.preset_id WHERE s.id = ?`
    )
    .get(sceneId) as { scene_refs: string | null; preset_refs: string | null } | undefined
  if (!row) return null
  return (
    sceneOrPresetRefs(parseBaseRefs(row.scene_refs), parseBaseRefs(row.preset_refs))?.refs ?? null
  )
}

/** 프리셋의 새 씬 기본 해상도 설정 */
export function setPresetDefaultResolution(id: number, width: number, height: number): void {
  getDb()
    .prepare('UPDATE scene_presets SET default_width = ?, default_height = ? WHERE id = ?')
    .run(width, height, id)
}

/** 프리셋 캐릭터 바인드 설정 (null = 해제) */
export function setPresetCharacters(id: number, characterIds: number[] | null): void {
  getDb()
    .prepare('UPDATE scene_presets SET character_ids = ? WHERE id = ?')
    .run(characterIds && characterIds.length > 0 ? JSON.stringify(characterIds) : null, id)
}

export function createPreset(name: string, folderId: number | null = null): number {
  const db = getDb()
  const max = db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM scene_presets').get() as {
    m: number
  }
  const folder =
    folderId != null && db.prepare('SELECT 1 FROM scene_preset_folders WHERE id = ?').get(folderId)
      ? folderId
      : null
  return Number(
    db
      .prepare('INSERT INTO scene_presets (name, sort_order, folder_id) VALUES (?, ?, ?)')
      .run(name, max.m + 1, folder).lastInsertRowid
  )
}

// ── 프리셋 폴더 (작품별 묶음, 2단계까지: 작품 폴더 아래 캐릭터 폴더) ──────
export function listPresetFolders(): ListFolder[] {
  const rows = getDb()
    .prepare(
      'SELECT id, name, collapsed, color, parent_id FROM scene_preset_folders ORDER BY sort_order, id'
    )
    .all() as {
    id: number
    name: string
    collapsed: number
    color: string | null
    parent_id: number | null
  }[]
  const ids = new Set(rows.map((f) => f.id))
  return rows.map((f) => ({
    id: f.id,
    name: f.name,
    collapsed: f.collapsed === 1,
    color: f.color,
    // 상위 폴더가 사라졌으면 맨 위 단계로 본다
    parentId: f.parent_id != null && ids.has(f.parent_id) ? f.parent_id : null
  }))
}

/** 상위 폴더로 쓸 수 있는지: 있고, 그 자신이 맨 위 단계여야 한다 (2단계까지) */
function topLevelFolder(id: number | null | undefined): number | null {
  if (id == null) return null
  const row = getDb().prepare('SELECT parent_id FROM scene_preset_folders WHERE id = ?').get(id) as
    { parent_id: number | null } | undefined
  return row && row.parent_id == null ? id : null
}

export function createPresetFolder(name: string, parentId: number | null = null): number {
  const db = getDb()
  const max = db
    .prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM scene_preset_folders')
    .get() as { m: number }
  return Number(
    db
      .prepare('INSERT INTO scene_preset_folders (name, sort_order, parent_id) VALUES (?, ?, ?)')
      .run(name, max.m + 1, topLevelFolder(parentId)).lastInsertRowid
  )
}

/** 폴더를 다른 폴더 아래로 넣거나 맨 위 단계로 꺼낸다. 옮긴 폴더는 새 자리의 끝에 붙는다 */
export function setPresetFolderParent(
  id: number,
  parentId: number | null
): { ok: boolean; message: string } {
  const db = getDb()
  if (!db.prepare('SELECT 1 FROM scene_preset_folders WHERE id = ?').get(id))
    return { ok: false, message: '폴더를 찾지 못했어요.' }
  if (parentId != null) {
    if (parentId === id) return { ok: false, message: '자기 자신 아래로는 넣을 수 없어요.' }
    if (topLevelFolder(parentId) == null)
      return { ok: false, message: '폴더는 2단계까지만 만들 수 있어요.' }
    const kids = db
      .prepare('SELECT COUNT(*) AS n FROM scene_preset_folders WHERE parent_id = ?')
      .get(id) as { n: number }
    if (kids.n > 0)
      return { ok: false, message: '하위 폴더가 있는 폴더는 다른 폴더 아래로 넣을 수 없어요.' }
  }
  const max = db
    .prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM scene_preset_folders')
    .get() as { m: number }
  db.prepare('UPDATE scene_preset_folders SET parent_id = ?, sort_order = ? WHERE id = ?').run(
    parentId,
    max.m + 1,
    id
  )
  return { ok: true, message: '' }
}

export function renamePresetFolder(id: number, name: string): void {
  getDb().prepare('UPDATE scene_preset_folders SET name = ? WHERE id = ?').run(name, id)
}

export function setPresetFolderCollapsed(id: number, collapsed: boolean): void {
  getDb()
    .prepare('UPDATE scene_preset_folders SET collapsed = ? WHERE id = ?')
    .run(collapsed ? 1 : 0, id)
}

/** 폴더만 지운다. 안의 프리셋·씬·이미지는 그대로 두고 "폴더 없음"으로. 하위 폴더는 맨 위 단계로 */
export function deletePresetFolder(id: number): void {
  const db = getDb()
  db.transaction(() => {
    db.prepare('UPDATE scene_preset_folders SET parent_id = NULL WHERE parent_id = ?').run(id)
    db.prepare('UPDATE scene_presets SET folder_id = NULL WHERE folder_id = ?').run(id)
    db.prepare('DELETE FROM scene_preset_folders WHERE id = ?').run(id)
  })()
}

/** 프리셋들을 폴더로 옮긴다 (null = 폴더 없음). 옮긴 프리셋은 그 폴더 끝에 붙는다 */
export function movePresetsToFolder(ids: number[], folderId: number | null): void {
  const db = getDb()
  db.transaction(() => {
    const target =
      folderId != null &&
      db.prepare('SELECT 1 FROM scene_preset_folders WHERE id = ?').get(folderId)
        ? folderId
        : null
    const max = db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM scene_presets').get() as {
      m: number
    }
    const stmt = db.prepare('UPDATE scene_presets SET folder_id = ?, sort_order = ? WHERE id = ?')
    ids.forEach((id, i) => stmt.run(target, max.m + 1 + i, id))
  })()
}

/**
 * 폴더·프리셋 전체 순서. 프리셋 소속은 "직전 폴더 행"에서 파생된다 (미분류가 먼저 와야 함).
 * 캐릭터·조각 폴더와 같은 전송 규약 (folder-list.ts toOrderEntries).
 */
export function reorderPresetTree(order: CharacterOrderEntry[]): void {
  const db = getDb()
  const setFolder = db.prepare('UPDATE scene_preset_folders SET sort_order = ? WHERE id = ?')
  const setPreset = db.prepare(
    'UPDATE scene_presets SET sort_order = ?, folder_id = ? WHERE id = ?'
  )
  db.transaction(() => {
    let currentFolder: number | null = null
    order.forEach((entry, i) => {
      if (entry.type === 'folder') {
        currentFolder = entry.id
        setFolder.run(i, entry.id)
      } else {
        setPreset.run(i, currentFolder, entry.id)
      }
    })
  })()
}

/** 프리셋 이름 중복 시 " (1)", " (2)" 를 붙여 유일한 이름을 만든다 */
export function uniquePresetName(base: string): string {
  const existing = new Set(listPresets().map((p) => p.name))
  if (!existing.has(base)) return base
  let n = 1
  while (existing.has(`${base} (${n})`)) n++
  return `${base} (${n})`
}

/** 이름을 바꾸고 씬 그림 폴더({프리셋}/{씬})도 새 이름 아래로 옮긴다 */
export function renamePreset(id: number, name: string): RelocateResult {
  const db = getDb()
  const old = getPresetName(id)
  db.prepare('UPDATE scene_presets SET name = ? WHERE id = ?').run(name, id)
  if (old === null || old === name) return { moved: 0, failed: 0 }
  const scenes = db.prepare('SELECT id, name FROM gen_scenes WHERE preset_id = ?').all(id) as {
    id: number
    name: string
  }[]
  const result = relocateSceneImages(
    scenes.map((s) => ({
      sceneId: s.id,
      fromDir: sceneDir(old, s.name, s.id),
      toDir: sceneDir(name, s.name, s.id)
    }))
  )
  removeIfEmpty(scenePresetDir(old))
  return result
}

/** 프리셋 삭제 — 마지막 하나는 못 지움. 안의 씬도 함께 삭제(이미지는 scene_id만 끊김) */
export function deletePreset(id: number): void {
  const db = getDb()
  const count = (db.prepare('SELECT COUNT(*) AS c FROM scene_presets').get() as { c: number }).c
  if (count <= 1) return
  db.transaction(() => {
    db.prepare('DELETE FROM gen_scenes WHERE preset_id = ?').run(id)
    db.prepare('DELETE FROM scene_presets WHERE id = ?').run(id)
  })()
}

/** 이미지 링크와 생성 예약은 복사하지 않는다. 원본 파일은 삭제/복제 모두 건드리지 않는다. */
export function manageScenePresets(ids: number[], action: 'duplicate' | 'delete'): number[] {
  const db = getDb()
  return db.transaction(() => {
    const all = listPresets()
    const selected = all.filter((p) => ids.includes(p.id))
    if (!selected.length || selected.length !== new Set(ids).size)
      throw new Error('프리셋 목록이 변경됐습니다. 다시 선택하세요.')
    if (action === 'delete') {
      if (selected.length === all.length) throw new Error('프리셋을 최소 1개 남겨주세요.')
      for (const p of selected) deletePreset(p.id)
      return selected.map((p) => p.id)
    }
    return selected.map((p) => {
      const id = createPreset(uniquePresetName(`${p.name} 복사`), p.folderId ?? null)
      db.prepare(
        'UPDATE scene_presets SET default_width = ?, default_height = ?, character_ids = ?, base_refs = ? WHERE id = ?'
      ).run(
        p.defaultWidth ?? null,
        p.defaultHeight ?? null,
        p.characterIds ? JSON.stringify(p.characterIds) : null,
        serializeBaseRefs(p.baseRefs),
        id
      )
      db.prepare(
        `INSERT INTO gen_scenes (preset_id, name, prompt, negative_prompt, width, height, sort_order, reserve_count, seed, base_refs)
        SELECT ?, name, prompt, negative_prompt, width, height, sort_order, 0, seed, base_refs FROM gen_scenes WHERE preset_id = ? ORDER BY sort_order, id`
      ).run(id, p.id)
      return id
    })
  })()
}

// ── 씬 ──────────────────────────────────────────────────
/** 프리셋별 목록 (썸네일은 씬당 1장만 조인 — 수만 장이어도 가벼움) */
export function listScenes(presetId: number): Scene[] {
  // 카드 썸네일: 즐겨찾기가 있으면 최상단(최신) 즐겨찾기, 없으면 최신 이미지 (NAIS2 방식)
  const rows = getDb()
    .prepare(
      `SELECT s.id, s.preset_id, s.name, s.prompt, s.negative_prompt, s.width, s.height, s.reserve_count, s.seed, s.base_refs,
              (SELECT COUNT(*) FROM images WHERE scene_id = s.id) AS image_count,
              (SELECT file_path FROM images WHERE scene_id = s.id ORDER BY favorite DESC, id DESC LIMIT 1) AS thumb_path,
              EXISTS(SELECT 1 FROM images WHERE scene_id = s.id AND favorite = 1) AS has_favorite
       FROM gen_scenes s WHERE s.preset_id = ? ORDER BY s.sort_order, s.id`
    )
    .all(presetId) as (Row & {
    image_count: number
    thumb_path: string | null
    has_favorite: number
  })[]
  return rows.map(toScene)
}

/** 씬 프리셋 순서 변경 */
export function reorderPresets(ids: number[]): void {
  const db = getDb()
  const stmt = db.prepare('UPDATE scene_presets SET sort_order = ? WHERE id = ?')
  db.transaction(() => {
    ids.forEach((id, i) => stmt.run(i, id))
  })()
}

/** 씬 저장 폴더 계층용 프리셋 이름 */
export function getPresetName(id: number): string | null {
  const r = getDb().prepare('SELECT name FROM scene_presets WHERE id = ?').get(id) as
    { name: string } | undefined
  return r?.name ?? null
}

export function getScene(id: number): Scene | null {
  const r = getDb()
    .prepare(
      `SELECT id, preset_id, name, prompt, negative_prompt, width, height, reserve_count, seed, base_refs,
              (SELECT COUNT(*) FROM images WHERE scene_id = ?) AS image_count
       FROM gen_scenes WHERE id = ?`
    )
    .get(id, id) as (Row & { image_count: number }) | undefined
  return r ? toScene(r) : null
}

export function createScene(presetId: number, name: string): number {
  const db = getDb()
  const max = db
    .prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM gen_scenes WHERE preset_id = ?')
    .get(presetId) as { m: number }
  // 프리셋 기본 해상도 적용 (미설정 시 832×1216)
  const preset = db
    .prepare('SELECT default_width AS w, default_height AS h FROM scene_presets WHERE id = ?')
    .get(presetId) as { w: number | null; h: number | null } | undefined
  return Number(
    db
      .prepare(
        'INSERT INTO gen_scenes (preset_id, name, width, height, sort_order) VALUES (?, ?, ?, ?, ?)'
      )
      .run(presetId, name, preset?.w ?? 832, preset?.h ?? 1216, max.m + 1).lastInsertRowid
  )
}

export function duplicateScene(id: number): number {
  const db = getDb()
  const s = db.prepare('SELECT * FROM gen_scenes WHERE id = ?').get(id) as Row | undefined
  if (!s) return 0
  const max = db
    .prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM gen_scenes WHERE preset_id = ?')
    .get(s.preset_id) as { m: number }
  return Number(
    db
      .prepare(
        `INSERT INTO gen_scenes (preset_id, name, prompt, negative_prompt, width, height, sort_order, reserve_count, seed, base_refs)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
      )
      .run(
        s.preset_id,
        `${s.name} 복제`,
        s.prompt,
        s.negative_prompt,
        s.width,
        s.height,
        max.m + 1,
        s.seed ?? null,
        s.base_refs ?? null
      ).lastInsertRowid
  )
}

const FIELDS: Record<string, string> = {
  name: 'name',
  prompt: 'prompt',
  negativePrompt: 'negative_prompt',
  width: 'width',
  height: 'height',
  reserveCount: 'reserve_count',
  seed: 'seed'
}

export function updateScene(id: number, patch: Record<string, unknown>): void {
  const sets: string[] = []
  const values: unknown[] = []
  for (const [key, col] of Object.entries(FIELDS)) {
    // seed는 null(해제)도 저장한다
    if (patch[key] === undefined || (patch[key] === null && key !== 'seed')) continue
    sets.push(`${col} = ?`)
    values.push(patch[key])
  }
  if (sets.length === 0) return
  sets.push(`updated_at = datetime('now')`)
  getDb()
    .prepare(`UPDATE gen_scenes SET ${sets.join(', ')} WHERE id = ?`)
    .run(...values, id)
}

export function deleteScene(id: number): void {
  getDb().prepare('DELETE FROM gen_scenes WHERE id = ?').run(id)
}

export function reorderScenes(ids: number[]): void {
  const db = getDb()
  const stmt = db.prepare('UPDATE gen_scenes SET sort_order = ? WHERE id = ?')
  db.transaction(() => ids.forEach((id, i) => stmt.run(i, id)))()
}

/** 프리셋 내 전체 씬 예약 수를 count로 설정 (전체 취소 0 등) */
export function setReserveAll(presetId: number, count: number, ids?: number[]): void {
  const db = getDb()
  if (ids && ids.length > 0) {
    db.prepare(
      `UPDATE gen_scenes SET reserve_count = ? WHERE preset_id = ? AND id IN (${placeholders(ids.length)})`
    ).run(count, presetId, ...ids)
  } else {
    db.prepare('UPDATE gen_scenes SET reserve_count = ? WHERE preset_id = ?').run(count, presetId)
  }
}

/** 프리셋 내 씬 예약 수를 delta만큼 증감 (최소 0). ids 지정 시 해당 씬만. */
export function adjustReserveAll(presetId: number, delta: number, ids?: number[]): void {
  const db = getDb()
  if (ids && ids.length > 0) {
    db.prepare(
      `UPDATE gen_scenes SET reserve_count = MAX(0, reserve_count + ?) WHERE preset_id = ? AND id IN (${placeholders(ids.length)})`
    ).run(delta, presetId, ...ids)
  } else {
    db.prepare(
      'UPDATE gen_scenes SET reserve_count = MAX(0, reserve_count + ?) WHERE preset_id = ?'
    ).run(delta, presetId)
  }
}

/** 취소된 예약 생성을 씬 예약에 더한다 (그사이 새로 건 예약은 그대로 두고 더하기만) */
export function returnReservations(returned: { sceneId: number; count: number }[]): void {
  if (returned.length === 0) return
  const db = getDb()
  const stmt = db.prepare(
    'UPDATE gen_scenes SET reserve_count = reserve_count + ? WHERE id = ? AND ? > 0'
  )
  db.transaction(() => {
    for (const r of returned) stmt.run(r.count, r.sceneId, r.count)
  })()
}

/** 모든 프리셋의 예약 총합. excludePresetIds(보관한 프리셋)의 예약은 세지 않는다 */
export function reservedTotal(excludePresetIds: number[] = []): number {
  const where = excludePresetIds.length
    ? ` WHERE preset_id NOT IN (${placeholders(excludePresetIds.length)})`
    : ''
  const row = getDb()
    .prepare(`SELECT COALESCE(SUM(reserve_count), 0) AS t FROM gen_scenes${where}`)
    .get(...excludePresetIds) as { t: number }
  return row.t
}

// ── 편집 모드 일괄 작업 ──────────────────────────────────
function placeholders(n: number): string {
  return Array(n).fill('?').join(',')
}

/** 씬을 다른 프리셋으로 옮기고 그 씬 그림 폴더({프리셋}/{씬})도 새 프리셋 아래로 옮긴다 */
export function bulkMove(ids: number[], presetId: number): RelocateResult {
  if (ids.length === 0) return { moved: 0, failed: 0 }
  const db = getDb()
  const before = db
    .prepare(
      `SELECT s.id, s.name, p.name AS preset_name FROM gen_scenes s
       LEFT JOIN scene_presets p ON p.id = s.preset_id WHERE s.id IN (${placeholders(ids.length)})`
    )
    .all(...ids) as { id: number; name: string; preset_name: string | null }[]
  const target = getPresetName(presetId)
  db.prepare(`UPDATE gen_scenes SET preset_id = ? WHERE id IN (${placeholders(ids.length)})`).run(
    presetId,
    ...ids
  )
  if (target === null) return { moved: 0, failed: 0 }
  const result = relocateSceneImages(
    before.map((s) => ({
      sceneId: s.id,
      fromDir: sceneDir(s.preset_name, s.name, s.id),
      toDir: sceneDir(target, s.name, s.id)
    }))
  )
  for (const name of new Set(before.map((s) => s.preset_name))) removeIfEmpty(scenePresetDir(name))
  return result
}

export function bulkDelete(ids: number[]): void {
  if (ids.length === 0) return
  getDb()
    .prepare(`DELETE FROM gen_scenes WHERE id IN (${placeholders(ids.length)})`)
    .run(...ids)
}

export function bulkSetResolution(ids: number[], width: number, height: number): void {
  if (ids.length === 0) return
  getDb()
    .prepare(
      `UPDATE gen_scenes SET width = ?, height = ? WHERE id IN (${placeholders(ids.length)})`
    )
    .run(width, height, ...ids)
}

export function bulkClearFavorites(ids: number[]): void {
  if (ids.length === 0) return
  getDb()
    .prepare(`UPDATE images SET favorite = 0 WHERE scene_id IN (${placeholders(ids.length)})`)
    .run(...ids)
}

/** 선택 씬들의 생성 이미지를 전부 삭제 (DB 행 + 파일 + 색감 원본). 대량이라 파일은 best-effort */
export function bulkClearImages(ids: number[]): number {
  if (ids.length === 0) return 0
  const db = getDb()
  const rows = db
    .prepare(
      `SELECT i.file_path, g.original_path
       FROM images i LEFT JOIN image_grades g ON g.image_id = i.id
       WHERE i.scene_id IN (${placeholders(ids.length)})`
    )
    .all(...ids) as { file_path: string; original_path: string | null }[]
  db.prepare(`DELETE FROM images WHERE scene_id IN (${placeholders(ids.length)})`).run(...ids)
  for (const r of rows) removeImageFiles(r.file_path, r.original_path)
  return rows.length
}

// ── 씬 상세 이미지 (페이지네이션) ────────────────────────
/** 선별 없음: 파일 삭제에 실패하면 기록을 보존하고 다음 씬으로 이동하지 않는다. */
export function clearCurationImages(sceneId: number): { deleted: number; error?: string } {
  const db = getDb()
  const rows = db
    .prepare(
      `SELECT i.id, i.file_path, g.original_path
       FROM images i LEFT JOIN image_grades g ON g.image_id = i.id
       WHERE i.scene_id = ?`
    )
    .all(sceneId) as {
    id: number
    file_path: string
    original_path: string | null
  }[]
  const remove = db.prepare('DELETE FROM images WHERE id = ? AND scene_id = ?')
  let deleted = 0
  for (const row of rows) {
    try {
      unlinkSync(row.file_path)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        return {
          deleted,
          error: `${deleted}장 삭제 후 중단됐습니다. 사용 중이거나 삭제할 수 없는 파일이 있습니다.`
        }
      }
    }
    unlinkGradeOriginal(row.original_path)
    remove.run(row.id, sceneId)
    deleted++
  }
  return { deleted }
}

export function sceneImages(
  sceneId: number,
  limit: number,
  offset: number,
  favoritesOnly?: boolean
): { items: SceneImage[]; total: number } {
  const db = getDb()
  const fav = favoritesOnly ? ' AND favorite = 1' : ''
  const total = (
    db.prepare(`SELECT COUNT(*) AS c FROM images WHERE scene_id = ?${fav}`).get(sceneId) as {
      c: number
    }
  ).c
  const rows = db
    .prepare(
      `SELECT i.id, i.file_path, b.thumbnail, i.seed, i.favorite,
              g.percent, g.match_percent, g.preset_id, g.original_path AS grade_original_path
       FROM images i
       LEFT JOIN image_blobs b ON b.image_id = i.id
       LEFT JOIN image_grades g ON g.image_id = i.id
       WHERE i.scene_id = ?${favoritesOnly ? ' AND i.favorite = 1' : ''}
       ORDER BY i.id DESC LIMIT ? OFFSET ?`
    )
    .all(sceneId, limit, offset) as {
    id: number
    file_path: string
    thumbnail: Buffer | null
    seed: number | null
    favorite: number
    percent: number | null
    preset_id: string | null
    match_percent: number | null
    grade_original_path: string | null
  }[]
  return {
    total,
    items: rows.map((r) => ({
      id: r.id,
      filePath: r.file_path,
      thumbnail: r.thumbnail ? r.thumbnail.toString('base64') : '',
      seed: r.seed,
      favorite: r.favorite === 1,
      ...storedColor(r),
      gradeHasOriginal: r.grade_original_path != null
    }))
  }
}

/** 씬의 즐겨찾기 제외 전체 삭제 (파일 + 색감 원본 포함) — 반환: 삭제 수 (N5) */
export function deleteNonFavorites(sceneId: number): number {
  const db = getDb()
  const rows = db
    .prepare(
      `SELECT i.id, i.file_path, g.original_path
       FROM images i LEFT JOIN image_grades g ON g.image_id = i.id
       WHERE i.scene_id = ? AND i.favorite = 0`
    )
    .all(sceneId) as { id: number; file_path: string; original_path: string | null }[]
  db.prepare('DELETE FROM images WHERE scene_id = ? AND favorite = 0').run(sceneId)
  for (const r of rows) removeImageFiles(r.file_path, r.original_path)
  return rows.length
}

export function setImageFavorite(id: number, favorite: boolean): void {
  getDb()
    .prepare('UPDATE images SET favorite = ? WHERE id = ?')
    .run(favorite ? 1 : 0, id)
}

/** 히스토리 전체 비우기 — 모든 이미지 레코드+원본 파일 삭제 (씬 이미지 포함) */
/** 앱 내부 라이브러리(자동 저장 OFF 보관소) 파일만 실제 삭제 — 유저 저장 폴더 파일은 보존 */
function unlinkIfInternal(filePath: string, gradeOriginalPath?: string | null): void {
  const rel = relative(libraryRoot(), filePath)
  if (rel.startsWith('..') || isAbsolute(rel)) return // 저장 폴더 파일 → 보존
  // 내부 파일은 그림과 함께 색감 원본도 지운다 (그림이 사라지면 원본만 남을 까닭이 없다)
  removeImageFiles(filePath, gradeOriginalPath)
}

/** 히스토리 전체 비우기 — deleteFiles가 아니면 외부 저장 파일과 색감 원본을 보존한다. */
export function clearAllImages(deleteFiles: boolean): number {
  const db = getDb()
  const rows = db
    .prepare(
      `SELECT i.file_path, g.original_path
       FROM images i LEFT JOIN image_grades g ON g.image_id = i.id`
    )
    .all() as { file_path: string; original_path: string | null }[]
  db.prepare('DELETE FROM images').run()
  for (const r of rows) {
    if (deleteFiles) {
      removeImageFiles(r.file_path, r.original_path)
    } else {
      unlinkIfInternal(r.file_path, r.original_path)
    }
  }
  return rows.length
}

/** 모든 프리셋의 예약 수를 초기화한다 (F5 작업 초기화 전용). */
export function clearAllReservations(): void {
  getDb().prepare('UPDATE gen_scenes SET reserve_count = 0').run()
}

/**
 * 이미지 삭제.
 * - deleteFile=true: 파일과 색감 원본까지 삭제 (씬 상세의 명시적 삭제)
 * - deleteFile=false: 기록만 삭제, 파일과 색감 원본 보존 (히스토리 삭제 — 내부 라이브러리 파일만 정리)
 */
export function deleteImage(id: number, deleteFile: boolean): void {
  const db = getDb()
  const r = db
    .prepare(
      `SELECT i.file_path, g.original_path
       FROM images i LEFT JOIN image_grades g ON g.image_id = i.id
       WHERE i.id = ?`
    )
    .get(id) as { file_path: string; original_path: string | null } | undefined
  db.prepare('DELETE FROM images WHERE id = ?').run(id)
  if (!r) return
  if (deleteFile) {
    removeImageFiles(r.file_path, r.original_path)
  } else {
    unlinkIfInternal(r.file_path, r.original_path)
  }
}

// ── JSON / ZIP ──────────────────────────────────────────
export async function exportScenesJson(presetId: number): Promise<boolean> {
  const scenes = getDb()
    .prepare(
      'SELECT name, prompt, negative_prompt, width, height, seed FROM gen_scenes WHERE preset_id = ? ORDER BY sort_order, id'
    )
    .all(presetId) as Row[]
  const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
  const result = await dialog.showSaveDialog(win, {
    title: '씬 내보내기',
    defaultPath: 'nais3-scenes.json',
    filters: [{ name: 'JSON', extensions: ['json'] }]
  })
  if (result.canceled || !result.filePath) return false
  // seed는 지정한 씬에만 적는다 (없으면 메인 시드 설정을 따른다)
  const data = scenes.map((s) => ({
    name: s.name,
    prompt: s.prompt,
    negativePrompt: s.negative_prompt,
    width: s.width,
    height: s.height,
    ...(s.seed != null ? { seed: s.seed } : {})
  }))
  writeFileSync(result.filePath, JSON.stringify({ version: 1, scenes: data }, null, 2), 'utf-8')
  return true
}

type ImportedScene = {
  name?: string
  prompt?: string
  /** NAIS2 씬 내보내기(JSON) 포맷의 프롬프트 필드명 */
  scenePrompt?: string
  negativePrompt?: string
  width?: number
  height?: number
  /** 씬별 시드 (0~4294967295). 없거나 이상하면 메인 시드 설정을 따른다 */
  seed?: unknown
}

/**
 * 씬 JSON을 읽어 검사한다. 문제가 있으면 무엇이 잘못됐는지 글로 돌려주고 아무것도 넣지 않는다.
 * 크기는 64 배수로 맞추고, 숫자가 아니면 기본값(832×1216)으로 둔다 (64 배수가 아니면 생성이 400으로 실패).
 */
export function parseScenesJson(
  text: string
): { name: string; scenes: ImportedScene[] } | { error: string } {
  let parsed: unknown
  try {
    parsed = JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    return { error: '씬 파일을 읽지 못했어요. JSON 모양이 깨져 있어요.' }
  }
  const root = parsed as { name?: unknown; scenes?: unknown } | null
  if (!root || typeof root !== 'object' || !Array.isArray(root.scenes))
    return { error: '씬 파일이 아니에요. "scenes" 목록이 없어요.' }
  const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)
  const size = (v: unknown, fallback: number): number =>
    typeof v === 'number' && Number.isFinite(v) && v > 0
      ? Math.min(4096, Math.max(64, Math.round(v / 64) * 64))
      : fallback
  const scenes: ImportedScene[] = []
  for (const [i, raw] of root.scenes.entries()) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
      return { error: `씬 파일의 ${i + 1}번째 씬이 씬 모양이 아니에요.` }
    const s = raw as Record<string, unknown>
    scenes.push({
      name: str(s.name),
      prompt: str(s.prompt),
      scenePrompt: str(s.scenePrompt),
      negativePrompt: str(s.negativePrompt),
      width: size(s.width, 832),
      height: size(s.height, 1216),
      seed: s.seed
    })
  }
  return { name: typeof root.name === 'string' ? root.name.trim() : '', scenes }
}

export async function importScenesJson(
  presetId: number
): Promise<{ count: number; presetId: number; presetName: string | null; error?: string }> {
  const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
  const result = await dialog.showOpenDialog(win, {
    title: '씬 불러오기',
    properties: ['openFile'],
    filters: [{ name: 'JSON', extensions: ['json'] }]
  })
  if (result.canceled || result.filePaths.length === 0) {
    return { count: 0, presetId, presetName: null }
  }
  let text: string
  try {
    text = readFileSync(result.filePaths[0], 'utf-8')
  } catch {
    return { count: 0, presetId, presetName: null, error: '씬 파일을 열지 못했어요.' }
  }
  const parsed = parseScenesJson(text)
  if ('error' in parsed) return { count: 0, presetId, presetName: null, error: parsed.error }
  const { scenes } = parsed
  const db = getDb()
  // 이름 있는 프리셋 파일(NAIS2)이면 그 이름으로 새 프리셋을 만들어 거기에 담는다.
  // 이름 없는 NAIS3 자체 포맷이면 기존대로 현재 활성 프리셋 맨 뒤에 추가.
  const rawName = parsed.name
  let targetPresetId = presetId
  let presetName: string | null = null
  if (rawName && scenes.length > 0) {
    presetName = uniquePresetName(rawName)
    targetPresetId = createPreset(presetName)
  }
  const max = db
    .prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM gen_scenes WHERE preset_id = ?')
    .get(targetPresetId) as { m: number }
  let order = max.m
  const stmt = db.prepare(
    'INSERT INTO gen_scenes (preset_id, name, prompt, negative_prompt, width, height, sort_order, seed) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  )
  db.transaction(() => {
    for (const s of scenes) {
      stmt.run(
        targetPresetId,
        s.name ?? '씬',
        s.prompt ?? s.scenePrompt ?? '', // NAIS2 파일은 scenePrompt
        s.negativePrompt ?? '',
        s.width ?? 832,
        s.height ?? 1216,
        ++order,
        normalizeSceneSeed(s.seed)
      )
    }
  })()
  return { count: scenes.length, presetId: targetPresetId, presetName }
}

async function zipFiles(entries: ZipEntry[], defaultName: string): Promise<number> {
  if (entries.length === 0) return 0
  const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
  const result = await dialog.showSaveDialog(win, {
    title: 'ZIP 내보내기',
    defaultPath: defaultName,
    filters: [{ name: 'ZIP', extensions: ['zip'] }]
  })
  if (result.canceled || !result.filePath) return 0
  const zip = new JSZip()
  const used = new Set<string>()
  for (const e of entries) {
    try {
      const data = readFileSync(e.filePath) // 파일이 없으면 이름 확정 전에 건너뜀
      zip.file(uniqueZipName(e.name, used), data)
    } catch {
      // 파일 없으면 건너뜀
    }
  }
  writeFileSync(result.filePath, await zip.generateAsync({ type: 'nodebuffer' }))
  return used.size
}

/** 씬별 내보내기 원천 수집 — 선정/이름 규칙은 zip-plan(순수)에서 계산 */
function sceneZipSources(sceneIds: number[]): SceneZipSource[] {
  const db = getDb()
  const sources: SceneZipSource[] = []
  for (const sceneId of sceneIds) {
    const scene = db.prepare('SELECT name FROM gen_scenes WHERE id = ?').get(sceneId) as
      { name: string } | undefined
    if (!scene) continue
    const favoritePaths = (
      db
        .prepare(
          'SELECT file_path FROM images WHERE scene_id = ? AND favorite = 1 ORDER BY id DESC'
        )
        .all(sceneId) as { file_path: string }[]
    ).map((r) => r.file_path)
    const top = db
      .prepare('SELECT file_path FROM images WHERE scene_id = ? ORDER BY id DESC LIMIT 1')
      .get(sceneId) as { file_path: string } | undefined
    sources.push({ sceneId, name: scene.name, favoritePaths, topPath: top?.file_path ?? null })
  }
  return sources
}

/** 활성 프리셋의 씬들을 ZIP으로 (NAIS2 방식 — 즐겨찾기 전부, 없으면 최상단 1장) */
export async function exportZip(presetId: number): Promise<number> {
  const sceneIds = (
    getDb()
      .prepare('SELECT id FROM gen_scenes WHERE preset_id = ? ORDER BY sort_order, id')
      .all(presetId) as { id: number }[]
  ).map((r) => r.id)
  const presetName = sanitizeZipName(getPresetName(presetId) ?? '', '씬')
  return zipFiles(planSceneZipEntries(sceneZipSources(sceneIds)), `${presetName}_${Date.now()}.zip`)
}

/** 선택한 씬들을 ZIP으로 — 선정/이름 규칙은 전체 내보내기와 동일 */
export async function bulkExportZip(ids: number[]): Promise<number> {
  if (ids.length === 0) return 0
  return zipFiles(planSceneZipEntries(sceneZipSources(ids)), `scenes_${Date.now()}.zip`)
}
