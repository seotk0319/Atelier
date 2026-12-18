import { ChevronLeft, ChevronRight, Loader2, RotateCcw } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { colorMatch, type ColorMatchStats } from '@shared/color-match'
import { colorGrade, lumaP1 } from '@shared/color-grade'
import type { ColorGradeBatchResult, ColorGradeProgress, ColorGradeTarget } from '@shared/types'
import { cn } from '../lib/utils'
import { initialFilterValues, useColorGradeStore } from '../stores/color-grade-store'
import { useScenesStore } from '../stores/scenes-store'
import { toast } from '../stores/toast-store'
import { Button } from './ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from './ui/dialog'
import { Slider } from './ui/slider'

interface DecodedSource {
  filePath: string
  imageData: ImageData
  matchStats: ColorMatchStats | null
  hasOriginal: boolean
  p1: number
}

interface PreviewState {
  filePath: string
  decoded: DecodedSource | null
  error: string | null
}

function fileNameOf(filePath: string): string {
  const parts = filePath.split(/[\\/]/)
  return parts[parts.length - 1] || filePath
}

function filterLabel(grade: number, match: number): string {
  return (
    [match > 0 ? '맞추기 ' + match + '%' : '', grade > 0 ? '보정 ' + grade + '%' : '']
      .filter(Boolean)
      .join(' · ') || '원본'
  )
}

function formatBatchResult(result: ColorGradeBatchResult, revert: boolean): string {
  const skipped =
    result.skippedCensored + result.skippedNoOriginal + result.skippedBusy + result.skippedUnchanged
  const reasons: string[] = []
  if (result.skippedUnchanged > 0) reasons.push(`이미 같음 ${result.skippedUnchanged}`)
  if (result.skippedCensored > 0) reasons.push(`검열함 ${result.skippedCensored}`)
  if (result.skippedNoOriginal > 0) reasons.push(`원본 없음 ${result.skippedNoOriginal}`)
  if (result.skippedBusy > 0) reasons.push(`생성 중 ${result.skippedBusy}`)
  const skipPart =
    reasons.length > 0 ? `건너뜀 ${skipped}(${reasons.join(', ')})` : `건너뜀 ${skipped}`
  const verb = revert ? '해제' : '적용'
  const prefix = result.canceled ? '중단됨 · ' : ''
  return `${prefix}${verb} ${result.applied} · ${skipPart} · 실패 ${result.failed}`
}

function decodePngBase64(base64: string): Promise<ImageData> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => {
      const canvas = document.createElement('canvas')
      canvas.width = img.naturalWidth
      canvas.height = img.naturalHeight
      const ctx = canvas.getContext('2d')
      if (!ctx) {
        reject(new Error('미리보기 캔버스를 만들지 못했어요'))
        return
      }
      ctx.drawImage(img, 0, 0)
      resolve(ctx.getImageData(0, 0, canvas.width, canvas.height))
    }
    img.onerror = () => reject(new Error('미리보기 이미지를 읽지 못했어요'))
    img.src = `data:image/png;base64,${base64}`
  })
}

export function ColorGradeDialog(): React.JSX.Element | null {
  const mode = useColorGradeStore((s) => s.mode)
  const filePath = useColorGradeStore((s) => s.filePath)
  const sceneIds = useColorGradeStore((s) => s.sceneIds)
  const openSeq = useColorGradeStore((s) => s.openSeq)
  const close = useColorGradeStore((s) => s.close)

  if (!mode) return null
  return (
    <ColorGradeDialogBody
      key={openSeq}
      mode={mode}
      singlePath={filePath}
      sceneIds={sceneIds}
      close={close}
    />
  )
}

