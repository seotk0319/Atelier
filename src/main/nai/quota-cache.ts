import { v5Remaining } from '../../shared/v5-usage'
import { fetchAnlasBalance } from './client'

type Balance = Awaited<ReturnType<typeof fetchAnlasBalance>>
type Usage = { remaining: number; at: number; opus: boolean }
// 잔량과 같은 응답에서 확인한 구독 여부만 보관한다.
const usage = new Map<string, Usage>()
const pending = new Map<string, Promise<Balance>>()

export function forgetUsage(id: string): void {
  usage.delete(id)
  pending.delete(id)
}

function usableUsage(id: string): Usage | undefined {
  const entry = usage.get(id)
  return entry && Date.now() - entry.at < 600000 ? entry : undefined
}

export function accountRemaining(id: string): number | undefined {
  return usableUsage(id)?.remaining
}

// 계정 변경이나 후속 조회가 있으면 먼저 시작한 응답은 버린다.
export async function refreshUsage(id: string, token: string): Promise<Balance> {
  const query = fetchAnlasBalance(token)
  pending.set(id, query)
  try {
    const status = await query
    if (pending.get(id) === query) {
      const remaining = status.v5Usage ? v5Remaining(status.v5Usage) : NaN
      if (Number.isFinite(remaining))
        usage.set(id, {
          remaining,
          at: Date.now(),
          opus: status.active === true && status.tier === 'opus'
        })
    }
    return status
  } finally {
    if (pending.get(id) === query) pending.delete(id)
  }
}

export async function generationUsage(id: string, token: string): Promise<Usage | undefined> {
  const cached = usage.get(id)
  try {
    if (!pending.has(id) && (!cached || Date.now() - cached.at >= 60000))
      await refreshUsage(id, token)
    // 설정 창과 생성 후 갱신이 겹치면 마지막 조회까지 기다린다.
    while (pending.has(id)) await pending.get(id)
  } catch {
    // 조회 실패는 마지막 성공 시각을 연장하지 않는다.
  }
  return usableUsage(id)
}
