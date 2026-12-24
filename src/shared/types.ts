import type { ColorMatchStats } from './color-match'
// 메인 프로세스와 렌더러가 공유하는 타입.
// 규칙: 렌더러는 이 타입들로만 메인과 대화한다 (IPC 계약).
import type { PresetList } from './color-preset'
import type {
  InboxConnectResult,
  InboxQuery,
  InboxReplyResult,
  InboxReplyTarget,
  InboxResult,
  InboxWorksResult
} from './inbox'
import type { GptAuthStatus, GptJob, GptRequest } from './gpt'
import type { SceneArchive, SceneArchiveKind } from './scene-archive'
import type { CoverArchiveItem, CoverProject, CoverProjectSummary } from './cover'
import type {
  TranslateEngine,
  TranslateResult,
  TranslateStatus,
  TranslateTarget,
  TranslateUsage
} from './translate'
import type { RemoteStamp } from './remote-view'
import type { OpenRouterKeyResult, OpenRouterStatus } from './llm'
import type { AssistantContext, AssistantModel, AssistantReply, AssistantStatus } from './assistant'
import type { TagHelperImageRequest, TagHelperResult, TagHelperTextRequest } from './tag-helper'
import type {
  AiBacklogPreview,
  AiBacklogRequest,
  AiDraftResult,
  AiLogEntry,
  AiReplyConfig,
  AiEngine,
  AiReplyStatus
} from './ai-reply'

export interface CharacterPromptInput {
  prompt: string
  negativePrompt: string
  /** 0~1 정규화 좌표. 미지정 시 NAI의 AI's choice에 맡긴다 */
  center?: { x: number; y: number }
  enabled: boolean
  /** UI 표시용 (라이브러리에서 추가한 경우) — payload에는 들어가지 않음 */
  name?: string
  thumbnail?: string
}

/**
 * UC 프리셋 인덱스 (NAI 웹 실캡처 확정): 0=Heavy, 1=Light, 3=Human Focus, 4=None. 2는 미사용.
 * 실제 병합되는 텍스트는 main/nai/payload.ts의 UC_PRESETS_V45_FULL 참조.
 */
export type UcPresetIndex = 0 | 1 | 2 | 3 | 4

/** i2i/인페인트 소스 — mask가 있으면 인페인트, 없으면 i2i */
export interface SourceImage {
  imageBase64: string
  maskBase64?: string
  strength: number
  noise: number
  /** 원본 그림이 앱 DB의 파일이면 경로를 실어 보낸다 (보정된 그림 상속 기록용, NAI 전송 안 함) */
  sourceFilePath?: string
}

/** 레퍼런스 라이브러리 카드 공통 (바이브/캐릭레퍼) */
export interface VibeItem {
  id: number
  name: string
  thumbnail: string
  enabled: boolean
  strength: number
  infoExtracted: number
  /** 현재 infoExtracted로 인코딩돼 있는지 (아니면 생성 시 2 Anlas 소모) */
  encodedReady: boolean
  folderId: number | null
}

/**
 * NAI director_reference description 값. 끝의 두 개는 V5 「동일 의상 선호」 토글이 만드는 값
 * (규칙은 shared/char-refs.ts).
 */
export type CharRefType =
  | 'character'
  | 'style'
  | 'character&style'
  | 'costume'
  | 'delta'
  | 'character_mainoutfit'
  | 'character&style_anyoutfit'

export interface CharRefItem {
  id: number
  name: string
  thumbnail: string
  enabled: boolean
  refType: CharRefType
  strength: number
  fidelity: number
  folderId: number | null
}

/** 1회성 캐릭터 레퍼런스 — 전역 레퍼런스 라이브러리와 무관하게 이 요청에만 적용 */
export interface ExtraCharRef {
  filePath: string
  refType: CharRefType
  strength: number
  fidelity: number
}

export interface GenerationRequest {
  prompt: string
  /** Optional NAIS2-style split prompt parts. prompt is still the merged send text. */
  promptParts?: PromptParts
  negativePrompt: string
  model: string
  width: number
  height: number
  steps: number
  cfgScale: number
  cfgRescale: number
  sampler: string
  noiseSchedule: string
  seed: number
  variety: boolean
  qualityToggle: boolean
  /** V5 투명 배경 (퀄리티 태그 앞에 "transparent background" + tag_hint). V4.5에서는 무시 */
  transparentBackground?: boolean
  ucPreset: UcPresetIndex
  characterPrompts: CharacterPromptInput[]
  useCoords: boolean
  /** i2i/인페인트 강도·노이즈 (소스가 있을 때 사용) */
  i2iStrength?: number
  i2iNoise?: number
  /** i2i/인페인트 모드일 때만. 바이브/캐릭레퍼는 생성 시 메인이 DB에서 enabled 항목을 읽는다 */
  source?: SourceImage
  /** 이 요청에만 추가로 적용할 캐릭터 레퍼런스 */
  extraCharRefs?: ExtraCharRef[]
  /** 조각/와일드카드 치환을 건너뛰고 원문 프롬프트를 생성 파이프라인에 넘긴다 */
  skipWildcards?: boolean
  /** 씬 생성이면 씬 id (저장 시 images.scene_id 연결) */
  sceneId?: number
  /** 일반 태그 약화: 3분할일 때 고정 칸 아래를 설정 general_tag_weight(기본 0.75)로 감싼다 */
  weakenGeneral?: boolean
  /**
   * 'claude' = 클로 생성 창구(로컬 주소)에서 들어온 요청. 화면에서 켜 둔 레퍼·바이브를 싣지 않고,
   * Anlas 소모는 앱 스위치 대신 allowAnlas만 본다 (없거나 false면 무료 확인을 늘 거친다).
   */
  origin?: 'claude'
  allowAnlas?: boolean
}

export interface PromptParts {
  base: string
  additional: string
  detail: string
}

export type QueueItemState = 'pending' | 'generating' | 'done' | 'failed' | 'cancelled'

export interface QueueItem {
  id: string
  state: QueueItemState
  request: GenerationRequest
  /** 가속 모드에서 이 작업을 실행한 계정 슬롯. 토큰 원문은 절대 노출하지 않는다. */
  accountId?: string
  error?: string
  /** 생성 완료 시 저장된 이미지 파일 경로 */
  filePath?: string
  /** 전이성 오류(429/5xx 등)로 백오프 대기 중 — state는 'generating' 유지, UI 안내용 */
  retrying?: boolean
  /** 씬 카드 "+ 1장"으로 넣은 바로 뽑기. 예약보다 먼저, 누른 순서대로 나간다. */
  priority?: boolean
}

