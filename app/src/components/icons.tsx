import type { CSSProperties, ReactNode, SVGProps } from 'react'
import { C } from '../theme'
import {
  ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Blocks, Check, ChevronDown as LucideChevronDown,
  ChevronLeft as LucideChevronLeft, ChevronRight as LucideChevronRight, ChevronsUpDown, ChevronUp as LucideChevronUp, Circle, CircleSlash2, Clipboard,
  File, FileCode2, FileText, Folder, FolderPlus, GitBranch, GitFork, Image, ListFilter, LoaderCircle,
  MessageCircleX, Mic, PanelBottom, PanelRight, Paperclip, Pencil, Pin, Play, RefreshCw, Search,
  Settings, Square, Trash2, User
} from 'lucide-react'

interface IconProps { size?: number; color?: string; strokeWidth?: number; style?: CSSProperties }

export function Glyph({ children, block = true, ...props }: SVGProps<SVGSVGElement> & { children: ReactNode; block?: boolean }) {
  return <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden style={block ? { display: 'block', flex: 'none' } : undefined} {...props}>{children}</svg>
}

export function Stroke({ d, color, width = 1.1, cap = true, join }: { d: string; color: string; width?: number; cap?: boolean; join?: boolean }) {
  return <path d={d} fill="none" stroke={color} strokeWidth={width} strokeLinecap={cap ? 'round' : undefined} strokeLinejoin={join ? 'round' : undefined} />
}

export {
  ChevronsUpDown,
  ArrowDown as ArrowDownIcon, ArrowLeft as CaretLeft, ArrowRight as CaretRight, Blocks as ToolIcon,
  Check as CheckIcon, LucideChevronDown as ChevronDown, LucideChevronRight as ChevronRight,
  LucideChevronLeft as ChevronLeft, LucideChevronUp as ChevronUp, Circle as CircleIcon, CircleSlash2 as CancelIcon, Clipboard as CopyIcon,
  File as FileIcon, Folder as FolderIcon, FolderPlus as FolderPlusIcon, GitBranch as BranchIcon,
  GitFork as GitIcon, ListFilter as ProjectIcon, MessageCircleX as ClearChatIcon, Mic as MicIcon,
  PanelBottom as SplitDownIcon, PanelRight as SplitRightIcon, Paperclip as ClipIcon, Pencil as EditIcon,
  Pin as PinIcon, Play as PlayIcon, RefreshCw as RefreshIcon, Search as SearchIcon,
  Settings as SettingsIcon, Square as StopIcon, Trash2 as DeleteIcon, User as UserIcon
}

export function Spinner({ size = 13, color = '#E0D0FF', style }: IconProps) {
  return <LoaderCircle size={size} color={color} style={{ animation: 'bfspin 1.1s linear infinite', ...style }} />
}

export function StatusGlyph({ status, speed = '1.1s' }: { status: 'pass' | 'fail' | 'cancelled' | 'idle' | 'running'; speed?: string }) {
  const mark = status === 'pass' ? ['M3.5 8.5l3 3 6-7', C.green] : status === 'fail' ? ['M4.5 4.5l7 7M11.5 4.5l-7 7', C.red] : ['M4.5 8h7', C.faint]
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden style={{ display: 'block', flex: 'none', ...(status === 'running' ? { animation: `bfspin ${speed} linear infinite` } : {}) }}>
      {(status === 'idle' || status === 'running') && <circle cx="8" cy="8" r="5" fill="none" stroke={status === 'running' ? '#CFB8FF40' : C.faint} strokeWidth="1.25" />}
      {status === 'running' ? <path d="M8 3a5 5 0 0 1 5 5" fill="none" stroke={C.accent} strokeWidth="1.25" strokeLinecap="round" /> :
        status !== 'idle' && <path d={mark[0]} fill="none" stroke={mark[1]} strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" />}
    </svg>
  )
}

export function SendIcon({ size = 15, color, strokeWidth, style }: IconProps) {
  return <ArrowUp size={size} color={color} strokeWidth={strokeWidth} style={style} />
}

export function StatusMark({ done = false, size = 22 }: { done?: boolean; size?: number }) {
  return (
    <span style={{ width: size, height: size, borderRadius: '50%', background: done ? '#CFB8FF' : '#2A2A28',
      display: 'grid', placeItems: 'center', flex: 'none' }}>
      {done ? <Check size={Math.round(size * 0.5)} color="#1E1830" /> : null}
    </span>
  )
}

export function AttachmentIcon({ kind, size = 24 }: IconProps & { kind: string }) {
  const Attachment = kind === 'Image' ? Image : kind === 'HTML' ? FileCode2 : FileText
  return <Attachment aria-hidden="true" size={size} style={{ flexShrink: 0 }} />
}
