import { create } from 'zustand'
import type {
  GenerationRequest,
  HistoryItem,
  PromptParts,
  QueueStatus,
  V5UsageStatus
} from '@shared/types'
import { NAI_MODEL_V45_FULL } from '@shared/nai-models'
import { queueDoneAlert } from '../lib/completion-alert'
import { characterLimit, enabledCharacters, setCharacterModelSource } from './characters-store'
import { useVibesStore } from './refs-store'
import { toast } from './toast-store'

/**
 * UI 상태 전용 스토어 — persist 금지 (NAIS3 원칙).
 * 파라미터는 SQLite settings('main_params')에 저장/복원하고,
 * 큐/진행 상태의 진실 공급원은 메인 프로세스다 (이벤트 구독만).
 */

let anlasRetry: ReturnType<typeof setTimeout> | undefined

export const DEFAULT_REQUEST: GenerationRequest = {
  prompt: '',
  negativePrompt: '',
  model: NAI_MODEL_V45_FULL,
  width: 832,
  height: 1216,
  steps: 28,
  cfgScale: 5,
  cfgRescale: 0,
  sampler: 'k_euler_ancestral',
  noiseSchedule: 'karras',
  seed: -1, // -1 = 랜덤
  variety: false,
  qualityToggle: true,
  transparentBackground: false,
  ucPreset: 0,
  characterPrompts: [],
  useCoords: false
}

export function mergePromptParts(parts: PromptParts): string {
  return [parts.base, parts.additional, parts.detail].filter((p) => p.trim()).join(', ')
}

function withoutTransientSource(request: GenerationRequest): GenerationRequest {
  const rest = { ...request }
  delete rest.source
  return rest
}

interface GenerationState {
  request: GenerationRequest
  seedLocked: boolean
  batchCount: number
  promptSplitEnabled: boolean
  /** paper | tablet | scroll | opus — Anlas 추정용 */
  subscriptionTier: string | null
  setSubscriptionTier: (tier: string) => void
  anlasBalance: number | null
  v5Usage: V5UsageStatus | null
  refreshAnlas: () => Promise<void>
  queue: QueueStatus | null
  setAccelerationEnabled: (enabled: boolean) => Promise<void>
  /** 진행 중 미리보기 (data URL 아님, base64) */
  previewPng: string | null
  progress: { stepIx: number; totalSteps: number } | null
  /** 현재 생성 시작 시각(ms). ETA 계산용 */
  genStartAt: number | null
  /** 최근 생성들의 평균 소요 시간(ms). 이전 기록 기반 예상 시간 */
  avgDurationMs: number | null
  /** 중앙에 표시할 이미지 (완성작 파일 경로) */
  viewingFilePath: string | null
  /** 생성 중 유저가 클릭해 고정한 보기 — 스트리밍보다 우선 표시 */
  viewPinned: boolean
  history: HistoryItem[]
  historyTotal: number
  /** 제자리 수정된 이미지의 캐시 무효화 키 (파일 경로 → 수정 시각). */
  imageRevisions: Record<string, number>

  patchRequest: (patch: Partial<GenerationRequest>) => void
  setSeedLocked: (locked: boolean) => void
  setBatchCount: (count: number) => void
  setPromptSplitEnabled: (enabled: boolean) => void
  patchPromptParts: (patch: Partial<PromptParts>) => void
  /** main_params까지 불러왔는지 — 그 전의 request는 DEFAULT_REQUEST라 프리셋에 자동 저장하면 안 된다 */
  hydrated: boolean
  hydrate: () => Promise<void>
  // 큐에 실제로 들어갔는지 돌려준다 (인페인트 확정 시 소스 정리 판단용)
  generate: () => Promise<boolean>
  cancelAll: () => Promise<void>
  refreshHistory: () => Promise<void>
  view: (filePath: string | null) => void
  /** i2i/인페인트 소스 설정·해제 */
  source: {
    imageBase64: string
    maskBase64?: string
    width: number
    height: number
    sourceFilePath?: string
  } | null
  setSource: (
    source: {
      imageBase64: string
      maskBase64?: string
      width: number
      height: number
      sourceFilePath?: string
    } | null
  ) => void
  /** 인페인트 마스크 에디터 대상 (전역 — 어디서든 우클릭으로 열 수 있게). null=닫힘 */
  inpaintTarget: { base64: string; width: number; height: number; sourceFilePath?: string } | null
  startInpaintFromPath: (filePath: string) => Promise<void>
  /** base64 이미지로 바로 인페인트 시작 (디렉터 등 파일 경로가 없는 소스용) */
  startInpaintFromImage: (base64: string, width: number, height: number) => void
  confirmInpaint: (maskBase64: string, strength?: number) => void
  cancelInpaint: () => void
}

