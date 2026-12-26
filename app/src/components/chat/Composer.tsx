import { useEffect, useRef, useState } from 'react'
import type { AgentEffort, AgentMode, AgentSkill, AiProvider, AppSettings, ProviderUsage } from '@shared/types'
import { AGENT_EFFORTS, AGENT_EFFORT_LABELS, AI_LABELS, aiModelLabel, aiSelectionLabel, canAskApproval, effortSupported, normalizeOpenRouterAgent, type OpenRouterAgent } from '@shared/ai'
import {
  convertSkillDraft,
  filterSkills,
  insertSkillText,
  retainSkillWarning,
  skillMenuQuery,
  skillWarningLine
} from '@shared/skills'
import {
  contextIsHigh,
  contextLongLabel,
  contextRatio,
  contextShortLabel,
  type ContextUsage
} from '@shared/agent-context'
import { C, MONO, ELLIPSIS } from '../../theme'
import { CLI_MODEL_MENU_WIDTH, CliModelMenu } from '../controls'
import UsageBar from '../UsageBar'
import TodoList from '../TodoList'
import { PendingMessages } from './PendingMessages'
import type { PendingMessage } from '../../types'
import { useDictation, type DictationControl } from '../../hooks/useDictation'
import { appendDictated, type Dictation } from '../../dictation'
import {
  ClipIcon,
  MicIcon,
  SendIcon
} from '../icons'

/** Matches the limit the main process enforces when it saves a chat attachment. */
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024

interface PendingAttachment {
  name: string
  path: string
  type: string
}

const RING_RADIUS = 5.5
const RING_LENGTH = 2 * Math.PI * RING_RADIUS

/** How full the agent's context is, as a ring. The reading is in the tooltip and the agent menu. */
function ContextRing({ usage }: { usage?: ContextUsage }) {
  if (!usage) return null
  const high = contextIsHigh(usage)
  const ratio = contextRatio(usage)
  const filled = ratio === undefined ? 0 : Math.min(1, ratio) * RING_LENGTH
  const tone = high ? C.yellow : C.textMuted
  return (
    <span
      role="status"
      aria-label={`Context ${contextShortLabel(usage)}`}
      title={`Context: ${contextLongLabel(usage)} at the agent's latest step${high ? ' — consider a fresh start' : ''}`}
      style={{ flex: 'none', width: 16, height: 16, display: 'grid', placeItems: 'center' }}
    >
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden>
        <circle cx="8" cy="8" r={RING_RADIUS} stroke="#F0F0EC26" strokeWidth="1.5" />
        {filled > 0 && (
          <circle
            cx="8"
            cy="8"
            r={RING_RADIUS}
            stroke={tone}
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeDasharray={`${filled} ${RING_LENGTH}`}
            transform="rotate(-90 8 8)"
          />
        )}
      </svg>
    </span>
  )
}

/** Usage and context for the agent being picked, kept out of the toolbar. */
function AgentMenuFooter({
  usage,
  provider,
  contextUsage,
  onRefreshUsage,
  effort,
  via,
  onEffortChange
}: {
  usage: ProviderUsage[]
  provider: AiProvider
  contextUsage?: ContextUsage
  onRefreshUsage: () => void
  effort?: AgentEffort
  via?: OpenRouterAgent
  onEffortChange?: (effort: AgentEffort | undefined) => void
}) {
  const row: React.CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    minHeight: 36,
    padding: '0 10px',
    borderTop: `1px solid ${C.hair}`,
    fontSize: 13,
    lineHeight: '20px'
  }
  return (
    <div style={{ flex: 'none', margin: '4px -6px -6px', display: 'flex', flexDirection: 'column' }}>
      {onEffortChange && effortSupported(provider, via) && (
        <div style={row}>
          <span style={{ color: C.textMuted }}>Effort</span>
          <span style={{ display: 'flex', gap: 10 }}>
            {AGENT_EFFORTS.map((value) => (
              <button
                key={value}
                type="button"
                className="bf-focus bf-chat-text-btn"
                aria-pressed={effort === value}
                onClick={() => onEffortChange(value)}
                style={{ padding: 0, border: 'none', background: 'transparent', fontFamily: 'inherit', fontSize: 13, lineHeight: '20px', cursor: 'pointer', color: effort === value ? C.text : C.faint }}
              >
                {AGENT_EFFORT_LABELS[value]}
              </button>
            ))}
          </span>
        </div>
      )}
      <div style={row}>
        <span style={{ color: C.textMuted }}>Usage</span>
        <span style={{ minWidth: 0, display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 4 }}>
          <UsageBar usage={usage} provider={provider} onRefresh={onRefreshUsage} />
          {contextUsage && (
            <span style={{ fontFamily: MONO, fontSize: 11, lineHeight: '16px', color: contextIsHigh(contextUsage) ? C.yellow : C.faint }}>
              {contextShortLabel(contextUsage)} context · {contextLongLabel(contextUsage)}
            </span>
          )}
        </span>
      </div>
    </div>
  )
}

/** The composer offers the Fresh start link only with a high reading and a handler. */
export function showComposerFreshStartLink(
  usage: ContextUsage | undefined,
  onFreshStart?: () => void
): boolean {
  return !!onFreshStart && !!usage && contextIsHigh(usage)
}

function attachmentKind({ name, type }: PendingAttachment): string {
  if (
    type.startsWith('image/') ||
    /\.(png|jpe?g|gif|webp|bmp|svg|avif|heic|heif|tiff?|ico)$/i.test(name)
  ) return 'Image'
  if (type === 'application/pdf' || /\.pdf$/i.test(name)) return 'PDF'
  if (type === 'text/html' || /\.html?$/i.test(name)) return 'HTML'
  return name.match(/\.([a-z0-9]+)$/i)?.[1].toUpperCase() ?? 'File'
}

