import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GenerationQueue } from '../src/main/queue/generation-queue'
import { fetchAnlasBalance } from '../src/main/nai/client'
import { accountRemaining, forgetUsage, refreshUsage } from '../src/main/nai/quota-cache'
import { checkGenerationPolicy } from '../src/main/nai/spending-policy'
import type { GenerationRequest } from '../src/shared/types'

vi.mock('../src/main/nai/client', () => ({ fetchAnlasBalance: vi.fn() }))
const fetchBalance = vi.mocked(fetchAnlasBalance)
const accounts = ['a', 'b', 'c', 'd'].map((id) => ({ id, name: '계정 ' + id, token: 'mock-' + id }))
const v5 = {
  model: 'nai-diffusion-5-full',
  width: 832,
  height: 1216,
  steps: 23,
  seed: 1
} as GenerationRequest
const v45 = { ...v5, model: 'nai-diffusion-4-5-full' }
const refs = { characterCount: 0, vibeCount: 0, unencodedVibes: 0 }
const balance = (
  percent: number,
  purchasedPercent = 0
): Awaited<ReturnType<typeof fetchAnlasBalance>> => ({
  anlas: 5000,
  active: true,
  tier: 'opus',
  v5Usage: { percent, purchasedPercent, isNegative: false, timeUntilNextPercent: 0 }
})
const accelerated = { accelerationAvailable: true, isAccelerationEnabled: () => true }
beforeEach(() => {
  vi.useFakeTimers()
  fetchBalance.mockReset()
})
afterEach(() => {
  for (const a of accounts) forgetUsage(a.id)
  vi.useRealTimers()
})
describe('V5 할당량', () => {
  it.each([
    [true, true],
    [true, false],
    [false, true],
    [false, false],
    [true, undefined],
    [false, undefined]
  ] as const)('지출 %s, 창구 %s에서도 잔량 없는 계정은 넘긴다', async (spending, allowAnlas) => {
    fetchBalance.mockResolvedValueOnce(balance(0)).mockResolvedValueOnce(balance(0, 1))
    const sent: string[] = []
    const q = new GenerationQueue(
      async (r, _id, _signal, a) => {
        await checkGenerationPolicy(
          a,
          r,
          () => (r.origin === 'claude' ? r.allowAnlas === true : spending),
          refs
        )
        sent.push(a.id)
        return 'saved'
      },
      {
        ...accelerated,
        getAccounts: () => accounts.slice(0, 2),
        isAnlasSpendingEnabled: () => spending,
        getAccountRemaining: accountRemaining
      }
    )
    q.enqueue({ ...v5, origin: allowAnlas === undefined ? undefined : 'claude', allowAnlas }, 1)
    await vi.advanceTimersByTimeAsync(0)
    expect(sent).toEqual(['b'])
    expect(q.status().pausedAccounts).toMatchObject([{ id: 'a', retryAt: Date.now() + 300000 }])
    expect(q.status().counts.done).toBe(1)
    q.reset()
  })
  it('모두 부족하면 지출을 켜도 대기하고 5분 뒤 다시 확인한다', async () => {
    let spending = false
    fetchBalance
      .mockResolvedValueOnce(balance(0))
      .mockResolvedValueOnce(balance(0))
      .mockResolvedValue(balance(1))
    const q = new GenerationQueue(
      async (r, _id, _signal, a) => {
        await checkGenerationPolicy(a, r, () => spending, refs)
        return 'saved'
      },
      {
        ...accelerated,
        getAccounts: () => accounts.slice(0, 2),
        isAnlasSpendingEnabled: () => spending,
        getAccountRemaining: accountRemaining
      }
    )
    q.enqueue(v5, 1)
    await vi.advanceTimersByTimeAsync(0)
    spending = true
    q.refreshConfiguration()
    await vi.advanceTimersByTimeAsync(299999)
    expect(q.status().counts.pending).toBe(1)
    expect(q.status().pausedAccounts).toHaveLength(2)
    expect(fetchBalance).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(q.status().counts.done).toBe(1)
    expect(fetchBalance).toHaveBeenCalledTimes(3)
    q.reset()
  })
  it('60초 전에는 조회를 공유하고 전송 직전에는 최신 잔량을 쓴다', async () => {
    const check = (): Promise<void> => checkGenerationPolicy(accounts[0], v5, () => true, refs)
    fetchBalance
      .mockResolvedValueOnce(balance(1))
      .mockResolvedValueOnce(balance(0, 100))
      .mockResolvedValueOnce(balance(0))
    await Promise.all([check(), check()])
    vi.advanceTimersByTime(59999)
    await check()
    expect(fetchBalance).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(1)
    await check()
    expect(fetchBalance).toHaveBeenCalledTimes(2)
    expect(accountRemaining('a')).toBe(100)
    await refreshUsage('a', accounts[0].token)
    await expect(check()).rejects.toMatchObject({ force: true })
    expect(fetchBalance).toHaveBeenCalledTimes(3)
  })
  it('잔량 미확인은 정지, 유료 설정은 지출 허용 시에만 통과한다', async () => {
    fetchBalance
      .mockResolvedValueOnce({ ...balance(0), v5Usage: null })
      .mockResolvedValue(balance(50))
    const paid = { ...v5, steps: 32, width: 1536 }
    const check = (on: boolean): Promise<void> =>
      checkGenerationPolicy(accounts[0], paid, () => on, { ...refs, characterCount: 1 })
    await expect(check(true)).rejects.toMatchObject({ force: true })
    await check(true)
    await expect(check(false)).rejects.toThrow('Anlas 소모 OFF')
  })
  it('창구 무료 전용 요청은 구독 미확인 시 캐시로 즉시 반복하지 않는다', async () => {
    fetchBalance.mockResolvedValue({ ...balance(50), active: false })
    await expect(
      checkGenerationPolicy(accounts[0], { ...v5, origin: 'claude' }, () => false, refs)
    ).rejects.toMatchObject({ force: true, retryAfterMs: 60000 })
  })
  it('V4.5는 할당량과 무관하다', async () => {
    await checkGenerationPolicy(accounts[0], v45, () => true, refs)
    expect(fetchBalance).not.toHaveBeenCalled()
    fetchBalance.mockResolvedValue(balance(0))
    await checkGenerationPolicy(accounts[0], v45, () => false, refs)
  })
})