export const useGenerationStore = create<GenerationState>((set, get) => ({
  request: DEFAULT_REQUEST,
  hydrated: false,
  seedLocked: localStorage.getItem('seed_locked') === '1',
  batchCount: Number(localStorage.getItem('batch_count')) || 1,
  promptSplitEnabled: false,
  subscriptionTier: null,
  setSubscriptionTier: (tier) => {
    set({ subscriptionTier: tier })
    void window.nais.invoke('settings:set', { key: 'nai_tier', value: tier })
  },
  anlasBalance: null,
  v5Usage: null,
  refreshAnlas: async () => {
    // 잔액과 함께 구독 tier도 갱신 (무료 판정이 최신 tier를 쓰도록)
    const { anlas, tier, v5Usage } = await window.nais.invoke('nai:balance', undefined)
    if (anlas === null && !v5Usage) {
      // 토큰이 있는데 조회만 실패했으면(네트워크 등) 보이던 잔액을 지우지 않고 1분 뒤 다시 묻는다 —
      // 지우면 머리줄 게이지가 사라지고, 다음 생성이 끝날 때까지 다시 안 잡혔다
      const { hasToken } = await window.nais.invoke('nai:tokenStatus', undefined)
      if (hasToken) {
        clearTimeout(anlasRetry)
        anlasRetry = setTimeout(() => void get().refreshAnlas(), 60_000)
        return
      }
    }
    set({ anlasBalance: anlas, v5Usage })
    if (tier) {
      set({ subscriptionTier: tier })
      void window.nais.invoke('settings:set', { key: 'nai_tier', value: tier })
    }
  },
  queue: null,
  setAccelerationEnabled: async (enabled) => {
    const queue = await window.nais.invoke('acceleration:set', { enabled })
    set({ queue })
  },
  previewPng: null,
  progress: null,
  genStartAt: null,
  avgDurationMs: Number(localStorage.getItem('gen_avg_ms')) || null,
  viewingFilePath: null,
  viewPinned: false,
  history: [],
  historyTotal: 0,
  imageRevisions: {},

  patchRequest: (patch) => {
    const request = withoutTransientSource({ ...get().request, ...patch })
    set({ request })
    // 편집도 즉시 영속(디바운스) — 생성 안 하고 재시작해도 롤백되지 않게
    persistParams(request)
  },
  setSeedLocked: (seedLocked) => {
    // 시드가 -1(랜덤)인 채로 잠그면 아무것도 고정되지 않음 — 잠그는 순간 시드를 확정
    if (seedLocked && get().request.seed < 0) {
      get().patchRequest({ seed: randomSeed() })
    }
    set({ seedLocked })
    localStorage.setItem('seed_locked', seedLocked ? '1' : '0')
  },
  setBatchCount: (batchCount) => {
    const clamped = Math.max(1, Math.min(99, batchCount))
    set({ batchCount: clamped })
    localStorage.setItem('batch_count', String(clamped))
  },
  setPromptSplitEnabled: (promptSplitEnabled) => {
    const request = get().request
    const existingParts = request.promptParts
    const promptParts =
      existingParts && mergePromptParts(existingParts) === request.prompt
        ? existingParts
        : ({ base: request.prompt, additional: '', detail: '' } satisfies PromptParts)
    set({ promptSplitEnabled, request: { ...request, promptParts } })
    void window.nais.invoke('settings:set', {
      key: 'prompt_split_enabled',
      value: promptSplitEnabled ? '1' : '0'
    })
    persistParams({ ...request, promptParts })
  },
  patchPromptParts: (patch) => {
    const prev = get().request.promptParts ?? {
      base: get().request.prompt,
      additional: '',
      detail: ''
    }
    const promptParts = { ...prev, ...patch }
    get().patchRequest({ promptParts, prompt: mergePromptParts(promptParts) })
  },

  hydrate: async () => {
    const { value: tier } = await window.nais.invoke('settings:get', { key: 'nai_tier' })
    if (tier) set({ subscriptionTier: tier })
    const { value: split } = await window.nais.invoke('settings:get', {
      key: 'prompt_split_enabled'
    })
    set({ promptSplitEnabled: split === '1' })
    const { value } = await window.nais.invoke('settings:get', { key: 'main_params' })
    if (value) {
      try {
        set({ request: withoutTransientSource({ ...DEFAULT_REQUEST, ...JSON.parse(value) }) })
      } catch {
        // 손상된 저장값은 기본값으로
      }
    }
    set({ hydrated: true })
    const queue = await window.nais.invoke('queue:status', undefined)
    set({ queue })
    await get().refreshHistory()
    void get().refreshAnlas()
  },

  generate: async () => {
    const { request, seedLocked, batchCount, promptSplitEnabled } = get()
    const seed = seedLocked && request.seed >= 0 ? request.seed : randomSeed()
    const baseRequest = withoutTransientSource({ ...request, seed })
    // 3분할 꺼진 상태로 뽑은 이미지에 promptParts 메타데이터가 담기면 안 됨
    if (!promptSplitEnabled) delete baseRequest.promptParts
    // 캐릭터는 라이브러리의 enabled 카드에서 구성 (리스트 순서 = v4 use_order 순서)
    // V5에서 켠 캐릭터가 V4.5 상한(6명)을 넘은 채 모델을 바꾸면 그대로 보내져 NAI가 거절했다
    const limit = characterLimit()
    if (enabledCharacters().length > limit) {
      toast(
        `이 모델은 캐릭터를 ${limit}명까지 보낼 수 있어요. 캐릭터 창에서 ${enabledCharacters().length - limit}명을 꺼 주세요`,
        'error'
      )
      return false
    }
    const characterPrompts = enabledCharacters().map((c) => ({
      prompt: c.prompt,
      negativePrompt: c.negativePrompt,
      center: c.center,
      enabled: true as const
    }))
    const src = get().source
    const finalRequest = {
      ...baseRequest,
      characterPrompts,
      source: src
        ? {
            imageBase64: src.imageBase64,
            maskBase64: src.maskBase64,
            // i2i 기본 strength/noise (파라미터 다이얼로그에서 조정 예정)
            strength: request.i2iStrength ?? 0.7,
            noise: request.i2iNoise ?? 0,
            ...(src.sourceFilePath ? { sourceFilePath: src.sourceFilePath } : {})
          }
        : undefined,
      // i2i는 소스 이미지 해상도를 따른다
      ...(src ? { width: src.width, height: src.height } : {})
    }
    if (!seedLocked) set({ request: baseRequest })

    void window.nais.invoke('settings:set', {
      key: 'main_params',
      value: JSON.stringify(baseRequest)
    })
    set({ previewPng: null, progress: null, viewingFilePath: null })
    const result = await window.nais.invoke('queue:enqueue', {
      request: finalRequest,
      count: batchCount
    })
    if (result.blockedReason === 'busy' || result.blockedReason === 'pending') {
      // 계정이 모두 생성 중이거나 씬 예약이 남아 있어도 메인 생성은 거절하지 않는다.
      // 누른 순서대로 바로 뽑기 줄에 넣어, 계정이 비는 대로 이어서 뽑는다 (씬 예약보다 먼저).
      // 예약에도 들어갔는지 돌려준다 — 실패하면 호출 쪽(인페인트)이 소스를 유지한다
      let enqueued = false
      for (let i = 0; i < batchCount; i++) {
        const seed = i === 0 ? finalRequest.seed : (finalRequest.seed + i) % 4294967296
        const quick = await window.nais.invoke('queue:enqueueQuick', {
          request: i === 0 ? finalRequest : { ...finalRequest, seed }
        })
        if (quick.blockedReason) {
          toast(enqueueBlockedMessage(quick.blockedReason), 'info')
          break
        }
        enqueued = true
      }
      return enqueued
    }
    if (result.blockedReason) {
      toast(enqueueBlockedMessage(result.blockedReason), 'info')
      return false
    }
    return true
  },

  cancelAll: async () => {
    const queue = get().queue
    if (!queue) return
    const ids = queue.items
      .filter((i) => i.state === 'pending' || i.state === 'generating')
      .map((i) => i.id)
    await window.nais.invoke('queue:cancel', { ids })
  },

  refreshHistory: async () => {
    const { items, total } = await window.nais.invoke('images:list', { limit: 60, offset: 0 })
    set({ history: items, historyTotal: total })
  },

  // 생성 중에 유저가 다른 이미지를 클릭하면 "고정 보기" — 스트리밍이 화면을 덮지 않는다 (B11)
  view: (viewingFilePath) => {
    const active =
      get().queue?.items.some((i) => i.state === 'pending' || i.state === 'generating') ?? false
    set({ viewingFilePath, viewPinned: viewingFilePath != null && active })
  },
  source: null,
  setSource: (source) =>
    set({
      source,
      inpaintTarget: null,
      request: withoutTransientSource(get().request)
    }),
  inpaintTarget: null,
  startInpaintFromPath: async (filePath) => {
    const res = await window.nais.invoke('images:readForSource', { filePath })
    if ('error' in res) {
      toast(res.error, 'error')
      return
    }
    set({
      inpaintTarget: {
        base64: res.base64,
        width: res.width,
        height: res.height,
        sourceFilePath: filePath
      }
    })
  },
  startInpaintFromImage: (base64, width, height) =>
    set({ inpaintTarget: { base64, width, height } }),
  confirmInpaint: (maskBase64, strength) => {
    const t = get().inpaintTarget
    if (!t) return
    // 인페인트 기본 strength 1.0 / noise 0 (NAI 웹)
    set({
      request: { ...get().request, i2iStrength: strength ?? 1, i2iNoise: 0 },
      source: {
        imageBase64: t.base64,
        maskBase64,
        width: t.width,
        height: t.height,
        sourceFilePath: t.sourceFilePath
      },
      inpaintTarget: null
    })
  },
  cancelInpaint: () => set({ inpaintTarget: null })
}))

