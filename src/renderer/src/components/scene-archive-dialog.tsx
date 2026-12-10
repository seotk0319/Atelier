import { ArchiveRestore, ChevronDown, ChevronRight, Folder, Search } from 'lucide-react'
import { useMemo, useState } from 'react'
import type { ListFolder, ScenePreset } from '@shared/types'
import { archiveEntries, type ArchiveEntry } from '@shared/scene-archive'
import { folderPath } from '../lib/preset-tree'
import { useScenesStore } from '../stores/scenes-store'
import { toast } from '../stores/toast-store'
import { Button } from './ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from './ui/dialog'

/**
 * 보관함: 보관한 폴더·프리셋 목록. 「꺼내기」를 누르면 프리셋 고르기 목록으로 돌아온다.
 * 보관은 목록에서만 숨기는 것이라 씬·그림·기록은 그대로 있다.
 */
export function SceneArchiveDialog({ onClose }: { onClose: () => void }): React.JSX.Element {
  const presetFolders = useScenesStore((s) => s.presetFolders)
  const archivedFolders = useScenesStore((s) => s.archivedFolders)
  const archivedPresets = useScenesStore((s) => s.archivedPresets)
  const sceneArchive = useScenesStore((s) => s.sceneArchive)
  const [query, setQuery] = useState('')
  const [expanded, setExpanded] = useState<number[]>([])
  const [busy, setBusy] = useState(false)

  // 이름(상위 › 하위)은 목록에 남아 있는 상위 폴더까지 찾아야 한다
  const allFolders = useMemo(
    () => [...presetFolders, ...archivedFolders],
    [presetFolders, archivedFolders]
  )
  const entries = useMemo(
    () => archiveEntries(allFolders, archivedPresets, sceneArchive),
    [allFolders, archivedPresets, sceneArchive]
  )
  const nameOf = (e: ArchiveEntry<ScenePreset>): string =>
    e.kind === 'folder' ? folderPath(allFolders, e.id) : (e.presets[0]?.name ?? '')

  const q = query.trim().toLowerCase()
  const shown = q
    ? entries.filter(
        (e) =>
          nameOf(e).toLowerCase().includes(q) ||
          e.presets.some((p) => p.name.toLowerCase().includes(q))
      )
    : entries

  const restore = async (e: ArchiveEntry<ScenePreset>): Promise<void> => {
    if (busy) return
    setBusy(true)
    const name = nameOf(e)
    const ok = await useScenesStore.getState().setArchived(e.kind, e.id, false)
    setBusy(false)
    if (ok) toast('「' + name + '」 목록으로 꺼냈어요', 'success')
  }
  const toggle = (id: number): void =>
    setExpanded(expanded.includes(id) ? expanded.filter((x) => x !== id) : [...expanded, id])

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg p-4">
        <DialogTitle className="mb-0.5">보관함</DialogTitle>
        <DialogDescription className="mb-3">
          보관한 폴더와 프리셋이에요. 씬과 그림은 그대로 있고, 꺼내면 목록에 다시 보여요.
        </DialogDescription>
        {entries.length > 0 && (
          <div className="relative mb-2">
            <Search
              size={13}
              className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-faint"
            />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="보관한 폴더·프리셋 이름으로 찾기"
              className="h-8 w-full rounded-md bg-surface-2 pl-8 pr-2.5 text-[13px] text-ink outline-none placeholder:text-faint focus:ring-2 focus:ring-accent/30"
            />
          </div>
        )}
        <div className="no-scrollbar max-h-[min(60vh,480px)] overflow-y-auto">
          {entries.length === 0 ? (
            <p className="px-3 py-10 text-center text-[13px] text-faint">
              보관한 것이 없어요. 프리셋 목록에서 폴더나 프리셋의 「보관」을 누르면 여기로 와요.
            </p>
          ) : shown.length === 0 ? (
            <p className="px-3 py-8 text-center text-[12px] text-faint">결과 없음</p>
          ) : (
            shown.map((e) =>
              e.kind === 'folder' ? (
                <FolderEntry
                  key={'f-' + e.id}
                  name={nameOf(e)}
                  presets={e.presets}
                  folders={allFolders}
                  folderId={e.id}
                  open={expanded.includes(e.id)}
                  busy={busy}
                  onToggle={() => toggle(e.id)}
                  onRestore={() => void restore(e)}
                />
              ) : (
                <div
                  key={'p-' + e.id}
                  className="flex items-center gap-2 rounded-md px-2 py-1.5 hover:bg-surface-2"
                >
                  <span className="min-w-0 flex-1 truncate text-[13px] text-ink">{nameOf(e)}</span>
                  {e.presets[0]?.folderId != null && (
                    <span className="max-w-[40%] shrink-0 truncate text-[11px] text-faint">
                      {folderPath(allFolders, e.presets[0].folderId)}
                    </span>
                  )}
                  <RestoreButton busy={busy} onClick={() => void restore(e)} />
                </div>
              )
            )
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}

function RestoreButton({
  busy,
  onClick
}: {
  busy: boolean
  onClick: () => void
}): React.JSX.Element {
  return (
    <Button size="sm" className="shrink-0" disabled={busy} onClick={onClick}>
      <ArchiveRestore size={13} /> 꺼내기
    </Button>
  )
}

function FolderEntry({
  name,
  presets,
  folders,
  folderId,
  open,
  busy,
  onToggle,
  onRestore
}: {
  name: string
  presets: ScenePreset[]
  folders: ListFolder[]
  folderId: number
  open: boolean
  busy: boolean
  onToggle: () => void
  onRestore: () => void
}): React.JSX.Element {
  return (
    <div>
      <div className="flex items-center gap-2 rounded-md px-2 py-1.5 hover:bg-surface-2">
        <button
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-[13px] font-semibold text-ink outline-none"
          onClick={onToggle}
          title={open ? '접기' : '안의 프리셋 보기'}
        >
          {open ? (
            <ChevronDown size={14} className="shrink-0 text-faint" />
          ) : (
            <ChevronRight size={14} className="shrink-0 text-faint" />
          )}
          <Folder size={13} className="shrink-0 text-muted" />
          <span className="min-w-0 truncate">{name}</span>
          <span className="shrink-0 text-[11px] font-medium tabular-nums text-faint">
            프리셋 {presets.length}
          </span>
        </button>
        <RestoreButton busy={busy} onClick={onRestore} />
      </div>
      {open && (
        <div className="pb-1 pl-9 pr-2">
          {presets.length === 0 ? (
            <p className="py-1 text-[12px] text-faint">빈 폴더</p>
          ) : (
            presets.map((p) => {
              const sub = p.folderId != null && p.folderId !== folderId
              return (
                <div key={p.id} className="flex items-center gap-2 py-0.5 text-[12px] text-muted">
                  <span className="min-w-0 flex-1 truncate">{p.name}</span>
                  {sub && (
                    <span className="max-w-[40%] shrink-0 truncate text-[11px] text-faint">
                      {folders.find((f) => f.id === p.folderId)?.name}
                    </span>
                  )}
                </div>
              )
            })
          )}
        </div>
      )}
    </div>
  )
}
