import { describe, expect, it } from 'vitest'
import type { ListFolder } from '../src/shared/types'
import {
  archiveEntries,
  archivedFolderIds,
  parseSceneArchive,
  pruneSceneArchive,
  serializeSceneArchive,
  splitSceneArchive,
  withArchived
} from '../src/shared/scene-archive'

const f = (id: number, name: string, parentId: number | null = null): ListFolder => ({
  id,
  name,
  collapsed: false,
  color: null,
  parentId
})
// 작품 1(하위 a·b), 작품 2(하위 c), 폴더 밖 프리셋
const folders = [f(1, '작품 1'), f(2, 'a', 1), f(3, 'b', 1), f(5, '작품 2'), f(6, 'c', 5)]
const presets = [
  { id: 10, folderId: 2 },
  { id: 11, folderId: 3 },
  { id: 12, folderId: 1 },
  { id: 13, folderId: null },
  { id: 14, folderId: 6 },
  { id: 15, folderId: null }
]

describe('scene archive', () => {
  it('reads a broken or missing setting as an empty archive', () => {
    expect(parseSceneArchive(null)).toEqual({ folders: [], presets: [] })
    expect(parseSceneArchive('{oops')).toEqual({ folders: [], presets: [] })
    expect(parseSceneArchive('{"folders":[1,1,"x",-2,3.5],"presets":null}')).toEqual({
      folders: [1],
      presets: []
    })
    const saved = serializeSceneArchive({ folders: [5, 1], presets: [13] })
    expect(parseSceneArchive(saved)).toEqual({ folders: [5, 1], presets: [13] })
  })

  it('hides an archived folder together with its subfolders and presets', () => {
    const archive = { folders: [1], presets: [] }
    expect([...archivedFolderIds(folders, archive)]).toEqual([1, 2, 3])
    const split = splitSceneArchive(folders, presets, archive)
    expect(split.folders.map((x) => x.id)).toEqual([5, 6])
    expect(split.presets.map((p) => p.id)).toEqual([13, 14, 15])
    expect(split.archivedFolders.map((x) => x.id)).toEqual([1, 2, 3])
    expect(split.archivedPresets.map((p) => p.id)).toEqual([10, 11, 12])
  })

  it('archives a single subfolder or a single preset without touching the rest', () => {
    const split = splitSceneArchive(folders, presets, { folders: [6], presets: [13] })
    expect(split.folders.map((x) => x.id)).toEqual([1, 2, 3, 5])
    expect(split.presets.map((p) => p.id)).toEqual([10, 11, 12, 15])
    expect(split.archivedPresets.map((p) => p.id)).toEqual([13, 14])
  })

  it('keeps everything visible with an empty archive', () => {
    const split = splitSceneArchive(folders, presets, { folders: [], presets: [] })
    expect(split.folders).toHaveLength(5)
    expect(split.presets).toHaveLength(6)
    expect(split.archivedPresets).toEqual([])
  })

  it('adds and removes without changing the original', () => {
    const base = { folders: [1], presets: [13] }
    expect(withArchived(base, 'folder', 5, true)).toEqual({ folders: [1, 5], presets: [13] })
    expect(withArchived(base, 'folder', 1, true)).toEqual({ folders: [1], presets: [13] })
    expect(withArchived(base, 'preset', 13, false)).toEqual({ folders: [1], presets: [] })
    expect(withArchived(base, 'preset', 99, false)).toEqual(base)
    expect(base).toEqual({ folders: [1], presets: [13] })
  })

  it('drops ids of deleted folders and presets', () => {
    expect(pruneSceneArchive({ folders: [1, 9], presets: [13, 77] }, [1, 2], [13])).toEqual({
      folders: [1],
      presets: [13]
    })
  })

  it('lists one row per archived folder and per separately archived preset', () => {
    // 작품 1 폴더째 + 그 안의 프리셋 10도 따로 보관돼 있음 + 하위 폴더 c + 폴더 밖 13
    const archive = { folders: [1, 2, 6], presets: [10, 13] }
    const hidden = splitSceneArchive(folders, presets, archive).archivedPresets
    const rows = archiveEntries(folders, hidden, archive)
    expect(rows.map((r) => `${r.kind}:${r.id}`)).toEqual(['folder:1', 'folder:6', 'preset:13'])
    // 폴더 줄은 하위 폴더의 프리셋까지 센다
    expect(rows[0].presets.map((p) => p.id)).toEqual([10, 11, 12])
    expect(rows[1].presets.map((p) => p.id)).toEqual([14])
    // 폴더를 꺼낸 뒤에도 따로 보관한 프리셋과 하위 폴더는 보관함에 남아 제 줄로 보인다
    const after = withArchived(archive, 'folder', 1, false)
    const rest = splitSceneArchive(folders, presets, after)
    expect(rest.presets.map((p) => p.id)).toEqual([11, 12, 15])
    expect(
      archiveEntries(folders, rest.archivedPresets, after).map((r) => `${r.kind}:${r.id}`)
    ).toEqual(['folder:2', 'folder:6', 'preset:13'])
  })
})
