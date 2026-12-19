import { isV5Model } from '../../shared/nai-models'
import { EventEmitter } from 'events'
import { randomUUID } from 'crypto'
import type {
  GenerationRequest,
  QueueEnqueueBlockedReason,
  QueueEnqueueResult,
  QueueItem,
  QueueStatus
} from '../../shared/types'

/** 재시도 대상 HTTP 상태 — 전이성(rate-limit/서버 일시 오류)만. 4xx 클라이언트 오류는 제외 */
const RETRYABLE_STATUS = new Set([408, 429, 500, 502, 503, 504])
const MAX_RETRIES = 3
const RETRY_BASE_MS = 2000
const RETRY_MAX_MS = 20000

export class AccountPausedError extends Error {
  constructor(
    message: string,
    public readonly retryAfterMs = 60000,
    public readonly force = false,
    public readonly v5Only = false
  ) {
    super(message)
    this.name = 'AccountPausedError'
  }
}

export interface GenerationAccount {
  id: string
  name: string
  token: string
}

export interface GenerationQueueOptions {
  refreshAccountRemaining?: (account: GenerationAccount) => Promise<unknown>
  getAccountRemaining?: (id: string) => number | undefined
  getAccounts?: () => GenerationAccount[]
  accelerationAvailable?: boolean
  isAccelerationEnabled?: () => boolean
  /** 가속 모드에서 쓰지 않을 계정 id (설정 > NAI 계정의 체크박스) */
  getAccelerationExcluded?: () => string[]
  isAnlasSpendingEnabled?: () => boolean
}

interface InternalQueueItem extends QueueItem {
  /** 묶음이 접수될 때 확정한 작업자 집합. 토큰은 담지 않는다. */
  allowedAccountIds: string[]
  /** 씬 예약에서 넘어온 항목 — 취소되면 그 씬 예약으로 1장 돌려준다 */
  reservation?: boolean
}

/** 취소로 씬에 돌려줄 예약 수 */
export interface ReturnedReservation {
  sceneId: number
  count: number
}

type GenerateFn = (
  request: GenerationRequest,
  id: string,
  signal: AbortSignal,
  account: GenerationAccount
) => Promise<string>

/**
 * 메인 프로세스 상주 생성 스케줄러.
 * - 기본 모드: 첫 계정 하나만 써서 기존 직렬 큐와 동일하게 동작
 * - 가속 모드: 계정마다 동시 요청 1개를 허용하고, 빈 계정이 다음 pending을 가져감
 * - 이미 pending이 남은 동안에는 새 묶음을 받지 않아 씬 대량 생성 사이에 작업이 끼지 않음
 */
export class GenerationQueue extends EventEmitter {
  // 화면은 끝난 항목의 id·상태만 본다 (누적 수는 counts). 500개를 싣고 다니면 알림 한 번이 1.5MB였다.
  private static readonly MAX_TERMINAL_ITEMS = 120
  private items = new Map<string, InternalQueueItem>()
  private controllers = new Map<string, AbortController>()
  private activeAccounts = new Map<string, string>()
  private coolingAccounts = new Set<string>()
  private blockedAccounts = new Set<string>()
  private pausedAccounts = new Map<string, { reason: string; retryAt: number; force: boolean }>()
  private v5Paused = new Map<string, { reason: string; retryAt: number }>()
  private readonly refreshRemaining: GenerationQueueOptions['refreshAccountRemaining']
  private lastRestRefresh = new Map<string, number>()
  private restTimer?: ReturnType<typeof setTimeout>
  private readonly getRemaining: GenerationQueueOptions['getAccountRemaining']
  private v5Cooldown = new Map<string, ReturnType<typeof setTimeout>>()
  private pauseTimer?: ReturnType<typeof setTimeout>
  private delayMs = 600
  private resetVersion = 0
  private roundRobinIndex = 0
  private pumping = false
  private terminalCounts = { done: 0, failed: 0, cancelled: 0 }
  private returnedReservations = new Map<number, number>()
  private readonly getAccounts: () => GenerationAccount[]
  private readonly accelerationAvailable: boolean
  private readonly isAccelerationEnabled: () => boolean
  private readonly getAccelerationExcluded: () => string[]
  private readonly isAnlasSpendingEnabled: () => boolean