export interface QueueStatus {
  items: QueueItem[]
  running: boolean
  delayMs: number
  counts: Record<QueueItemState, number>
  /** Custom 1에서만 제공되는 다중 계정 가속 기능인지 */
  accelerationAvailable: boolean
  accelerationEnabled: boolean
  anlasSpendingEnabled?: boolean
  restingAccounts?: { id: string; name: string; gap: number }[]
  pausedAccounts?: { id: string; reason: string; retryAt: number }[]
  accountCount: number
  busyAccountCount: number
  availableSlots: number
  /** 새 묶음을 즉시 받을 수 있는지. pending이 남아 있으면 false다. */
  accepting: boolean
}

export type QueueEnqueueBlockedReason = 'no-account' | 'pending' | 'busy'

export interface QueueEnqueueResult {
  ids: string[]
  blockedReason?: QueueEnqueueBlockedReason
}

export interface SubscriptionInfo {
  tier: 'paper' | 'tablet' | 'scroll' | 'opus'
  anlasFixed: number
  anlasPurchased: number
}

/** 렌더러에 노출하는 NAI 계정 슬롯 정보. 토큰 원문은 별도 reveal IPC에서만 반환한다. */
export interface NaiAccountInfo {
  id: string
  name: string
  prefix: string
  length: number
  /** 가속 모드에서 이 계정을 쓰는지 */
  accelerated: boolean
  /** 아빠가 적어 둔 메모 (없으면 빈 문자열) */
  memo: string
}

/** V5 무료 생성 사용량. 서버는 정확한 장수 대신 정수 비율과 1%당 충전 시간을 제공한다. */
export interface V5UsageStatus {
  isNegative: boolean
  /** 기본 잔량 (시간이 지나면 100%까지 다시 찬다) */
  percent: number
  /**
   * 추가 사용량 — Opus Usage Boost(부스터)를 쓰면 기본 잔량과 따로 100%씩 쌓인다 (NovelAI 웹의 "Extra Usage").
   * 서버 응답 usage.purchasedPercent. 없으면 0.
   */
  purchasedPercent: number
  /** 1% 충전에 필요한 초 (NovelAI 웹의 "Sec / %") */
  timeUntilNextPercent: number
}

/** 계정별 현재 할당량과 PC 현지 자정부터 성공 저장된 생성 장수. */
export interface NaiAccountUsage {
  accountId: string
  tier: string | null
  anlas: number | null
  v5Usage: V5UsageStatus | null
  today: { v45: number; v5: number }
}

/** 캐릭터 카드 (단일 리스트 모델 — 카드가 직접 생성 포함 여부·위치를 가짐) */
export interface CharacterCard {
  id: number
  name: string
  prompt: string
  negativePrompt: string
  /** webp 썸네일 base64, 없으면 '' */
  thumbnail: string
  enabled: boolean
  center: { x: number; y: number }
  folderId: number | null
}

/** 폴더 행 (캐릭터/조각 공용 리스트 모델) */
export interface ListFolder {
  id: number
  name: string
  collapsed: boolean
  /** 구분용 색 (hex). null = 기본 (틴트 없음) */
  color: string | null
  /** 상위 폴더 (씬 프리셋 폴더만 씀. 2단계까지). 없으면 맨 위 단계 */
  parentId?: number | null
}
export type CharacterFolder = ListFolder

/** 무채색 테마에 어울리는 채도 낮은 폴더 색 프리셋 */
export const FOLDER_COLORS = [
  '#c47a72', // red
  '#c9a34f', // amber
  '#6f9e78', // green
  '#6a9e9e', // teal
  '#7089b5', // blue
  '#9080b5', // purple
  '#b57a9e', // pink
  '#8a8a90' // gray
] as const

export type CharacterCardPatch = Partial<
  Pick<CharacterCard, 'name' | 'prompt' | 'negativePrompt' | 'enabled' | 'center'>
>

/** 리스트 전체 순서 (폴더 행 + 카드 행). 카드의 폴더 소속은 이 순서에서 파생된다 */
export type CharacterOrderEntry = { type: 'folder' | 'char'; id: number }

/** 조각 프롬프트 — content는 줄 단위 와일드카드 (빈 줄·# 주석은 치환 시 제외) */
export interface Fragment {
  id: number
  name: string
  content: string
  folderId: number | null
}

export interface HistoryItem {
  id: number
  filePath: string
  /** webp 썸네일 base64 (data URL 프리픽스 없음) */
  thumbnail: string
  kind: string
  seed: number | null
  createdAt: string
  /** 실제 파일 경로와 무관한 라이브러리 가상 폴더 소속 */
  virtualFolderId: number | null
  /** 색감 세기(0~100). 기존 맞추기 기록은 프리셋 ID만 null */
  gradePercent: number | null
  presetId: string | null
  /** 색감 보정 원본 보관본이 있어 되돌리기·원본 비교가 가능한지 */
  gradeHasOriginal?: boolean
}

/** 라이브러리 가상 폴더 — parentId로 중첩하며 실제 이미지 경로는 바꾸지 않는다. */
export interface LibraryVirtualFolder {
  id: number
  name: string
  parentId: number | null
  collapsed: boolean
  sortOrder: number
}

/** 기존 큐레이션 스택의 가상 폴더 탐색용 요약 */
export interface LibraryStackSummary {
  id: number
  name: string
  thumbnail: string
  imageCount: number
  virtualFolderId: number | null
}

export interface LibraryDateGroup {
  date: string
  count: number
}

/** 디렉터 툴 (augment-image req_type) */
export type DirectorMethod =
  | 'bg-removal'
  | 'lineart'
  | 'sketch'
  | 'colorize'
  | 'emotion'
  | 'declutter'
  | 'declutter-keep-bubbles'

/** 표정 변경 감정 목록 (웹 번들 확정) */
export const EMOTIONS = [
  'neutral',
  'happy',
  'sad',
  'angry',
  'scared',
  'surprised',
  'shy',
  'disgusted',
  'smug',
  'bored',
  'laughing',
  'irritated',
  'aroused',
  'embarrassed',
  'worried',
  'love',
  'determined',
  'hurt',
  'playful'
] as const

/** 작가 태그 분석 결과 한 줄 — label은 `artist:이름`, score는 0~1 유사도 */
export interface ArtistTag {
  label: string
  score: number
}

/** NAI PNG에서 읽은 이미지 메타데이터 (정규화) */
export interface ImageMetadata {
  prompt: string
  promptParts?: PromptParts & { negative?: string; inpainting?: string }
  negativePrompt: string
  seed?: number
  steps?: number
  cfgScale?: number
  cfgRescale?: number
  sampler?: string
  noiseSchedule?: string
  width?: number
  height?: number
  /** Source 청크 (모델명 등, 표시용) */
  model?: string
  software?: string
  variety?: boolean
  useCoords?: boolean
  /** 병합 최종본 기준 — 있으면 적용 시 프롬프트/네거티브에서 프리셋을 벗겨 재병합 */
  qualityToggle?: boolean
  transparentBackground?: boolean
  ucPreset?: number
  characterPrompts?: { prompt: string; negativePrompt: string; center?: { x: number; y: number } }[]
}

