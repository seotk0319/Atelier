// 선별 작업 (NAIS2 Custom 이식) — 씬별 생성 이미지를 빠르게 선별/정리하는 전용 화면.
// 좌: 기준 그림 / 중앙: 현재 이미지 크게 보기 / 우: 씬·이미지 목록.
// 우클릭: 인페인트(내장) / 메타데이터 확인. 기준 그림은 인페인트에 1회성 레퍼런스로 적용.
import {
  ChevronLeft,
  ChevronRight,
  ClipboardCopy,
  Contrast,
  Palette,
  Eraser,
  FileText,
  ImagePlus,
  Layers,
  ListChecks,
  Loader2,
  PaintBucket,
  Paintbrush,
  RotateCcw,
  Star,
  Trash2,
  Undo2,
  X
} from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { CharRefType, ExtraCharRef, GenerationRequest, SceneImage } from '@shared/types'
import { isV5Model } from '@shared/nai-models'
import { imageUrl, originalImageUrl } from '../lib/constants'
import { copyFileName } from '../lib/copy-file-name'
import { requestFromMetadata } from '../lib/metadata-request'
import { overlayOpen } from '../lib/overlay-open'
import { cn } from '../lib/utils'
import { setImagePathDrag } from '../lib/image-drag'
import { randomSeed, useGenerationStore } from '../stores/generation-store'
import { openCensor } from '../stores/censor-store'
import { colorLabel, openColorGradeSingle } from '../stores/color-grade-store'
import { useMetadataStore } from '../stores/metadata-store'
import { buildSceneRequest, useScenesStore } from '../stores/scenes-store'
import { toast } from '../stores/toast-store'
import { useLayoutStore } from '../stores/layout-store'
import { formatCombo, useShortcutsStore } from '../stores/shortcuts-store'
import { PresetDropdown } from './scene-mode'
import { SceneBaseRefControl } from './base-ref-dialog'
import { Button } from './ui/button'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger
} from './ui/context-menu'
import { Input } from './ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select'
import { Slider } from './ui/slider'
import { Switch } from './ui/switch'

const DRAG_MIME = 'application/x-nais-curation'
const REF_TYPE_LABELS: { value: CharRefType; label: string }[] = [
  { value: 'character&style', label: '캐릭터&스타일' },
  { value: 'character', label: '캐릭터' },
  { value: 'style', label: '스타일' }
]

interface ReferenceSelection {
  filePath: string
  sceneName: string
}

interface InpaintTarget {
  base64: string
  width: number
  height: number
  /** 소스 이미지 파일 경로 — 인페인트 프롬프트를 이 이미지의 메타데이터에서 읽는다 */
  filePath: string
  /** 인페인트를 연 씬 — 다른 씬으로 옮기면 그 씬에는 인페인트 창을 보이지 않고 결과도 그 씬에 넣지 않는다 */
  sceneId: number
}

function parse01(value: string): number | null {
  const n = Number(value)
  if (!Number.isFinite(n) || n < 0 || n > 1) return null
  return n
}

/** 씬의 생성 이미지 전체 로드 (선별 작업은 한 씬을 통째로 봐야 해서 페이지를 끝까지 모은다) */
async function loadAllImages(sceneId: number): Promise<SceneImage[]> {
  const acc: SceneImage[] = []
  let total = Infinity
  while (acc.length < total) {
    const { items, total: t } = await window.nais.invoke('scenes:images', {
      sceneId,
      limit: 200,
      offset: acc.length
    })
    total = t
    acc.push(...items)
    if (items.length === 0) break
  }
  return acc
}