function AttachmentStrip({
  attachments,
  onRemove
}: {
  attachments: PendingAttachment[]
  onRemove: (path: string) => void
}) {
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
      {attachments.map((attachment) => {
        const kind = attachmentKind(attachment)
        return (
          <div
            key={attachment.path}
            title={attachment.name}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              height: 32,
              maxWidth: '100%',
              minWidth: 0,
              boxSizing: 'border-box',
              padding: kind === 'Image' ? '0 8px 0 6px' : '0 8px 0 10px',
              borderRadius: 8,
              background: '#F0F0EC0F'
            }}
          >
            {kind === 'Image' ? (
              <span aria-hidden style={{ width: 20, height: 20, flex: 'none', borderRadius: 4, background: '#F0F0EC26' }} />
            ) : (
              <span style={{ flex: 'none', fontFamily: MONO, fontSize: 11, lineHeight: '16px', color: C.faint }}>{kind.slice(0, 4).toUpperCase()}</span>
            )}
            <span style={{ ...ELLIPSIS, minWidth: 0, fontSize: 13, lineHeight: '20px', color: C.text }}>{attachment.name}</span>
            <button
              type="button"
              className="bf-focus bf-chat-text-btn"
              onClick={() => onRemove(attachment.path)}
              title={`Remove ${attachment.name}`}
              aria-label={`Remove ${attachment.name}`}
              style={{ flex: 'none', width: 14, height: 14, padding: 0, border: 'none', background: 'transparent', color: C.faint, cursor: 'pointer', display: 'grid', placeItems: 'center' }}
            >
              <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden>
                <path d="M4 4l6 6M10 4l-6 6" fill="none" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" />
              </svg>
            </button>
          </div>
        )
      })}
    </div>
  )
}

/** A failed attachment in words: what happened in text colour, why in muted light. */
function AttachmentError({ message }: { message: string }) {
  const [what, ...why] = message.split(' · ')
  return (
    <div role="alert" style={{ display: 'flex', alignItems: 'center', gap: 10, overflowWrap: 'anywhere' }}>
      <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden style={{ flex: 'none' }}>
        <path d="M4.5 4.5l7 7M11.5 4.5l-7 7" fill="none" stroke={C.red} strokeWidth="1.25" strokeLinecap="round" />
      </svg>
      <span style={{ flex: 1, minWidth: 0, fontSize: 13, lineHeight: '20px', color: C.text }}>
        {what}
        {why.length > 0 && <span style={{ fontWeight: 300, color: C.textMuted }}> · {why.join(' · ')}</span>}
      </span>
    </div>
  )
}

interface ComposerPickerMenuProps {
  label: string
  menuPos: { left: number; bottom: number; width: number }
  empty: string
  items: { key: string; label: string }[]
  index: number
  onHover: (i: number) => void
  onPick: (i: number) => void
}

function ComposerPickerMenu({
  label,
  menuPos,
  empty,
  items,
  index,
  onHover,
  onPick
}: ComposerPickerMenuProps) {
  return (
    <div
      role="listbox"
      aria-label={label}
      style={{
        position: 'fixed',
        left: menuPos.left,
        bottom: menuPos.bottom,
        width: Math.min(menuPos.width, label === 'Files' ? 360 : 280),
        zIndex: 70,
        maxHeight: 220,
        overflow: 'auto',
        boxSizing: 'border-box',
        display: 'flex',
        flexDirection: 'column',
        gap: 2,
        background: C.panel,
        borderRadius: 8,
        boxShadow: '0 8px 24px #00000059',
        padding: 6
      }}
    >
      {!items.length ? (
        <div style={{ padding: '6px 10px', fontSize: 13, lineHeight: '20px', color: C.textMuted }}>{empty}</div>
      ) : (
        items.map((item, i) => (
          <button
            key={item.key}
            type="button"
            role="option"
            aria-selected={i === index}
            className="bf-focus"
            onMouseEnter={() => onHover(i)}
            onClick={() => onPick(i)}
            style={{
              display: 'flex',
              alignItems: 'center',
              flex: 'none',
              height: 32,
              width: '100%',
              padding: '0 10px',
              textAlign: 'left',
              border: 'none',
              borderRadius: 6,
              background: i === index ? C.hair : 'transparent',
              color: i === index ? C.text : C.textMuted,
              fontFamily: label === 'Files' ? MONO : 'inherit',
              fontSize: label === 'Files' ? 12 : 13,
              cursor: 'pointer',
              ...ELLIPSIS
            }}
          >
            {item.label}
          </button>
        ))
      )}
    </div>
  )
}

function composerPlaceholder({
  dragOver,
  override,
  usable,
  hasAttachments
}: {
  dragOver: boolean
  override: string | undefined
  usable: boolean
  hasAttachments: boolean
}): string {
  if (dragOver) return 'Drop to attach'
  if (override !== undefined) return override
  if (!usable) return 'Create a validation pipeline to start'
  if (hasAttachments) return 'Add a message or send the attached files…'
  return 'Message the agent… (drop files here)'
}

type ComposerPicker = {
  count: number
  index: number
  setIndex: React.Dispatch<React.SetStateAction<number>>
  close: () => void
  pick: () => void
}

function pickerHandle<T>(
  items: readonly T[],
  index: number,
  setIndex: React.Dispatch<React.SetStateAction<number>>,
  close: () => void,
  pick: (item: T) => void
): ComposerPicker {
  return {
    count: items.length,
    index,
    setIndex,
    close,
    pick: () => {
      const item = items[index] ?? items[0]
      if (item) pick(item)
    }
  }
}

function mentionFromCaret(value: string, caret: number): { query: string; start: number } | null {
  const prefix = value.slice(0, caret)
  const at = prefix.lastIndexOf('@')
  if (at === -1) return null
  const body = prefix.slice(at + 1)
  if (/\s/.test(body)) return null
  return { query: body, start: at }
}

function composerPickerState(
  value: string,
  caret: number
): { skillQuery: string | null; mention: { query: string; start: number } | null } {
  const skillQuery = skillMenuQuery(value, caret)
  if (skillQuery !== null) return { skillQuery, mention: null }
  return { skillQuery: null, mention: mentionFromCaret(value, caret) }
}

function applyMentionInsert(
  text: string,
  mention: { start: number } | null,
  selectionStart: number | undefined,
  file: string
): { text: string; caret: number | null } {
  if (!mention || selectionStart === undefined) {
    const next = `${text ? `${text} ` : ''}@${file} `
    return { text: next, caret: null }
  }
  const before = text.slice(0, mention.start)
  const after = text.slice(selectionStart)
  return { text: `${before}@${file} ${after}`, caret: before.length + file.length + 2 }
}