/** 씬 프리셋 (씬들의 그룹) */
export interface ScenePreset {
  id: number
  name: string
  /** 새 씬 기본 해상도 (null = 832×1216) */
  defaultWidth: number | null
  defaultHeight: number | null
  /** 바인드된 캐릭터 카드 id들 — 이 프리셋 생성 시 사이드바 대신 이 캐릭터들로 교체 (null = 바인드 없음) */
  characterIds: number[] | null
  /** 작품별 묶음 폴더 (null = 폴더 없음). 앱 안 목록만 정리하고 디스크 폴더와는 무관 */
  folderId: number | null
  /** 기준 레퍼 — 이 프리셋의 씬을 뽑을 때 싣는다 (씬에 기준 레퍼가 있으면 씬 것). null = 없음 */
  baseRefs: BaseRef[] | null
}

/**
 * 기준 레퍼: 씬·프리셋에 저장해 두고 그 씬을 뽑을 때마다 싣는 캐릭터 레퍼런스.
 * 충실도는 저장하지 않는다 (V5는 1로 고정, V4.5로 가면 1). 규칙은 shared/base-refs.ts.
 */
export interface BaseRef {
  filePath: string
  refType: CharRefType
  strength: number
}

/** 프리셋에 함께 저장되는 생성 파라미터 (시드·캐릭터는 제외) */
export type PresetParams = Partial<
  Pick<
    GenerationRequest,
    | 'model'
    | 'width'
    | 'height'
    | 'steps'
    | 'cfgScale'
    | 'cfgRescale'
    | 'sampler'
    | 'noiseSchedule'
    | 'variety'
    | 'qualityToggle'
    | 'transparentBackground'
    | 'ucPreset'
  >
>

/** 프롬프트 프리셋 (기본 프롬프트+네거티브+파라미터 저장) */
export interface PromptPreset {
  id: number
  name: string
  prompt: string
  negativePrompt: string
  /** 스텝·CFG 등 — 프리셋 전환 시 함께 복원 (구버전 프리셋은 null) */
  params: PresetParams | null
  /** 3분할 조각 — 실질 분할일 때만 저장 (null = 병합 프롬프트만) */
  promptParts: PromptParts | null
}

/** 씬 (미리 저장한 프롬프트+해상도. 예약 수만큼 생성) */
export interface Scene {
  id: number
  presetId: number
  name: string
  prompt: string
  negativePrompt: string
  width: number
  height: number
  /** 예약 수 (예약→생성 워크플로. +/-로 조정) */
  reserveCount: number
  /** 씬별 시드. null = 메인 시드 설정(고정/무작위)을 따른다 */
  seed: number | null
  /** 목록 카드용: 최신 생성 이미지 썸네일 (없으면 '') */
  thumbnail: string
  /** 최신 생성 이미지의 원본 파일 경로 (카드에 풀해상도로 선명하게 표시. 없으면 '') */
  thumbnailPath: string
  /** 이 씬으로 생성된 이미지 수 */
  imageCount: number
  /** 즐겨찾기 이미지 보유 여부 — 카드 썸네일 고정(즐겨찾기 우선) 판정용 */
  hasFavorite: boolean
  /** 이 씬만의 기준 레퍼. null = 프리셋 것을 따른다 */
  baseRefs: BaseRef[] | null
}

/** 씬 상세의 생성 이미지 (페이지네이션 단위) */
export interface SceneImage {
  id: number
  filePath: string
  thumbnail: string
  seed: number | null
  favorite: boolean
  /** 색감 세기(0~100). 기존 맞추기 기록은 프리셋 ID만 null */
  gradePercent: number | null
  presetId: string | null
  /** 색감 보정 원본 보관본이 있어 되돌리기·원본 비교가 가능한지 */
  gradeHasOriginal?: boolean
}

/** 색감 보정 대상 한 장 정보 */
export interface ColorGradeTarget {
  id: number
  filePath: string
  sceneId: number | null
  favorite: boolean
  gradePercent: number | null
  presetId: string | null
  hasOriginal: boolean
  censored: boolean
}

/** 색감 보정 일괄 진행 상태 */
export interface ColorGradeProgress {
  jobId: string
  done: number
  total: number
  applied: number
  skippedCensored: number
  skippedNoOriginal: number
  skippedBusy: number
  skippedUnchanged: number
  failed: number
}

/** 색감 보정 일괄 결과 */
export interface ColorGradeBatchResult {
  applied: number
  skippedCensored: number
  skippedNoOriginal: number
  skippedBusy: number
  skippedUnchanged: number
  failed: number
  canceled: boolean
}