function setup(
  values: (number | undefined)[],
  enabled = true,
  excluded: string[] = []
): { q: GenerationQueue; used: string[]; finish: Record<string, () => void> } {
  const used: string[] = [],
    finish: Record<string, () => void> = {}
  const q = new GenerationQueue(
    (_r, _id, _signal, a) =>
      new Promise<string>((resolve) => {
        used.push(a.id)
        finish[a.id] = () => resolve('saved')
      }),
    {
      ...accelerated,
      getAccounts: () => accounts.slice(0, values.length),
      isAccelerationEnabled: () => enabled,
      getAccelerationExcluded: () => excluded,
      getAccountRemaining: (id) => values[accounts.findIndex((a) => a.id === id)]
    }
  )
  return { q, used, finish }
}
describe('가속 균형', () => {
  it.each([
    [5, 0],
    [30, 15000]
  ])('평균보다 %i 포인트 낮을 때 추가 지연 경계', async (gap, delay) => {
    const { q, used, finish } = setup([100 - 2 * gap, 100])
    q.enqueue(v5, 3)
    finish.a()
    await vi.advanceTimersByTimeAsync(599 + delay)
    expect(used).toEqual(['a', 'b'])
    await vi.advanceTimersByTimeAsync(1)
    expect(used).toEqual(['a', 'b', 'a'])
    q.reset()
  })
  it('84/54/100은 기본 지연에 12667ms를 추가한다', async () => {
    const { q, used, finish } = setup([84, 54, 100])
    q.enqueue(v5, 4)
    finish.b()
    await vi.advanceTimersByTimeAsync(13266)
    expect(used).toEqual(['a', 'b', 'c'])
    await vi.advanceTimersByTimeAsync(1)
    expect(used).toEqual(['a', 'b', 'c', 'b'])
    q.reset()
  })
  it('18만 쉬고 잔량 변경 때 다시 배정한다', () => {
    const values = [84, 54, 100, 18]
    const { q, used } = setup(values)
    q.enqueue(v5, 5)
    expect(used).toEqual(['a', 'b', 'c'])
    expect(q.status().restingAccounts).toEqual([{ id: 'd', name: '계정 d', gap: 46 }])
    values[3] = 100
    q.refreshUsage()
    expect(used).toEqual(['a', 'b', 'c', 'd'])
    q.reset()
  })
  it('최고 잔량 계정과 미확인 계정은 쉬지 않고 제외 계정은 평균에서 빠진다', () => {
    const { q, used } = setup([1, 100, undefined, 500], true, ['d'])
    q.enqueue(v5, 4)
    expect(used).toEqual(['b', 'c'])
    expect(q.status().restingAccounts).toMatchObject([{ id: 'a', gap: 49.5 }])
    q.reset()
  })
  it('일반 모드는 첫 계정만 쓴다', async () => {
    const { q, used, finish } = setup([1, 100], false)
    q.enqueue(v5, 2)
    finish.a()
    await vi.advanceTimersByTimeAsync(600)
    expect(used).toEqual(['a', 'a'])
    q.reset()
  })
  it('V4.5는 휴식과 추가 지연을 무시한다', async () => {
    const { q, used, finish } = setup([1, 100])
    q.enqueueMany([v5, v45, v45])
    expect(used).toEqual(['b', 'a'])
    finish.a()
    await vi.advanceTimersByTimeAsync(600)
    expect(used).toEqual(['b', 'a', 'a'])
    q.reset()
  })
  it('V5 추가 지연 중에도 V4.5 바로 뽑기는 기본 지연만 기다린다', async () => {
    const { q, used, finish } = setup([84, 54, 100])
    q.enqueue(v5, 4)
    finish.b()
    await vi.advanceTimersByTimeAsync(1)
    q.tryEnqueueQuick(v45)
    await vi.advanceTimersByTimeAsync(599)
    expect(used).toEqual(['a', 'b', 'c', 'b'])
    q.reset()
  })
})