function focusCaret(node: HTMLTextAreaElement | null, caret: number): void {
  window.setTimeout(() => {
    node?.focus()
    node?.setSelectionRange(caret, caret)
  }, 0)
}

function navigateComposerHistory(
  direction: 'up' | 'down',
  textarea: HTMLTextAreaElement,
  text: string,
  history: string[],
  historyIndexRef: React.MutableRefObject<number | null>,
  draftRef: React.MutableRefObject<string>,
  setText: (value: string) => void
): boolean {
  if (direction === 'up') {
    const onFirstLine = textarea.value.slice(0, textarea.selectionStart).indexOf('\n') === -1
    if (!onFirstLine || !history.length) return false
    if (historyIndexRef.current === null) {
      draftRef.current = text
      historyIndexRef.current = history.length - 1
    } else if (historyIndexRef.current > 0) {
      historyIndexRef.current -= 1
    } else {
      return false
    }
    setText(history[historyIndexRef.current])
    return true
  }
  const onLastLine = textarea.value.slice(textarea.selectionEnd).indexOf('\n') === -1
  if (!onLastLine || historyIndexRef.current === null) return false
  if (historyIndexRef.current < history.length - 1) {
    historyIndexRef.current += 1
    setText(history[historyIndexRef.current])
  } else {
    historyIndexRef.current = null
    setText(draftRef.current)
  }
  return true
}

async function saveAttachments(
  projectPath: string,
  files: FileList | File[]
): Promise<{ attachments: PendingAttachment[]; error: string | null }> {
  const attachments: PendingAttachment[] = []
  const failed: string[] = []
  for (const file of Array.from(files)) {
    try {
      const path = await window.farol.project.saveAttachment(
        projectPath,
        file.name,
        await file.arrayBuffer()
      )
      if (!path) {
        failed.push(file.name)
        continue
      }
      attachments.push({ name: file.name, path, type: file.type })
    } catch {
      failed.push(file.name)
    }
  }
  const tooBig = Array.from(files).some((file) => failed.includes(file.name) && file.size > MAX_ATTACHMENT_BYTES)
  const reason = tooBig ? ` · files over ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB aren't supported` : ''
  return { attachments, error: failed.length ? `Couldn't attach ${failed.join(', ')}${reason}` : null }
}

function composerSurfaceStyle(dragOver: boolean): React.CSSProperties {
  return {
    background: C.sidebar,
    boxShadow: dragOver ? `inset 0 0 0 1px ${C.accent}` : 'none',
    borderRadius: 12,
    position: 'relative'
  }
}

function handlePickerKeys(e: React.KeyboardEvent, picker: ComposerPicker | null): boolean {
  if (!picker) return false
  if (e.key === 'Escape') {
    e.preventDefault()
    picker.close()
    return true
  }
  if (!picker.count) return false
  if (e.key === 'ArrowDown') {
    e.preventDefault()
    picker.setIndex((i) => Math.min(i + 1, picker.count - 1))
    return true
  }
  if (e.key === 'ArrowUp') {
    e.preventDefault()
    picker.setIndex((i) => Math.max(i - 1, 0))
    return true
  }
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault()
    picker.pick()
    return true
  }
  return false
}

function handleComposerKeyDown(
  e: React.KeyboardEvent<HTMLTextAreaElement>,
  opts: {
    picker: ComposerPicker | null
    send: () => void
    navigateHistory: (direction: 'up' | 'down', textarea: HTMLTextAreaElement) => boolean
  }
): void {
  if (handlePickerKeys(e, opts.picker)) return
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault()
    opts.send()
    return
  }
  if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
    if (opts.navigateHistory(e.key === 'ArrowUp' ? 'up' : 'down', e.currentTarget)) {
      e.preventDefault()
    }
  }
}

/** Text this long goes in as a file chip, like a dropped image, instead of flooding the box. */
const BIG_PASTE_CHARS = 2000
const BIG_PASTE_LINES = 30

function isBigPaste(text: string): boolean {
  return text.length > BIG_PASTE_CHARS || text.split('\n').length > BIG_PASTE_LINES
}

function pastedTextFile(text: string): File {
  const lines = text.split('\n').length
  return new File([text], `pasted-text-${lines}-lines.txt`, { type: 'text/plain' })
}

function buildMessage(body: string, paths: string[]): string {
  const clean = body.trim()
  if (!paths.length) return clean
  const lines = paths.map((p) => `- ${p}`).join('\n')
  const block = `Attached files:\n${lines}`
  return clean ? `${clean}\n\n${block}` : block
}

const COMPOSER_TEXTAREA_STYLE: React.CSSProperties = {
  width: '100%',
  border: 'none',
  outline: 'none',
  resize: 'none',
  background: 'transparent',
  color: C.text,
  fontFamily: 'inherit',
  fontSize: 15,
  lineHeight: '24px',
  fontWeight: 300,
  minHeight: 42,
  maxHeight: 200,
  overflowY: 'auto',
  padding: '18px 14px 0 20px',
  display: 'block',
  boxSizing: 'border-box',
  userSelect: 'text',
  WebkitUserSelect: 'text',
  caretColor: C.text
}

/** The draft's style; `below` when attachments, notices or queued messages sit over it in the box. */
function composerTextareaStyle(below: boolean): React.CSSProperties {
  return below ? { ...COMPOSER_TEXTAREA_STYLE, paddingTop: 20, minHeight: 44 } : COMPOSER_TEXTAREA_STYLE
}

export function ChatModeSwitch({
  mode,
  locked,
  onChange
}: {
  mode: AgentMode
  locked: boolean
  onChange: (mode: AgentMode) => void
}) {
  const option = (value: AgentMode, label: string, title: string) => (
    <button
      type="button"
      className="bf-focus bf-chat-text-btn"
      disabled={locked}
      onClick={() => onChange(value)}
      title={title}
      aria-pressed={mode === value}
      style={{
        border: 'none',
        padding: 0,
        background: 'transparent',
        color: mode === value ? C.text : C.faint,
        fontFamily: 'inherit',
        fontSize: 13,
        lineHeight: '20px',
        fontWeight: mode === value ? 500 : 400,
        cursor: locked ? 'default' : 'pointer'
      }}
    >
      {label}
    </button>
  )
  return (
    <div role="group" aria-label="Chat mode" style={{ display: 'flex', gap: 14 }}>
      {option('build', 'Build', 'Build with file changes')}
      {option('plan', 'Plan', 'Plan without making changes')}
    </div>
  )
}

