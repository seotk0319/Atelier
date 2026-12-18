import { beforeEach, describe, expect, it, vi } from 'vitest'

const store = new Map<string, string>()
const folders = [{ id: 10, name: 'A', parentId: null }]
const presets = [
  { id: 1, name: 'p1', folderId: 10 },
  { id: 2, name: 'p2', folderId: null },
  { id: 3, name: 'p3', folderId: null }
]

vi.mock('../src/main/db/settings', () => ({
  getSetting: (key: string) => store.get(key) ?? null,
  setSetting: (key: string, value: string) => void store.set(key, value)
}))
vi.mock('../src/main/scenes/repo', () => ({
  listPresetFolders: () => folders,
  listPresets: () => presets
}))

const { archiveScenePresets, archivedPresetIds, visiblePresetCount } =
  await import('../src/main/scenes/archive')

describe('archiveScenePresets', () => {
  beforeEach(() => store.clear())

  it('여러 프리셋을 한 번에 보관한다', () => {
    expect(archiveScenePresets([1, 2, 2])).toEqual({ ok: true, message: '', count: 2 })
    expect(archivedPresetIds().sort()).toEqual([1, 2])
    expect(visiblePresetCount()).toBe(1)
  })

  it('목록이 비게 되면 아무것도 바꾸지 않는다', () => {
    const r = archiveScenePresets([1, 2, 3])
    expect(r.ok).toBe(false)
    expect(archivedPresetIds()).toEqual([])
  })

  it('없는 번호가 섞이면 아무것도 바꾸지 않는다', () => {
    expect(archiveScenePresets([1, 99]).ok).toBe(false)
    expect(archivedPresetIds()).toEqual([])
  })

  it('빈 선택은 받지 않는다', () => {
    expect(archiveScenePresets([]).ok).toBe(false)
  })
})