  constructor(
    private readonly generate: GenerateFn,
    options: GenerationQueueOptions = {}
  ) {
    super()
    // 기존 단위 테스트와 단일 계정 소비자는 옵션 없이도 정확히 직렬 동작한다.
    this.refreshRemaining = options.refreshAccountRemaining
    this.getRemaining = options.getAccountRemaining
    this.getAccounts =
      options.getAccounts ?? (() => [{ id: 'default', name: '계정 1', token: 'default' }])
    this.accelerationAvailable = options.accelerationAvailable ?? false
    this.isAccelerationEnabled = options.isAccelerationEnabled ?? (() => false)
    this.getAccelerationExcluded = options.getAccelerationExcluded ?? (() => [])
    this.isAnlasSpendingEnabled = options.isAnlasSpendingEnabled ?? (() => true)
  }

  enqueue(request: GenerationRequest, count: number): string[] {
    return this.tryEnqueue(request, count).ids
  }

  tryEnqueue(request: GenerationRequest, count: number): QueueEnqueueResult {
    const requests: GenerationRequest[] = []
    for (let i = 0; i < count; i++) {
      requests.push(i === 0 ? request : { ...request, seed: (request.seed + i) % 4294967296 })
    }
    return this.enqueueRequests(requests)
  }

  enqueueMany(requests: GenerationRequest[]): string[] {
    return this.tryEnqueueMany(requests).ids
  }

  /** reservation: 씬 예약을 넘긴 묶음 — 취소된 항목은 'reservationsReturned'로 씬에 돌려준다 */
  tryEnqueueMany(
    requests: GenerationRequest[],
    options: { reservation?: boolean } = {}
  ): QueueEnqueueResult {
    return this.enqueueRequests(requests, options.reservation === true)
  }

  /**
   * 바로 뽑기 한 장. 남은 예약이 있어도 받고, 빈 계정은 예약보다 이것부터 가져간다.
   * 바로 뽑기끼리는 들어온 순서대로 나간다.
   */
  tryEnqueueQuick(request: GenerationRequest): QueueEnqueueResult {
    const accounts = this.accountsForNewBatch()
    if (accounts.length === 0) return { ids: [], blockedReason: 'no-account' }
    const id = randomUUID()
    this.items.set(id, {
      id,
      state: 'pending',
      request,
      priority: true,
      allowedAccountIds: accounts.map((account) => account.id)
    })
    this.emitChanged()
    this.pump()
    return { ids: [id] }
  }

  private enqueueRequests(requests: GenerationRequest[], reservation = false): QueueEnqueueResult {
    if (requests.length === 0) return { ids: [] }
    const accounts = this.accountsForNewBatch()
    const blockedReason = this.blockedReason(accounts, requests)
    if (blockedReason) return { ids: [], blockedReason }

    const allowedAccountIds = accounts.map((account) => account.id)
    const ids: string[] = []
    for (const request of requests) {
      const id = randomUUID()
      this.items.set(id, {
        id,
        state: 'pending',
        request,
        allowedAccountIds: [...allowedAccountIds],
        ...(reservation && request.sceneId !== undefined ? { reservation: true } : {})
      })
      ids.push(id)
    }
    // 소비자는 첫 changed에서 묶음 전체가 pending인 원자적 스냅샷을 받는다.
    this.emitChanged()
    this.pump()
    return { ids }
  }

  cancel(ids: string[]): void {
    for (const id of ids) {
      const item = this.items.get(id)
      if (item?.state === 'pending') {
        this.markTerminal(item, 'cancelled')
        this.releaseHeavyFields(item)
      } else if (item?.state === 'generating') {
        this.controllers.get(id)?.abort()
      }
    }
    this.pruneTerminalItems()
    this.flushReturnedReservations()
    this.emitChanged()
    this.pump()
  }