function ColorGradeDialogBody({
  mode,
  singlePath,
  sceneIds,
  close
}: {
  mode: 'single' | 'bulk'
  singlePath: string | null
  sceneIds: number[]
  close: () => void
}): React.JSX.Element {
  const [loadingList, setLoadingList] = useState(true)
  const [allTargets, setAllTargets] = useState<ColorGradeTarget[]>([])
  const [favTargets, setFavTargets] = useState<ColorGradeTarget[]>([])
  const [busySceneIds, setBusySceneIds] = useState<number[]>([])
  const [scope, setScope] = useState<'favorites' | 'all'>('favorites')
  const [index, setIndex] = useState(0)
  const entry = useColorGradeStore((s) => s.entry)
  const [gradeInput, setPercent] = useState(40)
  const [matchInput, setMatchPercent] = useState(0)
  const editGrade = mode === 'single' || entry === 'grade'
  const editMatch = mode === 'single' || entry === 'match'
  const restore = gradeInput === 0 && matchInput === 0
  const [viewMode, setViewMode] = useState<'pair' | 'one'>('pair')
  const [holdingPath, setHoldingPath] = useState<string | null>(null)
  const [previewState, setPreviewState] = useState<PreviewState | null>(null)

  const [running, setRunning] = useState(false)
  const [progress, setProgress] = useState<ColorGradeProgress | null>(null)
  const jobIdRef = useRef<string | null>(null)

  const canvasARef = useRef<HTMLCanvasElement>(null)
  const canvasBRef = useRef<HTMLCanvasElement>(null)

  const targets = useMemo(
    () => (mode === 'bulk' ? (scope === 'favorites' ? favTargets : allTargets) : allTargets),
    [mode, scope, favTargets, allTargets]
  )
  const safeIndex = targets.length > 0 ? Math.min(index, targets.length - 1) : 0
  const active = targets[safeIndex] ?? null
  const activePath = active?.filePath ?? null

  // 미리보기에는 선택된 그림의 다른 필터를 반영하고, 저장할 때는 DB에서 다시 읽는다.
  const percent = editGrade ? gradeInput : (active?.gradePercent ?? 0)
  const matchPercent = editMatch ? matchInput : (active?.matchPercent ?? 0)
  const needMatchStats = entry === 'match' || matchPercent > 0 || (active?.matchPercent ?? 0) > 0
  const previewOriginal = percent === 0 && matchPercent === 0
  const holdingOriginal = activePath != null && holdingPath === activePath
  const isCurrentPreview = activePath != null && previewState?.filePath === activePath
  const previewLoading = activePath != null && !isCurrentPreview
  const decoded = isCurrentPreview ? previewState.decoded : null
  const previewError = isCurrentPreview ? previewState.error : null

  const revertibleTargets = useMemo(
    () =>
      targets.filter(
        (t) =>
          t.hasOriginal &&
          !t.censored &&
          ((editGrade && (t.gradePercent ?? 0) > 0) || (editMatch && (t.matchPercent ?? 0) > 0))
      ),
    [targets, editGrade, editMatch]
  )

  // 창이 열릴 때 대상 목록과 기본 세기 불러오기
  useEffect(() => {
    let alive = true
    void (async () => {
      const [setting, matchSetting] = await Promise.all([
        window.nais.invoke('settings:get', { key: 'color_grade_percent' }),
        window.nais.invoke('settings:get', { key: 'color_match_percent' })
      ])
      if (!alive) return
      function initSliders(stored: ColorGradeTarget | null): void {
        const values = initialFilterValues(entry, stored, setting.value, matchSetting.value)
        setPercent(values.gradePercent)
        setMatchPercent(values.matchPercent)
      }

      if (mode === 'single' && singlePath) {
        const info = await window.nais.invoke('colorGrade:info', { filePath: singlePath })
        if (!alive) return
        if ('error' in info) {
          toast(info.error, 'error')
          close()
          return
        }
        const target: ColorGradeTarget = {
          id: info.id,
          filePath: info.filePath,
          sceneId: info.sceneId,
          favorite: false,
          gradePercent: info.gradePercent,
          matchPercent: info.matchPercent,
          hasOriginal: info.hasOriginal,
          censored: info.censored
        }
        initSliders(target)
        setAllTargets([target])
        setFavTargets([])
        setLoadingList(false)
      } else if (mode === 'bulk') {
        const collected = await window.nais.invoke('colorGrade:collectScenes', { sceneIds })
        if (!alive) return
        setAllTargets(collected.all)
        setFavTargets(collected.favorites)
        setBusySceneIds(collected.busySceneIds)
        setScope(collected.favorites.length > 0 ? 'favorites' : 'all')
        initSliders(null)
        setLoadingList(false)
      }
    })()

    return () => {
      alive = false
    }
  }, [mode, singlePath, sceneIds, close, entry])

  // 현재 대상의 원본 축소 PNG 읽기 및 lumaP1 캐시
  useEffect(() => {
    if (!activePath) return
    let alive = true
    void window.nais
      .invoke('colorGrade:previewSource', { filePath: activePath, maxSide: 960, needMatchStats })
      .then(async (res) => {
        if (!alive) return
        if ('error' in res) {
          setPreviewState({ filePath: activePath, decoded: null, error: res.error })
          return
        }
        const imageData = await decodePngBase64(res.base64)
        if (!alive) return
        const p1 = lumaP1(imageData.data, 4)
        setPreviewState({
          filePath: activePath,
          decoded: {
            filePath: activePath,
            imageData,
            p1,
            matchStats: res.matchStats,
            hasOriginal: res.hasOriginal
          },
          error: null
        })
      })
      .catch((err) => {
        if (!alive) return
        setPreviewState({
          filePath: activePath,
          decoded: null,
          error: err instanceof Error ? err.message : '미리보기 실패'
        })
      })

    return () => {
      alive = false
    }
  }, [activePath, needMatchStats])

  // 캔버스 그리기 (원본 + 보정본)
  useEffect(() => {
    if (!decoded) return
    const { imageData, p1 } = decoded
    const w = imageData.width
    const h = imageData.height

    const ca = canvasARef.current
    if (ca && viewMode === 'pair') {
      if (ca.width !== w || ca.height !== h) {
        ca.width = w
        ca.height = h
      }
      ca.getContext('2d')?.putImageData(imageData, 0, 0)
    }

    const cb = canvasBRef.current
    if (cb) {
      if (cb.width !== w || cb.height !== h) {
        cb.width = w
        cb.height = h
      }
      const ctx = cb.getContext('2d')
      if (ctx) {
        if (!decoded.hasOriginal || holdingOriginal || previewOriginal) {
          ctx.putImageData(imageData, 0, 0)
        } else {
          const matched =
            matchPercent > 0
              ? colorMatch(imageData.data, 4, matchPercent, decoded.matchStats)
              : imageData.data
          // 맞추기 뒤에는 검정점도 바뀐 화소에서 다시 구한다.
          const out =
            percent > 0
              ? colorGrade(matched, 4, percent, matchPercent > 0 ? undefined : p1)
              : matched
          const clamped = new Uint8ClampedArray(out.length)
          clamped.set(out)
          ctx.putImageData(new ImageData(clamped, w, h), 0, 0)
        }
      }
    }
  }, [decoded, percent, matchPercent, previewOriginal, viewMode, holdingOriginal])

  // 누르는 동안 원본 해제 가드
  useEffect(() => {
    if (!holdingPath) return
    const release = (): void => setHoldingPath(null)
    window.addEventListener('pointerup', release)
    window.addEventListener('blur', release)
    return () => {
      window.removeEventListener('pointerup', release)
      window.removeEventListener('blur', release)
    }
  }, [holdingPath])

  // 진행 이벤트 구독
  useEffect(() => {
    return window.nais.on('colorGrade:progress', (p) => {
      if (p.jobId === jobIdRef.current) setProgress(p)
    })
  }, [])

  async function runApply(
    applyPercent: number,
    applyMatch: number,
    list: ColorGradeTarget[]
  ): Promise<void> {
    if (running || list.length === 0) return
    const jobId = `cg-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
    jobIdRef.current = jobId
    setRunning(true)
    setProgress({
      jobId,
      done: 0,
      total: list.length,
      applied: 0,
      skippedCensored: 0,
      skippedNoOriginal: 0,
      skippedBusy: 0,
      skippedUnchanged: 0,
      failed: 0
    })

    try {
      const result = await window.nais.invoke('colorGrade:apply', {
        filePaths: list.map((t) => t.filePath),
        gradePercent: editGrade ? applyPercent : undefined,
        matchPercent: editMatch ? applyMatch : undefined,
        jobId
      })

      const scenesStore = useScenesStore.getState()
      void scenesStore.load()
      if (scenesStore.selectedId != null) {
        void scenesStore.loadImages(scenesStore.selectedId, true)
      }

      const isRevert = applyPercent === 0 && applyMatch === 0
      const appliedLabel = filterLabel(applyPercent, applyMatch)
      if (mode === 'single') {
        if (result.applied > 0) {
          toast(isRevert ? '원본으로 되돌렸어요' : `${appliedLabel} 적용했어요`, 'success')
        } else if (result.skippedCensored > 0) {
          toast('검열된 그림은 색감 보정을 바꿀 수 없어요', 'info')
        } else if (result.skippedNoOriginal > 0) {
          toast('원본이 없는 그림은 보정하거나 되돌릴 수 없어요', 'info')
        } else if (result.skippedBusy > 0) {
          toast('생성 중인 씬의 그림은 건드리지 않아요', 'info')
        } else if (result.skippedUnchanged > 0) {
          toast(`이미 ${appliedLabel}예요`, 'info')
        } else if (result.failed > 0) {
          toast('색감 보정에 실패했어요', 'error')
        }
      } else {
        toast(
          formatBatchResult(result, isRevert),
          result.failed > 0 ? 'error' : result.applied > 0 ? 'success' : 'info'
        )
      }
      close()
    } catch (err) {
      toast(err instanceof Error ? err.message : '색감 보정에 실패했어요', 'error')
    } finally {
      jobIdRef.current = null
      setRunning(false)
      setProgress(null)
    }
  }

  function handleCancelJob(): void {
    const id = jobIdRef.current
    if (id) void window.nais.invoke('colorGrade:cancel', { jobId: id })
  }

  const singleBlocked =
    mode === 'single' &&
    active != null &&
    (active.censored || !active.hasOriginal || (restore && active.gradePercent == null))
  const bulkBlocked =
    mode === 'bulk' && (targets.length === 0 || (restore && revertibleTargets.length === 0))

  const showRevertButton =
    mode === 'single'
      ? active != null && active.gradePercent != null && active.hasOriginal && !active.censored
      : revertibleTargets.length > 0

  const applyLabel =
    mode === 'single'
      ? restore
        ? '원본으로 되돌리기'
        : '적용'
      : restore
        ? `${revertibleTargets.length}장 해제`
        : `${targets.length}장에 적용`

  const captionB =
    decoded && !decoded.hasOriginal
      ? '현재'
      : holdingOriginal || previewOriginal
        ? '원본'
        : filterLabel(percent, matchPercent)

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !running) close()
      }}
    >
      <DialogContent
        className="flex max-h-[90vh] max-w-[960px] flex-col p-0"
        onPointerDownOutside={(e) => {
          if (running) e.preventDefault()
        }}
        onEscapeKeyDown={(e) => {
          if (running) e.preventDefault()
        }}
      >
        {/* 헤더 */}
        <div className="flex items-center gap-2 border-b border-line px-4 py-3 pr-12">
          <DialogTitle>{entry === 'match' ? '색감 맞추기' : '색감 보정'}</DialogTitle>
          <DialogDescription className="truncate">
            {mode === 'bulk'
              ? `씬 ${sceneIds.length}개${busySceneIds.length > 0 ? ` · 생성 중 ${busySceneIds.length}개 제외` : ''}`
              : active
                ? fileNameOf(active.filePath)
                : ''}
          </DialogDescription>
        </div>

        {/* 일괄 대상 선택 */}
        {mode === 'bulk' && (
          <div className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-2.5">
            <span className="w-11 shrink-0 text-[13px] font-semibold text-ink">대상</span>
            <div className="inline-grid grid-flow-col rounded-md bg-surface-2 p-0.5">
              <button
                type="button"
                disabled={running}
                onClick={() => {
                  setScope('favorites')
                  setIndex(0)
                }}
                className={cn(
                  'h-7 rounded px-3 text-[12px] font-semibold transition-colors',
                  scope === 'favorites'
                    ? 'bg-surface text-ink shadow-xs ring-1 ring-line'
                    : 'text-muted hover:text-ink'
                )}
              >
                선별한 그림만 · {favTargets.length}장
              </button>
              <button
                type="button"
                disabled={running}
                onClick={() => {
                  setScope('all')
                  setIndex(0)
                }}
                className={cn(
                  'h-7 rounded px-3 text-[12px] font-semibold transition-colors',
                  scope === 'all'
                    ? 'bg-surface text-ink shadow-xs ring-1 ring-line'
                    : 'text-muted hover:text-ink'
                )}
              >
                모든 그림 · {allTargets.length}장
              </button>
            </div>
          </div>
        )}

        {/* 세기 슬라이더 */}
        <div className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-2.5">
          {[
            { active: editMatch, label: '색감 맞추기', value: matchPercent, set: setMatchPercent },
            { active: editGrade, label: '색감 보정', value: percent, set: setPercent }
          ]
            .filter((item) => item.active)
            .map(({ label, value, set }) => (
              <div key={label} className="flex items-center gap-2">
                <span className="shrink-0 text-[13px] font-semibold text-ink">{label}</span>
                <Slider
                  aria-label={label}
                  min={0}
                  max={100}
                  step={10}
                  value={[value]}
                  disabled={running}
                  onValueChange={([v]) => set(v)}
                  className="w-40"
                />
                <span className="w-11 text-right text-[15px] font-bold tabular-nums text-ink">
                  {value}%
                </span>
              </div>
            ))}
          {mode === 'bulk' && (
            <span className="text-[12px] text-muted">
              {entry === 'grade' ? '색감 맞추기' : '색감 보정'} · 그림별 기존 세기 유지
            </span>
          )}
          {active?.gradePercent != null && (
            <span className="inline-flex h-5 items-center rounded bg-accent-soft px-1.5 text-[11px] font-semibold tabular-nums text-accent">
              현재 {filterLabel(active.gradePercent, active.matchPercent ?? 0)}
            </span>
          )}
          {active?.censored && (
            <span className="inline-flex h-5 items-center rounded bg-bad-soft px-1.5 text-[11px] font-semibold text-bad">
              검열됨 · 건너뜀
            </span>
          )}
          {active && !active.hasOriginal && (
            <span className="inline-flex h-5 items-center rounded bg-surface-2 px-1.5 text-[11px] font-semibold text-muted">
              원본 없음 · 건너뜀
            </span>
          )}
        </div>

        {/* 미리보기 */}
        <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto px-4 py-3">
          {loadingList ? (
            <div className="flex h-72 items-center justify-center gap-2 text-[13px] text-faint">
              <Loader2 size={18} className="animate-spin" />
              불러오는 중…
            </div>
          ) : targets.length === 0 ? (
            <div className="flex h-64 items-center justify-center rounded-lg bg-surface-2 text-[13px] text-faint">
              {mode === 'bulk' && scope === 'favorites' && allTargets.length > 0
                ? '선별한 그림이 없어요. 「모든 그림」을 골라 보세요.'
                : '대상 그림이 없어요.'}
            </div>
          ) : (
            <>
              <div
                className={cn('grid gap-2', viewMode === 'pair' ? 'grid-cols-2' : 'grid-cols-1')}
              >
                {viewMode === 'pair' && (
                  <div className="relative flex max-h-[52vh] min-h-56 items-center justify-center overflow-hidden rounded-lg bg-image">
                    <canvas ref={canvasARef} className="max-h-[52vh] max-w-full object-contain" />
                    <span className="pointer-events-none absolute left-2 top-2 rounded-md bg-surface/95 px-2 py-0.5 text-[12px] font-semibold text-ink shadow-xs">
                      원본
                    </span>
                  </div>
                )}
                <div className="relative flex max-h-[52vh] min-h-56 items-center justify-center overflow-hidden rounded-lg bg-image">
                  <canvas ref={canvasBRef} className="max-h-[52vh] max-w-full object-contain" />
                  <span className="pointer-events-none absolute left-2 top-2 rounded-md bg-surface/95 px-2 py-0.5 text-[12px] font-semibold text-ink shadow-xs">
                    {captionB}
                  </span>
                  {previewLoading && (
                    <div className="absolute inset-0 flex items-center justify-center bg-black/25 text-white">
                      <Loader2 size={22} className="animate-spin" />
                    </div>
                  )}
                  {previewError && !previewLoading && (
                    <div className="absolute inset-0 flex items-center justify-center bg-surface-2/90 p-4 text-[12px] text-danger">
                      {previewError}
                    </div>
                  )}
                </div>
              </div>

              {/* 미리보기 조작 줄 */}
              <div className="flex flex-wrap items-center gap-2 text-[12px] text-faint">
                <div className="inline-grid grid-flow-col rounded-md bg-surface-2 p-0.5">
                  <button
                    type="button"
                    onClick={() => setViewMode('pair')}
                    className={cn(
                      'h-6 rounded px-2.5 text-[12px] font-semibold transition-colors',
                      viewMode === 'pair'
                        ? 'bg-surface text-ink shadow-xs ring-1 ring-line'
                        : 'text-muted hover:text-ink'
                    )}
                  >
                    나란히
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewMode('one')}
                    className={cn(
                      'h-6 rounded px-2.5 text-[12px] font-semibold transition-colors',
                      viewMode === 'one'
                        ? 'bg-surface text-ink shadow-xs ring-1 ring-line'
                        : 'text-muted hover:text-ink'
                    )}
                  >
                    크게
                  </button>
                </div>

                {viewMode === 'one' && activePath && (
                  <Button
                    type="button"
                    size="sm"
                    variant="default"
                    className="h-7 select-none text-[12px]"
                    onPointerDown={() => setHoldingPath(activePath)}
                    onPointerUp={() => setHoldingPath(null)}
                    onPointerLeave={() => setHoldingPath(null)}
                    onPointerCancel={() => setHoldingPath(null)}
                  >
                    누르는 동안 원본
                  </Button>
                )}

                <span className="flex-1" />

                {targets.length > 1 && (
                  <div className="flex items-center gap-1">
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      className="size-7"
                      disabled={safeIndex <= 0}
                      onClick={() => setIndex((i) => Math.max(0, i - 1))}
                      aria-label="이전 그림"
                    >
                      <ChevronLeft size={15} />
                    </Button>
                    <span className="min-w-14 text-center font-mono text-[12px] tabular-nums text-muted">
                      {safeIndex + 1} / {targets.length}
                    </span>
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      className="size-7"
                      disabled={safeIndex >= targets.length - 1}
                      onClick={() => setIndex((i) => Math.min(targets.length - 1, i + 1))}
                      aria-label="다음 그림"
                    >
                      <ChevronRight size={15} />
                    </Button>
                  </div>
                )}
              </div>
            </>
          )}

          {/* 진행 막대 */}
          {running && progress && (
            <div className="flex items-center gap-3 rounded-lg border border-line bg-surface-2 px-3 py-2 text-[12px]">
              <Loader2 size={14} className="shrink-0 animate-spin text-accent" />
              <div className="min-w-0 flex-1">
                <div className="mb-1 flex items-center justify-between text-ink">
                  <span>처리 중</span>
                  <span className="font-mono tabular-nums text-muted">
                    {progress.done} / {progress.total}
                  </span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-3">
                  <div
                    className="h-full bg-accent-fill transition-all"
                    style={{
                      width: `${progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : 0}%`
                    }}
                  />
                </div>
              </div>
            </div>
          )}
        </div>

        {/* 하단 단추 */}
        <div className="flex items-center gap-2 border-t border-line px-4 py-3">
          {showRevertButton ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={running}
              className="gap-1.5 text-muted hover:text-ink"
              onClick={() =>
                void runApply(0, 0, mode === 'single' && active ? [active] : revertibleTargets)
              }
            >
              <RotateCcw size={13} />{' '}
              {mode === 'single'
                ? '원본으로 되돌리기'
                : entry === 'grade'
                  ? '색감 보정 해제'
                  : '색감 맞추기 해제'}
            </Button>
          ) : (
            <span className="text-[12px] text-faint">
              {mode === 'single' && active && !active.hasOriginal
                ? '보정된 그림에서 나와 원본이 없어요'
                : mode === 'single' && active?.censored
                  ? '검열된 그림은 바꿀 수 없어요'
                  : '원본은 _색감원본에 보관돼요'}
            </span>
          )}
          <span className="flex-1" />
          {running ? (
            <Button type="button" size="sm" variant="danger" onClick={handleCancelJob}>
              중단
            </Button>
          ) : (
            <Button type="button" size="sm" variant="ghost" onClick={close}>
              취소
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            variant="accent"
            disabled={running || loadingList || singleBlocked || bulkBlocked}
            onClick={() =>
              void runApply(
                gradeInput,
                matchInput,
                restore && mode === 'bulk' ? revertibleTargets : targets
              )
            }
          >
            {applyLabel}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