// 캐릭터 상한(V4.5 6명·V5 32명)은 지금 고른 모델을 따른다
setCharacterModelSource(() => useGenerationStore.getState().request.model)

/** 히스토리/파일에서 i2i 소스 설정 (마스크 없이). filePath 또는 base64+크기 */
export async function setI2iSource(filePath: string): Promise<void> {
  const res = await window.nais.invoke('images:readForSource', { filePath })
  if ('error' in res) {
    toast(res.error, 'error')
    return
  }
  useGenerationStore.getState().setSource({
    imageBase64: res.base64,
    width: res.width,
    height: res.height,
    sourceFilePath: filePath
  })
}

export function randomSeed(): number {
  return Math.floor(Math.random() * 4294967295)
}

export function enqueueBlockedMessage(reason: 'no-account' | 'pending' | 'busy'): string {
  if (reason === 'no-account') return '설정에서 NAI 계정 토큰을 먼저 등록해주세요'
  if (reason === 'pending') return '예약된 이미지가 남아 있어 새 작업을 추가할 수 없어요'
  return '사용 가능한 모든 계정이 이미 생성 중이에요'
}

/** 파라미터를 settings('main_params')에 디바운스 저장 (편집 중 매 키 입력마다 쓰지 않도록) */
let persistTimer: ReturnType<typeof setTimeout> | undefined
let pendingParams: GenerationRequest | null = null
function persistParams(request: GenerationRequest): void {
  pendingParams = request
  clearTimeout(persistTimer)
  persistTimer = setTimeout(flushParams, 400)
}
function flushParams(): void {
  clearTimeout(persistTimer)
  if (!pendingParams) return
  void window.nais.invoke('settings:set', {
    key: 'main_params',
    value: JSON.stringify(withoutTransientSource(pendingParams))
  })
  pendingParams = null
}
// 프리셋 전환 직후 종료·새로고침하면 활성 프리셋(localStorage, 즉시 저장)과 main_params가 어긋나
// 다음 시작 때 직전 프리셋 값이 새 활성 프리셋에 자동 저장된다
if (typeof window !== 'undefined') window.addEventListener('beforeunload', flushParams)

