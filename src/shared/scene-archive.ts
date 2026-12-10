import type { ListFolder } from './types'

/**
 * 씬 프리셋 보관함. 보관은 지우는 것이 아니다 — 씬·그림·생성 기록은 그대로 두고
 * 프리셋 고르기 목록에서만 숨긴다. 클로 생성 창구는 보관한 프리셋도 이름으로 그대로 찾는다.
 *
 * 설정 칸 하나(JSON)에 사용자가 보관한 폴더·프리셋 번호만 적는다 (DB 구조를 바꾸지 않는다).
 * 폴더를 보관하면 그 하위 폴더와 안의 프리셋이 모두 함께 숨는다.
 */

export const SCENE_ARCHIVE_KEY = 'scene_archive'

export interface SceneArchive {
  /** 보관한 폴더 (하위 폴더·안의 프리셋 포함) */
  folders: number[]
  /** 따로 보관한 프리셋 */
  presets: number[]
}

export type SceneArchiveKind = 'folder' | 'preset'

interface PresetLike {
  id: number
  folderId: number | null
}

const ids = (v: unknown): number[] =>
  Array.isArray(v)
    ? [...new Set(v.filter((x): x is number => Number.isInteger(x) && (x as number) > 0))]
    : []

/** 깨졌거나 없으면 빈 보관함 */
export function parseSceneArchive(raw: string | null | undefined): SceneArchive {
  if (!raw) return { folders: [], presets: [] }
  try {
    const v = JSON.parse(raw) as { folders?: unknown; presets?: unknown } | null
    return { folders: ids(v?.folders), presets: ids(v?.presets) }
  } catch {
    return { folders: [], presets: [] }
  }
}

export function serializeSceneArchive(archive: SceneArchive): string {
  return JSON.stringify({ folders: ids(archive.folders), presets: ids(archive.presets) })
}

/** 보관한 폴더와, 보관한 폴더 아래에 있어 함께 숨는 하위 폴더 */
export function archivedFolderIds(folders: ListFolder[], archive: SceneArchive): Set<number> {
  const own = new Set(archive.folders)
  const out = new Set<number>()
  for (const f of folders)
    if (own.has(f.id) || (f.parentId != null && own.has(f.parentId))) out.add(f.id)
  return out
}

/** 목록에 보일 것과 보관함에 든 것으로 가른다. 순서는 받은 그대로 */
export function splitSceneArchive<T extends PresetLike>(
  folders: ListFolder[],
  presets: T[],
  archive: SceneArchive
): { folders: ListFolder[]; presets: T[]; archivedFolders: ListFolder[]; archivedPresets: T[] } {
  const hiddenFolders = archivedFolderIds(folders, archive)
  const own = new Set(archive.presets)
  const hidden = (p: T): boolean =>
    own.has(p.id) || (p.folderId != null && hiddenFolders.has(p.folderId))
  return {
    folders: folders.filter((f) => !hiddenFolders.has(f.id)),
    presets: presets.filter((p) => !hidden(p)),
    archivedFolders: folders.filter((f) => hiddenFolders.has(f.id)),
    archivedPresets: presets.filter(hidden)
  }
}

/** 보관하거나 꺼낸 뒤의 보관함 (원본은 건드리지 않는다) */
export function withArchived(
  archive: SceneArchive,
  kind: SceneArchiveKind,
  id: number,
  archived: boolean
): SceneArchive {
  const key = kind === 'folder' ? 'folders' : 'presets'
  const rest = archive[key].filter((x) => x !== id)
  return { ...archive, [key]: archived ? [...rest, id] : rest }
}

/** 지워진 폴더·프리셋 번호를 보관함에서 뺀다 */
export function pruneSceneArchive(
  archive: SceneArchive,
  folderIds: Iterable<number>,
  presetIds: Iterable<number>
): SceneArchive {
  const f = new Set(folderIds)
  const p = new Set(presetIds)
  return {
    folders: archive.folders.filter((id) => f.has(id)),
    presets: archive.presets.filter((id) => p.has(id))
  }
}

export interface ArchiveEntry<T extends PresetLike> {
  kind: SceneArchiveKind
  id: number
  /** 이 줄을 꺼내면 함께 돌아오는 프리셋 (폴더면 하위 폴더 것까지) */
  presets: T[]
}

/**
 * 보관함에 보일 줄: 사용자가 보관한 폴더와 프리셋.
 * 보관한 폴더 안에 든 것(하위 폴더, 프리셋)은 그 폴더 줄에 묶여 따로 줄이 되지 않는다.
 */
export function archiveEntries<T extends PresetLike>(
  folders: ListFolder[],
  presets: T[],
  archive: SceneArchive
): ArchiveEntry<T>[] {
  const byId = new Map(folders.map((f) => [f.id, f]))
  const own = new Set(archive.folders)
  const hiddenFolders = archivedFolderIds(folders, archive)
  const entries: ArchiveEntry<T>[] = []
  for (const f of folders) {
    if (!own.has(f.id)) continue
    // 상위 폴더도 보관돼 있으면 상위 줄에 묶인다
    if (f.parentId != null && own.has(f.parentId) && byId.has(f.parentId)) continue
    const family = new Set([f.id, ...folders.filter((k) => k.parentId === f.id).map((k) => k.id)])
    entries.push({
      kind: 'folder',
      id: f.id,
      presets: presets.filter((p) => p.folderId != null && family.has(p.folderId))
    })
  }
  const ownPresets = new Set(archive.presets)
  for (const p of presets) {
    if (!ownPresets.has(p.id)) continue
    if (p.folderId != null && hiddenFolders.has(p.folderId)) continue
    entries.push({ kind: 'preset', id: p.id, presets: [p] })
  }
  return entries
}