  /** 삭제되는 씬에 연결된 pending/generating 항목을 한 번에 취소한다 (예약은 돌려주지 않는다). */
  cancelScenes(sceneIds: number[]): void {
    if (sceneIds.length === 0) return
    this.forgetReservations(sceneIds)
    const targets = new Set(sceneIds)
    const ids = [...this.items.values()]
      .filter((item) => item.request.sceneId !== undefined && targets.has(item.request.sceneId))
      .map((item) => item.id)
    this.cancel(ids)
  }

  /**
   * 씬이 지워지거나 통째로 바뀌면(프리셋 삭제, 백업 복원) 그 씬 예약 출처를 잊는다 —
   * 나중에 취소해도 같은 번호를 다시 받은 다른 씬에 예약이 붙지 않게. sceneIds가 없으면 전부.
   */
  forgetReservations(sceneIds?: number[]): void {
    const targets = sceneIds ? new Set(sceneIds) : null
    for (const item of this.items.values()) {
      if (!item.reservation) continue
      if (!targets || (item.request.sceneId !== undefined && targets.has(item.request.sceneId)))
        delete item.reservation
    }
  }

  reset(): void {
    this.resetVersion++
    for (const controller of this.controllers.values()) controller.abort()
    for (const item of this.items.values()) this.releaseHeavyFields(item)
    this.controllers.clear()
    this.activeAccounts.clear()
    this.coolingAccounts.clear()
    this.blockedAccounts.clear()
    for (const timer of this.v5Cooldown.values()) clearTimeout(timer)
    this.v5Cooldown.clear()
    this.v5Paused.clear()
    clearTimeout(this.restTimer)
    this.pausedAccounts.clear()
    clearTimeout(this.pauseTimer)
    this.items.clear()
    this.terminalCounts = { done: 0, failed: 0, cancelled: 0 }
    this.emitChanged()
  }

  setDelayMs(ms: number): void {
    this.delayMs = ms
  }

  /** 계정 추가/삭제 또는 가속 토글 뒤 UI와 대기열을 즉시 다시 계산한다. */
  refreshConfiguration(): void {
    if (this.isAnlasSpendingEnabled()) {
      for (const [id, state] of this.pausedAccounts)
        if (!state.force) this.pausedAccounts.delete(id)
    }
    // 401·402·403으로 막은 계정은 토큰을 바꾸거나(같은 id로 저장된다) 계정을 고친 뒤 다시 써 본다.
    // 지우지 않으면 앱을 다시 켜기 전까지 새 생성이 'busy'로 거절된다.
    this.blockedAccounts.clear()
    this.emitChanged()
    this.pump()
  }

  refreshUsage(): void {
    this.emitChanged()
    this.pump()
  }

  // 생성 중이거나 기본 지연 중인 계정도 평균에 포함한다.
  private balance(accounts: GenerationAccount[]): Map<string, number> {
    const gaps = new Map<string, number>()
    if (!this.accelerationEnabled() || !this.getRemaining) return gaps
    let sum = 0
    for (const { id } of accounts) {
      if (this.blockedAccounts.has(id) || this.pausedAccounts.has(id) || this.v5Paused.has(id))
        continue
      const value = this.getRemaining(id)
      if (value === undefined || !Number.isFinite(value)) continue
      gaps.set(id, value)
      sum += value
    }
    if (!gaps.size) return gaps
    const mean = sum / gaps.size
    for (const [id, value] of gaps) gaps.set(id, mean - value)
    return gaps
  }

  // 접수 뒤 계정 구성이 바뀌어도 실제 할당 대상 전부를 쉬게 하지는 않는다.
  private canRest(
    allowed: string[],
    accounts: GenerationAccount[],
    gaps: Map<string, number>
  ): boolean {
    return accounts.some(
      ({ id }) =>
        allowed.includes(id) &&
        !this.blockedAccounts.has(id) &&
        !this.pausedAccounts.has(id) &&
        !this.v5Paused.has(id) &&
        (gaps.get(id) ?? 0) <= 30
    )
  }