/** 메인 프로세스 이벤트 구독 — 앱 시작 시 1회 */
export function bindGenerationEvents(): () => void {
  // 생성 소요 시간 추적 (id별 시작 시각 → 완료 시 평균 갱신)
  const startTimes = new Map<string, number>()
  // 완료 알림용 — 배치 시작 시점의 누적 done/failed 스냅샷
  let batchBaseDone = 0
  let batchBaseFailed = 0

  // 실패 토스트 합치기 — 배치가 통째로 막히면(예: rate-limit) 장마다 토스트가 쏟아지므로
  // 짧은 창으로 모아 한 번만 알린다. 동일 사유면 개수만, 사유가 여러 개면 종류 수를 표기.
  const failBuffer: string[] = []
  let failTimer: ReturnType<typeof setTimeout> | undefined
  const flushFailures = (): void => {
    const errs = failBuffer.splice(0)
    if (errs.length === 0) return
    const uniq = [...new Set(errs)]
    if (errs.length === 1) toast(errs[0], 'error')
    else if (uniq.length === 1) toast(`${errs.length}장 생성 실패 — ${uniq[0]}`, 'error')
    else toast(`${errs.length}장 생성 실패 (사유 ${uniq.length}종)`, 'error')
  }
  const reportFailure = (msg: string): void => {
    failBuffer.push(msg)
    clearTimeout(failTimer)
    failTimer = setTimeout(flushFailures, 500)
  }
  // 전이성 오류로 자동 재시도가 시작되면 배치당 한 번만 안내
  let retryNoticeShown = false

  const offQueue = window.nais.on('queue:changed', (queue) => {
    const prev = useGenerationStore.getState().queue
    const prevStates = new Map(prev?.items.map((i) => [i.id, i.state]))

    // 새로 'generating'이 된 항목의 시작 시각 기록
    for (const item of queue.items) {
      if (item.state === 'generating' && prevStates.get(item.id) !== 'generating') {
        startTimes.set(item.id, Date.now())
      }
    }
    // 현재 생성 중 항목의 시작 시각(ETA용)
    const gen = queue.items.find((i) => i.state === 'generating')
    const genStartAt = gen ? (startTimes.get(gen.id) ?? Date.now()) : null

    // 완료된 항목의 소요 시간으로 평균(EMA) 갱신
    let avg = useGenerationStore.getState().avgDurationMs
    for (const item of queue.items) {
      if (item.state === 'done' && prevStates.get(item.id) !== 'done') {
        const start = startTimes.get(item.id)
        if (start) {
          const d = Date.now() - start
          if (d > 500 && d < 600000) avg = avg == null ? d : Math.round(avg * 0.7 + d * 0.3)
        }
      }
      if (item.state !== 'generating' && item.state !== 'pending') startTimes.delete(item.id)
    }
    if (avg !== useGenerationStore.getState().avgDurationMs && avg != null) {
      localStorage.setItem('gen_avg_ms', String(avg))
    }

    useGenerationStore.setState({ queue, genStartAt, avgDurationMs: avg })
    // 새로 실패한 항목은 토스트로 알림 (여러 장 동시 실패는 합쳐서 한 번만)
    const prevFailed = new Set(prev?.items.filter((i) => i.state === 'failed').map((i) => i.id))
    for (const item of queue.items) {
      if (item.state === 'failed' && !prevFailed.has(item.id)) {
        reportFailure(item.error ?? '생성 실패')
      }
    }
    // 전이성 오류로 자동 재시도 중이면 배치당 한 번만 안내 (에러 토스트 대신)
    if (queue.items.some((i) => i.retrying) && !retryNoticeShown) {
      retryNoticeShown = true
      toast('요청이 몰려서 잠시 뒤 다시 시도해요', 'info')
    }
    // 방금 완료된 항목이 있으면 히스토리 갱신 + 중앙에 표시 (고정 보기 중엔 보기 유지)
    const prevDone = new Set(prev?.items.filter((i) => i.state === 'done').map((i) => i.id))
    const newlyDone = queue.items.find((i) => i.state === 'done' && !prevDone.has(i.id))
    if (newlyDone?.filePath) {
      const pinned = useGenerationStore.getState().viewPinned
      useGenerationStore.setState(
        pinned
          ? { previewPng: null, progress: null }
          : { viewingFilePath: newlyDone.filePath, previewPng: null, progress: null }
      )
    }
    // 큐가 다 끝나면 고정 해제
    const stillActive = queue.items.some((i) => i.state === 'pending' || i.state === 'generating')
    if (!stillActive && useGenerationStore.getState().viewPinned) {
      useGenerationStore.setState({ viewPinned: false })
    }
    // 취소·실패로 끝나면 완료 때처럼 지우지 않아 반쯤 그려진 미리보기와 진행 값이 화면에 남았다
    if (!stillActive) {
      const st = useGenerationStore.getState()
      if (st.previewPng !== null || st.progress !== null)
        useGenerationStore.setState({ previewPng: null, progress: null })
    }
    // 배치(활성→소진) 단위 완료 알림 — 큐 items는 세션 내내 누적되므로 배치 시작 시점 기준 델타로 계산
    const prevActive =
      prev?.items.some((i) => i.state === 'pending' || i.state === 'generating') ?? false
    if (!prevActive && stillActive) {
      batchBaseDone = queue.counts.done
      batchBaseFailed = queue.counts.failed
      retryNoticeShown = false // 새 배치 — 재시도 안내 다시 허용
    } else if (prevActive && !stillActive) {
      const done = queue.counts.done - batchBaseDone
      const failed = queue.counts.failed - batchBaseFailed
      if (done + failed > 0) void queueDoneAlert(done, failed)
    }
  })
  const offProgress = window.nais.on('generation:progress', (e) => {
    const active = useGenerationStore
      .getState()
      .queue?.items.some(
        (item) => item.id === e.id && (item.state === 'pending' || item.state === 'generating')
      )
    if (!active) return

    useGenerationStore.setState({
      progress: { stepIx: e.stepIx, totalSteps: e.totalSteps },
      ...(e.previewPng ? { previewPng: e.previewPng } : {})
    })
  })
  const offImage = window.nais.on('images:added', (item) => {
    const state = useGenerationStore.getState()
    useGenerationStore.setState({
      history: [item, ...state.history.filter((old) => old.id !== item.id)].slice(0, 60),
      historyTotal: state.historyTotal + 1
    })
  })
  const offImageUpdated = window.nais.on(
    'images:updated',
    ({ filePath, thumbnail, revision, gradePercent, matchPercent, gradeHasOriginal }) => {
      const state = useGenerationStore.getState()
      useGenerationStore.setState({
        history: state.history.map((item) =>
          item.filePath === filePath
            ? {
                ...item,
                thumbnail,
                ...(gradePercent !== undefined ? { gradePercent } : {}),
                ...(matchPercent !== undefined ? { matchPercent } : {}),
                ...(gradeHasOriginal !== undefined ? { gradeHasOriginal } : {})
              }
            : item
        ),
        imageRevisions: { ...state.imageRevisions, [filePath]: revision }
      })
    }
  )
  const offAnlas = window.nais.on('anlas:balance', ({ anlas, v5Usage }) => {
    useGenerationStore.setState({
      anlasBalance: anlas,
      ...(v5Usage !== undefined ? { v5Usage } : {})
    })
  })
  // 바이브 인코딩 완료 시 목록 재로드 → 카드의 인코딩 표시 갱신
  const offVibes = window.nais.on('vibes:encoded', () => {
    void useVibesStore.getState().load()
  })
  return () => {
    offQueue()
    offProgress()
    offImage()
    offImageUpdated()
    offAnlas()
    offVibes()
  }
}