/** IPC invoke 채널 계약: 채널명 → (요청, 응답) */
export interface IpcInvokeMap {
  'inbox:query': { req: InboxQuery; res: InboxResult }
  /**
   * 플랫폼별 내 작품 (제목으로 묶음). refresh면 사이트에서 새로 읽는다.
   * cached면 저장된 목록만 돌려준다 (오래됐어도 사이트에 묻지 않는다).
   */
  'inbox:works': { req: { refresh?: boolean; cached?: boolean }; res: InboxWorksResult }
  /** 글자를 클립보드에 넣는다 (창이 앞에 없어도 된다) */
  'app:copyText': { req: { text: string }; res: { ok: boolean } }
  'inbox:control': { req: { enabled: boolean }; res: { enabled: boolean } }
  'inbox:setInterval': {
    req: { minutes: number }
    res: { intervalMinutes: number; collecting: boolean; nextCollectionAt: string | null }
  }
  'inbox:openSource': { req: { id: string }; res: void }
  /** Opens the sign-in browser for one platform and adopts its session once signed in. */
  'inbox:connect': { req: { platform: string }; res: InboxConnectResult }
  'inbox:reply': { req: { id: string; content: string }; res: InboxReplyResult }
  'inbox:replyTarget': { req: { id: string }; res: InboxReplyTarget }
  'inbox:disconnect': { req: { platform: string }; res: { ok: true } }
  /** Turns one platform's collection and display on or off. */
  'inbox:select': { req: { platform: string; selected: boolean }; res: { ok: true } }
  'translate:status': { req: void; res: TranslateStatus }
  'translate:usage': { req: void; res: TranslateUsage }
  'translate:setKey': {
    req: { key: string }
    res: { ok: boolean; message: string; usage?: TranslateUsage }
  }
  'translate:deleteKey': { req: void; res: { ok: true } }
  'translate:setEngine': { req: { engine: TranslateEngine }; res: TranslateStatus }
  'translate:run': { req: { text: string; target: TranslateTarget }; res: TranslateResult }
  /** OpenRouter 키 (DeepSeek 번역 · AI 태그 도우미 공용, 모든 프로필) */
  'openrouter:status': { req: void; res: OpenRouterStatus }
  'openrouter:setKey': { req: { key: string }; res: OpenRouterKeyResult }
  'openrouter:deleteKey': { req: void; res: { ok: true } }
  /** AI 태그 도우미: 한글 설명 / 그림 → NAI 태그 한 줄 (모든 프로필) */
  'tagHelper:fromText': { req: TagHelperTextRequest; res: TagHelperResult }
  'tagHelper:fromImage': { req: TagHelperImageRequest; res: TagHelperResult }
  /** AI 비서 (명령 바) */
  'assistant:status': { req: void; res: AssistantStatus }
  'assistant:setKey': { req: { key: string }; res: { ok: boolean; message: string } }
  'assistant:setConfig': {
    req: {
      model?: AssistantModel
      guide?: string | null
      guideName?: string | null
      showDock?: boolean
    }
    res: AssistantStatus
  }
  'assistant:importGuide': { req: void; res: AssistantStatus & { message: string } }
  'assistant:ask': {
    req: {
      messages: unknown[]
      text: string
      context: AssistantContext | null
      toolResults?: { id: string; content: string }[]
    }
    res: AssistantReply
  }
  /** AI 답글 (Custom 1만) */
  'aiReply:status': { req: void; res: AiReplyStatus }
  'aiReply:setKey': { req: { key: string }; res: { ok: boolean; message: string } }
  'aiReply:deleteKey': { req: void; res: { ok: true } }
  'aiReply:setConfig': {
    req: Partial<Pick<AiReplyConfig, 'mode' | 'excluded' | 'dailyLimit'>>
    res: AiReplyStatus
  }
  'aiReply:setEngine': { req: { engine: AiEngine }; res: AiReplyStatus }
  'aiReply:draft': { req: { id: string }; res: AiDraftResult }
  'aiReply:entry': { req: { id: string }; res: AiLogEntry | null }
  'aiReply:log': { req: { limit?: number }; res: AiLogEntry[] }
  'aiReply:backlogPreview': { req: { days: number }; res: AiBacklogPreview }
  'aiReply:backlogStart': { req: AiBacklogRequest; res: AiReplyStatus }
  'aiReply:backlogStop': { req: void; res: AiReplyStatus }
  'db:status': { req: void; res: { version: number; path: string } }
  /** 앱 버전 */
  'app:version': { req: void; res: { version: string } }
  /** Custom 프로필 (0=기본, 1/2=Custom N). title은 표시용 앱 이름 */
  'app:profile': {
    req: void
    /**
     * platforms: 작품·알림 화면의 내용을 어디서 가져오는지.
     * 'macmini' = 맥미니 연결 정보 파일이 있어 맥미니에서 받음, 'direct' = 이 PC가 크롬 로그인으로 직접 모음,
     * null = 이 프로필에는 그 화면이 없음(시험용 프로필)
     */
    res: { profile: number; title: string; platforms: 'direct' | 'macmini' | null }
  }
  'nai:verifyToken': {
    req: { token: string }
    res: { valid: boolean; subscription?: SubscriptionInfo; error?: string }
  }
  'nai:setToken': {
    req: { token: string }
    res: { valid: boolean; subscription?: SubscriptionInfo; error?: string }
  }
  'nai:tokenStatus': { req: void; res: { hasToken: boolean; prefix: string; length: number } }
  'nai:revealToken': { req: void; res: { token: string | null } }
  'nai:deleteToken': { req: void; res: void }
  'nai:accounts': { req: void; res: { accounts: NaiAccountInfo[] } }
  'nai:addAccount': {
    req: { token: string }
    res: { valid: boolean; subscription?: SubscriptionInfo; error?: string }
  }
  'nai:revealAccount': { req: { id: string }; res: { token: string | null } }
  'nai:setAccountMemo': { req: { id: string; memo: string }; res: { ok: boolean; error?: string } }
  'nai:deleteAccount': {
    req: { id: string }
    res: { deleted: boolean; error?: string }
  }
  /** 잔액 조회 (스냅샷 로그에도 기록) */
  'nai:balance': {
    req: void
    res: { anlas: number | null; tier: string | null; v5Usage: V5UsageStatus | null }
  }
  'nai:anlasUsage': { req: void; res: { today: number; week: number } }
  'nai:accountUsage': {
    req: void
    res: { date: string; items: NaiAccountUsage[] }
  }
  'queue:enqueue': { req: { request: GenerationRequest; count: number }; res: QueueEnqueueResult }
  /** reservation: 씬 예약을 넘기는 묶음 — 취소된 장은 씬 예약으로 돌아간다 */
  'queue:enqueueMany': {
    req: { requests: GenerationRequest[]; reservation?: boolean }
    res: QueueEnqueueResult
  }
  'queue:enqueueQuick': { req: { request: GenerationRequest }; res: QueueEnqueueResult }
  'queue:cancel': { req: { ids: string[] }; res: void }
  'queue:reset': { req: void; res: void }
  'queue:status': { req: void; res: QueueStatus }
  /** 작품 MCP 창구 상태 (Atelier 화면용) */
  'mcp:status': { req: void; res: McpStatus }
  /** 작품 MCP가 한 일 — 최근 것부터 */
  'mcp:activity': {
    req: { limit?: number }
    res: { items: McpActivity[]; remote?: RemoteStamp }
  }
  'acceleration:set': { req: { enabled: boolean }; res: QueueStatus }
  'acceleration:setAccount': {
    req: { id: string; enabled: boolean }
    res: { ok: boolean; error?: string }
  }
  'anlasSpending:set': { req: { enabled: boolean }; res: QueueStatus }
  'presets:manage': {
    req: { kind: 'prompt' | 'scene'; action: 'duplicate' | 'delete'; ids: number[] }
    res: { ids: number[] }
  }
  'images:list': {
    req: {
      limit: number
      offset: number
      date?: string
      virtualFolderId?: number
      unfiledOnly?: boolean
      /** 이 번호보다 오래된 것만 (이어 읽기). 주면 offset은 쓰지 않는다 */
      beforeId?: number
      /** 이 로컬 날짜(YYYY-MM-DD)부터의 것만. total에는 반영하지 않는다 */
      since?: string
    }
    res: { items: HistoryItem[]; total: number }
  }
  'images:payload': { req: { id: number }; res: { payloadJson: string | null } }
  'settings:get': { req: { key: string }; res: { value: string | null } }
  'settings:set': { req: { key: string; value: string }; res: void }
  'window:control': { req: { action: 'minimize' | 'maximize' | 'close' }; res: void }
  /** 리사이즈 시 노출되는 네이티브 창 배경색 (테마 전환 시 갱신) */
  'window:setBackground': { req: { color: string }; res: void }
  'chars:list': { req: void; res: { folders: CharacterFolder[]; items: CharacterCard[] } }
  'chars:create': { req: { name: string; folderId: number | null }; res: { id: number } }
  'chars:update': { req: { id: number; patch: CharacterCardPatch }; res: void }
  'chars:delete': { req: { id: number }; res: void }
  'chars:duplicate': { req: { id: number }; res: { id: number } }
  /** 네이티브 파일 선택 → sharp 리사이즈 → BLOB 저장. 취소 시 thumbnail null */
  'chars:pickThumbnail': { req: { id: number }; res: { thumbnail: string | null } }
  'chars:clearThumbnail': { req: { id: number }; res: void }
  'chars:reorder': { req: { order: CharacterOrderEntry[] }; res: void }
  'chars:folderCreate': { req: { name: string }; res: { id: number } }
  'chars:folderRename': { req: { id: number; name: string }; res: void }
  'chars:folderCollapse': { req: { id: number; collapsed: boolean }; res: void }
  'chars:folderColor': { req: { id: number; color: string | null }; res: void }
  /** 폴더 삭제 — 소속 카드는 미분류로 이동 */
  'chars:folderDelete': { req: { id: number }; res: void }
  'frags:list': { req: void; res: { folders: ListFolder[]; items: Fragment[] } }
  'frags:create': { req: { name: string; folderId: number | null }; res: { id: number } }
  'frags:update': {
    req: { id: number; patch: { name?: string; content?: string } }
    res: void
  }
  'frags:delete': { req: { id: number }; res: void }
  'frags:duplicate': { req: { id: number }; res: { id: number | null } }
  /** error: 못 읽은 파일과 이유 (그때는 아무것도 넣지 않는다) */
  'frags:importTxt': { req: void; res: { count: number; error?: string } }
  'frags:exportTxt': { req: { id: number }; res: { saved: boolean } }
  /** 조각 전체를 ZIP으로 내보내기 (공유/백업) */
  'frags:exportAll': { req: void; res: { count: number } }
  /** 순차 선택(<*이름>) 카운터 전체 리셋 — 다시 처음 줄부터 (NAIS2 기능) */
  'frags:resetSequential': { req: void; res: void }
  'frags:reorder': { req: { order: CharacterOrderEntry[] }; res: void }
  'frags:folderCreate': { req: { name: string }; res: { id: number } }
  'frags:folderRename': { req: { id: number; name: string }; res: void }
  'frags:folderCollapse': { req: { id: number; collapsed: boolean }; res: void }
  'frags:folderColor': { req: { id: number; color: string | null }; res: void }
  'frags:folderDelete': { req: { id: number }; res: void }
  'tags:search': {
    req: { query: string; limit?: number }
    /** nai: 단부루에 없는 NAI V5 전용 태그 (count는 정렬용 값이라 화면에 숫자 대신 V5로 표시) */
    res: { items: { tag: string; count: number; type: string; nai?: boolean }[] }
  }
  /** 선택 모델 기준 토큰 카운트 (V4.5=T5, V5=Qwen) */
  'tokens:count': { req: { texts: string[]; model: string }; res: { counts: number[] } }
  /** NAI 태그 지식 지표: 태그(소문자 정리) → 모델이 아는 정도 0~10000, 목록에 없으면 null */
  'tags:knowledge': {
    req: { tags: string[]; model: string }
    /** artists: 로컬 태그 사전상 작가 이름이라 확인하지 않은 태그 */
    res: { counts: Record<string, number | null>; artists?: string[]; error?: string }
  }
  /** 히스토리 이미지를 i2i/인페인트 소스로 읽기 */
  'images:readForSource': {
    req: { filePath: string }
    res:
      | { base64: string; width: number; height: number; censorBackupAvailable: boolean }
      | { error: string }
  }
  /** 흰칠 검열 결과로 기존 이미지 파일을 덮어쓰고 관련 썸네일을 갱신한다. */
  'images:overwriteCensor': {
    req: { filePath: string; base64: string }
    res: { thumbnail: string; revision: number; backupAvailable: boolean } | { error: string }
  }
  /** 최초 흰칠 직전의 원본 파일을 바이트 단위로 복원한다. */
  'images:restoreCensor': {
    req: { filePath: string }
    res: { thumbnail: string; revision: number } | { error: string }
  }
  /** 디렉터에서 검열할 폴더를 고르고 하위 이미지까지 자연 정렬해 반환한다. */
  'censor:pickFolder': {
    req: void
    res: { canceled: true } | { canceled: false; folderPath: string; filePaths: string[] }
  }
  'colorPreset:list': { req: void; res: PresetList }
  'colorPreset:openFolder': { req: void; res: { error?: string } }
  'colorPreset:import': { req: void; res: { id?: string; error?: string } }
  'colorGrade:info': {
    req: { filePath: string }
    res:
      | {
          id: number
          filePath: string
          sceneId: number | null
          gradePercent: number | null
          presetId: string | null
          hasOriginal: boolean
          censored: boolean
        }
      | { error: string }
  }
  /** 색감 보정: 미리보기용 원본 축소 PNG(base64) */
  'colorGrade:previewSource': {
    req: { filePath: string; maxSide?: number }
    res:
      | {
          base64: string
          matchStats: ColorMatchStats | null
          width: number
          height: number
          gradePercent: number | null
          presetId: string | null
          hasOriginal: boolean
          censored: boolean
        }
      | { error: string }
  }
  /** 색감 보정: 선택한 씬들의 일괄 대상 수집 (생성 중인 씬 제외) */
  'colorGrade:collectScenes': {
    req: { sceneIds: number[] }
    res: { all: ColorGradeTarget[]; favorites: ColorGradeTarget[]; busySceneIds: number[] }
  }
  /** 색감 보정: 프리셋 세기 0이면 원본 복원 */
  'colorGrade:apply': {
    req: { filePaths: string[]; percent: number; presetId: string; jobId: string }
    res: ColorGradeBatchResult
  }
  /** 색감 보정: 진행 중인 일괄 작업 중단 */
  'colorGrade:cancel': {
    req: { jobId: string }
    res: void
  }
  /** 파일 탐색기에서 해당 파일 위치 열기 (파일 선택 상태로) */
  'images:showInFolder': { req: { filePath: string }; res: void }
  /** 다른 이름으로 저장 — 파일 저장 다이얼로그로 복사 */
  'images:saveAs': { req: { filePath: string }; res: { saved: boolean } }
  /** 이미지를 클립보드로 복사 */
  'images:copy': { req: { filePath: string }; res: { copied: boolean } }
  'images:startDrag': { req: { filePath: string }; res: { started: boolean } }
  /** 저장 폴더: 현재 경로 조회 / 폴더 선택 / 기본값으로 초기화 */
  /** target 생략 = main(메인 모드). 'scene' = 씬 모드 저장 폴더 */
  'settings:getSaveDir': {
    req: { target?: 'main' | 'scene' } | void
    res: { dir: string; isDefault: boolean }
  }
  'settings:pickSaveDir': { req: { target?: 'main' | 'scene' } | void; res: { dir: string | null } }
  'settings:resetSaveDir': { req: { target?: 'main' | 'scene' } | void; res: { dir: string } }
  /** 현재 실제 이미지 저장 폴더를 만들고 파일 탐색기로 연다. */
  'library:openStorageFolder': { req: void; res: { ok: boolean; dir: string } }
  /** 라이브러리 날짜 탐색/가상 폴더 트리 */
  'library:dates': { req: void; res: { items: LibraryDateGroup[] } }
  'library:folders': {
    req: void
    res: { folders: LibraryVirtualFolder[]; stacks: LibraryStackSummary[] }
  }
  'library:folderCreate': {
    req: { name: string; parentId: number | null }
    res: { id: number }
  }
  'library:folderRename': { req: { id: number; name: string }; res: void }
  'library:folderCollapse': { req: { id: number; collapsed: boolean }; res: void }
  'library:folderMove': { req: { id: number; parentId: number | null }; res: { moved: boolean } }
  /** 삭제 시 내용/하위 폴더는 상위 폴더, 루트면 미분류로 이동한다. */
  'library:folderDelete': { req: { id: number }; res: void }
  /** 이미지/스택 분류만 변경하며 실제 파일은 이동하지 않는다. */
  'library:assign': {
    req: { imageIds?: number[]; stackIds?: number[]; folderId: number | null }
    res: void
  }
  /** 생성 지연 시간(ms) 설정 — 큐에 즉시 반영 + 영속 */
  'gen:setDelay': { req: { ms: number }; res: void }
  /** 디렉터 툴 실행 — 결과를 히스토리에 저장하고 파일 경로 + 결과 base64 반환 */
  'director:run': {
    req: { method: DirectorMethod; imageBase64: string; prompt?: string; defry?: number }
    res: { filePath: string; base64: string } | { error: string }
  }
  /** 업스케일 (2x/4x) — 결과를 히스토리에 저장하고 파일 경로 + 결과 base64 반환 */
  'images:upscale': {
    req: { imageBase64: string; scale: number }
    res: { filePath: string; base64: string } | { error: string }
  }
  /** 렌더러 로컬 편집 결과(base64 PNG)를 히스토리에 저장 — 모자이크 등 API 없는 디렉터 로컬 툴용 */
  'images:saveLocal': {
    req: { base64: string; kind: 'mosaic' }
    res: { filePath: string } | { error: string }
  }
  /** 큐 완료 네이티브 알림 (창이 포커스 없을 때만 표시) */
  'notify:done': { req: { done: number; failed: number }; res: void }
  /** 이미지 메타데이터 읽기 (filePath는 우리 파일, base64는 외부 드롭). PNG tEXt→DB→stealth */
  'images:readMetadata': {
    req: { filePath?: string; base64?: string }
    res: { meta: ImageMetadata } | { error: string }
  }
  /** 작가 태그 분석 — Kaloscope 스타일 분류기(HF Space)로 artist: 태그 추출 (인터넷 필요) */
  'images:analyzeArtists': {
    req: { filePath?: string; base64?: string }
    res: { tags: ArtistTag[] } | { error: string }
  }
  /** items·folders는 보관한 것까지 전부. archive = 보관함 (shared/scene-archive.ts로 가른다) */
  'scenePresets:list': {
    req: void
    res: { items: ScenePreset[]; folders: ListFolder[]; archive: SceneArchive }
  }
  /** 폴더·프리셋을 보관하거나 꺼낸다 (씬·그림·기록은 그대로). 목록이 비게 되는 보관은 ok: false */
  'scenePresets:setArchived': {
    req: { kind: SceneArchiveKind; id: number; archived: boolean }
    res: { ok: boolean; message: string }
  }
  /** 프리셋 관리 창의 선택 보관. 목록이 비게 되면 아무것도 바꾸지 않고 ok: false */
  'scenePresets:archiveMany': {
    req: { ids: number[] }
    res: { ok: boolean; message: string; count: number }
  }
  'scenePresets:create': { req: { name: string; folderId?: number | null }; res: { id: number } }
  /** 이름을 바꾸면 씬 그림 폴더도 옮긴다. failed = 옮기지 못한 그림 수 */
  'scenePresets:rename': {
    req: { id: number; name: string }
    res: { moved: number; failed: number }
  }
  'scenePresets:delete': { req: { id: number }; res: void }
  'scenePresets:reorder': { req: { ids: number[] }; res: void }
  /** 폴더·프리셋 전체 순서 (미분류 먼저, 소속은 직전 폴더에서 파생) */
  'scenePresets:reorderTree': { req: { order: CharacterOrderEntry[] }; res: void }
  'scenePresets:moveToFolder': { req: { ids: number[]; folderId: number | null }; res: void }
  'scenePresetFolders:create': {
    req: { name: string; parentId?: number | null }
    res: { id: number }
  }
  /** 폴더를 다른 폴더 아래로 넣거나(2단계까지) 맨 위 단계로 꺼낸다 */
  'scenePresetFolders:setParent': {
    req: { id: number; parentId: number | null }
    res: { ok: boolean; message: string }
  }
  'scenePresetFolders:rename': { req: { id: number; name: string }; res: void }
  'scenePresetFolders:setCollapsed': { req: { id: number; collapsed: boolean }; res: void }
  /** 폴더만 지우고 안의 프리셋은 폴더 없음으로 */
  'scenePresetFolders:delete': { req: { id: number }; res: void }
  /** 프리셋의 새 씬 기본 해상도 (N3) */
  'scenePresets:setDefaultResolution': {
    req: { id: number; width: number; height: number }
    res: void
  }
  /** 활성 씬 프리셋의 이미지 폴더를 만들고 연다. */
  'scenePresets:openFolder': { req: { id: number }; res: { ok: boolean } }
  /** 프리셋 캐릭터 바인드 — null = 해제 (사이드바 캐릭터 사용) */
  'scenePresets:setCharacters': {
    req: { id: number; characterIds: number[] | null }
    res: void
  }
  /** 프리셋 기준 레퍼 — null = 지우기 */
  'scenePresets:setBaseRefs': {
    req: { id: number; refs: BaseRef[] | null }
    res: { ok: true } | { error: string }
  }
  /** 씬 기준 레퍼 — null = 지우기 (프리셋 것을 따른다) */
  'scenes:setBaseRefs': {
    req: { id: number; refs: BaseRef[] | null }
    res: { ok: true } | { error: string }
  }
  /** 기준 레퍼로 쓸 그림 고르기 (여러 장). 취소하면 빈 목록 */
  'baseRefs:pick': { req: void; res: { paths: string[] } }
  'promptPresets:reorder': { req: { ids: number[] }; res: void }
  'promptPresets:list': { req: void; res: { items: PromptPreset[] } }
  'promptPresets:create': {
    req: { name: string; prompt: string; negativePrompt: string; params?: PresetParams }
    res: { id: number }
  }
  'promptPresets:update': {
    req: {
      id: number
      patch: Partial<
        Pick<PromptPreset, 'name' | 'prompt' | 'negativePrompt' | 'params' | 'promptParts'>
      >
    }
    res: void
  }
  'promptPresets:delete': { req: { id: number }; res: void }
  /** 이 저장소 GitHub 릴리스에서 새 버전 확인 (결과는 update:status로도 알린다) */
  'update:check': { req: void; res: IpcEventMap['update:status'] }
  /** 새 버전 받기 (포터블이면 릴리스 페이지 열기) */
  'update:start': { req: void; res: void }
  /** 받아둔 업데이트를 지금 설치하고 재시작. 생성이 도는 중이면 busy */
  'update:install': { req: void; res: { ok: boolean; busy?: boolean } }
  /** 전체 데이터 JSON 내보내기 (저장 다이얼로그) */
  'backup:export': { req: void; res: { saved: boolean } }
  /** JSON 가져오기 (열기 다이얼로그). NAIS3/NAIS2 포맷 자동 감지. summary=사람이 읽는 결과 */
  'backup:import': {
    req: void
    res: { summary: string; needsPromptReload: boolean } | { error: string } | { canceled: true }
  }
  /** 특정 프리셋의 씬 목록 */
  'scenes:list': { req: { presetId: number }; res: { items: Scene[] } }
  'scenes:create': { req: { presetId: number; name: string }; res: { id: number } }
  'scenes:get': { req: { id: number }; res: { scene: Scene | null } }
  'scenes:update': {
    req: {
      id: number
      patch: Partial<
        Pick<
          Scene,
          'name' | 'prompt' | 'negativePrompt' | 'width' | 'height' | 'reserveCount' | 'seed'
        >
      >
    }
    res: void
  }
  'scenes:duplicate': { req: { id: number }; res: { id: number } }
  'scenes:delete': { req: { id: number }; res: void }
  'scenes:reorder': { req: { ids: number[] }; res: void }
  /** 예약: 전체 취소(count=0 등 절대값 설정) */
  'scenes:setReserveAll': { req: { presetId: number; count: number; ids?: number[] }; res: void }
  /** F5 작업 초기화: 모든 프리셋 예약을 전역 초기화 */
  'scenes:clearAllReservations': { req: void; res: void }
  /** 예약: 전체 씬 예약 수를 delta만큼 증감 (최소 0) */
  'scenes:adjustReserveAll': { req: { presetId: number; delta: number; ids?: number[] }; res: void }
  /** 모든 프리셋의 예약 총합 — 좌측 "씬 생성 n장" 표시용 */
  /** 보관한 프리셋의 예약은 세지 않는다 */
  'scenes:reservedTotal': { req: void; res: { total: number } }
  /** 편집 모드 일괄 작업 (선택 씬 대상) */
  /** 씬을 옮기면 씬 그림 폴더도 새 프리셋 아래로 옮긴다 */
  'scenes:bulkMove': {
    req: { ids: number[]; presetId: number }
    res: { moved: number; failed: number }
  }
  'scenes:bulkDelete': { req: { ids: number[] }; res: void }
  'scenes:bulkSetResolution': { req: { ids: number[]; width: number; height: number }; res: void }
  'scenes:bulkClearFavorites': { req: { ids: number[] }; res: void }
  'scenes:bulkClearImages': { req: { ids: number[] }; res: { deleted: number } }
  'scenes:clearCurationImages': {
    req: { sceneId: number }
    res: { deleted: number; error?: string }
  }
  'scenes:bulkExportZip': { req: { ids: number[] }; res: { count: number } }
  /** 씬 상세 이미지 페이지네이션 (수만 장 대비) */
  'scenes:images': {
    req: { sceneId: number; limit: number; offset: number; favoritesOnly?: boolean }
    res: { items: SceneImage[]; total: number }
  }
  /** 씬의 즐겨찾기 제외 전체 삭제 (파일 포함) */
  'scenes:deleteNonFavorites': { req: { sceneId: number }; res: { deleted: number } }
  'images:setFavorite': { req: { id: number; favorite: boolean }; res: void }
  /** 이미지 삭제 — 호출자가 파일 삭제 여부를 반드시 명시한다. */
  'images:delete': { req: { id: number; deleteFile: boolean }; res: void }
  /** 히스토리 전체 비우기 — 호출자가 파일 삭제 여부를 반드시 명시한다. */
  'images:clearAll': { req: { deleteFiles: boolean }; res: { count: number } }
  /** 씬 이미지 폴더 열기 (NAIS3_scene/<프리셋>/<씬>) */
  'scenes:openFolder': { req: { sceneId: number }; res: { ok: boolean } }
  /** 씬 JSON 내보내기/불러오기 (파일 다이얼로그, 활성 프리셋 기준) */
  'scenes:exportJson': { req: { presetId: number }; res: { saved: boolean } }
  'scenes:importJson': {
    req: { presetId: number }
    /** error: 파일이 깨졌거나 씬 파일이 아닐 때 이유 (그때는 아무것도 넣지 않는다) */
    res: { count: number; presetId: number; presetName: string | null; error?: string }
  }
  /** 활성 프리셋의 씬들을 ZIP으로 — 씬별 즐겨찾기 전부, 없으면 최상단 1장 (파일 다이얼로그) */
  'scenes:exportZip': { req: { presetId: number }; res: { count: number } }
  'vibes:list': { req: void; res: { folders: ListFolder[]; items: VibeItem[] } }
  /** 파일 다이얼로그(다중)로 추가 */
  'vibes:add': { req: { folderId: number | null }; res: { count: number } }
  /** 라이브러리/파일 드롭 경로로 추가 */
  'vibes:addPaths': {
    req: { filePaths: string[]; folderId: number | null }
    res: { count: number }
  }
  'vibes:update': {
    req: {
      id: number
      patch: Partial<Pick<VibeItem, 'name' | 'enabled' | 'strength' | 'infoExtracted'>>
    }
    res: void
  }
  'vibes:delete': { req: { id: number }; res: void }
  'vibes:duplicate': { req: { id: number }; res: { id: number } }
  'vibes:reorder': { req: { order: CharacterOrderEntry[] }; res: void }
  'vibes:folderCreate': { req: { name: string }; res: { id: number } }
  'vibes:folderRename': { req: { id: number; name: string }; res: void }
  'vibes:folderCollapse': { req: { id: number; collapsed: boolean }; res: void }
  'vibes:folderColor': { req: { id: number; color: string | null }; res: void }
  'vibes:folderDelete': { req: { id: number }; res: void }
  'crefs:list': { req: void; res: { folders: ListFolder[]; items: CharRefItem[] } }
  'crefs:add': { req: { folderId: number | null }; res: { count: number } }
  'crefs:addPaths': {
    req: { filePaths: string[]; folderId: number | null }
    res: { count: number }
  }
  'crefs:update': {
    req: {
      id: number
      patch: Partial<Pick<CharRefItem, 'name' | 'enabled' | 'refType' | 'strength' | 'fidelity'>>
    }
    res: void
  }
  'crefs:delete': { req: { id: number }; res: void }
  'crefs:duplicate': { req: { id: number }; res: { id: number } }
  'crefs:reorder': { req: { order: CharacterOrderEntry[] }; res: void }
  'crefs:folderCreate': { req: { name: string }; res: { id: number } }
  'crefs:folderRename': { req: { id: number; name: string }; res: void }
  'crefs:folderCollapse': { req: { id: number; collapsed: boolean }; res: void }
  'crefs:folderColor': { req: { id: number; color: string | null }; res: void }
  'crefs:folderDelete': { req: { id: number }; res: void }
  'gpt:status': { req: undefined; res: GptAuthStatus }
  'gpt:generate': { req: { request: GptRequest; count: number }; res: { ids: string[] } }
  'gpt:jobs': { req: undefined; res: { jobs: GptJob[] } }
  'gpt:cancel': { req: { id: string }; res: void }
  'gpt:clearFinished': { req: undefined; res: void }
  'gpt:images': {
    req: { limit: number; offset: number }
    res: { items: HistoryItem[]; total: number }
  }
  /** 표지: 작품 목록 (최근 수정 순) */
  'cover:list': { req: undefined; res: { items: CoverProjectSummary[] } }
  'cover:create': { req: { name: string }; res: { project: CoverProject } }
  'cover:load': { req: { id: string }; res: { project: CoverProject | null } }
  'cover:save': {
    req: { project: CoverProject }
    res: { updatedAt: number; archiveChanged?: boolean } | { error: string }
  }
  'cover:archiveList': { req: undefined; res: { items: CoverArchiveItem[] } }
  'cover:archiveDelete': { req: { id: string }; res: void }
  /** 표지 기록의 배경을 2배 확장해 새 기록으로 넣는다 (NAI 업스케일러, Anlas 사용) */
  'cover:archiveUpscale': { req: { id: string }; res: { id: string } | { error: string } }
  /** 작품 파일과 그 작품의 모든 이미지·마스크 삭제 */
  'cover:delete': { req: { id: string }; res: void }
  'cover:putBlob': { req: { bytes: Uint8Array }; res: { key: string } | { error: string } }
  /** 라이브러리·GPT·탐색기에서 끌어온 이미지 파일을 표지 저장소로 복사 */
  'cover:importPaths': {
    req: { paths: string[] }
    res: { items: { key: string; name: string }[]; failed: number }
  }
  'cover:getBlob': { req: { key: string }; res: { bytes: Uint8Array | null } }
  'cover:deleteBlobs': { req: { keys: string[] }; res: void }
  /** 기억해 둔 출력 폴더 */
  'cover:outputDir': { req: undefined; res: { dir: string | null } }
  'cover:pickOutputDir': { req: undefined; res: { dir: string | null } }
  /** PNG·WEBP 기본 이름을 받아 날짜와 순번을 붙이고 실제 저장 경로를 돌려준다. */
  'cover:writeOutput': {
    req: { folder: string; file: string; bytes: Uint8Array }
    res: { path: string } | { error: string }
  }
  'cover:openOutput': { req: { folder?: string }; res: { ok: boolean } }
}