  private resting(accounts: GenerationAccount[], gaps: Map<string, number>): GenerationAccount[] {
    const candidates = accounts.filter(
      (a) => this.isAccountIdle(a.id) && (gaps.get(a.id) ?? 0) > 30
    )
    if (!candidates.length) return []
    const ids = new Set<string>()
    for (const item of this.items.values()) {
      if (item.state !== 'pending' || !isV5Model(item.request.model)) continue
      const allowed = this.effectiveAllowed(item)
      if (this.canRest(allowed, accounts, gaps))
        for (const a of candidates) if (allowed.includes(a.id)) ids.add(a.id)
      if (ids.size === candidates.length) break
    }
    return candidates.filter((a) => ids.has(a.id))
  }

  private scheduleRestRefresh(): void {
    clearTimeout(this.restTimer)
    if (!this.refreshRemaining || !this.accelerationEnabled() || !this.nextPending()) return
    const accounts = this.getAccounts().filter((a) => a.id && a.token.trim())
    const gaps = this.balance(this.usableAccounts(accounts))
    const now = Date.now(),
      version = this.resetVersion
    let wait = Infinity
    for (const account of this.resting(accounts, gaps)) {
      const last = this.lastRestRefresh.get(account.id) ?? -Infinity
      if (now - last >= 120000) {
        this.lastRestRefresh.set(account.id, now)
        void this.refreshRemaining(account)
          .then(() => {
            if (version === this.resetVersion) this.refreshUsage()
          })
          .catch(() => undefined)
      }
      wait = Math.min(wait, 120000 - (now - this.lastRestRefresh.get(account.id)!))
    }
    if (Number.isFinite(wait)) {
      this.restTimer = setTimeout(() => this.refreshUsage(), wait)
      this.restTimer.unref?.()
    }
  }

  private expirePauses(): void {
    for (const pauses of [this.pausedAccounts, this.v5Paused]) {
      for (const [id, state] of pauses) if (state.retryAt <= Date.now()) pauses.delete(id)
    }
  }

  private quotaWaiting(item: InternalQueueItem): boolean {
    return (
      this.v5Paused.size > 0 &&
      isV5Model(item.request.model) &&
      this.effectiveAllowed(item).every(
        (id) => this.v5Paused.has(id) || this.blockedAccounts.has(id) || this.pausedAccounts.has(id)
      )
    )
  }

  isAccountBusy(id: string): boolean {
    return this.activeAccounts.has(id) || this.coolingAccounts.has(id)
  }

  status(): QueueStatus {
    let pending = 0
    let generating = 0
    let batchPending = 0
    for (const item of this.items.values()) {
      if (item.state === 'pending') {
        pending++
        if (!item.priority && !this.quotaWaiting(item)) batchPending++
      } else if (item.state === 'generating') generating++
    }
    const allAccounts = this.getAccounts().filter((account) => account.id && account.token.trim())
    const accounts = this.usableAccounts(allAccounts)
    const gaps = this.balance(accounts)
    const busyAccountCount = allAccounts.filter((account) => this.isAccountBusy(account.id)).length
    const availableSlots = accounts.filter((account) => this.isAccountIdle(account.id)).length
    return {
      items: [...this.items.values()].map((item) => this.toStatusItem(item)),
      running: pending > 0 || generating > 0,
      delayMs: this.delayMs,
      counts: { pending, generating, ...this.terminalCounts },
      accelerationAvailable: this.accelerationAvailable,
      accelerationEnabled: this.accelerationEnabled(),
      anlasSpendingEnabled: this.isAnlasSpendingEnabled(),
      restingAccounts: this.resting(allAccounts, gaps).map(({ id, name }) => ({
        id,
        name,
        gap: gaps.get(id)!
      })),
      pausedAccounts: [
        ...new Map<string, { reason: string; retryAt: number }>([
          ...this.pausedAccounts,
          ...this.v5Paused
        ])
      ]
        .filter(([id]) => allAccounts.some((a) => a.id === id))
        .map(([id, { reason, retryAt }]) => ({ id, reason, retryAt })),
      accountCount: allAccounts.length,
      busyAccountCount,
      availableSlots,
      accepting: batchPending === 0 && (availableSlots > 0 || this.hasLiveQuick())
    }
  }