/**
 * Whether tools run without asking, always in view while it is on. Only
 * Claude can stop to ask, so for other CLIs the chip stays on and disabled.
 * Plan is read-only already, so there is nothing to approve and no chip.
 */
export function AutoApproveChip({
  on,
  provider,
  mode,
  onChange
}: {
  on: boolean
  provider: AiProvider
  mode: AgentMode
  onChange: (on: boolean) => void
}) {
  if (mode === 'plan') return null
  const canAsk = canAskApproval(provider)
  const active = on || !canAsk
  const title = !canAsk
    ? `${AI_LABELS[provider]}: Cannot ask for approval`
    : active
      ? `Tools run without asking. Turn off to have ${AI_LABELS[provider]} ask in Chat first (from the next turn).`
      : `${AI_LABELS[provider]} asks in Chat before running tools. Turn on to run them without asking (from the next turn).`
  return (
    <button
      type="button"
      className="bf-focus bf-chat-text-btn"
      disabled={!canAsk}
      aria-pressed={active}
      title={title}
      onClick={() => onChange(!on)}
      aria-label={active ? 'Auto-approve' : 'Ask first'}
      style={{
        flex: 'none',
        padding: 0,
        border: 'none',
        background: 'transparent',
        color: active ? C.yellow : C.textMuted,
        fontFamily: 'inherit',
        fontSize: 13,
        lineHeight: '20px',
        cursor: canAsk ? 'pointer' : 'default',
        opacity: canAsk ? 1 : 0.7
      }}
    >
      {active ? 'Auto-approve' : 'Ask first'}
    </button>
  )
}

/**
 * Thinking level for the next message: a click moves Default → Low → Medium → High → Max → Default.
 * Hidden for CLIs with no effort flag.
 */
export function EffortChip({
  effort,
  provider,
  via,
  onChange
}: {
  effort?: AgentEffort
  provider: AiProvider
  via?: OpenRouterAgent
  onChange?: (effort: AgentEffort | undefined) => void
}) {
  if (!onChange || !effortSupported(provider, via)) return null
  const order: (AgentEffort | undefined)[] = [undefined, ...AGENT_EFFORTS]
  const next = order[(order.indexOf(effort) + 1) % order.length]
  const label = effort ? AGENT_EFFORT_LABELS[effort] : 'Effort'
  return (
    <button
      type="button"
      className="bf-focus bf-chat-text-btn"
      onClick={() => onChange(next)}
      title={`Thinking effort: ${effort ? AGENT_EFFORT_LABELS[effort] : 'CLI default'}. Click for ${next ? AGENT_EFFORT_LABELS[next] : 'the CLI default'} (from the next message).`}
      aria-label={`Effort: ${effort ? AGENT_EFFORT_LABELS[effort] : 'default'}`}
      style={{ flex: 'none', padding: 0, border: 'none', background: 'transparent', color: C.faint, fontFamily: 'inherit', fontSize: 13, lineHeight: '20px', cursor: 'pointer' }}
    >
      · {label}
    </button>
  )
}

function ComposerToolbar({
  agentBtnRef,
  provider,
  model,
  contextUsage,
  mode,
  isBusy,
  modeLocked,
  canSend,
  buildOff,
  autoApprove,
  onAutoApproveChange,
  openRouterVia,
  effort,
  onEffortChange,
  onOpenAgentMenu,
  onModeChange,
  onFreshStart,
  onAttach,
  dictation,
  onCancel,
  onSend
}: {
  agentBtnRef: React.RefObject<HTMLButtonElement>
  provider: AiProvider
  model?: string
  contextUsage?: ContextUsage
  mode: AgentMode
  isBusy: boolean
  modeLocked: boolean
  canSend: boolean
  /** Build has no pipeline to run, so its controls dim. */
  buildOff: boolean
  autoApprove: boolean
  onAutoApproveChange: (on: boolean) => void
  openRouterVia: OpenRouterAgent
  effort?: AgentEffort
  onEffortChange?: (effort: AgentEffort | undefined) => void
  onOpenAgentMenu: () => void
  onModeChange: (mode: AgentMode) => void
  /** Offered beside the context warning; off while the agent works. */
  onFreshStart?: () => void
  onAttach: () => void
  /** Absent where on-device dictation does not exist (not a Mac). */
  dictation?: DictationControl
  onCancel: () => void
  onSend: () => void
}) {
  const freshStartLink = showComposerFreshStartLink(contextUsage, onFreshStart)
  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 14, boxSizing: 'border-box', padding: '20px 14px 12px 20px' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 20, minHeight: 32, opacity: buildOff ? 0.45 : 1 }}>
        <ChatModeSwitch mode={mode} locked={modeLocked} onChange={onModeChange} />
        {mode !== 'plan' && <span aria-hidden style={{ width: 1, height: 12, flex: 'none', background: C.hair }} />}
        <AutoApproveChip on={autoApprove} provider={provider} mode={mode} onChange={onAutoApproveChange} />
        <button
          type="button"
          className="bf-focus bf-chat-text-btn"
          onClick={onAttach}
          title="Attach files"
          aria-label="Attach files"
          style={{ width: 20, height: 20, flex: 'none', display: 'grid', placeItems: 'center', border: 'none', background: 'transparent', color: C.textMuted, cursor: 'pointer', padding: 0 }}
        >
          <ClipIcon size={16} strokeWidth={1.1} />
        </button>
        {dictation && <DictateButton dictation={dictation} />}
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 14, minWidth: 0 }}>
        <ContextRing usage={contextUsage} />
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
          {contextUsage && contextIsHigh(contextUsage) && (
            <span style={{ flex: 'none', marginRight: 8, fontSize: 13, lineHeight: '20px', color: C.yellow, whiteSpace: 'nowrap' }}>
              {contextShortLabel(contextUsage)} context
              {freshStartLink && (
                <>
                  {' '}
                  <button
                    type="button"
                    className="bf-focus bf-chat-text-btn"
                    onClick={onFreshStart}
                    disabled={isBusy || modeLocked}
                    title={isBusy || modeLocked ? 'Available when the agent finishes' : 'Write a handoff note and start a new session'}
                    style={{ padding: 0, border: 'none', background: 'transparent', color: C.faint, fontFamily: 'inherit', fontSize: 13, lineHeight: '20px', cursor: isBusy || modeLocked ? 'default' : 'pointer' }}
                  >
                    · Fresh start
                  </button>
                </>
              )}
            </span>
          )}
          <button
            ref={agentBtnRef}
            type="button"
            className="bf-focus bf-chat-text-btn"
            onClick={onOpenAgentMenu}
            title={`Agent: ${aiSelectionLabel(provider, model)}`}
            style={{ minWidth: 0, padding: 0, border: 'none', background: 'transparent', color: C.textMuted, fontFamily: 'inherit', fontSize: 13, lineHeight: '20px', cursor: 'pointer' }}
          >
            <span style={{ display: 'block', ...ELLIPSIS }}>{aiModelLabel(provider, model) ?? 'Default'}</span>
          </button>
          <EffortChip effort={effort} provider={provider} via={openRouterVia} onChange={onEffortChange} />
        </div>
        {dictation?.countdown != null && <AutoSendCountdown seconds={dictation.countdown} onCancel={dictation.cancelAutoSend} />}
        <SendButton isBusy={isBusy} canSend={canSend} onCancel={onCancel} onSend={onSend} />
      </div>
    </div>
  )
}