export function SceneCuration({ onClose }: { onClose: () => void }): React.JSX.Element {
  const scenes = useScenesStore((s) => s.scenes)
  const showMeta = useMetadataStore((s) => s.show)
  const imageRevisions = useGenerationStore((s) => s.imageRevisions)
  const generateOne = useScenesStore((s) => s.generateOne)

  const [sceneId, setSceneId] = useState<number | null>(scenes[0]?.id ?? null)
  const [images, setImages] = useState<SceneImage[]>([])
  const [index, setIndex] = useState(0)
  const [loading, setLoading] = useState(false)

  // 기준 그림 + 레퍼런스 설정 (인페인트 요청에만 적용, 전역 레퍼런스 오염 없음)
  const [reference, setReference] = useState<ReferenceSelection | null>(null)
  const [applyRef, setApplyRef] = useState(true)
  const [refType, setRefType] = useState<CharRefType>('character&style')
  const [refStrength, setRefStrength] = useState('0.6')
  const [refFidelity, setRefFidelity] = useState('0.6')
  const [refDragOver, setRefDragOver] = useState(false)
  // 기준 그림 칸 보이기 (끄면 후보 이미지를 넓게 본다). 기준 그림 자체와 레퍼런스 적용은 그대로.
  const [showRef, setShowRef] = useState(() => localStorage.getItem('curation_show_ref') !== '0')
  const toggleShowRef = (on: boolean): void => {
    localStorage.setItem('curation_show_ref', on ? '1' : '0')
    setShowRef(on)
  }

  // 내장 인페인트
  const [inpaintAny, setInpaint] = useState<InpaintTarget | null>(null)
  const [inpaintLoading, setInpaintLoading] = useState(false)
  // 크게 보기에서 「누르는 동안 원본」을 누르고 있는 파일 경로
  const [holdingOriginalPath, setHoldingOriginalPath] = useState<string | null>(null)
  // 진행 중 인페인트 작업 (실시간 스트리밍 미리보기)
  // sceneId: 인페인트를 건 씬 — 다른 씬에 진행 화면을 덮거나 그 씬의 보던 위치를 바꾸지 않게
  const [job, setJob] = useState<{ id: string; sceneId: number } | null>(null)
  const [jobPreview, setJobPreview] = useState<string | null>(null)
  const [jobProgress, setJobProgress] = useState<{ stepIx: number; totalSteps: number } | null>(
    null
  )

  const favoriteKey = useShortcutsStore((s) => s.bindings.curationFavorite)
  const sceneIdRef = useRef(sceneId)
  const deletingRef = useRef(false)
  const [deleting, setDeleting] = useState(false)
  // 선별 탭은 미리 열어 둘 수 있다: 씬 목록이 늦게 오거나 프리셋을 바꾸면 첫 씬으로 맞춘다
  if (!deleting && scenes.length > 0 && !scenes.some((s) => s.id === sceneId))
    setSceneId(scenes[0].id)
  if (scenes.length === 0 && sceneId !== null && !deleting) setSceneId(null)
  const loadedSceneId = useRef<number | null>(null)
  const reloadVersion = useRef(0)
  sceneIdRef.current = sceneId
  // 지금 씬에서 연 인페인트만 쓴다 (씬 목록을 눌러 옮기면 다른 씬의 그림이 이 씬에 저장되던 문제)
  const inpaint = inpaintAny && inpaintAny.sceneId === sceneId ? inpaintAny : null
  const inpaintOpenRef = useRef(false)
  inpaintOpenRef.current = inpaint != null
  const scene = scenes.find((s) => s.id === sceneId) ?? null
  // 이 씬에 대기 중이거나 생성 중인 장 수 (선별 화면의 "1장 생성"과 씬 탭 예약 모두)
  const liveForScene = useGenerationStore(
    (s) =>
      s.queue?.items.filter(
        (i) => i.request.sceneId === sceneId && (i.state === 'pending' || i.state === 'generating')
      ).length ?? 0
  )
  // 여기서 누른 생성의 결과가 오면 새 그림(목록 맨 앞)으로 바로 넘어간다
  const followNew = useRef<Map<number, number>>(new Map())
  function generateHere(): void {
    if (sceneId == null) return
    const id = sceneId
    followNew.current.set(id, (followNew.current.get(id) ?? 0) + 1)
    // 대기열에 못 넣었으면 기다림을 되돌린다 — 남으면 나중에 다른 그림이 들어올 때 보던 위치가 맨 앞으로 튀었다
    void generateOne(id).then((ok) => {
      if (!ok) followNew.current.set(id, Math.max(0, (followNew.current.get(id) ?? 1) - 1))
    })
  }
  const current = images[index] ?? null
  const holdingOriginal = current != null && holdingOriginalPath === current.filePath
  const currentRef = useRef(current)
  currentRef.current = current

  const reload = useCallback(async (id: number, resetIndex: boolean): Promise<void> => {
    const version = ++reloadVersion.current
    setLoading(true)
    const items = await loadAllImages(id)
    if (sceneIdRef.current !== id || version !== reloadVersion.current) return
    loadedSceneId.current = id
    setImages(items)
    // 새 그림은 목록 맨 앞에 붙는다 — 위치 숫자만 지키면 보던 그림이 옆 그림으로 바뀌어
    // 즐겨찾기·검열이 엉뚱한 그림에 갔다. 보던 파일을 다시 찾아 그 자리로 간다.
    const keep = resetIndex ? null : (currentRef.current?.filePath ?? null)
    const at = keep ? items.findIndex((it) => it.filePath === keep) : -1
    setIndex((i) => (resetIndex ? 0 : at >= 0 ? at : Math.min(i, Math.max(0, items.length - 1))))
    setLoading(false)
  }, [])

  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (sceneId != null) void reload(sceneId, true)
      else setImages([])
    }, 0)
    return () => window.clearTimeout(timer)
  }, [sceneId, reload])

  // 인페인트 결과 등 새 이미지가 이 씬에 생기면 목록 갱신 (현재 보던 위치 유지)
  useEffect(() => {
    return window.nais.on('scenes:changed', ({ sceneId: changed }) => {
      if (changed !== sceneIdRef.current) return
      const waiting = followNew.current.get(changed) ?? 0
      if (waiting > 0) followNew.current.set(changed, waiting - 1)
      // 새 이미지는 최신순 목록 맨 앞이다 — 여기서 누른 생성이면 그 그림을 바로 보여준다
      void reload(changed, waiting > 0)
    })
  }, [reload])

  // 색감 보정·검열 등 제자리 수정 시 현재 목록의 썸네일·보정 꼬리표를 바로 반영
  useEffect(() => {
    return window.nais.on(
      'images:updated',
      ({ filePath, thumbnail, gradePercent, matchPercent, gradeHasOriginal }) => {
        setImages((list) =>
          list.map((img) =>
            img.filePath === filePath
              ? {
                  ...img,
                  thumbnail,
                  ...(gradePercent !== undefined ? { gradePercent } : {}),
                  ...(matchPercent !== undefined ? { matchPercent } : {}),
                  ...(gradeHasOriginal !== undefined ? { gradeHasOriginal } : {})
                }
              : img
          )
        )
      }
    )
  }, [])

  // 누르는 동안 원본 해제 가드
  useEffect(() => {
    if (!holdingOriginalPath) return
    const release = (): void => setHoldingOriginalPath(null)
    window.addEventListener('pointerup', release)
    window.addEventListener('blur', release)
    return () => {
      window.removeEventListener('pointerup', release)
      window.removeEventListener('blur', release)
    }
  }, [holdingOriginalPath])

  /** 씬 목록에서 위/아래로 이동 (선별 작업 안에서의 씬 전환) */
  const gotoScene = useCallback((delta: number): void => {
    if (deletingRef.current) return
    const list = useScenesStore.getState().scenes
    const idx = list.findIndex((s) => s.id === sceneIdRef.current)
    const next = list[idx + delta]
    if (next) setSceneId(next.id)
  }, [])

  // 키보드 — ←/→: 이미지 목록 이동, ↑/↓: 씬 목록 이동. 입력/슬라이더는 방해하지 않음
  useEffect(() => {
    function onKey(e: KeyboardEvent): void {
      if (inpaint) return
      if (useLayoutStore.getState().centerMode !== 'curation') return // 다른 탭에 숨어 있을 때
      if (useMetadataStore.getState().open) return // 메타데이터 팝업 중엔 이동 금지
      // 우클릭 메뉴·선택 목록·창이 떠 있으면 그쪽 화살표다 (뒤에서 그림·씬이 바뀌지 않게)
      if (e.defaultPrevented || overlayOpen()) return
      const t = e.target as HTMLElement | null
      if (
        t &&
        (t.tagName === 'INPUT' ||
          t.tagName === 'TEXTAREA' ||
          t.isContentEditable ||
          t.getAttribute('role') === 'slider')
      )
        return
      if (e.key === 'ArrowRight') {
        e.preventDefault()
        setIndex((i) => Math.min(i + 1, Math.max(0, images.length - 1)))
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault()
        setIndex((i) => Math.max(i - 1, 0))
      } else if (e.key === 'ArrowDown') {
        e.preventDefault()
        gotoScene(1)
      } else if (e.key === 'ArrowUp') {
        e.preventDefault()
        gotoScene(-1)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [inpaint, images.length, gotoScene])

  // 선별 토글 단축키 (설정 → 단축키에서 변경 가능)
  useEffect(() => {
    const handler = (): void => {
      if (useLayoutStore.getState().centerMode !== 'curation') return // 다른 탭에 숨어 있을 때
      if (inpaintOpenRef.current || overlayOpen()) return // 인페인트·창·메뉴 위에서는 안 보이는 그림을 바꾸지 않는다
      const img = currentRef.current
      if (img) void toggleFavorite(img)
    }
    window.addEventListener('nais:curation-favorite', handler)
    return () => window.removeEventListener('nais:curation-favorite', handler)
  }, [])

  // 진행 중 인페인트의 스트리밍 미리보기/완료 감시
  useEffect(() => {
    if (!job) return
    const offProgress = window.nais.on('generation:progress', (e) => {
      if (e.id !== job.id) return
      setJobProgress({ stepIx: e.stepIx, totalSteps: e.totalSteps })
      if (e.previewPng) setJobPreview(e.previewPng)
    })
    const offQueue = window.nais.on('queue:changed', (q) => {
      const item = q.items.find((i) => i.id === job.id)
      if (!item) return
      if (item.state === 'done') {
        setJob(null)
        setJobPreview(null)
        setJobProgress(null)
        // 새 이미지는 목록 맨 앞(최신순) — 결과를 바로 보여준다 (그 씬을 보고 있을 때만)
        if (sceneIdRef.current === job.sceneId) setIndex(0)
      } else if (item.state === 'failed' || item.state === 'cancelled') {
        toast(item.error ?? '인페인트 생성 실패', 'error')
        setJob(null)
        setJobPreview(null)
        setJobProgress(null)
      }
    })
    return () => {
      offProgress()
      offQueue()
    }
  }, [job])

  async function toggleFavorite(img: SceneImage): Promise<void> {
    if (deletingRef.current) return
    const favorite = !img.favorite
    setImages((list) => list.map((i) => (i.id === img.id ? { ...i, favorite } : i)))
    await window.nais.invoke('images:setFavorite', { id: img.id, favorite })
    void useScenesStore.getState().load() // 씬 카드 썸네일은 즐겨찾기 우선이라 다시 읽는다
  }

  /** 선별 외 삭제 — 선별(즐겨찾기)이 하나도 없으면 절대 삭제하지 않는다. 확인창 없이 즉시 수행 */
  async function deleteUnselected(): Promise<boolean> {
    if (sceneId == null) return false
    const favorites = images.filter((i) => i.favorite)
    if (favorites.length === 0) {
      toast('선별하지 못했어요.', 'error')
      return false
    }
    const targets = images.filter((i) => !i.favorite)
    if (targets.length === 0) {
      toast('삭제할 이미지가 없어요', 'info')
      return true
    }
    const { deleted } = await window.nais.invoke('scenes:deleteNonFavorites', { sceneId })
    void useGenerationStore.getState().refreshHistory()
    await reload(sceneId, true)
    void useScenesStore.getState().load()
    toast(`${deleted}장 삭제됨 (선별 ${favorites.length}장 유지)`, 'success')
    return true
  }

  /** 선별 외 삭제 후 다음 씬으로 이동 */
  async function deleteAndNext(): Promise<void> {
    if (deletingRef.current || loading || loadedSceneId.current !== sceneId) return
    deletingRef.current = true
    setDeleting(true)
    try {
      if (!(await deleteUnselected())) return
      const list = useScenesStore.getState().scenes
      const idx = list.findIndex((s) => s.id === sceneId)
      if (idx >= 0 && idx < list.length - 1) {
        setImages([])
        setLoading(true)
        setSceneId(list[idx + 1].id)
      } else toast('마지막 씬이에요', 'info')
    } catch {
      toast('삭제하지 못했어요. 지금 씬을 확인해 주세요', 'error')
    } finally {
      deletingRef.current = false
      setDeleting(false)
    }
  }

  /** 선별 없음 — 현재 씬 이미지를 전부 삭제하고 바로 다음 씬으로 이동 */
  async function deleteAllAndNext(): Promise<void> {
    if (sceneId == null || deletingRef.current || loading || loadedSceneId.current !== sceneId)
      return
    deletingRef.current = true
    setDeleting(true)
    const currentSceneId = sceneId
    const list = useScenesStore.getState().scenes
    const idx = list.findIndex((s) => s.id === currentSceneId)
    const next = idx >= 0 ? list[idx + 1] : undefined
    try {
      const { deleted, error } = await window.nais.invoke('scenes:clearCurationImages', {
        sceneId: currentSceneId
      })
      void useGenerationStore.getState().refreshHistory()
      void useScenesStore.getState().load()
      if (error) {
        await reload(currentSceneId, true)
        toast(error, 'error')
        return
      }
      reloadVersion.current++
      setImages([])
      setIndex(0)
      setInpaint(null)
      if (next) {
        setLoading(true)
        setSceneId(next.id)
        toast(`${deleted}장 모두 삭제됨 · 다음 씬으로 이동`, 'success')
      } else {
        toast(`${deleted}장 모두 삭제됨 · 마지막 씬이에요`, 'info')
      }
    } catch {
      toast('전체 삭제하지 못했어요. 지금 씬을 확인해 주세요', 'error')
    } finally {
      deletingRef.current = false
      setDeleting(false)
    }
  }

  async function startInpaint(): Promise<void> {
    if (!current || sceneId == null) return
    const filePath = current.filePath
    const forScene = sceneId
    setInpaintLoading(true)
    const res = await window.nais.invoke('images:readForSource', { filePath })
    setInpaintLoading(false)
    if ('error' in res) {
      toast(res.error, 'error')
      return
    }
    if (sceneIdRef.current !== forScene) return // 읽는 사이 다른 씬으로 옮겼다
    setInpaint({
      base64: res.base64,
      width: res.width,
      height: res.height,
      filePath,
      sceneId: forScene
    })
  }

  /**
   * 내장 인페인트 생성 — 프롬프트는 앱/씬 프롬프트가 아니라 "이 이미지의 메타데이터"를 쓴다.
   * (메타 프롬프트는 이미 퀄리티/UC가 병합된 최종본 → 이중 병합 금지, 와일드카드 치환 생략)
   * 바이브/캐릭레퍼는 메인이 DB에서, 기준 그림은 1회성 레퍼런스로 적용.
   * 결과는 덮어쓰지 않고 현재 씬에 새 이미지로 추가 (히스토리에도 저장).
   */
  async function generateInpaint(maskBase64: string, strength: number): Promise<void> {
    if (!scene || !inpaint || inpaint.sceneId !== scene.id) return
    let extraCharRefs: ExtraCharRef[] | undefined
    if (applyRef && reference) {
      const st = parse01(refStrength)
      const fi = parse01(refFidelity)
      if (st === null || fi === null) {
        toast('레퍼런스 강도/충실도는 0부터 1 사이 숫자여야 해요', 'error')
        return
      }
      extraCharRefs = [{ filePath: reference.filePath, refType, strength: st, fidelity: fi }]
    }

    const { hasToken } = await window.nais.invoke('nai:tokenStatus', undefined)
    if (!hasToken) {
      toast('설정에서 NAI 토큰을 먼저 넣어 주세요', 'error')
      return
    }

    const base = buildSceneRequest(scene)
    const metaRes = await window.nais.invoke('images:readMetadata', { filePath: inpaint.filePath })
    const meta = 'error' in metaRes ? null : metaRes.meta
    let metadataRequest: GenerationRequest | null = null
    if (meta?.prompt.trim()) {
      metadataRequest = requestFromMetadata({
        meta,
        imageBase64: inpaint.base64,
        width: inpaint.width,
        height: inpaint.height,
        maskBase64,
        strength,
        noise: 0,
        sourceFilePath: inpaint.filePath,
        fallbacks: {
          steps: base.steps,
          cfgScale: base.cfgScale,
          cfgRescale: base.cfgRescale,
          sampler: base.sampler,
          noiseSchedule: base.noiseSchedule
        }
      })
    } else {
      toast('이미지 메타데이터가 없어서 씬 프롬프트로 생성해요', 'info')
    }
    const request: GenerationRequest = metadataRequest
      ? { ...metadataRequest, promptParts: undefined, extraCharRefs, sceneId: scene.id }
      : {
          ...base,
          seed: randomSeed(),
          width: inpaint.width,
          height: inpaint.height,
          source: {
            imageBase64: inpaint.base64,
            maskBase64,
            strength,
            noise: 0,
            sourceFilePath: inpaint.filePath
          },
          extraCharRefs,
          sceneId: scene.id
        }
    if (extraCharRefs && isV5Model(request.model))
      toast('V5 인페인트는 레퍼런스를 지원하지 않아 기준 그림 없이 생성해요', 'info')
    const { ids } = await window.nais.invoke('queue:enqueue', { request, count: 1 })
    setInpaint(null)
    if (ids[0]) {
      setJob({ id: ids[0], sceneId: scene.id })
      setJobPreview(null)
      setJobProgress(null)
    }
  }

  // (JSX는 아래) — InpaintPanel은 파일 하단 참조

  return (
    // 타이틀바와 다른 일반 콘텐츠 흐름에서 렌더링한다. 뷰포트 fixed/portal 및 별도 drag
    // 영역을 사용하지 않아 Chromium DOM 좌표와 Windows 네이티브 hit-test 좌표를 일치시킨다.
    <div className="no-drag flex min-h-0 flex-1 flex-col bg-surface">
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {/* 헤더 — 제목 + 레퍼 설정 행(한 줄 유지, 좁으면 줄바꿈) + 선별 작업 + 닫기 */}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-line px-3 py-2">
          <PresetDropdown triggerClassName="h-8 max-w-[260px]" />
          <div className="flex shrink-0 items-center gap-2">
            <ListChecks size={16} className="text-accent" />
            <h2 className="text-[14px] font-semibold">{scene?.name ?? '선별'}</h2>
            <span className="text-[12px] tabular-nums text-faint">
              {scene
                ? `씬 ${scenes.findIndex((s) => s.id === sceneId) + 1} / ${scenes.length}`
                : `씬 ${scenes.length}`}
              {images.length > 0 && ` · ${index + 1} / ${images.length}장`}
            </span>
            {scene && <SceneBaseRefControl scene={scene} />}
            <span className="hidden items-center gap-1 text-[12px] text-faint xl:flex">
              <kbd>↑</kbd>
              <kbd>↓</kbd> 씬 이동 <kbd className="ml-1">←</kbd>
              <kbd>→</kbd> 그림 이동
            </span>
          </div>
          <div className="h-5 w-px shrink-0 bg-line" />
          <label
            className="flex shrink-0 cursor-pointer select-none items-center gap-1.5 text-[12px]"
            title="끄면 기준 그림 칸을 숨기고 후보 이미지를 크게 봐요. 기준 그림과 레퍼런스 적용은 그대로예요."
          >
            <Switch checked={showRef} onCheckedChange={toggleShowRef} />
            기준 그림
          </label>
          <div className="h-5 w-px shrink-0 bg-line" />
          <div
            className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1.5"
            data-testid="scene-curation-reference-settings"
          >
            <label className="flex shrink-0 items-center gap-1.5 text-[12px]">
              <Switch checked={applyRef} onCheckedChange={setApplyRef} />
              레퍼런스 적용
            </label>
            <span
              className="max-w-44 truncate rounded-md bg-surface-2 px-2 py-0.5 text-[12px] text-muted"
              title={reference?.sceneName}
            >
              {reference ? reference.sceneName : '기준 없음'}
            </span>
            <Select value={refType} onValueChange={(v) => setRefType(v as CharRefType)}>
              <SelectTrigger className="h-7 w-36 text-[12px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {REF_TYPE_LABELS.map((o) => (
                  <SelectItem key={o.value} value={o.value}>
                    {o.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <label className="flex shrink-0 items-center gap-1 text-[12px] text-muted">
              강도
              <Input
                type="number"
                min={0}
                max={1}
                step={0.01}
                className="h-7 w-16 text-[12px]"
                value={refStrength}
                onChange={(e) => setRefStrength(e.target.value)}
                onBlur={() => {
                  const p = parse01(refStrength)
                  if (p !== null) setRefStrength(String(p))
                }}
              />
            </label>
            <label className="flex shrink-0 items-center gap-1 text-[12px] text-muted">
              충실도
              <Input
                type="number"
                min={0}
                max={1}
                step={0.01}
                className="h-7 w-16 text-[12px]"
                value={refFidelity}
                onChange={(e) => setRefFidelity(e.target.value)}
                onBlur={() => {
                  const p = parse01(refFidelity)
                  if (p !== null) setRefFidelity(String(p))
                }}
              />
            </label>
          </div>
          <Button
            size="sm"
            variant="danger"
            className="shrink-0 gap-1"
            disabled={
              images.length === 0 ||
              loading ||
              deleting ||
              loadedSceneId.current !== sceneId ||
              liveForScene > 0
            }
            onClick={() => void deleteAllAndNext()}
            title={
              liveForScene > 0
                ? '이 씬을 생성하는 중이에요. 끝난 뒤에 지울 수 있어요'
                : '이 씬의 이미지를 전부 삭제하고 다음 씬으로 이동'
            }
          >
            <Trash2 size={14} /> 선별 없음
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="shrink-0 gap-1"
            disabled={
              images.length === 0 ||
              loading ||
              deleting ||
              loadedSceneId.current !== sceneId ||
              liveForScene > 0
            }
            onClick={() => void deleteAndNext()}
            title={
              liveForScene > 0
                ? '이 씬을 생성하는 중이에요. 끝난 뒤에 지울 수 있어요'
                : '선별하지 않은 그림을 지우고 다음 씬으로 이동'
            }
          >
            <Trash2 size={14} /> 삭제 후 다음 씬
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="shrink-0"
            onClick={onClose}
            title="씬 탭으로 돌아가기"
          >
            씬으로
          </Button>
        </div>

        {/* 본문 — 기준 그림과 후보 이미지 패널은 같은 폭, 우측 목록은 좁게. 기준 칸을 끄면 후보가 그 자리까지 넓어진다 */}
        <div
          className={cn(
            'grid min-h-0 flex-1 grid-cols-1 gap-3 overflow-y-auto p-3 lg:overflow-hidden',
            showRef
              ? 'lg:grid-cols-[minmax(360px,1fr)_minmax(360px,1fr)_minmax(260px,0.55fr)]'
              : 'lg:grid-cols-[minmax(360px,2fr)_minmax(260px,0.55fr)]'
          )}
        >
          {/* 좌: 기준 그림 */}
          {showRef && (
            <div
              className={cn(
                'flex min-h-64 flex-col overflow-hidden rounded-lg border bg-surface lg:min-h-0',
                refDragOver ? 'border-accent' : 'border-line'
              )}
              onDragOver={(e) => {
                if (e.dataTransfer.types.includes(DRAG_MIME)) {
                  e.preventDefault()
                  setRefDragOver(true)
                }
              }}
              onDragLeave={() => setRefDragOver(false)}
              onDrop={(e) => {
                e.preventDefault()
                setRefDragOver(false)
                try {
                  const data = JSON.parse(e.dataTransfer.getData(DRAG_MIME)) as ReferenceSelection
                  if (data?.filePath) setReference(data)
                } catch {
                  // 형식이 다른 드롭은 무시
                }
              }}
            >
              <div className="flex items-center gap-2 border-b border-line px-3 py-2">
                <span className="text-[13px] font-medium">기준 그림</span>
                {reference && (
                  <button
                    className="ml-auto grid size-5 place-items-center rounded text-faint hover:text-danger"
                    onClick={() => setReference(null)}
                    title="기준 해제"
                  >
                    <X size={12} />
                  </button>
                )}
              </div>
              {reference ? (
                <div className="relative min-h-0 flex-1">
                  <img
                    src={imageUrl(reference.filePath, imageRevisions[reference.filePath])}
                    className="absolute inset-0 h-full w-full object-contain p-2"
                    draggable={false}
                    alt=""
                  />
                </div>
              ) : (
                <div className="flex flex-1 flex-col items-center justify-center gap-2 p-4 text-faint">
                  <ImagePlus size={30} strokeWidth={1.3} className="opacity-50" />
                  <p className="text-center text-[12px]">
                    우측 이미지 목록에서 끌어다 놓거나
                    <br />
                    더블클릭으로 기준 지정
                  </p>
                </div>
              )}
            </div>
          )}

          {/* 중앙: 현재 이미지 / 내장 인페인트 */}
          <div className="flex min-h-80 flex-col overflow-hidden rounded-lg border border-line bg-surface lg:min-h-0">
            {job && job.sceneId === sceneId ? (
              <div className="relative min-h-0 flex-1">
                {jobPreview ? (
                  <img
                    src={`data:image/png;base64,${jobPreview}`}
                    className="absolute inset-0 h-full w-full object-contain p-2"
                    draggable={false}
                    alt=""
                  />
                ) : (
                  <div className="flex h-full items-center justify-center text-muted">
                    <Loader2 size={30} className="animate-spin" />
                  </div>
                )}
                <span className="absolute left-2 top-2 rounded-full bg-accent-fill px-2.5 py-1 text-[12px] font-medium text-on-accent shadow">
                  인페인트 생성 중
                  {jobProgress ? ` ${jobProgress.stepIx}/${jobProgress.totalSteps}` : '…'}
                </span>
              </div>
            ) : inpaint && scene ? (
              <InpaintPanel
                target={inpaint}
                onCancel={() => setInpaint(null)}
                onGenerate={generateInpaint}
              />
            ) : current ? (
              <>
                <ContextMenu>
                  <ContextMenuTrigger asChild>
                    <div className="relative min-h-0 flex-1">
                      <img
                        src={
                          holdingOriginal && current.gradeHasOriginal
                            ? originalImageUrl(current.filePath, imageRevisions[current.filePath])
                            : imageUrl(current.filePath, imageRevisions[current.filePath])
                        }
                        className="absolute inset-0 h-full w-full object-contain p-2"
                        draggable={false}
                        alt=""
                      />
                      <Button
                        size="sm"
                        variant={current.favorite ? 'accent' : 'default'}
                        className="absolute left-2 top-2 gap-1 shadow"
                        onClick={() => void toggleFavorite(current)}
                      >
                        <Star size={14} fill={current.favorite ? 'currentColor' : 'none'} />
                        {current.favorite ? '선별됨' : '선별'}
                        {favoriteKey && (
                          <kbd className="ml-1 border-current text-current opacity-80">
                            {formatCombo(favoriteKey)}
                          </kbd>
                        )}
                      </Button>
                      {current.gradePercent != null && (
                        <div className="absolute right-2 top-2 flex items-center gap-1.5">
                          <span className="inline-flex h-7 items-center rounded-md border border-line bg-surface/95 px-2 text-[12px] font-semibold tabular-nums text-accent shadow">
                            {holdingOriginal && current.gradeHasOriginal
                              ? '원본'
                              : colorLabel(current)}
                          </span>
                          {current.gradeHasOriginal && (
                            <Button
                              size="sm"
                              variant="default"
                              className="h-7 select-none text-[12px] shadow"
                              onPointerDown={() => setHoldingOriginalPath(current.filePath)}
                              onPointerUp={() => setHoldingOriginalPath(null)}
                              onPointerLeave={() => setHoldingOriginalPath(null)}
                              onPointerCancel={() => setHoldingOriginalPath(null)}
                            >
                              누르는 동안 원본
                            </Button>
                          )}
                        </div>
                      )}
                      {inpaintLoading && (
                        <div className="absolute inset-0 flex items-center justify-center bg-black/40 text-white">
                          <Loader2 size={26} className="animate-spin" />
                        </div>
                      )}
                    </div>
                  </ContextMenuTrigger>
                  <ContextMenuContent>
                    <ContextMenuItem onSelect={() => void startInpaint()}>
                      <Layers size={13} className="text-pink-400" /> 인페인트
                    </ContextMenuItem>
                    <ContextMenuItem onSelect={() => openCensor(current.filePath)}>
                      <Paintbrush size={13} className="text-red-300" /> 검열하기
                    </ContextMenuItem>
                    <ContextMenuItem onSelect={() => openColorGradeSingle(current.filePath)}>
                      <Contrast size={13} className="text-accent" /> 색감 보정
                    </ContextMenuItem>
                    <ContextMenuItem
                      onSelect={() => openColorGradeSingle(current.filePath, 'match')}
                    >
                      <Palette size={13} className="text-accent" /> 색감 맞추기
                    </ContextMenuItem>
                    <ContextMenuItem onSelect={() => void showMeta({ filePath: current.filePath })}>
                      <FileText size={13} className="text-sky-400" /> 메타데이터 확인
                    </ContextMenuItem>
                    <ContextMenuItem onSelect={() => copyFileName(current.filePath)}>
                      <ClipboardCopy size={13} className="text-teal-400" /> 파일명 복사
                    </ContextMenuItem>
                  </ContextMenuContent>
                </ContextMenu>
                <div className="relative flex shrink-0 items-center justify-center gap-2 border-t border-line py-1.5">
                  <Button
                    size="icon"
                    variant="ghost"
                    disabled={index === 0}
                    onClick={() => setIndex((i) => Math.max(0, i - 1))}
                    aria-label="이전 이미지"
                  >
                    <ChevronLeft size={16} />
                  </Button>
                  <span className="min-w-16 text-center font-mono text-[12px] text-muted">
                    {index + 1} / {images.length}
                  </span>
                  <Button
                    size="icon"
                    variant="ghost"
                    disabled={index >= images.length - 1}
                    onClick={() => setIndex((i) => Math.min(images.length - 1, i + 1))}
                    aria-label="다음 이미지"
                  >
                    <ChevronRight size={16} />
                  </Button>
                  <GenerateHereButton live={liveForScene} onClick={generateHere} />
                </div>
              </>
            ) : (
              <div className="flex flex-1 flex-col items-center justify-center gap-3 text-[13px] text-faint">
                {loading ? '불러오는 중…' : '그림 없음'}
                {!loading && scene && (
                  <GenerateHereButton live={liveForScene} onClick={generateHere} inline />
                )}
              </div>
            )}
          </div>

          {/* 우: 씬 목록 + 이미지 목록 */}
          <div className="flex min-h-96 flex-col gap-3 lg:min-h-0">
            <div className="flex max-h-[38%] min-h-28 flex-col overflow-hidden rounded-lg border border-line bg-surface">
              <div className="border-b border-line px-3 py-2 text-[13px] font-medium">씬 목록</div>
              <div className="min-h-0 flex-1 overflow-y-auto p-1">
                {scenes.map((s) => (
                  <button
                    key={s.id}
                    disabled={deleting}
                    onClick={() => {
                      if (!deletingRef.current) setSceneId(s.id)
                    }}
                    className={cn(
                      'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] hover:bg-surface-2',
                      s.id === sceneId && 'bg-surface-2 font-semibold text-accent'
                    )}
                  >
                    <span className="min-w-0 flex-1 truncate">{s.name}</span>
                    <span className="shrink-0 font-mono text-[11px] text-faint">
                      {s.imageCount}
                    </span>
                  </button>
                ))}
              </div>
            </div>
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-line bg-surface">
              <div className="flex items-center gap-2 border-b border-line px-3 py-2">
                <span className="text-[13px] font-medium">이미지 목록</span>
                <span className="ml-auto text-[11px] text-faint">
                  선별 {images.filter((i) => i.favorite).length} / {images.length}
                </span>
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto p-2">
                <div className="grid grid-cols-3 gap-1.5">
                  {images.map((img, i) => (
                    <button
                      key={img.id}
                      draggable
                      onDragStart={(e) => {
                        setImagePathDrag(e, img.filePath)
                        e.dataTransfer.effectAllowed = 'copy'
                        e.dataTransfer.setData(
                          DRAG_MIME,
                          JSON.stringify({ filePath: img.filePath, sceneName: scene?.name ?? '' })
                        )
                      }}
                      onClick={() => setIndex(i)}
                      onDoubleClick={() =>
                        setReference({ filePath: img.filePath, sceneName: scene?.name ?? '' })
                      }
                      title="클릭: 보기 · 더블클릭: 기준 그림으로 · 드래그: 좌측 기준 영역"
                      className={cn(
                        'relative aspect-square overflow-hidden rounded-md border transition-colors',
                        i === index ? 'border-accent' : 'border-transparent hover:border-line',
                        img.favorite && 'ring-1 ring-amber-400/70'
                      )}
                    >
                      <img
                        src={
                          img.thumbnail
                            ? `data:image/webp;base64,${img.thumbnail}`
                            : imageUrl(img.filePath, imageRevisions[img.filePath])
                        }
                        className="h-full w-full object-cover"
                        draggable={false}
                        loading="lazy"
                        alt=""
                      />
                      {img.favorite && (
                        <Star
                          size={11}
                          className="absolute left-1 top-1 fill-amber-400 text-amber-400 drop-shadow"
                        />
                      )}
                      {img.gradePercent != null && (
                        <span className="pointer-events-none absolute bottom-1 right-1 inline-flex h-4 items-center rounded bg-surface/95 px-1 text-[10px] font-semibold tabular-nums text-accent ring-1 ring-line">
                          {colorLabel(img)}
                        </span>
                      )}
                    </button>
                  ))}
                </div>
                {loading && <p className="py-2 text-center text-[11px] text-faint">불러오는 중…</p>}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

/**
 * 내장 인페인트 — 현재 후보 이미지를 소스로 마스크를 칠해 부분 재생성.
 * 캔버스는 원본 해상도로 두고 CSS로만 축소 표시 (mask-editor와 동일 원리) + 되돌리기 지원.
 */
/** 선별 화면에서 지금 씬을 한 장 더 뽑는 버튼. 누른 만큼 즉시 생성 줄에 쌓이고, 대기 중인 장 수를 보여준다. */
function GenerateHereButton({
  live,
  onClick,
  inline = false
}: {
  live: number
  onClick: () => void
  inline?: boolean
}): React.JSX.Element {
  return (
    <Button
      size="sm"
      variant="tint"
      className={cn('gap-1.5', !inline && 'absolute right-2 top-1/2 -translate-y-1/2')}
      onClick={onClick}
      title="이 씬을 지금 설정으로 1장 더 생성해요. 누를 때마다 1장씩, 예약보다 먼저 뽑아요."
    >
      <ImagePlus size={14} /> 1장 생성
      {live > 0 && (
        <span className="rounded-full bg-accent/15 px-1.5 text-[11px] tabular-nums">{live}</span>
      )}
    </Button>
  )
}

function InpaintPanel({
  target,
  onCancel,
  onGenerate
}: {
  target: InpaintTarget
  onCancel: () => void
  onGenerate: (maskBase64: string, strength: number) => void | Promise<void>
}): React.JSX.Element {
  const { base64, width, height } = target
  const boxRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [brush, setBrush] = useState(40)
  const [erasing, setErasing] = useState(false)
  const [strength, setStrength] = useState(1)
  const [disp, setDisp] = useState({ w: 1, h: 1 })
  const drawing = useRef(false)
  const last = useRef<{ x: number; y: number } | null>(null)
  const undoStack = useRef<ImageData[]>([])
  const [canUndo, setCanUndo] = useState(false)

  // 가용 영역에 맞춰 표시 크기 계산 (원본 비율 유지, 업스케일 없음)
  useLayoutEffect(() => {
    function measure(): void {
      const el = boxRef.current
      if (!el) return
      const scale = Math.min(1, el.clientWidth / width, el.clientHeight / height)
      setDisp({
        w: Math.max(1, Math.round(width * scale)),
        h: Math.max(1, Math.round(height * scale))
      })
    }
    measure()
    const ro = new ResizeObserver(measure)
    if (boxRef.current) ro.observe(boxRef.current)
    return () => ro.disconnect()
  }, [width, height])

  function pos(e: React.PointerEvent): { x: number; y: number } {
    const rect = e.currentTarget.getBoundingClientRect()
    return {
      x: ((e.clientX - rect.left) / rect.width) * width,
      y: ((e.clientY - rect.top) / rect.height) * height
    }
  }

  function pushUndo(): void {
    const ctx = canvasRef.current?.getContext('2d')
    if (!ctx) return
    undoStack.current.push(ctx.getImageData(0, 0, width, height))
    if (undoStack.current.length > 20) undoStack.current.shift()
    setCanUndo(true)
  }

  function undo(): void {
    const snap = undoStack.current.pop()
    const ctx = canvasRef.current?.getContext('2d')
    if (ctx && snap) ctx.putImageData(snap, 0, 0)
    setCanUndo(undoStack.current.length > 0)
  }

  function paint(e: React.PointerEvent): void {
    const canvas = canvasRef.current
    if (!canvas || !drawing.current) return
    const ctx = canvas.getContext('2d')!
    const { x, y } = pos(e)
    const r = (brush / disp.w) * width
    ctx.globalCompositeOperation = erasing ? 'destination-out' : 'source-over'
    // 불투명하게 칠하고 캔버스 자체를 반투명(opacity-40)으로 — 겹칠수록 진해지는 문제 없이 뒤가 보인다
    ctx.strokeStyle = 'rgb(233, 94, 80)'
    ctx.fillStyle = 'rgb(233, 94, 80)'
    ctx.lineWidth = r * 2
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    if (last.current) {
      ctx.beginPath()
      ctx.moveTo(last.current.x, last.current.y)
      ctx.lineTo(x, y)
      ctx.stroke()
    }
    ctx.beginPath()
    ctx.arc(x, y, r, 0, Math.PI * 2)
    ctx.fill()
    ctx.globalCompositeOperation = 'source-over'
    last.current = { x, y }
  }

  function clear(): void {
    const canvas = canvasRef.current
    if (!canvas) return
    pushUndo()
    canvas.getContext('2d')!.clearRect(0, 0, width, height)
  }

  /** 전체 영역 설정 — 전체를 채운 뒤 지우개로 필요한 부분만 지우는 흐름 */
  function fillAll(): void {
    const canvas = canvasRef.current
    if (!canvas) return
    pushUndo()
    const ctx = canvas.getContext('2d')!
    ctx.globalCompositeOperation = 'source-over'
    ctx.fillStyle = 'rgb(233, 94, 80)'
    ctx.fillRect(0, 0, width, height)
  }

  /** 캔버스 → 흑백 RGB PNG (칠한 곳=흰색). hasAny=false면 아무것도 안 칠한 상태 */
  function exportMask(): { mask: string; hasAny: boolean } {
    const canvas = canvasRef.current!
    const ctx = canvas.getContext('2d')!
    const { data } = ctx.getImageData(0, 0, width, height)
    const out = document.createElement('canvas')
    out.width = width
    out.height = height
    const octx = out.getContext('2d')!
    const img = octx.createImageData(width, height)
    let hasAny = false
    for (let i = 0; i < data.length; i += 4) {
      const on = data[i + 3] > 20 ? 255 : 0
      if (on) hasAny = true
      img.data[i] = on
      img.data[i + 1] = on
      img.data[i + 2] = on
      img.data[i + 3] = 255
    }
    octx.putImageData(img, 0, 0)
    return { mask: out.toDataURL('image/png').split(',')[1], hasAny }
  }

  function handleGenerate(): void {
    const { mask, hasAny } = exportMask()
    if (!hasAny) {
      toast('다시 그릴 곳을 먼저 칠해 주세요', 'error')
      return
    }
    void onGenerate(mask, strength)
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 p-2">
        <div ref={boxRef} className="relative flex h-full w-full items-center justify-center">
          <div
            className="relative overflow-hidden rounded-md border border-line bg-paper"
            style={{ width: disp.w, height: disp.h }}
          >
            <img
              src={`data:image/png;base64,${base64}`}
              className="pointer-events-none absolute inset-0 h-full w-full select-none"
              draggable={false}
              alt=""
            />
            <canvas
              ref={canvasRef}
              width={width}
              height={height}
              className="absolute inset-0 h-full w-full cursor-crosshair opacity-40"
              style={{ touchAction: 'none' }}
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId)
                pushUndo()
                drawing.current = true
                last.current = null
                paint(e)
              }}
              onPointerMove={paint}
              onPointerUp={() => {
                drawing.current = false
                last.current = null
              }}
              onPointerLeave={() => {
                drawing.current = false
                last.current = null
              }}
            />
          </div>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-1.5 border-t border-line px-2 py-1.5">
        <Button
          size="sm"
          variant={erasing ? 'ghost' : 'default'}
          className="gap-1"
          onClick={() => setErasing(false)}
        >
          <Paintbrush size={14} /> 칠하기
        </Button>
        <Button
          size="sm"
          variant={erasing ? 'default' : 'ghost'}
          className="gap-1"
          onClick={() => setErasing(true)}
        >
          <Eraser size={14} /> 지우기
        </Button>
        <span className="ml-1 text-[12px] text-muted">붓 {brush}</span>
        <Slider
          className="w-28"
          min={8}
          max={120}
          step={2}
          value={[brush]}
          onValueChange={([v]) => setBrush(v)}
        />
        <Button size="sm" variant="ghost" className="gap-1" disabled={!canUndo} onClick={undo}>
          <Undo2 size={13} /> 되돌리기
        </Button>
        <Button size="sm" variant="ghost" className="gap-1" onClick={clear}>
          <RotateCcw size={13} /> 초기화
        </Button>
        <Button size="sm" variant="ghost" className="gap-1" onClick={fillAll}>
          <PaintBucket size={13} /> 전체 영역 설정
        </Button>
        <span className="ml-1 shrink-0 text-[12px] text-muted">강도 {strength.toFixed(2)}</span>
        <Slider
          className="w-24"
          min={0}
          max={1}
          step={0.01}
          value={[strength]}
          onValueChange={([v]) => setStrength(v)}
        />
        <div className="flex-1" />
        <Button size="sm" variant="ghost" onClick={onCancel}>
          닫기
        </Button>
        <Button
          size="sm"
          variant="accent"
          onClick={handleGenerate}
          title="이 이미지의 메타데이터 프롬프트 + 바이브/캐릭레퍼 + 기준 그림으로 생성"
        >
          생성
        </Button>
      </div>
    </div>
  )
}
