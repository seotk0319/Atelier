import type { GenerationRequest } from '../../shared/types'
import { isV5Model } from '../../shared/nai-models'
import { v5Remaining } from '../../shared/v5-usage'
import { generationUsage } from './quota-cache'
import { AccountPausedError } from '../queue/generation-queue'
import { fetchAnlasBalance } from './client'

function requireQuota(remaining: number | undefined): void {
  if (remaining === undefined || !Number.isFinite(remaining))
    throw new AccountPausedError('V5 잔량 확인 불가', 30000, true, true)
  if (remaining < 1) throw new AccountPausedError('V5 잔량 부족 (1% 미만 보호)', 300000, true, true)
}

export async function checkGenerationPolicy(
  account: { id: string; token: string },
  request: GenerationRequest,
  maySpend: () => boolean,
  refs: Parameters<typeof checkFreeGeneration>[2]
): Promise<void> {
  // 지출 허용은 V5 할당량 조건을 해제하지 않는다.
  const usage = isV5Model(request.model) ? await generationUsage(account.id, account.token) : null
  if (usage !== null) requireQuota(usage?.remaining)
  if (!maySpend()) await checkFreeGeneration(account.token, request, refs, usage?.opus)
}

/** OFF는 비용이 불명확한 요청도 보내지 않는다. 서버의 원자적 과금 상한 기능은 아님. */
export async function checkFreeGeneration(
  token: string,
  request: GenerationRequest,
  refs: { characterCount: number; vibeCount: number; unencodedVibes: number },
  verifiedOpus?: boolean
): Promise<void> {
  if (
    request.source ||
    refs.characterCount > 0 ||
    refs.unencodedVibes > 0 ||
    refs.vibeCount > 4 ||
    !Number.isFinite(request.width * request.height) ||
    request.width <= 0 ||
    request.height <= 0 ||
    request.width * request.height > 1048576 ||
    !Number.isFinite(request.steps) ||
    request.steps < 1 ||
    request.steps > 28 ||
    (!isV5Model(request.model) && !request.model.startsWith('nai-diffusion-4-5'))
  )
    throw new Error(
      'Anlas 소모 OFF: 이 생성 설정은 무료를 확인할 수 없습니다. 해상도·스텝·이미지 입력·레퍼런스·바이브를 확인하세요.'
    )

  if (verifiedOpus === undefined) {
    const status = await fetchAnlasBalance(token)
    if (isV5Model(request.model))
      requireQuota(status.v5Usage ? v5Remaining(status.v5Usage) : undefined)
    verifiedOpus = status.active === true && status.tier === 'opus'
  }
  // 창구의 무료 전용 요청은 앱 지출 설정을 켜도 재시도 조건이 바뀌지 않는다.
  if (!verifiedOpus)
    throw new AccountPausedError(
      '활성 Opus 구독 확인 불가',
      60000,
      request.origin === 'claude' && request.allowAnlas !== true
    )
}