/** Three bars that follow the microphone's loudness, so the user sees they are heard. */
function LevelMeter({ level }: { level: number }) {
  return (
    <span aria-hidden style={{ display: 'flex', alignItems: 'center', gap: 2, height: 14, flex: 'none' }}>
      {[0.6, 1, 0.75].map((scale, i) => (
        <span key={i} style={{ width: 2, borderRadius: 1, background: C.accent, height: 3 + Math.round(11 * Math.min(1, level * scale * 1.4)), transition: 'height 90ms linear' }} />
      ))}
    </span>
  )
}

/** Seconds until the dictated message sends itself; clicking keeps editing instead. */
function AutoSendCountdown({ seconds, onCancel }: { seconds: number; onCancel: () => void }) {
  return (
    <button
      type="button"
      className="bf-focus bf-chat-text-btn"
      onClick={onCancel}
      title="Sends when the count ends. Click to keep editing."
      aria-label={`Sending in ${seconds} seconds. Cancel`}
      style={{ flex: 'none', padding: 0, border: 'none', background: 'transparent', color: C.textMuted, fontFamily: MONO, fontSize: 13, lineHeight: '20px', cursor: 'pointer', fontVariantNumeric: 'tabular-nums' }}
    >
      {seconds}s
    </button>
  )
}

function DictateButton({ dictation }: { dictation: DictationControl }) {
  const on = dictation.status !== 'idle'
  const label = on ? 'Stop dictation (⌘⇧M)' : 'Dictate (⌘⇧M)'
  return (
    <span style={{ display: 'flex', alignItems: 'center', gap: 6, flex: 'none' }}>
    <button
      type="button"
      className="bf-focus bf-chat-text-btn"
      onClick={dictation.toggle}
      title={label}
      aria-label={on ? 'Stop dictation' : 'Dictate'}
      aria-pressed={on}
      style={{ width: 20, height: 20, flex: 'none', display: 'grid', placeItems: 'center', border: 'none', background: 'transparent', color: on ? C.accent : C.textMuted, cursor: 'pointer', padding: 0 }}
    >
      <MicIcon size={16} strokeWidth={on ? 1.5 : 1.1} />
    </button>
    {dictation.status === 'listening' && <LevelMeter level={dictation.level} />}
    </span>
  )
}

const DICTATION_STATUS: Record<Exclude<Dictation['status'], 'idle'>, string> = {
  starting: 'Starting dictation…',
  installing: 'Downloading the on-device speech model…',
  listening: 'Listening…',
  stopping: 'Finishing…'
}

/** What dictation is doing: the words still being recognized, its state, or why it stopped. */
function DictationLine({ dictation }: { dictation: Dictation }) {
  if (dictation.error) return <div role="alert" style={{ padding: '0 20px', fontSize: 13, lineHeight: '20px', color: C.red }}>{dictation.error}</div>
  if (dictation.status === 'idle') return null
  return (
    <div role="status" style={{ padding: '0 20px', fontSize: 13, lineHeight: '20px', color: C.faint, ...ELLIPSIS }}>
      {dictation.partial || DICTATION_STATUS[dictation.status]}
    </div>
  )
}

function SendButton({
  isBusy,
  canSend,
  onCancel,
  onSend
}: {
  isBusy: boolean
  canSend: boolean
  onCancel: () => void
  onSend: () => void
}) {
  const round: React.CSSProperties = {
    width: 32,
    height: 32,
    flex: 'none',
    borderRadius: 16,
    border: 'none',
    display: 'grid',
    placeItems: 'center'
  }
  return (
    <>
      {isBusy && canSend && (
        <button
          type="button"
          className="bf-focus"
          onClick={onSend}
          title="Queue — sent when the agent finishes"
          aria-label="Queue message"
          style={{ ...round, background: C.accent, color: C.accentInk, cursor: 'pointer' }}
        >
          <SendIcon size={16} strokeWidth={1.5} />
        </button>
      )}
      <button
        type="button"
        className="bf-focus"
        onClick={() => (isBusy ? onCancel() : onSend())}
        disabled={!isBusy && !canSend}
        title={isBusy ? 'Stop' : 'Send'}
        aria-label={isBusy ? 'Stop the agent' : 'Send message'}
        style={{
          ...round,
          background: isBusy ? '#F0F0EC1F' : canSend ? C.accent : C.hair,
          color: !isBusy && canSend ? C.accentInk : C.faint,
          cursor: isBusy || canSend ? 'pointer' : 'default'
        }}
      >
        {isBusy ? (
          <span style={{ width: 10, height: 10, borderRadius: 2, background: C.text }} />
        ) : (
          <SendIcon size={16} strokeWidth={1.5} />
        )}
      </button>
    </>
  )
}

