import { useColorPresets } from '../stores/color-grade-store'
import {
  Bot,
  Coins,
  Download,
  Eye,
  EyeOff,
  FolderOpen,
  Info,
  Keyboard,
  KeyRound,
  Languages,
  Lock,
  Image as ImageIcon,
  Palette,
  Plus,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Trash2,
  Upload,
  Wand2
} from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { NaiAccountInfo, NaiAccountUsage } from '@shared/types'
import discordSvg from '../assets/discord.svg'
import { playChime } from '../lib/completion-alert'
import { cn } from '../lib/utils'
import { THEME_PRESETS } from '../lib/theme-presets'
import { useGenerationStore } from '../stores/generation-store'
import { useLayoutStore, type CenterMode } from '../stores/layout-store'
import { usePlatformSource } from '../lib/platform-source'
import { useThemeStore, type Theme } from '../stores/theme-store'
import { useStorageSettingsStore } from '../stores/storage-settings-store'
import { useCharactersStore } from '../stores/characters-store'
import { useFragmentsStore } from '../stores/fragments-store'
import { useVibesStore, useCharRefsStore } from '../stores/refs-store'
import { usePromptPresetsStore } from '../stores/prompt-presets-store'
import { useScenesStore } from '../stores/scenes-store'
import { useUpdateStore } from '../stores/update-store'
import { askConfirm } from '../stores/dialog-store'
import { toast } from '../stores/toast-store'
import { PRIVACY_MINUTES, usePrivacyStore } from '../stores/privacy-store'
import {
  SHORTCUT_LABELS,
  comboFromEvent,
  formatCombo,
  useShortcutsStore,
  type ShortcutAction
} from '../stores/shortcuts-store'
import { Segmented, SegmentedItem } from './ui/segmented'
import { TranslateSection } from './translate-settings'
import { OpenRouterSection } from './openrouter-settings'
import { AiReplySection } from './ai-reply-settings'
import { AssistantSection } from './assistant/assistant-settings'
import { Button } from './ui/button'
import { Dialog, DialogContent, DialogTitle } from './ui/dialog'
import { Input } from './ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select'
import { Slider } from './ui/slider'
import { Switch } from './ui/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from './ui/tabs'

type SectionId =
  | 'appearance'
  | 'generation'
  | 'storage'
  | 'privacy'
  | 'translate'
  | 'ai-helper'
  | 'assistant'
  | 'ai'
  | 'shortcuts'
  | 'account'
  | 'about'

const NAV: { id: SectionId; label: string; icon: typeof Info }[] = [
  { id: 'appearance', label: '모양', icon: Palette },
  { id: 'generation', label: '생성', icon: ImageIcon },
  { id: 'storage', label: '저장', icon: FolderOpen },
  { id: 'privacy', label: '프라이버시', icon: Lock },
  // 알림 모아보기(댓글 답글)에서만 쓰므로 알림 탭이 있을 때만 보인다.
  { id: 'translate', label: '번역', icon: Languages },
  // OpenRouter 키 — 댓글 번역과 태그 도우미가 같이 쓰므로 모든 프로필에 보인다
  { id: 'ai-helper', label: 'AI 도우미', icon: Wand2 },
  { id: 'assistant', label: 'AI 비서', icon: Bot },
  { id: 'ai', label: 'AI 답글', icon: Sparkles },
  { id: 'shortcuts', label: '단축키', icon: Keyboard },
  { id: 'account', label: 'NAI 계정', icon: KeyRound },
  { id: 'about', label: '정보', icon: Info }
]

function Row({
  label,
  hint,
  children
}: {
  label: string
  hint?: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="flex items-center justify-between gap-6 py-2.5">
      <div className="min-w-0">
        <p className="text-[13px] text-ink">{label}</p>
        {hint && <p className="mt-0.5 text-[12px] text-faint">{hint}</p>}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  )
}

function PrivacySection(): React.JSX.Element {
  const enabled = usePrivacyStore((s) => s.enabled)
  const minutes = usePrivacyStore((s) => s.minutes)
  const lockOnHide = usePrivacyStore((s) => s.lockOnHide)
  const setEnabled = usePrivacyStore((s) => s.setEnabled)
  const setMinutes = usePrivacyStore((s) => s.setMinutes)
  const setLockOnHide = usePrivacyStore((s) => s.setLockOnHide)
  const lock = usePrivacyStore((s) => s.lock)
  const setSettingsOpen = useLayoutStore((s) => s.setSettingsOpen)
  return (
    <div>
      <p className="mb-2 text-[12px] text-faint">
        자리를 비운 사이 화면이 보이지 않게 가려요. 잠겨 있어도 생성은 계속돼요.
      </p>
      <div className="divide-y divide-line">
        <Row
          label="프라이버시 모드"
          hint="설정한 시간 동안 움직임이 없으면 화면을 흐리게 가리고 잠가요"
        >
          <Switch checked={enabled} onCheckedChange={setEnabled} />
        </Row>
        <div className={cn('py-2.5', !enabled && 'pointer-events-none opacity-45')}>
          <div className="flex items-baseline justify-between">
            <p className="text-[13px] text-ink">잠그기까지</p>
            <p className="text-[12px] text-faint">이 창에서 마우스·키보드 움직임 기준</p>
          </div>
          <div className="mt-2 flex gap-1.5">
            {PRIVACY_MINUTES.map((m) => (
              <button
                key={m}
                onClick={() => setMinutes(m)}
                className={cn(
                  'h-9 flex-1 rounded-lg text-[13px] font-semibold transition-colors',
                  minutes === m
                    ? 'bg-accent-fill text-on-accent'
                    : 'bg-surface-2 text-muted hover:text-ink'
                )}
              >
                {m}분
              </button>
            ))}
          </div>
        </div>
        <div className={cn(!enabled && 'pointer-events-none opacity-45')}>
          <Row label="바로 잠그기" hint="단축키로 지금 바로 가려요">
            <span className="flex gap-1">
              <kbd className="rounded-md bg-surface-2 px-2 py-0.5 text-[12px] font-bold text-muted">
                Ctrl
              </kbd>
              <kbd className="rounded-md bg-surface-2 px-2 py-0.5 text-[12px] font-bold text-muted">
                L
              </kbd>
            </span>
          </Row>
          <Row label="창을 내리면 바로 잠그기" hint="최소화하면 돌아왔을 때 잠겨 있어요">
            <Switch checked={lockOnHide} onCheckedChange={setLockOnHide} />
          </Row>
        </div>
      </div>
      <Button
        variant="ghost"
        disabled={!enabled}
        className="mt-3 h-10 w-full bg-accent-soft font-semibold text-accent hover:bg-accent-soft"
        onClick={() => {
          setSettingsOpen(false)
          window.setTimeout(() => lock('manual'), 150)
        }}
      >
        지금 잠가 보기
      </Button>
    </div>
  )
}