describe('대기 범위와 조회 실패', () => {
  function single(): GenerationQueue {
    return new GenerationQueue(
      async (r, _id, _signal, a) => {
        await checkGenerationPolicy(a, r, () => r.origin !== 'claude' || !!r.allowAnlas, refs)
        return 'saved'
      },
      { getAccounts: () => accounts.slice(0, 1), isAnlasSpendingEnabled: () => true }
    )
  }
  it('V5 대기 중 같은 계정의 V4.5 묶음은 즉시 접수한다', async () => {
    fetchBalance.mockResolvedValue(balance(0))
    const q = single()
    q.enqueue(v5, 2)
    await vi.advanceTimersByTimeAsync(0)
    q.refreshConfiguration()
    expect(q.status().pausedAccounts?.[0].reason).toContain('V5')
    expect(q.status().accepting).toBe(true)
    expect(q.enqueue(v45, 2)).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(599)
    expect(q.status().counts.done).toBe(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(q.status().counts).toMatchObject({ pending: 2, done: 2 })
    expect(fetchBalance).toHaveBeenCalledTimes(1)
    q.reset()
  })
  it('오류 때 10분 미만의 성공값만 사용하고 실패로 갱신하지 않는다', async () => {
    fetchBalance
      .mockResolvedValueOnce(balance(80))
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValue({ ...balance(0), v5Usage: null })
    const check = (): Promise<void> => checkGenerationPolicy(accounts[0], v5, () => true, refs)
    await check()
    vi.advanceTimersByTime(599999)
    await check()
    await check()
    expect(accountRemaining('a')).toBe(80)
    vi.advanceTimersByTime(1)
    expect(accountRemaining('a')).toBeUndefined()
    await expect(check()).rejects.toMatchObject({ retryAfterMs: 30000, v5Only: true })
  })
  it('조회 실패 뒤 30초에 V5를 다시 시도한다', async () => {
    fetchBalance.mockRejectedValueOnce(new Error('timeout')).mockResolvedValue(balance(2))
    const q = single()
    q.enqueue(v5, 1)
    await vi.advanceTimersByTimeAsync(29999)
    expect(fetchBalance).toHaveBeenCalledTimes(1)
    expect(q.status().counts.pending).toBe(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(q.status().counts.done).toBe(1)
    q.reset()
  })
  it('클로 무료 V4.5의 구독 확인 실패는 앱 지출 ON에서도 60초 정지한다', async () => {
    fetchBalance
      .mockResolvedValueOnce({ ...balance(30), active: false })
      .mockResolvedValue(balance(30))
    const q = single()
    q.enqueue({ ...v45, origin: 'claude' }, 1)
    await vi.advanceTimersByTimeAsync(1)
    q.refreshConfiguration()
    await vi.advanceTimersByTimeAsync(59998)
    expect(fetchBalance).toHaveBeenCalledTimes(1)
    expect(q.status().pausedAccounts).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(q.status().counts.done).toBe(1)
    q.reset()
  })
  it('실제 대기할 V5가 없거나 할당 대상이 아니면 균형 대기를 표시하지 않는다', () => {
    const excluded = ['a']
    const { q } = setup([1, 100], true, excluded)
    expect(q.status().restingAccounts).toEqual([])
    q.enqueue(v5, 3)
    excluded.pop()
    q.refreshConfiguration()
    expect(q.status().restingAccounts).toEqual([])
    q.reset()
    q.enqueue(v45, 3)
    expect(q.status().restingAccounts).toEqual([])
    q.reset()
    q.enqueue(v5, 1)
    expect(q.status().restingAccounts).toEqual([])
    q.reset()
  })
  it('기존 묶음의 유일한 계정은 새 계정이 추가돼도 쉬지 않는다', () => {
    const values = [1]
    const { q, finish } = setup(values)
    q.enqueue(v5, 2)
    values.push(100)
    q.refreshConfiguration()
    expect(q.status().restingAccounts).toEqual([])
    finish.a()
    q.reset()
  })
  it('균형 대기 중 조회는 배정을 막지 않고 2분 간격으로 갱신한다', async () => {
    const values = [1, 100],
      used: string[] = []
    const refresh = vi.fn(async () => {
      if (refresh.mock.calls.length === 2) values[0] = 90
    })
    const q = new GenerationQueue(
      (_r, _id, _signal, a) => {
        used.push(a.id)
        return new Promise<string>(() => {})
      },
      {
        ...accelerated,
        getAccounts: () => accounts.slice(0, 2),
        getAccountRemaining: (id) => values[id === 'a' ? 0 : 1],
        refreshAccountRemaining: refresh
      }
    )
    q.enqueue(v5, 3)
    expect(used).toEqual(['b'])
    q.refreshUsage()
    await vi.advanceTimersByTimeAsync(119999)
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(q.status().restingAccounts).toMatchObject([{ id: 'a' }])
    await vi.advanceTimersByTimeAsync(1)
    expect(refresh).toHaveBeenCalledTimes(2)
    expect(used).toEqual(['b', 'a'])
    expect(q.status().restingAccounts).toEqual([])
    q.reset()
  })
})
