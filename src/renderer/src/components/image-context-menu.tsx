import {
  BookImage,
  ClipboardCopy,
  Contrast,
  Palette,
  Copy,
  Download,
  FileText,
  FolderOpen,
  ImageIcon,
  Layers,
  Paintbrush,
  PencilLine,
  Sparkles,
  Trash2,
  Type,
  Wand2
} from 'lucide-react'
import { toast } from '../stores/toast-store'
import { copyFileName } from '../lib/copy-file-name'
import { openInDirector } from '../stores/director-store'
import { setI2iSource, useGenerationStore } from '../stores/generation-store'
import { useMetadataStore } from '../stores/metadata-store'
import { openCensor } from '../stores/censor-store'
import { openColorGradeSingle } from '../stores/color-grade-store'
import { sendToGpt } from '../stores/gpt-store'
import { sendToCover } from '../stores/cover-store'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger
} from './ui/context-menu'

/**
 * 이미지 우클릭 공용 메뉴 — 히스토리·씬 상세 등 이미지가 나오는 모든 곳에서 동일하게 사용.
 * I2I / 인페인트 / 디렉터 툴 / 파일 탐색기.
 */
export function ImageContextMenu({
  filePath,
  onDelete,
  deleteLabel = '삭제',
  extra,
  children
}: {
  filePath: string
  /** 지정 시 메뉴에 '삭제' 표시 — 호스트가 삭제+목록 갱신을 처리 */
  onDelete?: () => void
  deleteLabel?: string
  /** 메뉴 맨 위에 붙일 화면 전용 항목 (그림체 탭의 작가 조합 등) */
  extra?: React.ReactNode
  children: React.ReactNode
}): React.JSX.Element {
  const startInpaint = useGenerationStore((s) => s.startInpaintFromPath)
  const showMeta = useMetadataStore((s) => s.show)
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      {/* 메뉴는 포털로 뜨지만 React 이벤트는 부모 컴포넌트로 올라간다 — 카드 버튼 등의
          클릭 처리(예: 그림체 대결에서 고르기)가 메뉴 항목 클릭에 반응하지 않게 막는다 */}
      <ContextMenuContent
        onClick={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
        onContextMenu={(e) => e.stopPropagation()}
      >
        {extra && (
          <>
            {extra}
            <ContextMenuSeparator />
          </>
        )}
        <ContextMenuItem onSelect={() => void setI2iSource(filePath)}>
          <ImageIcon size={13} className="text-indigo-400" /> I2I
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => void startInpaint(filePath)}>
          <Layers size={13} className="text-pink-400" /> 인페인트
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => void openInDirector(filePath)}>
          <Wand2 size={13} className="text-violet-400" /> 디렉터 툴에서 열기
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => openCensor(filePath)}>
          <Paintbrush size={13} className="text-red-300" /> 검열하기
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => openColorGradeSingle(filePath)}>
          <Contrast size={13} className="text-accent" /> 색감 보정
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => openColorGradeSingle(filePath, 'match')}>
          <Palette size={13} className="text-accent" /> 색감 맞추기
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem onSelect={() => void sendToGpt(filePath, 'edit')}>
          <PencilLine size={13} className="text-accent" /> GPT로 고치기
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => void sendToGpt(filePath, 'ref')}>
          <Sparkles size={13} className="text-accent" /> GPT 레퍼런스로 넣기
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem onSelect={() => void sendToCover([filePath], 'backgrounds')}>
          <BookImage size={13} className="text-orange-400" /> 표지 배경으로 쓰기
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => void sendToCover([filePath], 'typos')}>
          <Type size={13} className="text-orange-400" /> 표지 타이포로 쓰기
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem onSelect={() => void showMeta({ filePath })}>
          <FileText size={13} className="text-sky-400" /> 메타데이터 보기
        </ContextMenuItem>
        <ContextMenuItem
          onSelect={async () => {
            const { copied } = await window.nais.invoke('images:copy', { filePath })
            if (copied) toast('클립보드에 복사됨', 'success')
          }}
        >
          <Copy size={13} className="text-teal-400" /> 이미지 복사
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => copyFileName(filePath)}>
          <ClipboardCopy size={13} className="text-teal-400" /> 파일명 복사
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => void window.nais.invoke('images:saveAs', { filePath })}>
          <Download size={13} className="text-emerald-400" /> 다른 이름으로 저장
        </ContextMenuItem>
        <ContextMenuItem
          onSelect={() => void window.nais.invoke('images:showInFolder', { filePath })}
        >
          <FolderOpen size={13} className="text-amber-400" /> 파일 탐색기에서 보기
        </ContextMenuItem>
        {onDelete && (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem danger onSelect={onDelete}>
              <Trash2 size={13} /> {deleteLabel}
            </ContextMenuItem>
          </>
        )}
      </ContextMenuContent>
    </ContextMenu>
  )
}