function AppearanceSection(): React.JSX.Element {
  const presetId = useThemeStore((s) => s.presetId)
  const setPreset = useThemeStore((s) => s.setPreset)
  const uiFont = useThemeStore((s) => s.uiFont)
  const setUiFont = useThemeStore((s) => s.setUiFont)
  const uiSize = useThemeStore((s) => s.uiSize)
  const setUiSize = useThemeStore((s) => s.setUiSize)
  const promptSize = useThemeStore((s) => s.promptSize)
  const setPromptSize = useThemeStore((s) => s.setPromptSize)

  return (
    <div className="divide-y divide-line">
      <Row label="색상 모드">
        <ThemeModePicker />
      </Row>
      <Row label="테마 프리셋">
        <Select value={presetId} onValueChange={setPreset}>
          <SelectTrigger className="w-44">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {THEME_PRESETS.map((p) => (
              <SelectItem key={p.id} value={p.id}>
                {p.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Row>
      <Row label="UI 폰트" hint="비우면 기본 폰트">
        <Input
          className="w-44"
          value={uiFont}
          placeholder="Pretendard"
          onChange={(e) => setUiFont(e.target.value)}
        />
      </Row>
      <Row label={`UI 크기 — ${uiSize}px`}>
        <Slider
          className="w-44"
          min={11}
          max={18}
          step={0.5}
          value={[uiSize]}
          onValueChange={([v]) => setUiSize(v)}
        />
      </Row>
      <Row label={`프롬프트 폰트 크기 — ${promptSize}px`} hint="기본/캐릭터 프롬프트 입력 박스">
        <Slider
          className="w-44"
          min={12}
          max={22}
          step={0.5}
          value={[promptSize]}
          onValueChange={([v]) => setPromptSize(v)}
        />
      </Row>
      <div className="py-2.5">
        <p className="text-[13px] text-ink">위쪽에 보일 탭</p>
        <p className="mt-0.5 text-[12px] text-faint">
          끈 탭은 위쪽 줄에서 숨겨요. 생성 탭은 늘 보여요.
        </p>
        <PageToggles />
      </div>
    </div>
  )
}

function ThemeModePicker(): React.JSX.Element {
  const theme = useThemeStore((s) => s.theme)
  const setTheme = useThemeStore((s) => s.setTheme)
  return (
    <Segmented
      value={theme}
      onValueChange={(v) => v && setTheme(v as Theme)}
      aria-label="색상 모드"
    >
      <SegmentedItem value="light">라이트</SegmentedItem>
      <SegmentedItem value="dark">다크</SegmentedItem>
      <SegmentedItem value="system">시스템</SegmentedItem>
    </Segmented>
  )
}

const TOGGLABLE_PAGES: { id: CenterMode; label: string }[] = [
  { id: 'scene', label: '씬' },
  { id: 'curation', label: '선별' },
  { id: 'director', label: '디렉터' },
  { id: 'library', label: '라이브러리' },
  { id: 'gpt', label: 'GPT 이미지' },
  { id: 'cover', label: '표지' },
  { id: 'works', label: '작품' }
]

function PageToggles(): React.JSX.Element {
  const hiddenPages = useLayoutStore((s) => s.hiddenPages)
  const setPageHidden = useLayoutStore((s) => s.setPageHidden)
  // 작품 탭은 본 프로필에만 있다
  const platforms = usePlatformSource()
  const pages = TOGGLABLE_PAGES.filter((p) => p.id !== 'works' || !!platforms)
  return (
    <div className="mt-2 divide-y divide-line rounded-lg bg-paper px-3">
      {pages.map((p) => {
        const on = !hiddenPages.includes(p.id)
        return (
          <label
            key={p.id}
            className="flex h-10 cursor-pointer items-center justify-between text-[13px] text-ink"
          >
            {p.label}
            <Switch checked={on} onCheckedChange={(v) => setPageHidden(p.id, !v)} />
          </label>
        )
      })}
    </div>
  )
}

function GenerationSection(): React.JSX.Element {
  const [streaming, setStreaming] = useState(true)
  const [delay, setDelay] = useState(600)
  const [alertSound, setAlertSound] = useState(false)
  const [alertNative, setAlertNative] = useState(false)
  const promptSplitEnabled = useGenerationStore((s) => s.promptSplitEnabled)
  const setPromptSplitEnabled = useGenerationStore((s) => s.setPromptSplitEnabled)
  const [generalWeight, setGeneralWeight] = useState(DEFAULT_GENERAL_WEIGHT)
  const [claudeGen, setClaudeGen] = useState(true)

  useEffect(() => {
    void window.nais.invoke('settings:get', { key: 'claude_gen_enabled' }).then(({ value }) => {
      setClaudeGen(value !== '0')
    })
    void window.nais.invoke('settings:get', { key: GENERAL_WEIGHT_KEY }).then(({ value }) => {
      setGeneralWeight(parseGeneralWeight(value))
    })
    void window.nais.invoke('settings:get', { key: 'gen_streaming' }).then(({ value }) => {
      setStreaming(value !== '0')
    })
    void window.nais.invoke('settings:get', { key: 'gen_delay_ms' }).then(({ value }) => {
      if (value != null && value !== '') setDelay(Number(value))
    })
    void window.nais.invoke('settings:get', { key: 'alert_sound' }).then(({ value }) => {
      setAlertSound(value === '1')
    })
    void window.nais.invoke('settings:get', { key: 'alert_native' }).then(({ value }) => {
      setAlertNative(value === '1')
    })
  }, [])

  return (
    <div className="divide-y divide-line">
      <Row label="스트리밍 생성" hint="생성 과정을 실시간 미리보기">
        <Switch
          checked={streaming}
          onCheckedChange={(v) => {
            setStreaming(v)
            void window.nais.invoke('settings:set', { key: 'gen_streaming', value: v ? '1' : '0' })
          }}
        />
      </Row>
      <Row label="프롬프트 3분할" hint="고정 / 가변 / 디테일 칸으로 나누기">
        <Switch checked={promptSplitEnabled} onCheckedChange={setPromptSplitEnabled} />
      </Row>
      <Row
        label={`일반 태그 약화 — ${generalWeight.toFixed(2)}`}
        hint="토글을 켜면 고정 칸 아래를 이 값으로 감싸요 (기본 0.75)"
      >
        <div className="flex items-center gap-2">
          <Slider
            className="w-36"
            min={GENERAL_WEIGHT_MIN}
            max={GENERAL_WEIGHT_MAX}
            step={0.01}
            value={[generalWeight]}
            onValueChange={([v]) => setGeneralWeight(v)}
            onValueCommit={([v]) =>
              void window.nais.invoke('settings:set', { key: GENERAL_WEIGHT_KEY, value: String(v) })
            }
          />
          <button
            type="button"
            className="rounded-md px-1.5 py-0.5 text-[11px] text-muted hover:bg-surface-2 hover:text-ink disabled:opacity-40"
            disabled={Math.abs(generalWeight - DEFAULT_GENERAL_WEIGHT) < 0.001}
            onClick={() => {
              setGeneralWeight(DEFAULT_GENERAL_WEIGHT)
              void window.nais.invoke('settings:set', {
                key: GENERAL_WEIGHT_KEY,
                value: String(DEFAULT_GENERAL_WEIGHT)
              })
            }}
          >
            기본값
          </button>
        </div>
      </Row>
      <Row label={`생성 지연 — ${(delay / 1000).toFixed(1)}초`} hint="연속 생성 간격">
        <Slider
          className="w-44"
          min={0}
          max={5000}
          step={100}
          value={[delay]}
          onValueChange={([v]) => setDelay(v)}
          onValueCommit={([v]) => void window.nais.invoke('gen:setDelay', { ms: v })}
        />
      </Row>
      <Row label="완료 알림음" hint="큐가 다 끝나면 알림음 재생">
        <Switch
          checked={alertSound}
          onCheckedChange={(v) => {
            setAlertSound(v)
            void window.nais.invoke('settings:set', { key: 'alert_sound', value: v ? '1' : '0' })
            if (v) playChime() // 미리 듣기
          }}
        />
      </Row>
      <Row label="완료 알림 (시스템)" hint="다른 창을 보고 있을 때 macOS/Windows 알림 표시">
        <Switch
          checked={alertNative}
          onCheckedChange={(v) => {
            setAlertNative(v)
            void window.nais.invoke('settings:set', { key: 'alert_native', value: v ? '1' : '0' })
          }}
        />
      </Row>
      <Row label="클로 생성 창구" hint="클로 세션이 「클로 생성」 프리셋에 씬을 만들어 대기열에 넣어요">
        <Switch
          checked={claudeGen}
          onCheckedChange={(v) => {
            setClaudeGen(v)
            void window.nais.invoke('settings:set', {
              key: 'claude_gen_enabled',
              value: v ? '1' : '0'
            })
          }}
        />
      </Row>
    </div>
  )
}

/** 저장 폴더 한 줄 (메인/씬 공용) — 경로 표시 + 변경 + 기본값 복귀 */
function SaveDirRow({
  target,
  label,
  hint
}: {
  target: 'main' | 'scene'
  label: string
  hint: string
}): React.JSX.Element {
  const [dir, setDir] = useState('')
  const [isDefault, setIsDefault] = useState(true)
  const refresh = (): void => {
    void window.nais.invoke('settings:getSaveDir', { target }).then((r) => {
      setDir(r.dir)
      setIsDefault(r.isDefault)
    })
  }
  useEffect(refresh, [target])
  return (
    <div className="flex flex-col gap-1.5">
      <div>
        <p className="text-[13px] text-ink">{label}</p>
        <p className="text-[12px] text-faint">{hint}</p>
      </div>
      <div className="flex w-full min-w-0 items-center gap-1.5 overflow-hidden">
        <div
          className="w-0 min-w-0 flex-1 truncate rounded-md border border-line bg-surface-2/60 px-3 py-2 font-mono text-[12px] text-muted"
          title={dir}
        >
          {dir}
        </div>
        <Button
          variant="default"
          className="gap-1"
          onClick={async () => {
            const r = await window.nais.invoke('settings:pickSaveDir', { target })
            if (r.dir) refresh()
          }}
        >
          <FolderOpen size={14} /> 변경
        </Button>
        {!isDefault && (
          <Button
            variant="ghost"
            title="기본 폴더로"
            onClick={async () => {
              await window.nais.invoke('settings:resetSaveDir', { target })
              refresh()
            }}
          >
            <RotateCcw size={14} />
          </Button>
        )}
      </div>
    </div>
  )
}

function ColorFilterRow(): React.JSX.Element {
  const label = '저장할 때 색감'
  const autoKey = 'color_grade_auto'
  const percentKey = 'color_grade_percent'
  const { presets, errors } = useColorPresets()
  const [chosen, setChosen] = useState('basic')
  const missing = !presets.some((p) => p.id === chosen)
  function choose(id: string): void {
    setChosen(id)
    void window.nais.invoke('settings:set', { key: 'color_preset', value: id })
  }
  const [auto, setAuto] = useState(false)
  const [percent, setPercent] = useState(40)
  useEffect(() => {
    void window.nais
      .invoke('settings:get', { key: autoKey })
      .then(({ value }) => setAuto(value === '1'))
    void window.nais
      .invoke('settings:get', { key: 'color_preset' })
      .then(({ value }) => setChosen(value ?? 'basic'))
    void window.nais.invoke('settings:get', { key: percentKey }).then(({ value }) => {
      const n = Number(value)
      if (value?.trim() && Number.isFinite(n))
        setPercent(Math.round(Math.max(0, Math.min(100, n)) / 10) * 10)
    })
  }, [autoKey, percentKey])
  return (
    <>
      <Row label={label} hint="새 그림에 자동 적용 · 원본 보관">
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2">
            <Slider
              aria-label={label + ' 세기'}
              min={0}
              max={100}
              step={10}
              value={[percent]}
              onValueChange={([v]) => {
                setPercent(v)
                void window.nais.invoke('settings:set', {
                  key: percentKey,
                  value: String(v)
                })
              }}
              className="w-28"
            />
            <span className="w-10 text-right text-[13px] font-semibold tabular-nums text-ink">
              {percent}%
            </span>
          </div>
          <Switch
            aria-label={label}
            checked={auto}
            onCheckedChange={(v) => {
              setAuto(v)
              void window.nais.invoke('settings:set', {
                key: autoKey,
                value: v ? '1' : '0'
              })
            }}
          />
        </div>
      </Row>
      <Row
        label="프리셋"
        hint={
          [...errors, missing ? '선택한 색감 프리셋 없음' : ''].filter(Boolean).join(' · ') ||
          undefined
        }
      >
        <div className="flex items-center gap-2">
          <Select value={missing ? '' : chosen} onValueChange={choose}>
            <SelectTrigger className="w-32" aria-label="색감 프리셋">
              <SelectValue placeholder="선택 필요" />
            </SelectTrigger>
            <SelectContent>
              {presets.map((p) => (
                <SelectItem key={p.id} value={p.id}>
                  {p.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button
            size="sm"
            variant="ghost"
            onClick={async () => {
              const r = await window.nais.invoke('colorPreset:import', undefined)
              if (r.error) toast(r.error, 'error')
              if (r.id) choose(r.id)
            }}
          >
            불러오기
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={async () => {
              const r = await window.nais.invoke('colorPreset:openFolder', undefined)
              if (r.error) toast(r.error, 'error')
            }}
          >
            폴더 열기
          </Button>
        </div>
      </Row>
    </>
  )
}

function StorageSection(): React.JSX.Element {
  const [autoSave, setAutoSave] = useState(true)
  const [format, setFormat] = useState('png')
  const [dateFolders, setDateFolders] = useState(true)
  const [libraryMode, setLibraryMode] = useState<'classic' | 'folders'>('classic')
  const stripExif = useStorageSettingsStore((s) => s.stripExif)
  const historyDeleteFile = useStorageSettingsStore((s) => s.historyDeleteFile)
  const loadStorageSettings = useStorageSettingsStore((s) => s.load)
  const setStripExif = useStorageSettingsStore((s) => s.setStripExif)
  const setHistoryDeleteFile = useStorageSettingsStore((s) => s.setHistoryDeleteFile)

  useEffect(() => {
    void loadStorageSettings()
    void window.nais
      .invoke('settings:get', { key: 'auto_save' })
      .then(({ value }) => setAutoSave(value !== '0'))
    void window.nais
      .invoke('settings:get', { key: 'image_format' })
      .then(({ value }) => setFormat(value || 'png'))
    void window.nais
      .invoke('settings:get', { key: 'date_folders' })
      .then(({ value }) => setDateFolders(value !== '0'))
    void window.nais
      .invoke('settings:get', { key: 'library_view_mode' })
      .then(({ value }) => setLibraryMode(value === 'folders' ? 'folders' : 'classic'))
  }, [loadStorageSettings])

  return (
    <div className="flex flex-col gap-3">
      <div className="-mb-1 divide-y divide-line">
        <Row label="자동 저장" hint="끄면 저장 폴더 대신 앱 내부에 보관">
          <Switch
            checked={autoSave}
            onCheckedChange={(v) => {
              setAutoSave(v)
              void window.nais.invoke('settings:set', { key: 'auto_save', value: v ? '1' : '0' })
            }}
          />
        </Row>
        <Row label="날짜별 폴더" hint="메인 저장 폴더 안을 YYYY-MM-DD로 정리">
          <Switch
            checked={dateFolders}
            onCheckedChange={(v) => {
              setDateFolders(v)
              void window.nais.invoke('settings:set', { key: 'date_folders', value: v ? '1' : '0' })
            }}
          />
        </Row>
        <ColorFilterRow />
        <Row
          label="숙련자 옵션 · 라이브러리 화면"
          hint="기존 갤러리와 중첩 가상 폴더 탐색 화면을 전환"
        >
          <Select
            value={libraryMode}
            onValueChange={(value) => {
              const mode = value as 'classic' | 'folders'
              setLibraryMode(mode)
              void window.nais.invoke('settings:set', { key: 'library_view_mode', value: mode })
              window.dispatchEvent(new CustomEvent('nais:library-view-mode', { detail: mode }))
            }}
          >
            <SelectTrigger className="w-40">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="classic">기존 라이브러리</SelectItem>
              <SelectItem value="folders">가상 폴더 탐색</SelectItem>
            </SelectContent>
          </Select>
        </Row>
        <Row label="EXIF 자동 제거" hint="저장 이미지의 프롬프트·EXIF/XMP 메타데이터 제거">
          <Switch checked={stripExif} onCheckedChange={(value) => void setStripExif(value)} />
        </Row>
        <Row label="히스토리 삭제 시 파일도 삭제" hint="끄면 기록만 지우고 저장된 파일은 보존">
          <Switch
            checked={historyDeleteFile}
            onCheckedChange={(v) => {
              void setHistoryDeleteFile(v)
            }}
          />
        </Row>
        <Row label="이미지 포맷" hint="WEBP는 용량이 더 작음">
          <Select
            value={format}
            onValueChange={(v) => {
              setFormat(v)
              void window.nais.invoke('settings:set', { key: 'image_format', value: v })
            }}
          >
            <SelectTrigger className="w-28">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="png">PNG</SelectItem>
              <SelectItem value="webp">WEBP</SelectItem>
            </SelectContent>
          </Select>
        </Row>
      </div>
      <SaveDirRow
        target="main"
        label="메인 저장 폴더"
        hint="일반 생성 이미지가 이 폴더에 바로 쌓임"
      />
      <SaveDirRow
        target="scene"
        label="씬 저장 폴더"
        hint="이 폴더 아래 프리셋/씬 이름으로 정리됨"
      />

      <div className="mt-1 border-t border-line pt-3">
        <p className="text-[13px] text-ink">데이터 백업</p>
        <p className="mt-0.5 text-[12px] text-faint">라이브러리 전체 JSON (NAIS2 백업 호환)</p>
        <BackupButtons />
      </div>
    </div>
  )
}

function BackupButtons(): React.JSX.Element {
  return (
    <div className="mt-2 flex items-center gap-2">
      <Button
        variant="default"
        className="gap-1.5"
        onClick={async () => {
          const r = await window.nais.invoke('backup:export', undefined)
          if (r.saved) toast('내보내기 완료', 'success')
        }}
      >
        <Upload size={14} /> 내보내기
      </Button>
      <Button
        variant="default"
        className="gap-1.5"
        onClick={async () => {
          const ok = await askConfirm('데이터 불러오기', {
            message: '데이터를 불러오면 기존 데이터가 사라질 수 있어요. 계속할까요?',
            confirmLabel: '불러오기',
            danger: true
          })
          if (!ok) return
          const r = await window.nais.invoke('backup:import', undefined)
          if ('canceled' in r) return
          if ('error' in r) {
            toast(`가져오기 오류: ${r.error}`, 'error')
            return
          }
          toast(r.summary, 'success')
          // 관련 스토어 새로고침
          void useCharactersStore.getState().load()
          void useFragmentsStore.getState().load()
          void useVibesStore.getState().load()
          void useCharRefsStore.getState().load()
          void usePromptPresetsStore.getState().load()
          void useScenesStore.getState().loadPresets()
          // 메인 프롬프트가 바뀌었으면 재하이드레이트
          if (r.needsPromptReload) void useGenerationStore.getState().hydrate()
        }}
      >
        <Download size={14} /> 불러오기
      </Button>
    </div>
  )
}

function ShortcutsSection(): React.JSX.Element {
  const bindings = useShortcutsStore((s) => s.bindings)
  const recording = useShortcutsStore((s) => s.recording)
  const setRecording = useShortcutsStore((s) => s.setRecording)
  const setBinding = useShortcutsStore((s) => s.setBinding)
  const resetDefaults = useShortcutsStore((s) => s.resetDefaults)

  // 녹화 중 키 입력을 캡처
  useEffect(() => {
    if (!recording) return
    const onKey = (e: KeyboardEvent): void => {
      e.preventDefault()
      if (e.key === 'Escape') {
        setRecording(null)
        return
      }
      const combo = comboFromEvent(e)
      if (combo) setBinding(recording, combo)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [recording, setBinding, setRecording])
  // 키 입력 중에 창을 닫거나 다른 탭으로 가면 녹화를 끝낸다 — 남아 있으면 모든 단축키가 멈췄다
  useEffect(() => () => useShortcutsStore.getState().setRecording(null), [])

  return (
    <div className="flex flex-col gap-1">
      <div className="mb-1 flex items-center justify-between">
        <p className="text-[12px] text-faint">항목을 클릭하고 새 키 조합을 누르세요.</p>
        <Button size="sm" variant="ghost" className="gap-1" onClick={resetDefaults}>
          <RotateCcw size={12} /> 기본값
        </Button>
      </div>
      <div className="divide-y divide-line">
        {(Object.keys(SHORTCUT_LABELS) as ShortcutAction[]).map((action) => (
          <div key={action} className="flex items-center justify-between gap-4 py-2.5">
            <span className="text-[13px] text-ink">{SHORTCUT_LABELS[action]}</span>
            <button
              onClick={() => setRecording(recording === action ? null : action)}
              className={cn(
                'min-w-24 rounded-md border px-3 py-1 text-center font-mono text-[12px] transition-colors',
                recording === action
                  ? 'border-accent bg-accent/10 text-accent'
                  : 'border-line bg-surface-2/60 text-muted hover:text-ink'
              )}
            >
              {recording === action ? '키 입력…' : formatCombo(bindings[action])}
            </button>
          </div>
        ))}
      </div>
    </div>
  )
}

function formatUsageDuration(seconds: number): string {
  if (seconds <= 0) return '—'
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  if (hours > 0) return `${hours}시간 ${minutes}분`
  return minutes > 0 ? `${minutes}분 ${seconds % 60}초` : `${seconds}초`
}

/** 계정 메모 — 칸을 벗어나거나 Enter를 누르면 저장한다. Esc는 되돌린다. */
function AccountMemo({
  account,
  onSaved,
  onError
}: {
  account: NaiAccountInfo
  onSaved: (memo: string) => void
  onError: (error: string) => void
}): React.JSX.Element {
  const [draft, setDraft] = useState(account.memo)
  const [saved, setSaved] = useState(false)

  async function save(): Promise<void> {
    const memo = draft.trim()
    if (memo === account.memo) {
      setDraft(memo)
      return
    }
    const result = await window.nais
      .invoke('nai:setAccountMemo', { id: account.id, memo })
      .catch(() => ({ ok: false, error: '메모를 저장하지 못했어요' }))
    if (!result.ok) {
      setDraft(account.memo)
      onError(result.error ?? '메모를 저장하지 못했어요')
      return
    }
    onSaved(memo)
    setSaved(true)
    window.setTimeout(() => setSaved(false), 1500)
  }

  return (
    <div className="relative mb-1.5">
      <Input
        className="h-8 pr-14 text-[12px]"
        value={draft}
        maxLength={200}
        placeholder="메모"
        aria-label={`${account.name} 메모`}
        spellCheck={false}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => void save()}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur()
          if (e.key === 'Escape') {
            e.stopPropagation()
            setDraft(account.memo)
          }
        }}
      />
      {saved && (
        <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-[11px] text-accent">
          저장됨
        </span>
      )}
    </div>
  )
}

function AccountSection(): React.JSX.Element {
  const [accounts, setAccounts] = useState<NaiAccountInfo[]>([])
  const [accountUsage, setAccountUsage] = useState<NaiAccountUsage[]>([])
  const [usageLoading, setUsageLoading] = useState(true)
  const [usageDate, setUsageDate] = useState('')
  const [updatedAt, setUpdatedAt] = useState('')
  const [usageError, setUsageError] = useState(false)
  const usageInFlight = useRef(false)
  const [draft, setDraft] = useState('')
  const [adding, setAdding] = useState(false)
  const [status, setStatus] = useState<'idle' | 'checking' | 'ok' | 'fail'>('idle')
  const [message, setMessage] = useState('')
  const [revealed, setRevealed] = useState<Record<string, string>>({})
  const refreshAnlas = useGenerationStore((s) => s.refreshAnlas)
  // 가속 모드는 Custom 1에서만 있다. 계정마다 가속에 쓸지 고른다.
  const accelerationAvailable = useGenerationStore((s) => s.queue?.accelerationAvailable ?? false)
  const accelerationEnabled = useGenerationStore((s) => s.queue?.accelerationEnabled ?? false)
  const acceleratedCount = accounts.filter((account) => account.accelerated).length

  async function setAccelerated(account: NaiAccountInfo, on: boolean): Promise<void> {
    setAccounts((prev) => prev.map((a) => (a.id === account.id ? { ...a, accelerated: on } : a)))
    const result = await window.nais
      .invoke('acceleration:setAccount', { id: account.id, enabled: on })
      .catch(() => ({ ok: false, error: '가속 계정 설정을 저장하지 못했어요' }))
    if (!result.ok) {
      setAccounts((prev) => prev.map((a) => (a.id === account.id ? { ...a, accelerated: !on } : a)))
      setStatus('fail')
      setMessage(result.error ?? '가속 계정 설정을 저장하지 못했어요')
    }
  }

  const refreshUsage = useCallback(async (): Promise<void> => {
    if (usageInFlight.current) return
    usageInFlight.current = true
    setUsageLoading(true)
    try {
      const { items, date } = await window.nais.invoke('nai:accountUsage', undefined)
      setAccountUsage(items)
      setUsageDate(date)
      setUpdatedAt(new Date().toLocaleTimeString('ko-KR', { hour12: false }))
      setUsageError(false)
    } catch {
      setUsageError(true)
    } finally {
      usageInFlight.current = false
      setUsageLoading(false)
    }
  }, [])

  const refresh = useCallback((): void => {
    void window.nais.invoke('nai:accounts', undefined).then(({ accounts: next }) => {
      setAccounts(next)
      if (next.length === 0) setAdding(true)
    })
    void refreshUsage()
  }, [refreshUsage])
  useEffect(() => {
    const initialTimer = window.setTimeout(refresh, 0)
    const timer = window.setInterval(() => void refreshUsage(), 30000)
    let generatedTimer: number | undefined
    const off = window.nais.on('images:added', () => {
      window.clearTimeout(generatedTimer)
      generatedTimer = window.setTimeout(() => void refreshUsage(), 1500)
    })
    return () => {
      off()
      window.clearTimeout(initialTimer)
      window.clearInterval(timer)
      window.clearTimeout(generatedTimer)
    }
  }, [refresh, refreshUsage])

  async function toggleReveal(account: NaiAccountInfo): Promise<void> {
    if (revealed[account.id]) {
      setRevealed((prev) => {
        const next = { ...prev }
        delete next[account.id]
        return next
      })
      return
    }
    const { token } = await window.nais.invoke('nai:revealAccount', { id: account.id })
    if (token) setRevealed((prev) => ({ ...prev, [account.id]: token }))
  }

  async function addAccount(): Promise<void> {
    if (!draft.trim()) return
    setStatus('checking')
    const result = await window.nais.invoke('nai:addAccount', { token: draft.trim() })
    if (result.valid) {
      setStatus('ok')
      if (result.subscription && accounts.length === 0) {
        useGenerationStore.getState().setSubscriptionTier(result.subscription.tier)
      }
      setMessage(`계정 연결됨 — ${result.subscription?.tier ?? '?'}`)
      setDraft('')
      setAdding(false)
      refresh()
      void refreshAnlas()
    } else {
      setStatus('fail')
      setMessage(result.error ?? '토큰 검증 실패')
    }
  }

  async function removeAccount(id: string): Promise<void> {
    const result = await window.nais.invoke('nai:deleteAccount', { id })
    if (!result.deleted) {
      setStatus('fail')
      setMessage(result.error ?? '계정 삭제 실패')
      return
    }
    setRevealed((prev) => {
      const next = { ...prev }
      delete next[id]
      return next
    })
    setStatus('idle')
    refresh()
    void refreshAnlas()
  }

  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-[13px] text-ink">NAI API 계정</p>
          <p className="text-[12px] text-faint">
            {accelerationAvailable
              ? `등록한 계정은 OS 키체인으로 암호화해요. 가속 모드에서는 체크한 계정이 각각 한 장씩 생성해요${accelerationEnabled ? '' : ' (지금은 가속 모드가 꺼져 있어 계정 1만 써요)'}.`
              : '등록한 계정은 OS 키체인으로 암호화해요.'}
          </p>
          <p className="mt-1 text-[12px] text-faint">
            토큰은 NovelAI 웹 → Account Settings → Get Persistent API Token에서 받아요(pst-로 시작).
          </p>
        </div>
        <Button
          size="sm"
          variant="default"
          className="shrink-0 gap-1.5"
          onClick={() => {
            setAdding(true)
            setStatus('idle')
          }}
        >
          <Plus size={13} /> 계정 추가
        </Button>
      </div>

      <div className="flex items-center justify-between gap-2 text-[11px] text-faint">
        <span>
          {usageDate} ·{' '}
          {usageError ? '조회 실패 · 이전 표시값' : updatedAt ? `${updatedAt} 조회` : '조회 중…'}
        </span>
        <Button
          size="sm"
          variant="ghost"
          disabled={usageLoading}
          onClick={() => void refreshUsage()}
        >
          <RotateCcw size={12} className={cn('mr-1', usageLoading && 'animate-spin')} /> 새로고침
        </Button>
      </div>
      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto pr-1 no-scrollbar">
        {accounts.map((account) => {
          const isRevealed = !!revealed[account.id]
          const masked = `${account.prefix}${'*'.repeat(Math.max(0, account.length - account.prefix.length))}`
          const metrics = accountUsage.find((item) => item.accountId === account.id)
          const v5Text = metrics?.v5Usage
            ? v5UsageText(metrics.v5Usage) + (metrics.v5Usage.isNegative ? ' · 제한' : '')
            : '—'
          return (
            <div key={account.id} className="rounded-lg border border-line bg-surface-2/40 p-2.5">
              <div className="mb-1.5 flex items-center gap-2">
                <p className="text-[12px] font-medium text-muted">{account.name}</p>
                {metrics?.tier && (
                  <span className="rounded-full bg-surface-2 px-1.5 py-0.5 text-[11px] uppercase text-faint">
                    {metrics.tier}
                  </span>
                )}
                {usageLoading && !metrics && (
                  <span className="text-[11px] text-faint">사용량 조회 중…</span>
                )}
                {accelerationAvailable && (
                  <label
                    className={cn(
                      'ml-auto flex cursor-pointer select-none items-center gap-1.5 text-[11px]',
                      account.accelerated ? 'font-medium text-accent' : 'text-faint'
                    )}
                    title={
                      account.accelerated && acceleratedCount <= 1
                        ? '가속 모드에는 계정이 하나 이상 있어야 해요'
                        : '가속 모드에서 이 계정으로도 생성해요'
                    }
                  >
                    <input
                      type="checkbox"
                      className="size-3.5 accent-accent"
                      checked={account.accelerated}
                      disabled={account.accelerated && acceleratedCount <= 1}
                      onChange={(e) => void setAccelerated(account, e.target.checked)}
                    />
                    가속 모드
                  </label>
                )}
              </div>
              <AccountMemo
                key={account.id}
                account={account}
                onSaved={(memo) =>
                  setAccounts((prev) => prev.map((a) => (a.id === account.id ? { ...a, memo } : a)))
                }
                onError={(error) => {
                  setStatus('fail')
                  setMessage(error)
                }}
              />
              <div className="flex gap-1.5">
                <Input
                  className="cursor-default font-mono"
                  value={isRevealed ? revealed[account.id] : masked}
                  readOnly
                  autoComplete="off"
                  spellCheck={false}
                />
                <Button
                  size="icon"
                  variant="default"
                  title={isRevealed ? '토큰 숨기기' : '토큰 보기'}
                  onClick={() => void toggleReveal(account)}
                >
                  {isRevealed ? <EyeOff size={14} /> : <Eye size={14} />}
                </Button>
                <Button
                  size="icon"
                  variant="default"
                  className="hover:text-danger"
                  title={`${account.name} 삭제`}
                  onClick={() => void removeAccount(account.id)}
                >
                  <Trash2 size={14} />
                </Button>
              </div>
              <div className="mt-2 grid grid-cols-5 gap-1.5 border-t border-line/70 pt-2 text-center">
                <div>
                  <p className="font-mono text-[13px] text-ink">
                    {metrics?.anlas != null ? metrics.anlas.toLocaleString() : '—'}
                  </p>
                  <p className="text-[11px] text-faint">Anlas 잔액</p>
                </div>
                <div>
                  <p className="font-mono text-[13px] text-ink">{v5Text}</p>
                  {metrics?.v5Usage && (
                    <p className="text-[11px] text-muted" title={V5_ESTIMATE_BASIS}>
                      약 {estimateV5Images(metrics.v5Usage).toLocaleString()}장*
                    </p>
                  )}
                  <p className="text-[11px] text-faint">V5 잔량</p>
                </div>
                <div>
                  <p className="font-mono text-[12px] text-ink">
                    {metrics?.v5Usage
                      ? formatUsageDuration(metrics.v5Usage.timeUntilNextPercent)
                      : '—'}
                  </p>
                  <p
                    className="text-[11px] text-faint"
                    title="서버가 알려 주는 지금 1%당 충전 시간이에요. 다음 충전 시각이나 고정 주기는 아니에요."
                  >
                    1%당 충전
                  </p>
                </div>
                <div>
                  <p className="font-mono text-[13px] text-ink">
                    {metrics ? `${metrics.today.v45}장` : '—'}
                  </p>
                  <p className="text-[11px] text-faint">오늘 V4.5</p>
                </div>
                <div>
                  <p className="font-mono text-[13px] text-ink">
                    {metrics ? `${metrics.today.v5}장` : '—'}
                  </p>
                  <p className="text-[11px] text-faint">오늘 V5</p>
                </div>
              </div>
            </div>
          )
        })}

        {adding && (
          <div className="rounded-lg border border-accent/40 bg-surface-2/40 p-2.5">
            <p className="mb-1.5 text-[12px] font-medium text-muted">계정 {accounts.length + 1}</p>
            <div className="flex gap-1.5">
              <Input
                className="font-mono"
                value={draft}
                placeholder="pst-..."
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => {
                  setDraft(event.target.value)
                  setStatus('idle')
                }}
                onKeyDown={(event) => event.key === 'Enter' && void addAccount()}
              />
              <Button
                variant="accent"
                disabled={status === 'checking' || !draft.trim()}
                onClick={() => void addAccount()}
              >
                {status === 'checking' ? '확인 중…' : '저장'}
              </Button>
              {accounts.length > 0 && (
                <Button
                  variant="ghost"
                  onClick={() => {
                    setAdding(false)
                    setDraft('')
                    setStatus('idle')
                  }}
                >
                  취소
                </Button>
              )}
            </div>
          </div>
        )}
      </div>

      <div className="min-h-5">
        {status === 'ok' && <span className="text-[12px] text-accent">{message}</span>}
        {status === 'fail' && <span className="text-[12px] text-danger">{message}</span>}
      </div>

      <div className="flex items-center gap-1.5 text-[11px] text-faint">
        <Coins size={11} className="text-[#c9a34f]" /> 오늘 장수는 PC 시각 00:00부터 성공 저장된
        이미지만 세요. 삭제해도 장수는 유지돼요.
      </div>
    </div>
  )
}

function AboutSection(): React.JSX.Element {
  const [version, setVersion] = useState('')
  const updateStatus = useUpdateStore((s) => s.status)
  const updateVersion = useUpdateStore((s) => s.version)
  const updatePercent = useUpdateStore((s) => s.percent)
  const updateMessage = useUpdateStore((s) => s.message)
  const updatePortable = useUpdateStore((s) => s.portable)
  const updateBusy = useUpdateStore((s) => s.busy)
  const checkUpdate = useUpdateStore((s) => s.check)
  const startUpdate = useUpdateStore((s) => s.start)
  const installUpdate = useUpdateStore((s) => s.install)
  const releasePage = 'https://github.com/seotk0319/Atelier/releases/latest'

  useEffect(() => {
    void window.nais.invoke('app:version', undefined).then((r) => setVersion(r.version))
  }, [])

  return (
    <div className="flex flex-col gap-1.5 text-[13px] text-muted">
      {/* 로고(흰색)라 라이트 모드에선 invert로 어둡게 */}
      <p className="flex items-center gap-2 text-[18px] font-extrabold tracking-tight text-ink">
        <i aria-hidden className="block size-3.5 rotate-45 rounded-[2px] bg-mark" />
        Atelier
      </p>
      <p className="mt-1">NovelAI·GPT 이미지 제작 앱. 원본 NAIS3(sunanakgo)에서 갈라져 나왔어요.</p>
      <p className="font-mono text-[12px] text-faint">버전 {version || '…'}</p>

      {/* 업데이트: 이 저장소 GitHub 릴리스 기준 */}
      <div className="mt-1 flex flex-wrap items-center gap-2">
        {updateStatus === 'available' ? (
          <Button variant="accent" className="gap-1.5" onClick={startUpdate}>
            <Download size={14} />
            {updatePortable ? '릴리스 페이지 열기' : `${updateVersion} 받기`}
          </Button>
        ) : updateStatus === 'downloading' ? (
          <span className="text-[12px] text-accent">새 버전 받는 중 {updatePercent}%…</span>
        ) : updateStatus === 'downloaded' ? (
          <Button variant="accent" className="gap-1.5" onClick={installUpdate}>
            <RotateCcw size={14} /> 재시작해서 설치
          </Button>
        ) : (
          <Button
            variant="ghost"
            className="gap-1.5 border border-line"
            disabled={updateStatus === 'checking'}
            onClick={checkUpdate}
          >
            <RefreshCw size={14} className={cn(updateStatus === 'checking' && 'animate-spin')} />
            {updateStatus === 'checking' ? '확인 중…' : '업데이트 확인'}
          </Button>
        )}
        {(updateStatus === 'available' || updateStatus === 'downloaded') && (
          <button
            className="text-[12px] text-faint underline-offset-2 hover:text-ink hover:underline"
            onClick={() => window.open(releasePage, '_blank')}
          >
            바뀐 내용 보기
          </button>
        )}
      </div>
      <p className="text-[12px] text-faint">
        {updateStatus === 'none' && '최신 버전이에요.'}
        {updateStatus === 'available' &&
          (updatePortable
            ? `새 버전이 나왔어요 (${updateVersion}). 포터블로 실행 중이라 설치 파일을 직접 받아 주세요.`
            : `새 버전이 나왔어요 (${updateVersion}).`)}
        {updateStatus === 'downloaded' &&
          (updateBusy
            ? '이미지 생성이 도는 중이에요. 생성이 끝난 뒤 눌러 주세요.'
            : '다 받았어요. 누르면 앱을 닫고 설치한 뒤 다시 켜요. 그냥 앱을 꺼도 끌 때 설치돼요.')}
        {updateStatus === 'error' && `업데이트를 확인하지 못했어요. ${updateMessage ?? ''}`}
      </p>

      <p className="mt-3 text-[12px] text-faint">원본 NAIS3 만든 분</p>
      <div className="mt-1 flex gap-2">
        <button
          onClick={() => window.open('https://discord.gg/bFxP5Qvaz', '_blank')}
          className="inline-flex items-center gap-2 rounded-md border border-line bg-surface-2/60 px-3 py-2 text-[13px] font-medium text-ink transition-colors hover:bg-surface-2"
        >
          <img src={discordSvg} className="size-4" alt="" /> Discord
        </button>
        <button
          onClick={() => window.open('https://www.patreon.com/c/sunakgo', '_blank')}
          className="inline-flex items-center gap-2 rounded-md border border-line bg-surface-2/60 px-3 py-2 text-[13px] font-medium text-ink transition-colors hover:bg-surface-2"
        >
          <PatreonIcon /> Patreon
        </button>
      </div>

      <p className="mt-4 text-[12px] leading-relaxed text-faint">
        GPT 이미지 탭의 ChatGPT 연결 방식은 lidge-jun 님의 &lsquo;ima2-gen&rsquo;(MIT,
        github.com/lidge-jun/ima2-gen)을 참고했어요. 고마워요.
      </p>
    </div>
  )
}

/** Patreon 로고 (currentColor) */
function PatreonIcon(): React.JSX.Element {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M14.82 2.41c3.96 0 7.18 3.24 7.18 7.21 0 3.96-3.22 7.18-7.18 7.18-3.97 0-7.21-3.22-7.21-7.18 0-3.97 3.24-7.21 7.21-7.21M2 21.6h3.5V2.41H2V21.6z" />
    </svg>
  )
}

export function SettingsDialog({
  open,
  onOpenChange
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}): React.JSX.Element {
  const [section, setSection] = useState<SectionId>('appearance')
  // 번역·AI 답글은 알림 화면에서만 쓴다. 알림 화면이 없는 프로필에서는 숨긴다
  const platforms = usePlatformSource()
  const nav = NAV.filter((n) => (n.id !== 'translate' && n.id !== 'ai') || !!platforms)
  // 다른 화면이 특정 섹션으로 열어 달라고 했으면 그 섹션을 먼저 보여준다.
  const requested = useLayoutStore((s) => s.settingsSection) as SectionId | null
  const clearRequested = useLayoutStore((s) => s.clearSettingsSection)
  const current = requested && nav.some((n) => n.id === requested) ? requested : section
  const choose = (next: SectionId): void => {
    setSection(next)
    clearRequested()
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && requested) choose(current)
        onOpenChange(next)
      }}
    >
      <DialogContent
        aria-describedby={undefined}
        className="grid h-[62vh] max-w-[640px] grid-cols-[minmax(0,1fr)] grid-rows-[1fr] gap-0 overflow-hidden p-0"
      >
        <DialogTitle className="sr-only">설정</DialogTitle>
        <Tabs
          value={current}
          onValueChange={(v) => choose(v as SectionId)}
          className="flex h-full min-h-0"
          orientation="vertical"
        >
          <nav className="flex w-40 shrink-0 flex-col border-r border-line bg-surface-2/50 p-2">
            <TabsList className="flex flex-col items-stretch gap-0.5 bg-transparent p-0">
              {nav.map(({ id, label, icon: Icon }) => (
                <TabsTrigger
                  key={id}
                  value={id}
                  className={cn(
                    'flex items-center justify-start gap-2 rounded-md px-2.5 py-1.5 text-[13px] text-muted transition-colors hover:text-ink',
                    'data-[state=active]:bg-surface data-[state=active]:text-ink data-[state=active]:shadow-none'
                  )}
                >
                  <Icon size={14} />
                  {label}
                </TabsTrigger>
              ))}
            </TabsList>
          </nav>
          <div className="flex min-w-0 flex-1 flex-col">
            {/* 헤더 — 섹션명. 우측 상단 X가 이 영역 위에 놓여 본문과 겹치지 않는다 */}
            <div className="flex shrink-0 items-center border-b border-line px-6 py-3.5">
              <h2 className="text-[14px] font-semibold text-ink">
                {NAV.find((n) => n.id === current)?.label}
              </h2>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5 no-scrollbar">
              <TabsContent value="appearance" className="m-0">
                <AppearanceSection />
              </TabsContent>
              <TabsContent value="generation" className="m-0">
                <GenerationSection />
              </TabsContent>
              <TabsContent value="storage" className="m-0">
                <StorageSection />
              </TabsContent>
              <TabsContent value="privacy" className="m-0">
                <PrivacySection />
              </TabsContent>
              <TabsContent value="translate" className="m-0">
                <TranslateSection />
              </TabsContent>
              <TabsContent value="ai-helper" className="m-0">
                <OpenRouterSection />
              </TabsContent>
              <TabsContent value="ai" className="m-0">
                <AiReplySection />
              </TabsContent>
              <TabsContent value="assistant" className="m-0">
                <AssistantSection />
              </TabsContent>
              <TabsContent value="shortcuts" className="m-0">
                <ShortcutsSection />
              </TabsContent>
              <TabsContent value="account" className="m-0 h-full">
                <AccountSection />
              </TabsContent>
              <TabsContent value="about" className="m-0">
                <AboutSection />
              </TabsContent>
            </div>
          </div>
        </Tabs>
      </DialogContent>
    </Dialog>
  )
}
import { estimateV5Images, v5UsageText, V5_ESTIMATE_BASIS } from '@shared/v5-usage'
import {
  DEFAULT_GENERAL_WEIGHT,
  GENERAL_WEIGHT_KEY,
  GENERAL_WEIGHT_MAX,
  GENERAL_WEIGHT_MIN,
  parseGeneralWeight
} from '@shared/general-weight'
