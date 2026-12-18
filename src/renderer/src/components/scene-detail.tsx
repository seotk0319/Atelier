import { ColorLabel } from '../stores/color-grade-store'
import { ArrowLeft, Dices, Loader2, Lock, Minus, Play, Plus, Star, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { Scene } from '@shared/types'
import { normalizeSceneSeed } from '@shared/scene-seed'
import { removeComments } from '@shared/nai-presets'
import { imageUrl } from '../lib/constants'
import { ResolutionPicker } from './resolution-picker'
import { useGenerationStore } from '../stores/generation-store'
import { useScenesStore, appendPrompt, composeScenePrompt } from '../stores/scenes-store'
import { useCharactersStore } from '../stores/characters-store'
import { askConfirm } from '../stores/dialog-store'
import { toast } from '../stores/toast-store'
import { useLayoutStore } from '../stores/layout-store'
import { cn } from '../lib/utils'
import { setImagePathDrag } from '../lib/image-drag'
import { ImageContextMenu } from './image-context-menu'
import { ContextMenuItem } from './ui/context-menu'
import { Lightbox } from './lightbox'
import { PromptEditor } from './prompt-editor'
import { Button } from './ui/button'
import { EditableCount } from './ui/editable-count'
import { SceneBaseRefControl } from './base-ref-dialog'

export function SceneDetail({ scene }: { scene: Scene }): React.JSX.Element {
  const select = useScenesStore((s) => s.select)
  const update = useScenesStore((s) => s.update)
  const adjustReserve = useScenesStore((s) => s.adjustReserve)
  const images = useScenesStore((s) => s.images)
  const imagesTotal = useScenesStore((s) => s.imagesTotal)
  const imagesLoading = useScenesStore((s) => s.imagesLoading)
  const loadImages = useScenesStore((s) => s.loadImages)
  const toggleFavorite = useScenesStore((s) => s.toggleFavorite)
  const deleteImage = useScenesStore((s) => s.deleteImage)
  const generateOne = useScenesStore((s) => s.generateOne)
  const favoritesOnly = useScenesStore((s) => s.favoritesOnly)
  const setFavoritesOnly = useScenesStore((s) => s.setFavoritesOnly)
  const deleteNonFavorites = useScenesStore((s) => s.deleteNonFavorites)

  const source = useGenerationStore((s) => s.source)
  const basePrompt = useGenerationStore((s) => s.request.prompt)
  const basePromptParts = useGenerationStore((s) => s.request.promptParts)
  const splitEnabled = useGenerationStore((s) => s.promptSplitEnabled)
  const baseNegative = useGenerationStore((s) => s.request.negativePrompt)
  const model = useGenerationStore((s) => s.request.model)
  const charItems = useCharactersStore((s) => s.items)
  // 프레임이 있는지만 본다 — 프레임 자체는 StreamingFrame이 읽어서 스텝마다 이미지 격자 전체를
  // 다시 그리지 않는다
  const hasPreview = useGenerationStore((s) => s.previewPng != null)
  const imageRevisions = useGenerationStore((s) => s.imageRevisions)
  const generatingSceneId = useGenerationStore(
    (s) => s.queue?.items.find((i) => i.state === 'generating')?.request.sceneId ?? null
  )
  const streaming = generatingSceneId === scene.id
  const sentinelRef = useRef<HTMLDivElement>(null)
  const [cols, setCols] = useState(3)
  // 확대 보기는 파일로 기억한다 — 이 씬 생성이 끝나 앞에 새 그림이 붙으면 위치가 밀려 다른 그림이 보였다
  const [lightboxPath, setLightboxPath] = useState<string | null>(null)
  const lightboxIdx = lightboxPath ? images.findIndex((i) => i.filePath === lightboxPath) : -1

  // F1 튐 방지: 스트리밍 마지막 프레임을 붙들었다가 완성본이 로드되면 교체.
  // 스트리밍 시작 시점의 최상단 이미지 id를 기록 → 그와 다른 새 이미지가 로드되면 프레임 해제.
  const [holding, setHolding] = useState(false)
  const baselineTopId = useRef<number | null>(null)
  useEffect(() => {
    if (streaming) baselineTopId.current = images[0]?.id ?? null
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [streaming])
  useEffect(() => {
    if (streaming && hasPreview) setHolding(true)
  }, [streaming, hasPreview])
  // 안전장치: 씬이 바뀌면 프레임 리셋 / 스트리밍 끝난 뒤 새 이미지가 안 오면 6초 후 해제
  useEffect(() => setHolding(false), [scene.id])
  useEffect(() => {
    if (streaming || !holding) return
    const t = setTimeout(() => setHolding(false), 6000)
    return () => clearTimeout(t)
  }, [streaming, holding])
  // 스트리밍이 끝났는데 아직 새 이미지가 안 들어왔으면 프레임 유지, 들어와 로드되면 해제
  const newTop =
    !streaming && holding && images[0] && images[0].id !== baselineTopId.current ? images[0] : null
  const showTile = streaming || holding

  // 씬 에디터도 실제 생성 요청과 같은 고정 → 가변 → 씬 → 디테일 순서로 계산한다.
  const [sceneTokens, setSceneTokens] = useState<{ pos: number | null; neg: number | null }>({
    pos: null,
    neg: null
  })
  useEffect(() => {
    const enabled = charItems.filter((c) => c.enabled && c.prompt.trim())
    const posTexts = [
      composeScenePrompt(
        { prompt: basePrompt, promptParts: basePromptParts },
        splitEnabled,
        scene.prompt
      ).prompt,
      ...enabled.map((c) => removeComments(c.prompt))
    ].filter((t) => t.trim())
    const negText = appendPrompt(baseNegative, scene.negativePrompt)
    const negTexts = negText.trim() ? [negText] : []
    if (posTexts.length === 0 && negTexts.length === 0) {
      setSceneTokens({ pos: null, neg: null })
      return
    }
    const timer = setTimeout(() => {
      void window.nais
        .invoke('tokens:count', { texts: [...posTexts, ...negTexts], model })
        .then(({ counts }) => {
          const sum = (a: number[]): number | null =>
            a.length === 0 ? null : a.reduce((x, y) => x + y, 0)
          setSceneTokens({
            pos: sum(counts.slice(0, posTexts.length)),
            neg: sum(counts.slice(posTexts.length))
          })
        })
    }, 250)
    return () => clearTimeout(timer)
  }, [
    basePrompt,
    basePromptParts,
    splitEnabled,
    baseNegative,
    scene.prompt,
    scene.negativePrompt,
    charItems,
    model
  ])

  // ESC로 씬 목록으로 (라이트박스가 열려 있으면 라이트박스만 닫힘)
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      if (useLayoutStore.getState().centerMode !== 'scene') return // 다른 탭에 숨어 있을 때
      if (lightboxIdx >= 0) return
      select(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [lightboxIdx, select])

  // 무한 스크롤 — 바닥 근처 도달 시 다음 페이지 (전부 로드하지 않음)
  useEffect(() => {
    const el = sentinelRef.current
    if (!el) return
    const io = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting && images.length < imagesTotal && !imagesLoading) {
          void loadImages(scene.id, false)
        }
      },
      { rootMargin: '800px' }
    )
    io.observe(el)
    return () => io.disconnect()
  }, [scene.id, images.length, imagesTotal, imagesLoading, loadImages])

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-surface">
      {/* 헤더 */}
      <div className="flex items-center gap-2 border-b border-line px-3 py-2">
        <Button size="sm" variant="ghost" className="gap-1" onClick={() => select(null)}>
          <ArrowLeft size={15} /> 씬 목록
        </Button>
        <input
          className="min-w-0 flex-1 truncate rounded-md bg-transparent px-2 py-1 text-[15px] font-medium outline-none focus:bg-surface-2"
          value={scene.name}
          onChange={(e) => void update(scene.id, { name: e.target.value })}
        />
        <SceneBaseRefControl scene={scene} />
        <ResolutionPicker
          className="w-48"
          disabled={!!source}
          width={scene.width}
          height={scene.height}
          onPick={(width, height) => void update(scene.id, { width, height })}
        />
        <SceneSeedField
          key={scene.id + ':' + (scene.seed ?? '')}
          seed={scene.seed}
          onCommit={(seed) => void update(scene.id, { seed })}
        />
        {/* 바로 생성 — 예약 없이 이 씬 1장 (NAIS2식) */}
        <Button
          size="sm"
          variant="accent"
          className="gap-1"
          title="이 씬 1장 바로 생성"
          onClick={() => void generateOne(scene.id)}
        >
          <Play size={13} /> 생성
        </Button>
        {/* 예약 +/- */}
        <div className="flex items-center gap-0.5 rounded-full bg-surface-2 p-0.5">
          <button
            className="grid size-6 place-items-center rounded-full text-muted hover:bg-paper disabled:opacity-30"
            disabled={scene.reserveCount === 0}
            onClick={() => void adjustReserve(scene.id, -1)}
          >
            <Minus size={14} />
          </button>
          <EditableCount
            value={scene.reserveCount}
            min={0}
            max={9999}
            onCommit={(n) => void update(scene.id, { reserveCount: n })}
            className="min-w-6 text-center text-[13px] font-semibold"
            inputClassName="w-10"
          />
          <button
            className="grid size-6 place-items-center rounded-full text-muted hover:bg-paper"
            onClick={() => void adjustReserve(scene.id, 1)}
          >
            <Plus size={14} />
          </button>
        </div>
      </div>

      {source && (
        <p className="border-b border-line bg-surface-2 px-3 py-1 text-[11px] text-muted">
          i2i/인페인트 소스가 설정돼 있어 씬 해상도 대신 소스 해상도({source.width}×{source.height}
          )로 생성돼요.
        </p>
      )}

      {/* 스크롤 영역: 프롬프트 + 생성 이미지. scrollbar-gutter로 스크롤바 등장/소멸 시 밀림 방지 */}
      <div className="min-h-0 flex-1 overflow-y-auto p-3 no-scrollbar">
        <div className="grid gap-2">
          {/* resize-y: 우하단 핸들로 세로 크기 조절 (F10) */}
          <PromptEditor
            value={scene.prompt}
            onValueChange={(v) => void update(scene.id, { prompt: v })}
            placeholder="씬 프롬프트"
            tokensOverride={sceneTokens.pos}
            className="h-32 max-h-[520px] min-h-24 resize-y"
          />
          <PromptEditor
            value={scene.negativePrompt}
            onValueChange={(v) => void update(scene.id, { negativePrompt: v })}
            placeholder="씬 네거티브 프롬프트"
            negative
            tokensOverride={sceneTokens.neg}
            className="h-20 max-h-96 min-h-16 resize-y"
          />
        </div>

        <div className="mt-4 mb-2 flex items-center gap-2 text-[12px] text-muted">
          <span className="font-medium text-fg">생성된 이미지</span>
          <span>{imagesTotal.toLocaleString()}장</span>
          <div className="flex-1" />
          {/* 즐겨찾기만 보기 (N4) */}
          <button
            onClick={() => setFavoritesOnly(!favoritesOnly)}
            className={cn(
              'flex h-6 items-center gap-1 rounded-md px-2 text-[12px] font-medium transition-colors',
              favoritesOnly
                ? 'bg-amber-400/90 text-black'
                : 'bg-surface-2 text-muted hover:text-ink'
            )}
            title="즐겨찾기만 보기"
          >
            <Star size={12} fill={favoritesOnly ? 'currentColor' : 'none'} /> 즐겨찾기
          </button>
          {/* 즐겨찾기 제외 삭제 (N5) */}
          <button
            onClick={async () => {
              const ok = await askConfirm('즐겨찾기 제외 삭제', {
                message:
                  '이 씬에서 즐겨찾기하지 않은 이미지를 모두 삭제해요 (파일 포함). 되돌릴 수 없어요.',
                confirmLabel: '삭제',
                danger: true
              })
              if (!ok) return
              const n = await deleteNonFavorites(scene.id)
              toast(
                n > 0 ? `${n.toLocaleString()}장 삭제됨` : '삭제할 이미지가 없어요',
                n > 0 ? 'success' : 'info'
              )
            }}
            className="flex h-6 items-center gap-1 rounded-md bg-surface-2 px-2 text-[12px] font-medium text-muted transition-colors hover:text-danger"
            title="즐겨찾기 제외 전체 삭제"
          >
            <Trash2 size={12} /> 정리
          </button>
          <div className="flex items-center gap-0.5 rounded-md bg-surface-2 p-0.5">
            {[2, 3, 4, 5].map((n) => (
              <button
                key={n}
                onClick={() => setCols(n)}
                className={cn(
                  'grid h-5 w-5 place-items-center rounded text-[11px] font-medium',
                  cols === n ? 'bg-paper text-ink' : 'text-muted hover:text-ink'
                )}
              >
                {n}
              </button>
            ))}
          </div>
        </div>

        {images.length === 0 && !imagesLoading && !showTile ? (
          <p className="py-10 text-center text-[13px] text-faint">
            {favoritesOnly
              ? '즐겨찾기한 이미지가 없어요.'
              : '아직 그림이 없어요. 위에서 예약(+)하고 왼쪽 생성 버튼을 눌러 주세요.'}
          </p>
        ) : (
          <div
            className="grid gap-2"
            style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}
          >
            {/* F1: 스트리밍 타일 — 완성본이 로드될 때까지 마지막 프레임을 붙든다 (튐 방지) */}
            {showTile && (
              <div
                className="relative overflow-hidden rounded-md bg-surface-2 ring-2 ring-accent/50"
                style={{ aspectRatio: `${scene.width} / ${scene.height}` }}
              >
                <StreamingFrame key={scene.id} streaming={streaming} />
                {streaming && (
                  <span className="absolute bottom-1 left-1 rounded bg-black/55 px-1.5 py-0.5 text-[11px] font-medium text-white">
                    생성 중…
                  </span>
                )}
                {/* 완성본이 도착하면 숨겨서 미리 디코드 → 로드되는 순간 프레임 해제(끊김 없음) */}
                {newTop && (
                  <img
                    src={imageUrl(newTop.filePath, imageRevisions[newTop.filePath])}
                    className="hidden"
                    onLoad={() => setHolding(false)}
                    alt=""
                  />
                )}
              </div>
            )}
            {/* 프레임을 붙들고 있는 동안엔 완성본(최상단)을 중복 표시하지 않는다 */}
            {(newTop ? images.slice(1) : images).map((img) => (
              <ImageContextMenu
                key={img.id}
                filePath={img.filePath}
                onDelete={() => void deleteImage(img.id)}
                extra={
                  img.seed != null ? (
                    <ContextMenuItem
                      onSelect={() => {
                        void update(scene.id, { seed: img.seed })
                        toast('이 씬을 시드 ' + img.seed + '로 고정했어요', 'success')
                      }}
                    >
                      <Lock size={13} className="text-muted" /> 이 시드로 씬 고정
                    </ContextMenuItem>
                  ) : undefined
                }
              >
                <div
                  className="group relative overflow-hidden rounded-md bg-surface-2"
                  style={{ aspectRatio: `${scene.width} / ${scene.height}` }}
                >
                  <img
                    src={imageUrl(img.filePath, imageRevisions[img.filePath])}
                    className="h-full w-full cursor-pointer object-cover"
                    loading="lazy"
                    draggable
                    onDragStart={(e) => setImagePathDrag(e, img.filePath)}
                    onClick={() => setLightboxPath(img.filePath)}
                    alt=""
                  />
                  <button
                    className={cn(
                      'absolute left-1 top-1 grid size-6 place-items-center rounded-full backdrop-blur transition',
                      img.favorite
                        ? 'bg-amber-400/90 text-black'
                        : 'bg-black/40 text-white opacity-0 group-hover:opacity-100'
                    )}
                    onClick={() => void toggleFavorite(img.id)}
                    title="즐겨찾기"
                  >
                    <Star size={13} fill={img.favorite ? 'currentColor' : 'none'} />
                  </button>
                  <button
                    className="absolute right-1 top-1 grid size-6 place-items-center rounded-full bg-black/40 text-white opacity-0 backdrop-blur transition hover:bg-danger group-hover:opacity-100"
                    onClick={() => void deleteImage(img.id)}
                    title="삭제"
                  >
                    <Trash2 size={13} />
                  </button>
                  {img.gradePercent != null && (
                    <span className="pointer-events-none absolute bottom-1 right-1 inline-flex h-4 items-center rounded bg-surface/95 px-1 text-[10px] font-semibold tabular-nums text-accent ring-1 ring-line">
                      <ColorLabel image={img} />
                    </span>
                  )}
                </div>
              </ImageContextMenu>
            ))}
          </div>
        )}
        <div ref={sentinelRef} className="h-4" />
        {imagesLoading && <p className="py-3 text-center text-[12px] text-faint">불러오는 중…</p>}
      </div>

      {lightboxIdx >= 0 && (
        <Lightbox
          filePaths={images.map((i) => i.filePath)}
          index={lightboxIdx}
          onIndex={(i) => setLightboxPath(images[i]?.filePath ?? null)}
          onClose={() => setLightboxPath(null)}
        />
      )}
    </div>
  )
}