/** The composer's `@file` and skill pickers: what the caret opened, their choices, and what picking inserts. */
function useComposerPickers({
  projectPath,
  provider,
  text,
  setText,
  textareaRef,
  boxRef
}: {
  projectPath: string
  provider: AiProvider
  text: string
  setText: (text: string) => void
  textareaRef: React.RefObject<HTMLTextAreaElement>
  /** The composer's box, which the menu sits above. */
  boxRef: React.RefObject<HTMLDivElement>
}) {
  const [mention, setMention] = useState<{ query: string; start: number } | null>(null)
  const [mentionFiles, setMentionFiles] = useState<string[]>([])
  const [mentionIndex, setMentionIndex] = useState(0)
  const [skills, setSkills] = useState<AgentSkill[]>([])
  const [skillQuery, setSkillQuery] = useState<string | null>(null)
  const [skillIndex, setSkillIndex] = useState(0)
  const [skillWarning, setSkillWarning] = useState<string[]>([])
  const [menuPos, setMenuPos] = useState<{ left: number; bottom: number; width: number } | null>(null)
  const skillsRef = useRef<AgentSkill[]>([])
  const providerRef = useRef(provider)
  const skillHits = skillQuery !== null ? filterSkills(skills, skillQuery) : []

  useEffect(() => {
    if (!mention) {
      setMentionFiles([])
      return
    }
    let cancelled = false
    void window.farol.project.listFiles(projectPath, mention.query).then((files) => {
      if (!cancelled) {
        setMentionFiles(files.slice(0, 40))
        setMentionIndex(0)
      }
    })
    return () => {
      cancelled = true
    }
  }, [mention, projectPath])

  useEffect(() => {
    let cancelled = false
    void window.farol.project.listSkills(projectPath, provider).then((next) => {
      if (cancelled) return
      const from = providerRef.current
      if (from !== provider) {
        const prevNames = new Set(skillsRef.current.map((skill) => skill.name))
        const nextNames = new Set(next.map((skill) => skill.name))
        const result = convertSkillDraft(
          textareaRef.current?.value ?? '',
          provider,
          nextNames,
          prevNames
        )
        setText(result.text)
        setSkillWarning(result.unavailable)
        setSkillQuery(null)
        providerRef.current = provider
      }
      skillsRef.current = next
      setSkills(next)
    })
    return () => {
      cancelled = true
    }
  }, [projectPath, provider])

  useEffect(() => {
    setSkillIndex(0)
  }, [skillQuery, skills])

  const pickerOpen = mention !== null || skillQuery !== null
  useEffect(() => {
    if (!pickerOpen) {
      setMenuPos(null)
      return
    }
    const place = (): void => {
      const box = boxRef.current
      if (!box) return
      const r = box.getBoundingClientRect()
      setMenuPos({ left: r.left, bottom: window.innerHeight - r.top + 8, width: r.width })
    }
    place()
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [pickerOpen])

  const insertSkill = (skill: AgentSkill): void => {
    const next = insertSkillText(text, skill.token)
    setText(next.text)
    setSkillQuery(null)
    setSkillWarning((names) => retainSkillWarning(next.text, names))
    focusCaret(textareaRef.current, next.caret)
  }

  const insertMention = (file: string): void => {
    const node = textareaRef.current
    const next = applyMentionInsert(text, mention, node?.selectionStart, file)
    setText(next.text)
    setMention(null)
    if (next.caret !== null) focusCaret(node, next.caret)
  }

  /** Open or close the pickers for where the caret is. */
  const sync = (value: string, caret: number): void => {
    const next = composerPickerState(value, caret)
    setSkillQuery(next.skillQuery)
    setMention(next.mention)
  }

  const typed = (value: string, caret: number): void => {
    setSkillWarning((names) => retainSkillWarning(value, names))
    sync(value, caret)
  }

  const reset = (): void => {
    setMention(null)
    setSkillQuery(null)
    setSkillWarning([])
  }

  /** What the open picker takes from the keyboard, and what its menu shows once it has a place. */
  const open = (): { handle: ComposerPicker; menu: Omit<ComposerPickerMenuProps, 'menuPos'> } | null => {
    if (skillQuery !== null) {
      return {
        handle: pickerHandle(skillHits, skillIndex, setSkillIndex, () => setSkillQuery(null), insertSkill),
        menu: {
          label: 'Skills',
          empty: skillQuery ? 'No matching skills' : 'No skills found',
          items: skillHits.map((item) => ({ key: item.name, label: item.name })),
          index: skillIndex,
          onHover: setSkillIndex,
          onPick: (i) => {
            const item = skillHits[i]
            if (item) insertSkill(item)
          }
        }
      }
    }
    if (!mention) return null
    return {
      handle: pickerHandle(mentionFiles, mentionIndex, setMentionIndex, () => setMention(null), insertMention),
      menu: {
        label: 'Files',
        empty: mention.query ? 'No matching files' : 'Type to filter project files…',
        items: mentionFiles.map((file) => ({ key: file, label: `@${file}` })),
        index: mentionIndex,
        onHover: setMentionIndex,
        onPick: (i) => {
          const file = mentionFiles[i]
          if (file) insertMention(file)
        }
      }
    }
  }
  const picker = open()

  return {
    skillWarning: skillWarningLine(skillWarning, provider),
    handle: picker?.handle ?? null,
    menu: picker && menuPos ? { ...picker.menu, menuPos } : null,
    sync,
    typed,
    reset
  }
}

/** Over the draft: attachments, and what went wrong or is still saving. */
function ComposerNotices({
  attachments,
  onRemoveAttachment,
  attachmentError,
  skillWarning,
  saving
}: {
  attachments: PendingAttachment[]
  onRemoveAttachment: (path: string) => void
  attachmentError: string | null
  skillWarning: string | null
  saving: boolean
}) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: '18px 20px 0' }}>
      {attachments.length > 0 && <AttachmentStrip attachments={attachments} onRemove={onRemoveAttachment} />}
      {attachmentError && <AttachmentError message={attachmentError} />}
      {skillWarning && <div style={{ fontSize: 13, lineHeight: '20px', color: C.red }}>{skillWarning}</div>}
      {saving && (
        <div role="status" style={{ fontSize: 13, lineHeight: '20px', color: C.textMuted }}>
          Saving attachment…
        </div>
      )}
    </div>
  )
}

