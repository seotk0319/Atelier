import { ColorLabel } from '../stores/color-grade-store'
import { History, Trash2 } from 'lucide-react'
import { useEffect } from 'react'
import { cn } from '../lib/utils'
import { KindBadge } from '../lib/kind-icon'
import { setImagePathDrag } from '../lib/image-drag'
import { useGenerationStore } from '../stores/generation-store'
import { useLayoutStore } from '../stores/layout-store'
import { askConfirm } from '../stores/dialog-store'
import { toast } from '../stores/toast-store'
import { useStorageSettingsStore } from '../stores/storage-settings-store'
import { ImageContextMenu } from './image-context-menu'

export function HistoryPanel(): React.JSX.Element {
  const history = useGenerationStore((s) => s.history)
  const historyTotal = useGenerationStore((s) => s.historyTotal)
  const viewingFilePath = useGenerationStore((s) => s.viewingFilePath)
  const view = useGenerationStore((s) => s.view)
  const refreshHistory = useGenerationStore((s) => s.refreshHistory)
  const setCenterMode = useLayoutStore((s) => s.setCenterMode)
  const historyDeleteFile = useStorageSettingsStore((s) => s.historyDeleteFile)
  const loadStorageSettings = useStorageSettingsStore((s) => s.load)

  useEffect(() => {
    void loadStorageSettings()
  }, [loadStorageSettings])

  const deleteOne = async (id: number, filePath: string): Promise<void> => {
    if (historyDeleteFile) {
      const ok = await askConfirm('파일까지 영구 삭제', {
        message: '히스토리 기록과 저장한 이미지 파일을 함께 삭제해요.',
        confirmLabel: '영구 삭제',
        danger: true
      })
      if (!ok) return
    }
    await window.nais.invoke('images:delete', { id, deleteFile: historyDeleteFile })
    if (viewingFilePath === filePath) view(null)
    void refreshHistory()
  }

  const clearAll = async (): Promise<void> => {
    const ok = await askConfirm('히스토리 전체 비우기', {
      message: historyDeleteFile
        ? `생성 기록 ${historyTotal.toLocaleString()}개와 저장한 이미지 파일을 모두 영구 삭제해요.`
        : `생성 기록 ${historyTotal.toLocaleString()}개를 비워요. 저장 폴더의 이미지 파일은 남겨요.`,
      confirmLabel: '전체 비우기',
      danger: true
    })
    if (!ok) return
    const { count } = await window.nais.invoke('images:clearAll', {
      deleteFiles: historyDeleteFile
    })
    view(null)
    void refreshHistory()
    toast(
      historyDeleteFile
        ? `기록과 파일 ${count.toLocaleString()}개 삭제`
        : `기록 ${count.toLocaleString()}개 비움 (파일은 보존)`,
      'success'
    )
  }

  return (
    <aside className="flex h-full w-[240px] flex-col bg-surface">
      <div className="flex h-14 shrink-0 items-center gap-2 px-4">
        <History size={15} className="text-muted" />
        <span className="text-[15px] font-bold">히스토리</span>
        <span className="text-[12px] tabular-nums text-faint">{historyTotal.toLocaleString()}</span>
        <span className="flex-1" />
        {historyTotal > 0 && (
          <button
            className="no-drag grid size-7 place-items-center rounded-lg text-faint transition-colors hover:bg-paper hover:text-danger"
            title="전체 비우기"
            onClick={() => void clearAll()}
          >
            <Trash2 size={14} />
          </button>
        )}
      </div>
      {/* 스크롤바 숨김(공간 0) → 좌우 대칭. 트랙패드/휠로 스크롤 */}
      <div className="no-scrollbar min-h-0 flex-1 overflow-y-auto px-3 pb-3">
        {history.length === 0 ? (
          <p className="mt-8 text-center text-[12px] text-faint">없음</p>
        ) : (
          <div className="grid grid-cols-2 gap-1.5">
            {history.map((item) => (
              <ImageContextMenu
                key={item.id}
                filePath={item.filePath}
                onDelete={() => void deleteOne(item.id, item.filePath)}
                deleteLabel={historyDeleteFile ? '파일까지 영구 삭제' : '기록에서 제거'}
              >
                <button
                  className={cn(
                    'group relative aspect-square overflow-hidden rounded-lg bg-paper transition-all',
                    viewingFilePath === item.filePath &&
                      'ring-2 ring-accent ring-offset-2 ring-offset-surface'
                  )}
                  title={`seed ${item.seed ?? '?'}`}
                  onClick={() => {
                    view(item.filePath)
                    setCenterMode('main') // 씬/디렉터 페이지에서도 클릭 시 메인으로 이동해 원본 표시
                  }}
                >
                  {item.thumbnail && (
                    <img
                      decoding="async"
                      src={`data:image/webp;base64,${item.thumbnail}`}
                      className="size-full object-cover"
                      // 프리뷰로 드래그해서 메타데이터 열기
                      draggable
                      onDragStart={(e) => {
                        setImagePathDrag(e, item.filePath)
                        e.dataTransfer.setData('nais/file-path', item.filePath)
                      }}
                      alt=""
                    />
                  )}
                  <KindBadge kind={item.kind} />
                  {item.gradePercent != null && (
                    <span className="pointer-events-none absolute bottom-1 right-1 inline-flex h-4 items-center rounded bg-surface/95 px-1 text-[10px] font-semibold tabular-nums text-accent ring-1 ring-line">
                      <ColorLabel image={item} />
                    </span>
                  )}
                  {/* 호버 삭제 — 저장 설정의 실제 삭제 정책을 그대로 표시 */}
                  <span
                    role="button"
                    className="absolute right-1 top-1 grid size-6 place-items-center rounded-full bg-black/45 text-white opacity-0 backdrop-blur transition hover:bg-danger group-hover:opacity-100"
                    title={historyDeleteFile ? '파일까지 영구 삭제' : '기록에서 제거'}
                    onClick={(e) => {
                      e.stopPropagation()
                      void deleteOne(item.id, item.filePath)
                    }}
                  >
                    <Trash2 size={12} />
                  </span>
                </button>
              </ImageContextMenu>
            ))}
          </div>
        )}
      </div>
    </aside>
  )
}