  private accountsForNewBatch(): GenerationAccount[] {
    // 아무것도 돌지 않을 때 새로 누르면 막아 둔 계정을 한 번 더 써 본다 — 402(Anlas 부족) 뒤 충전했거나
    // 403이 잠깐이었으면 앱을 다시 켜지 않아도 된다. 여전히 막혀 있으면 그 장이 진짜 이유로 실패한다.
    if (this.activeAccounts.size === 0 && !this.nextPending()) this.blockedAccounts.clear()
    this.expirePauses()
    const accounts = this.getAccounts().filter((account) => account.id && account.token.trim())
    return this.usableAccounts(accounts)
  }

  /** 기본 모드는 첫 계정만, 가속 모드는 체크한 계정만(전부 빠졌으면 첫 계정) 쓴다. */
  private usableAccounts(accounts: GenerationAccount[]): GenerationAccount[] {
    if (!this.accelerationEnabled()) return accounts.slice(0, 1)
    const excluded = new Set(this.getAccelerationExcluded())
    const chosen = accounts.filter((account) => !excluded.has(account.id))
    return chosen.length ? chosen : accounts.slice(0, 1)
  }

  private accelerationEnabled(): boolean {
    return this.accelerationAvailable && this.isAccelerationEnabled()
  }

  private blockedReason(
    accounts: GenerationAccount[],
    requests: GenerationRequest[]
  ): QueueEnqueueBlockedReason | undefined {
    if (accounts.length === 0) return 'no-account'
    // 바로 뽑기만 남아 있으면 예약 묶음은 그 뒤에 줄 선다.
    if (this.nextPending(false)) {
      if (requests.some((r) => isV5Model(r.model))) return 'pending'
      for (const item of this.items.values())
        if (item.state === 'pending' && !item.priority && !this.quotaWaiting(item)) return 'pending'
    }
    if (this.hasLiveQuick()) return undefined
    if (!accounts.some((account) => this.isAccountIdle(account.id))) return 'busy'
    return undefined
  }

  private hasLiveQuick(): boolean {
    for (const item of this.items.values()) {
      if (item.priority && (item.state === 'pending' || item.state === 'generating')) return true
    }
    return false
  }

  private isAccountIdle(id: string): boolean {
    return (
      !this.activeAccounts.has(id) &&
      !this.coolingAccounts.has(id) &&
      !this.blockedAccounts.has(id) &&
      !this.pausedAccounts.has(id)
    )
  }

  /** 가능한 계정 수만큼 즉시 채운다. 완료 콜백도 이 함수를 다시 호출한다. */
  private pump(): void {
    if (this.pumping) return
    this.pumping = true
    const version = this.resetVersion
    try {
      for (;;) {
        if (version !== this.resetVersion) break
        const dispatch = this.nextDispatchable()
        if (!dispatch) {
          if (this.failOrphanedPending()) continue
          break
        }
        const { item, account } = dispatch
        item.state = 'generating'
        item.accountId = account.id
        const controller = new AbortController()
        this.controllers.set(item.id, controller)
        this.activeAccounts.set(account.id, item.id)
        this.emitChanged()
        void this.execute(item, account, controller, version)
      }
    } finally {
      this.pumping = false
      this.schedulePausedWake()
      this.scheduleRestRefresh()
    }
  }

  private schedulePausedWake(): void {
    clearTimeout(this.pauseTimer)
    if (!this.pausedAccounts.size && !this.v5Paused.size) return
    const at = Math.min(
      ...[...this.pausedAccounts.values(), ...this.v5Paused.values()].map((s) => s.retryAt)
    )
    this.pauseTimer = setTimeout(
      () => {
        this.expirePauses()
        this.emitChanged()
        this.pump()
      },
      Math.max(100, at - Date.now())
    )
    this.pauseTimer.unref?.()
  }