/** Under the box: starter pills, or the reminder that required pipelines run. */
function ComposerFooter({ hasRequired, starters }: { hasRequired: boolean | undefined; starters: React.ReactNode }) {
  if (starters || !hasRequired) return <>{starters}</>
  return (
    <div style={{ display: 'flex', justifyContent: 'center', gap: 14, fontSize: 11, color: C.fainter }}>
      <span>Required pipelines run after every change</span>
    </div>
  )
}

export function ComposerBox({
  projectPath,
  chatId,
  availableCount,
  isBusy,
  modeLocked,
  provider,
  model,
  mode,
  settings,
  usage,
  contextUsage,
  onRefreshUsage,
  textareaRef,
  onMessage,
  onCancel,
  pending,
  onSendPendingNow,
  onRemovePending,
  onProviderChange,
  onModeChange,
  onFreshStart,
  effort,
  onEffortChange,
  autoApprove,
  onAutoApproveChange,
  sendTextRef,
  showFade,
  hasRequired,
  placeholder,
  starters,
  above,
  insert,
  onInserted
}: {
  projectPath: string
  /** The open chat, so the todo dock can tell its own items from other chats'. */
  chatId?: string
  availableCount: number
  isBusy: boolean
  modeLocked: boolean
  provider: AiProvider
  model?: string
  mode: AgentMode
  settings?: AppSettings
  usage: ProviderUsage[]
  contextUsage?: ContextUsage
  onRefreshUsage: () => void
  textareaRef: React.RefObject<HTMLTextAreaElement>
  onMessage: (text: string, provider: AiProvider, model: string | undefined, mode: AgentMode) => void
  onCancel: () => void
  pending?: PendingMessage[]
  onSendPendingNow?: (id: string) => void
  onRemovePending?: (id: string) => void
  onProviderChange: (provider: AiProvider, model?: string) => void
  onModeChange: (mode: AgentMode) => void
  /** Shows a "Fresh start" link beside the high-context warning. */
  onFreshStart?: () => void
  effort?: AgentEffort
  onEffortChange?: (effort: AgentEffort | undefined) => void
  autoApprove: boolean
  onAutoApproveChange: (on: boolean) => void
  /** Lets the parent fire the same send path suggestions used before (incl. history). */
  sendTextRef: React.MutableRefObject<(clean: string) => void>
  showFade: boolean
  /** At least one required pipeline exists, so the footer hint is true. */
  hasRequired?: boolean
  /** Overrides the textarea placeholder (empty chat vs. reply). */
  placeholder?: string
  /** Starter pills shown under the box in place of the footer hint. */
  starters?: React.ReactNode
  /** Floats just above the box, apart from the todo dock: the babysit pill. */
  above?: React.ReactNode
  /** Text another pane adds to the draft, such as an element picked in the Browser; a new nonce adds it once. */
  insert?: { text: string; nonce: number }
  /** The insert with this nonce is in the draft. */
  onInserted?: (nonce: number) => void
}) {
  const [text, setText] = useState('')
  const dictation = useDictation(
    (spoken) => setText((prev) => appendDictated(prev, spoken)),
    () => send()
  )
  const canDictate = dictation.available
  const [attachments, setAttachments] = useState<PendingAttachment[]>([])
  const [attachmentError, setAttachmentError] = useState<string | null>(null)
  const [savingAttachments, setSavingAttachments] = useState(0)
  const [dragOver, setDragOver] = useState(false)
  const [modelOpen, setModelOpen] = useState(false)
  const [agentMenuPos, setAgentMenuPos] = useState<{ left: number; bottom: number; maxHeight: number } | null>(null)
  const composerBoxRef = useRef<HTMLDivElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const agentBtnRef = useRef<HTMLButtonElement>(null)
  const historyRef = useRef<string[]>([])
  const historyIndexRef = useRef<number | null>(null)
  const draftRef = useRef('')
  const pickers = useComposerPickers({ projectPath, provider, text, setText, textareaRef, boxRef: composerBoxRef })

  /** Chat can take a message: plan mode always, build mode once there is a pipeline to run. */
  const usable = availableCount > 0 || mode === 'plan'
  const canSend =
    (!!text.trim() || attachments.length > 0) &&
    usable &&
    savingAttachments === 0

  useEffect(() => {
    const node = textareaRef.current
    if (!node) return
    node.style.height = 'auto'
    node.style.height = `${Math.min(node.scrollHeight, 200)}px`
  }, [text, textareaRef])

  const openAgentMenu = (): void => {
    // Allow switching while busy so a usage/session limit can be escaped without
    // waiting for the dying CLI to exit — the next message uses the new provider.
    const r = agentBtnRef.current?.getBoundingClientRect()
    if (r) {
      setAgentMenuPos({
        left: Math.min(Math.max(8, r.right - CLI_MODEL_MENU_WIDTH), window.innerWidth - CLI_MODEL_MENU_WIDTH - 8),
        bottom: window.innerHeight - r.top + 6,
        maxHeight: Math.max(220, r.top - 12)
      })
    }
    setModelOpen((v) => !v)
  }

  const sendText = (clean: string): void => {
    if (!clean) return
    onMessage(clean, provider, model, mode)
    const history = historyRef.current
    if (history[history.length - 1] !== clean) history.push(clean)
    if (history.length > 100) history.splice(0, history.length - 100)
    historyIndexRef.current = null
    draftRef.current = ''
  }
  sendTextRef.current = sendText

  const addFiles = (files: FileList | File[]): void => {
    if (!files.length) return
    setAttachmentError(null)
    setSavingAttachments((count) => count + 1)
    void saveAttachments(projectPath, files)
      .then((result) => {
        setAttachmentError(result.error)
        if (result.attachments.length) setAttachments((prev) => [...prev, ...result.attachments])
      })
      .finally(() => setSavingAttachments((count) => count - 1))
  }

  // An insert joins the draft after what is typed; long text becomes an attachment, as a long paste does.
  const insertedRef = useRef(0)
  useEffect(() => {
    if (!insert || insert.nonce === insertedRef.current) return
    insertedRef.current = insert.nonce
    if (isBigPaste(insert.text)) addFiles([pastedTextFile(insert.text)])
    else setText((prev) => (prev.trim() ? `${prev.trimEnd()}\n\n${insert.text}` : insert.text))
    onInserted?.(insert.nonce)
    textareaRef.current?.focus()
  })

  const removeAttachment = (path: string): void => {
    setAttachments((prev) => prev.filter((attachment) => attachment.path !== path))
  }

  const hasTopBlock = attachments.length > 0 || !!attachmentError || !!pickers.skillWarning || savingAttachments > 0

  const send = (): void => {
    if (!canSend) return
    const paths = attachments.map((attachment) => attachment.path)
    const clean = buildMessage(text, paths)
    if (!clean) return
    sendText(clean)
    setText('')
    pickers.reset()
    setAttachments([])
  }

  return (
    <div style={{ flex: 'none', position: 'relative', zIndex: 2, background: C.app }}>
    <div
      style={{
        maxWidth: 704,
        width: '100%',
        margin: '0 auto',
        boxSizing: 'border-box',
        padding: '0 32px 28px',
        display: 'flex',
        flexDirection: 'column',
        gap: 12
      }}
    >
      <div className={showFade ? 'bf-chat-fade is-on' : 'bf-chat-fade'} aria-hidden="true" />
      {above}
      <div
        ref={composerBoxRef}
        onDragOver={(e) => {
          if (!Array.from(e.dataTransfer.types).includes('Files')) return
          e.preventDefault()
          e.dataTransfer.dropEffect = 'copy'
          setDragOver(true)
        }}
        onDragLeave={(e) => {
          if (e.currentTarget.contains(e.relatedTarget as Node)) return
          setDragOver(false)
        }}
        onDrop={(e) => {
          e.preventDefault()
          setDragOver(false)
          addFiles(e.dataTransfer.files)
        }}
        onKeyDown={(e) => {
          if (!canDictate || !e.metaKey || !e.shiftKey || e.key.toLowerCase() !== 'm') return
          e.preventDefault()
          dictation.toggle()
        }}
        className={dragOver ? 'bf-composer-drop' : undefined}
        style={composerSurfaceStyle(dragOver)}
      >
        <input
          ref={fileInputRef}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            if (e.currentTarget.files) addFiles(e.currentTarget.files)
            e.currentTarget.value = ''
          }}
        />
        <TodoList
          key={projectPath}
          projectPath={projectPath}
          chatId={chatId}
          onRun={sendText}
          canRun={!isBusy && usable}
        />
        {pending && (
          <PendingMessages pending={pending} onSendNow={onSendPendingNow} onRemove={onRemovePending} />
        )}
        {hasTopBlock && (
          <ComposerNotices
            attachments={attachments}
            onRemoveAttachment={removeAttachment}
            attachmentError={attachmentError}
            skillWarning={pickers.skillWarning}
            saving={savingAttachments > 0}
          />
        )}
        <textarea
          ref={textareaRef}
          value={text}
          aria-label="Message the agent"
          onPaste={(e) => {
            const { files } = e.clipboardData
            const pasted = files.length ? '' : e.clipboardData.getData('text/plain')
            if (!files.length && !isBigPaste(pasted)) return
            e.preventDefault()
            addFiles(files.length ? files : [pastedTextFile(pasted)])
          }}
          onChange={(e) => {
            const value = e.target.value
            setText(value)
            dictation.cancelAutoSend()
            pickers.typed(value, e.target.selectionStart)
          }}
          onSelect={(e) => pickers.sync(e.currentTarget.value, e.currentTarget.selectionStart)}
          onKeyDown={(e) =>
            handleComposerKeyDown(e, {
              picker: pickers.handle,
              send,
              navigateHistory: (direction, textarea) =>
                navigateComposerHistory(
                  direction,
                  textarea,
                  text,
                  historyRef.current,
                  historyIndexRef,
                  draftRef,
                  setText
                )
            })
          }
          placeholder={composerPlaceholder({ dragOver, override: placeholder, usable, hasAttachments: attachments.length > 0 })}
          disabled={!usable}
          rows={1}
          style={composerTextareaStyle(hasTopBlock || !!pending?.length)}
        />
        {canDictate && <DictationLine dictation={dictation} />}
        <ComposerToolbar
          agentBtnRef={agentBtnRef}
          provider={provider}
          model={model}
          contextUsage={contextUsage}
          mode={mode}
          isBusy={isBusy}
          modeLocked={modeLocked}
          canSend={canSend}
          buildOff={!usable}
          autoApprove={autoApprove}
          onAutoApproveChange={onAutoApproveChange}
          openRouterVia={normalizeOpenRouterAgent(settings?.openrouter?.agent)}
          effort={effort}
          onEffortChange={onEffortChange}
          onModeChange={onModeChange}
          onFreshStart={onFreshStart}
          onOpenAgentMenu={openAgentMenu}
          onAttach={() => fileInputRef.current?.click()}
          dictation={canDictate ? dictation : undefined}
          onCancel={onCancel}
          onSend={send}
        />
      </div>

      <ComposerFooter hasRequired={hasRequired} starters={starters} />

      {pickers.menu && <ComposerPickerMenu {...pickers.menu} />}
      {modelOpen && agentMenuPos && (
        <CliModelMenu
          flat
          chat
          provider={provider}
          model={model}
          settings={settings}
          footer={<AgentMenuFooter usage={usage} provider={provider} contextUsage={contextUsage} onRefreshUsage={onRefreshUsage} effort={effort} via={normalizeOpenRouterAgent(settings?.openrouter?.agent)} onEffortChange={onEffortChange} />}
          pos={{ ...agentMenuPos, width: CLI_MODEL_MENU_WIDTH }}
          onPick={(p, m) => {
            onProviderChange(p, m)
            setModelOpen(false)
            window.setTimeout(() => textareaRef.current?.focus(), 0)
          }}
          onClose={() => setModelOpen(false)}
        />
      )}
    </div>
    </div>
  )
}