/** 씬 시드 칸: 비우면 메인 시드 설정(고정/무작위)을 따른다. Enter·포커스 이동 때 저장 */
function SceneSeedField({
  seed,
  onCommit
}: {
  seed: number | null
  onCommit: (seed: number | null) => void
}): React.JSX.Element {
  const [text, setText] = useState(seed == null ? '' : String(seed))
  // Esc 취소 뒤 이어지는 blur가 편집 중이던 값을 저장하지 않게 막는다
  const cancelledRef = useRef(false)
  const commit = (): void => {
    if (cancelledRef.current) {
      cancelledRef.current = false
      return
    }
    const next = normalizeSceneSeed(text)
    if (text.trim() && next == null) {
      toast('시드는 0~4294967295 사이 정수만 넣을 수 있어요', 'error')
      setText(seed == null ? '' : String(seed))
      return
    }
    if (next !== seed) onCommit(next)
  }
  return (
    <div
      className={cn(
        'flex h-8 w-40 shrink-0 items-center gap-1 rounded-md px-2 text-[12px]',
        seed != null ? 'bg-accent-soft text-accent' : 'bg-surface-2 text-muted'
      )}
      title={
        seed != null
          ? '이 씬은 항상 이 시드로 뽑아요 (여러 장이면 +1씩). 지우면 메인 시드 설정을 따라요'
          : '비워 두면 메인 시드 설정(고정/무작위)을 따라요. 숫자를 넣으면 이 씬만 그 시드로 뽑아요'
      }
    >
      {seed != null ? (
        <Lock size={12} className="shrink-0" />
      ) : (
        <Dices size={12} className="shrink-0" />
      )}
      <input
        className="min-w-0 flex-1 bg-transparent font-mono tabular-nums text-ink outline-none placeholder:text-faint"
        inputMode="numeric"
        placeholder="씬 시드 (자동)"
        value={text}
        onChange={(e) => setText(e.target.value.replace(/[^\d]/g, ''))}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur()
          if (e.key === 'Escape') {
            // 입력 취소만 하고 씬 상세 닫기(전역 Esc)로 번지지 않게
            e.preventDefault()
            cancelledRef.current = true
            setText(seed == null ? '' : String(seed))
            e.currentTarget.blur()
          }
        }}
      />
      {seed != null && (
        <button
          className="shrink-0 text-[11px] font-medium hover:text-ink"
          title="씬 시드 지우기"
          onClick={() => {
            setText('')
            onCommit(null)
          }}
        >
          해제
        </button>
      )}
    </div>
  )
}

/**
 * 스트리밍 타일 그림. 미리보기 프레임을 혼자 구독해서 스텝마다 이 타일만 다시 그리고,
 * 스트리밍이 끝난 뒤에도 부모가 놓을 때까지 마지막 프레임을 붙든다.
 */
function StreamingFrame({ streaming }: { streaming: boolean }): React.JSX.Element {
  const previewPng = useGenerationStore((s) => s.previewPng)
  const [heldFrame, setHeldFrame] = useState<string | null>(null)
  // 마지막 프레임을 그리는 중에 기억한다 (스텝마다 effect를 한 번 더 돌리지 않게)
  if (streaming && previewPng && previewPng !== heldFrame) setHeldFrame(previewPng)
  const frame = streaming && previewPng ? previewPng : heldFrame
  return frame ? (
    <img src={`data:image/png;base64,${frame}`} className="h-full w-full object-cover" alt="" />
  ) : (
    <div className="grid h-full w-full place-items-center">
      <Loader2 size={26} className="animate-spin text-accent" />
    </div>
  )
}