  private nextDispatchable(): { item: InternalQueueItem; account: GenerationAccount } | undefined {
    const accounts = this.getAccounts().filter((account) => account.id && account.token.trim())
    if (accounts.length === 0) return undefined
    // 바로 뽑기(priority)를 먼저, 그다음 예약 순서대로.
    const pending = [...this.items.values()].filter((item) => item.state === 'pending')
    const ordered = [...pending.filter((i) => i.priority), ...pending.filter((i) => !i.priority)]
    const gaps = this.balance(this.usableAccounts(accounts))
    for (const item of ordered) {
      const allowed = this.effectiveAllowed(item)
      const v5 = isV5Model(item.request.model ?? '')
      const balanceV5 = v5 && gaps.size > 0
      const canRest = balanceV5 && this.canRest(allowed, accounts, gaps)
      for (let offset = 0; offset < accounts.length; offset++) {
        const index = (this.roundRobinIndex + offset) % accounts.length
        const account = accounts[index]
        if (v5 && this.v5Paused.has(account.id)) continue
        if (!allowed.includes(account.id) || !this.isAccountIdle(account.id)) continue
        if (
          balanceV5 &&
          ((this.v5Cooldown.has(account.id) && gaps.has(account.id)) ||
            (canRest && (gaps.get(account.id) ?? 0) > 30))
        )
          continue
        this.roundRobinIndex = (index + 1) % accounts.length
        return { item, account }
      }
    }
    return undefined
  }

  private async execute(
    item: InternalQueueItem,
    account: GenerationAccount,
    controller: AbortController,
    version: number
  ): Promise<void> {
    try {
      const filePath = await this.generateWithRetry(item, account, controller)
      if (version !== this.resetVersion || !this.items.has(item.id)) return
      item.filePath = filePath
      this.markTerminal(item, 'done')
    } catch (error) {
      if (version !== this.resetVersion || !this.items.has(item.id)) return
      if (controller.signal.aborted || isAbortError(error)) {
        this.markTerminal(item, 'cancelled')
      } else if (error instanceof AccountPausedError) {
        if (error.v5Only)
          this.v5Paused.set(account.id, {
            reason: error.message,
            retryAt: Date.now() + error.retryAfterMs
          })
        else if (error.force || !this.isAnlasSpendingEnabled())
          this.pausedAccounts.set(account.id, {
            force: error.force,
            reason: error.message,
            retryAt: Date.now() + error.retryAfterMs
          })
        item.state = 'pending'
        delete item.accountId
        delete item.error
      } else if (isAccountFatalError(error) && this.hasOtherUsableAccount(item, account.id)) {
        // 401·402·403은 이 계정만의 문제 — 그 계정을 막고, 같이 쓸 수 있는 다른 계정이 있으면 그 장을 넘긴다
        this.blockedAccounts.add(account.id)
        item.state = 'pending'
        delete item.accountId
        delete item.error
      } else {
        item.error = error instanceof Error ? error.message : String(error)
        if (isAccountFatalError(error)) this.blockedAccounts.add(account.id)
        this.markTerminal(item, 'failed')
      }
    } finally {
      this.controllers.delete(item.id)
      if (this.activeAccounts.get(account.id) === item.id) this.activeAccounts.delete(account.id)
      item.retrying = false
      if (version !== this.resetVersion || !this.items.has(item.id)) return

      if (item.state !== 'pending') this.releaseHeavyFields(item)
      this.pruneTerminalItems()
      this.flushReturnedReservations()
      const next = this.nextPending(true, account.id)
      if (
        next &&
        item.state === 'done' &&
        this.accelerationEnabled() &&
        isV5Model(item.request.model) &&
        isV5Model(next.request.model)
      ) {
        const accounts = this.getAccounts().filter((a) => a.id && a.token.trim())
        const gap = this.balance(this.usableAccounts(accounts)).get(account.id) ?? 0
        if (gap > 5 && gap <= 30) {
          // 추가 지연은 V5에만 적용한다. 중간에 들어오는 V4.5는 기본 지연 뒤 바로 처리한다.
          clearTimeout(this.v5Cooldown.get(account.id))
          const timer = setTimeout(
            () => {
              this.v5Cooldown.delete(account.id)
              this.pump()
            },
            this.delayMs + Math.round(gap * 500)
          )
          timer.unref?.()
          this.v5Cooldown.set(account.id, timer)
        }
      }
      const shouldDelay =
        this.delayMs > 0 &&
        !!this.nextPending() &&
        !(item.state === 'pending' && this.v5Paused.has(account.id))
      if (shouldDelay) this.coolingAccounts.add(account.id)
      this.emitChanged()

      // 다른 빈 계정은 이 계정의 지연을 기다리지 않고 즉시 다음 작업을 가져간다.
      this.pump()
      if (shouldDelay) {
        const delay = this.delayMs
        setTimeout(() => {
          if (version !== this.resetVersion) return
          this.coolingAccounts.delete(account.id)
          this.emitChanged()
          this.pump()
        }, delay)
      }
    }
  }

