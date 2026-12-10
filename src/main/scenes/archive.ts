import {
  SCENE_ARCHIVE_KEY,
  parseSceneArchive,
  pruneSceneArchive,
  serializeSceneArchive,
  splitSceneArchive,
  withArchived,
  type SceneArchive,
  type SceneArchiveKind
} from '../../shared/scene-archive'
import { getSetting, setSetting } from '../db/settings'
import { listPresetFolders, listPresets } from './repo'

/** 보관함 (설정 칸에 적힌 그대로) */
export function getSceneArchive(): SceneArchive {
  return parseSceneArchive(getSetting(SCENE_ARCHIVE_KEY))
}

/** 보관돼 목록에 안 보이는 프리셋 번호 (폴더째 보관한 것 포함) */
export function archivedPresetIds(): number[] {
  const archive = getSceneArchive()
  if (archive.folders.length === 0 && archive.presets.length === 0) return []
  return splitSceneArchive(listPresetFolders(), listPresets(), archive).archivedPresets.map(
    (p) => p.id
  )
}

/** 목록에 보이는 프리셋 수 */
export function visiblePresetCount(): number {
  return splitSceneArchive(listPresetFolders(), listPresets(), getSceneArchive()).presets.length
}

/**
 * 폴더·프리셋을 보관하거나 꺼낸다. 씬·그림·기록은 건드리지 않는다.
 * 목록에 프리셋이 하나도 안 남게 되는 보관은 받지 않는다.
 */
export function setSceneArchived(
  kind: SceneArchiveKind,
  id: number,
  archived: boolean
): { ok: boolean; message: string } {
  const folders = listPresetFolders()
  const presets = listPresets()
  const exists =
    kind === 'folder' ? folders.some((f) => f.id === id) : presets.some((p) => p.id === id)
  if (!exists)
    return {
      ok: false,
      message: kind === 'folder' ? '폴더를 찾지 못했어요.' : '프리셋을 찾지 못했어요.'
    }
  const next = pruneSceneArchive(
    withArchived(getSceneArchive(), kind, id, archived),
    folders.map((f) => f.id),
    presets.map((p) => p.id)
  )
  if (archived && splitSceneArchive(folders, presets, next).presets.length === 0)
    return { ok: false, message: '목록에 프리셋이 하나는 남아 있어야 해요.' }
  setSetting(SCENE_ARCHIVE_KEY, serializeSceneArchive(next))
  return { ok: true, message: '' }
}