/** 메인 → 렌더러 이벤트 채널 */
export interface IpcEventMap {
  /** 작품 MCP 도구 호출이 하나 끝날 때마다 */
  'mcp:activityAdded': McpActivity
  'queue:changed': QueueStatus
  /** 생성 완료 등으로 잔액이 갱신될 때 */
  'anlas:balance': { anlas: number; v5Usage?: V5UsageStatus | null }
  'generation:progress': {
    id: string
    stepIx: number
    totalSteps: number
    /** 중간 미리보기 PNG base64 (없을 수 있음) */
    previewPng?: string
  }
  /** 전체 히스토리를 다시 읽지 않고 새 이미지 한 장만 추가한다. */
  'images:added': HistoryItem
  /** 기존 이미지 파일이 제자리에서 수정됨 — 캐시 무효화와 썸네일 교체용. */
  'images:updated': {
    filePath: string
    thumbnail: string
    revision: number
    gradePercent?: number | null
    presetId?: string | null
    gradeHasOriginal?: boolean
  }
  'colorPreset:autoSkipped': Record<string, never>
  'colorPreset:changed': PresetList
  'colorGrade:progress': ColorGradeProgress
  /** 씬에 새 이미지가 생성됨 (목록/상세 갱신). filePath로 카드 즉시 낙관적 갱신 */
  'scenes:changed': { sceneId: number; filePath: string }
  /** 취소된 예약 생성이 씬 예약으로 돌아감 — 예약 수만 다시 읽는다 */
  'scenes:reservesChanged': { sceneIds: number[] }
  /** 앱 밖(클로 생성 창구)에서 프리셋·씬을 만들거나 고침 — 프리셋 목록과 지금 연 씬 목록을 다시 읽는다 */
  'scenePresets:changed': { presetId: number }
  /** 바이브 인코딩 완료 — 카드의 인코딩 표시 갱신용 */
  'vibes:encoded': Record<string, never>
  'gpt:changed': { jobs: GptJob[] }
  /** 자동 업데이트 상태 (이 저장소 GitHub release) */
  'update:status': {
    state: 'checking' | 'available' | 'none' | 'downloading' | 'downloaded' | 'error'
    version?: string
    percent?: number
    message?: string
    /** 지금 실행 중인 버전 */
    current?: string
    /** 포터블 복사본이면 자동 설치 대신 릴리스 페이지를 연다 */
    portable?: boolean
  }
}

/** 작품 MCP 창구 상태 */
export interface McpStatus {
  running: boolean
  port: number
  url: string
  /** 시작하지 못했을 때의 이유 (없으면 null) */
  error: string | null
  /**
   * 이 PC의 MCP를 설정으로 껐을 때만 있다. 같은 포트에 이어 둔 맥미니의 작품 MCP가
   * 답하면 'up', 통로가 내려가 있으면 'down'.
   */
  remote?: 'up' | 'down'
}

/** 작품 MCP 도구 호출 한 건의 기록. 본문·토큰은 담지 않는다 */
export interface McpActivity {
  id: string
  /** ISO 시각 */
  at: string
  /** 도구 이름 (work_save 등) */
  tool: string
  kind: 'read' | 'plan' | 'save' | 'create' | 'delete' | 'other'
  /** 플랫폼 site 이름 (eden 등). 없으면 null */
  site: string | null
  workId: string | null
  workTitle: string | null
  ok: boolean
  /** 저장 뒤 다시 읽어 같았는지. 해당 없으면 null */
  verified: boolean | null
  /** 화면에 보일 한 줄 (예: "로어북 4개 저장") */
  summary: string
  error: string | null
}
