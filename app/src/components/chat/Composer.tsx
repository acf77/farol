import { useEffect, useRef, useState } from 'react'
import type { AgentEffort, AgentMode, AiProvider, AppSettings, ProviderUsage } from '@shared/types'
import { normalizeOpenRouterAgent, providerModels } from '@shared/ai'
import {
  type ContextUsage
} from '@shared/agent-context'
import { C, MONO, ELLIPSIS } from '../../theme'
import { CLI_MODEL_MENU_WIDTH, CliModelMenu } from '../controls'
import TodoList from '../TodoList'
import { PendingMessages } from './PendingMessages'
import type { PendingMessage } from '../../types'
import { useDictation } from '../../hooks/useDictation'
import { appendDictated } from '../../dictation'
import { ComposerPickerMenu, handlePickerKeys, useComposerPickers, type ComposerPicker } from './ComposerPickers'
import { AgentMenuFooter, ComposerToolbar, DictationLine } from './ComposerToolbar'

export { AutoApproveChip, ChatModeSwitch, EffortChip, showComposerFreshStartLink } from './ComposerToolbar'

/** Matches the limit the main process enforces when it saves a chat attachment. */
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024

interface PendingAttachment {
  name: string
  path: string
  type: string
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
          listed={providerModels(provider, model, settings)}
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