  private async generateWithRetry(
    item: InternalQueueItem,
    account: GenerationAccount,
    controller: AbortController
  ): Promise<string> {
    const { signal } = controller
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.generate(item.request, item.id, signal, account)
      } catch (error) {
        if (signal.aborted || isAbortError(error)) throw error
        if (attempt >= MAX_RETRIES || !isRetryableError(error)) throw error
        item.retrying = true
        this.emitChanged()
        await abortableSleep(retryDelayMs(error, attempt), signal)
        item.retrying = false
        if (signal.aborted) throw abortError()
        this.emitChanged()
      }
    }
  }

  /**
   * 이 항목을 지금 맡길 수 있는 계정 id. 대기 중인 작업도 가속에서 뺀 계정은 새로 쓰지 않는다.
   * 그 작업이 쓸 수 있는 계정이 전부 빠졌을 때만 원래 계정 그대로 둔다 (영원히 대기하지 않게).
   * 넘기기·고아 판정도 같은 집합을 봐야 한다 — 다르면 뺀 계정을 기다리며 영원히 대기한다.
   */
  private effectiveAllowed(item: InternalQueueItem): string[] {
    const excluded = new Set(this.getAccelerationExcluded())
    const preferred = item.allowedAccountIds.filter((id) => !excluded.has(id))
    return preferred.length ? preferred : item.allowedAccountIds
  }

  /** 이 항목이 쓸 수 있는 계정 가운데 막히지 않은 다른 계정이 있는지 */
  private hasOtherUsableAccount(item: InternalQueueItem, failedId: string): boolean {
    return this.getAccounts().some(
      (account) =>
        account.id !== failedId &&
        account.token.trim() &&
        this.effectiveAllowed(item).includes(account.id) &&
        !this.blockedAccounts.has(account.id)
    )
  }

  /** includeQuick=false면 예약 묶음 항목만 본다 (바로 뽑기 제외). */
  private nextPending(includeQuick = true, accountId?: string): InternalQueueItem | undefined {
    let first: InternalQueueItem | undefined
    for (const item of this.items.values()) {
      if (item.state !== 'pending') continue
      if (accountId && !this.effectiveAllowed(item).includes(accountId)) continue
      if (item.priority) {
        if (includeQuick) return item
      } else first ??= item
    }
    return first
  }

  /** 삭제되었거나 인증 오류로 정지된 계정만 허용하는 작업은 영원히 pending으로 남기지 않는다. */
  private failOrphanedPending(): boolean {
    const usableIds = new Set(
      this.getAccounts()
        .filter(
          (account) => account.id && account.token.trim() && !this.blockedAccounts.has(account.id)
        )
        .map((account) => account.id)
    )
    let changed = false
    for (const item of this.items.values()) {
      if (item.state !== 'pending') continue
      if (this.effectiveAllowed(item).some((id) => usableIds.has(id))) continue
      item.error = '사용 가능한 NAI 계정이 없어 생성이 중단됐습니다'
      this.markTerminal(item, 'failed')
      this.releaseHeavyFields(item)
      changed = true
    }
    if (changed) {
      this.pruneTerminalItems()
      this.emitChanged()
    }
    return changed
  }

  private emitChanged(): void {
    this.emit('changed', this.status())
  }

  private toStatusItem(item: InternalQueueItem): QueueItem {
    const { allowedAccountIds: _allowedAccountIds, ...publicItem } = item
    delete publicItem.reservation
    const request = { ...item.request }
    delete request.source
    if (item.state !== 'generating') {
      // 대기·완료 항목은 화면이 sceneId만 쓴다 — 프롬프트 전문은 싣지 않는다 (대기 1,000장이면 수 MB)
      request.prompt = ''
      request.negativePrompt = ''
      request.characterPrompts = []
      delete request.promptParts
      delete request.extraCharRefs
    }
    return { ...publicItem, request }
  }

  private releaseHeavyFields(item: InternalQueueItem): void {
    delete item.request.source
    delete item.request.extraCharRefs
  }

  private markTerminal(item: InternalQueueItem, state: 'done' | 'failed' | 'cancelled'): void {
    if (item.state === 'done' || item.state === 'failed' || item.state === 'cancelled') return
    item.state = state
    this.terminalCounts[state]++
    // 취소로 뽑지 못한 예약 1장은 씬에 돌려준다 (완료·실패는 돌려주지 않는다)
    if (state === 'cancelled' && item.reservation && item.request.sceneId !== undefined) {
      const sceneId = item.request.sceneId
      this.returnedReservations.set(sceneId, (this.returnedReservations.get(sceneId) ?? 0) + 1)
    }
    delete item.reservation
  }

  /** 모아 둔 돌려줄 예약을 한 번에 알린다 (전체 취소 1,000장도 한 번) */
  private flushReturnedReservations(): void {
    if (this.returnedReservations.size === 0) return
    const returned: ReturnedReservation[] = [...this.returnedReservations].map(
      ([sceneId, count]) => ({ sceneId, count })
    )
    this.returnedReservations.clear()
    this.emit('reservationsReturned', returned)
  }

  private pruneTerminalItems(): void {
    let terminal = 0
    for (const item of this.items.values()) {
      if (item.state === 'done' || item.state === 'failed' || item.state === 'cancelled') terminal++
    }
    let remove = terminal - GenerationQueue.MAX_TERMINAL_ITEMS
    if (remove <= 0) return
    for (const [id, item] of this.items) {
      if (item.state !== 'done' && item.state !== 'failed' && item.state !== 'cancelled') continue
      this.items.delete(id)
      if (--remove === 0) break
    }
  }
}

function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve()
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = (): void => {
      clearTimeout(timer)
      resolve()
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

function abortError(): Error {
  const error = new Error('Aborted')
  error.name = 'AbortError'
  return error
}

/**
 * 취소로 끝난 오류인지. 이름으로만 본다 — 메시지에 "abort"가 들어간 서버 오류
 * ("생성 실패 502: upstream ... aborted")를 취소로 보면 재시도도 안 하고 예약까지 돌려준다.
 * 실제 취소는 부르는 쪽이 signal.aborted로도 함께 확인한다.
 */
function isAbortError(error: unknown): boolean {
  return (
    !!error &&
    typeof error === 'object' &&
    (error as { name?: unknown }).name === 'AbortError' &&
    !(typeof (error as { status?: unknown }).status === 'number')
  )
}

function isRetryableError(error: unknown): boolean {
  // 연결 단계에서 끊긴 오류(서버에 닿지 않음 — nai/errors.ts)는 다시 보내도 두 번 과금되지 않는다
  if ((error as { retryable?: unknown })?.retryable === true) return true
  const status = (error as { status?: number })?.status
  return typeof status === 'number' && RETRYABLE_STATUS.has(status)
}

function isAccountFatalError(error: unknown): boolean {
  const status = (error as { status?: number })?.status
  return status === 401 || status === 402 || status === 403
}

function retryDelayMs(error: unknown, attempt: number): number {
  const backoff = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** attempt)
  const jittered = backoff + backoff * 0.25 * Math.random()
  const retryAfter = (error as { retryAfterMs?: number })?.retryAfterMs ?? 0
  return Math.max(jittered, retryAfter)
}
