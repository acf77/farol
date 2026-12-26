import { useEffect, useRef, useState } from 'react'
import { AGENT_LIVE, type AgentEffort, type AgentMode, type AiProvider, type AppSettings, type Pipeline, type ProviderUsage } from '@shared/types'
import { normalizeAi, normalizeModel } from '@shared/ai'
import { contextIsHigh, contextLongLabel, isContextOverflow, type ContextUsage } from '@shared/agent-context'
import type { AgentMessage, AgentPane } from '../types'
import { C, PANE } from '../theme'
import { MessageErrorBoundary } from '../ErrorBoundary'
import { Button } from './controls'
import { Spinner } from './icons'
import { awaitsApproval } from '../approval-chat'
import { ChatBanner, type ApprovalChoice, type UndoResult } from './chat/cards'
import { ComposerBox, showComposerFreshStartLink } from './chat/Composer'
import { BabysitPill, type BabysitPillProps } from './chat/BabysitPill'
import { pillVisible } from '../babysit'
import { Turn } from './chat/Turn'
import ScrollToLatest from './ScrollToLatest'

interface Props {
  pane: AgentPane | null
  pipelines: Pipeline[]
  projectPath: string
  /** Settings default used when no chat pane exists yet. */
  defaultProvider: AiProvider
  /** Last-chosen model for `defaultProvider`. Omitted means the CLI default. */
  defaultModel?: string
  settings?: AppSettings
  usage: ProviderUsage[]
  onRefreshUsage: () => void
  onMessage: (text: string, provider: AiProvider, model: string | undefined, mode: AgentMode) => void
  /** `answers: null` dismisses the chooser. */
  onAnswer: (requestId: string, answers: string[][] | null) => void
  onCancel: () => void
  /** Stop the running turn and send this queued message instead. */
  onSendPendingNow?: (id: string) => void
  onRemovePending?: (id: string) => void
  /** Continue in a new CLI session seeded with the agent's handoff note. */
  onFreshStart?: () => void
  onProviderChange: (provider: AiProvider, model?: string) => void
  onModeChange: (mode: AgentMode) => void
  /** Thinking level of this chat; undefined is the CLI default. */
  effort?: AgentEffort
  onEffortChange?: (effort: AgentEffort | undefined) => void
  onExecutePlan: (index: number) => void
  /** Whether this chat runs tools without asking. */
  autoApprove: boolean
  onAutoApproveChange: (on: boolean) => void
  /** Answer a tool approval request. */
  onApprove: (requestId: string, decision: ApprovalChoice) => void
  /** Undo a subagent run's changes, or with `restore` put the checkout back to before it. */
  onUndoDelegate?: (delegateId: string, restore: boolean) => Promise<UndoResult>
  /** Undo the file changes of one turn, from a pipeline card that names it. */
  onUndoPipeline?: (turn: number) => Promise<UndoResult>
  onOpenPipeline: (tabId: string) => void
  /** Open the Code view from a finished pipeline's summary row. */
  onViewDiff?: () => void
  /** Show the Board surface, from a turn's board card. */
  onOpenBoard?: () => void
  onNewChat: () => void
  onLeaveWatch?: () => void
  clearChatConfirm?: boolean
  onConfirmClearChat?: () => void
  onCancelClearChat?: () => void
  /** Shown briefly after the user clears — explains the old chat was removed, not hidden. */
  chatClearedNotice?: boolean
  onDismissChatCleared?: () => void
  /** Focus hook so ⌘K can put the caret in the composer. */
  composerRef?: React.RefObject<HTMLTextAreaElement>
  /** Shown in the greeting once the login service supplies it; omitted, the greeting is just the time of day. */
  userName?: string
  /** The pull request this chat watches; its pill floats above the input. */
  babysit?: Omit<BabysitPillProps, 'turnRunning'> | undefined
  /** Text to add to the draft, such as an element picked in the Browser. */
  insert?: { text: string; nonce: number }
  onInserted?: (nonce: number) => void
}

const STICK_SLACK = 80

/** Quips under the greeting; clicking the line shuffles to another. */
const QUIPS = [
  "It works on my machine. Let's make it work on yours.",
  'Zero flaky tests today. Allegedly.',
  'Ship small, ship often, ship before lunch.',
  'Your pre-push hook believes in you.',
  'No yak too hairy.'
]

/**
 * Starter pills under the composer: run what this project actually has. One pill
 * for the required set, then the pipelines themselves, capped so the row stays a row.
 */
function startersFor(pipelines: Pipeline[]): { label: string; prompt: string }[] {
  const runnable = pipelines.filter((p) => p.nodes.length)
  const required = runnable.filter((p) => p.mandatory)
  const all = required.length ? required : runnable
  const out: { label: string; prompt: string }[] = []
  if (all.length > 1) {
    out.push(
      required.length
        ? { label: 'Run required', prompt: 'Run every required pipeline and fix what fails' }
        : { label: 'Run all pipelines', prompt: 'Run every available pipeline and fix what fails' }
    )
  }
  for (const p of [...required, ...runnable.filter((x) => !x.mandatory)].slice(0, 4 - out.length)) {
    out.push({ label: `Run ${p.name}`, prompt: `Run the "${p.name}" pipeline and fix what fails` })
  }
  return out
}

function greetingFor(date: Date, name?: string): string {
  const h = date.getHours()
  const part = h < 5 ? 'Still up' : h < 12 ? 'Morning' : h < 18 ? 'Afternoon' : 'Evening'
  return name ? `${part}, ${name}` : part
}

/**
 * Blocks the whole chat behind a dimmed, transparent scrim so the confirmation
 * can't be missed or clicked through by accident — clearing a chat is
 * unrecoverable, so this needs to grab attention rather than sit as a
 * dismissible banner in the scroll flow.
 */
function ClearChatOverlay({
  onCancelClearChat,
  onConfirmClearChat
}: {
  onCancelClearChat?: () => void
  onConfirmClearChat?: () => void
}) {
  const cardRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const previousFocus = document.activeElement
    cardRef.current?.querySelector<HTMLButtonElement>('button')?.focus({ preventScroll: true })
    return () => {
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) {
        previousFocus.focus({ preventScroll: true })
      }
    }
  }, [])

  const trapFocus = (e: React.KeyboardEvent): void => {
    if (e.key === 'Escape') {
      e.preventDefault()
      onCancelClearChat?.()
      return
    }
    if (e.key !== 'Tab') return
    const focusable = cardRef.current?.querySelectorAll<HTMLElement>('button')
    if (!focusable?.length) return
    const first = focusable[0]
    const last = focusable[focusable.length - 1]
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault()
      last.focus()
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault()
      first.focus()
    }
  }

  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="clear-chat-title"
      aria-describedby="clear-chat-desc"
      onKeyDown={trapFocus}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onCancelClearChat?.()
      }}
      style={{
        position: 'absolute',
        inset: 0,
        zIndex: 20,
        display: 'grid',
        placeItems: 'center',
        padding: 20,
        boxSizing: 'border-box',
        background: 'rgba(12, 12, 10, 0.55)',
        animation: 'bfOverlayIn 120ms ease-out'
      }}
    >
      <div
        ref={cardRef}
        className="bf-clear-chat-card"
        style={{
          width: '100%',
          maxWidth: 360,
          boxSizing: 'border-box',
          padding: '16px 18px',
          borderRadius: 12,
          background: C.sidebar,
          border: `1px solid ${C.red}`,
          boxShadow: '0 18px 48px rgba(0,0,0,0.55)',
          animation: 'bfOverlayCardIn 140ms ease-out'
        }}
      >
        <div id="clear-chat-title" style={{ fontSize: 13, fontWeight: 700, color: C.text }}>
          Clear this conversation?
        </div>
        <div id="clear-chat-desc" style={{ fontSize: 12, lineHeight: 1.45, color: C.textMuted, marginTop: 6 }}>
          Clearing permanently deletes this branch&apos;s current messages. This can&apos;t be undone.
        </div>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
          <Button onClick={onCancelClearChat}>Cancel</Button>
          <Button
            variant="danger"
            onClick={onConfirmClearChat}
            style={{ background: 'rgba(255, 98, 90,0.16)' }}
          >
            Clear chat
          </Button>
        </div>
      </div>
    </div>
  )
}

function ChatClearedBanner({ onDismissChatCleared }: { onDismissChatCleared?: () => void }) {
  return (
    <ChatBanner role="status">
      <span style={{ flex: 1, fontSize: 12, lineHeight: 1.45, color: C.textMuted }}>
        Conversation cleared. Previous messages were removed from this branch. Switch to another
        branch in the sidebar to see its chat.
      </span>
      <button
        type="button"
        className="bf-focus"
        onClick={onDismissChatCleared}
        aria-label="Dismiss"
        style={{
          flex: 'none',
          border: 'none',
          background: 'transparent',
          color: C.textMuted,
          fontSize: 16,
          lineHeight: 1,
          cursor: 'pointer',
          padding: '2px 4px'
        }}
      >
        ×
      </button>
    </ChatBanner>
  )
}

/**
 * Why a fresh start is suggested — a large reading, or the agent stopped on
 * its context limit — and a key that changes only when the situation does
 * (a new stop, or the next 10% band), so a dismissal holds until then.
 */
export function freshStartReason(
  usage: ContextUsage | undefined,
  messages: AgentMessage[]
): { text: string; key: string } | null {
  const last = messages[messages.length - 1]
  if (last?.role === 'system' && isContextOverflow(last.text)) {
    return { text: 'The agent ran out of context.', key: `overflow:${messages.length}` }
  }
  if (!usage || !contextIsHigh(usage)) return null
  const band = usage.window ? Math.floor((usage.tokens / usage.window) * 10) : Math.floor(usage.tokens / 50_000)
  return { text: `Context is large (${contextLongLabel(usage)}).`, key: `high:${band}` }
}

function FreshStartBanner({
  reason,
  isBusy,
  onFreshStart,
  onDismiss
}: {
  reason: string
  isBusy: boolean
  onFreshStart: () => void
  onDismiss: () => void
}) {
  return (
    <ChatBanner role="status" style={{ borderColor: C.yellowDim }}>
      <span style={{ flex: 1, fontSize: 12, lineHeight: 1.45, color: C.textMuted }}>
        <span style={{ color: C.yellow }}>{reason}</span> Answers get less precise as it grows. Fresh
        start keeps this chat and continues in a new session from the agent&apos;s handoff note.
      </span>
      <Button
        disabled={isBusy}
        title={isBusy ? 'Available when the agent finishes' : 'Write a handoff note and start a new session'}
        onClick={onFreshStart}
      >
        Fresh start
      </Button>
      <button
        type="button"
        className="bf-focus"
        onClick={onDismiss}
        aria-label="Dismiss"
        style={{
          flex: 'none',
          border: 'none',
          background: 'transparent',
          color: C.textMuted,
          fontSize: 16,
          lineHeight: 1,
          cursor: 'pointer',
          padding: '2px 4px'
        }}
      >
        ×
      </button>
    </ChatBanner>
  )
}

/** The agent is between steps: something is happening, even with no tool row to show. */
function WorkingRow() {
  return (
    <div role="status" style={{ display: 'flex', alignItems: 'center', gap: 9, fontSize: 12.5, color: C.textMuted }}>
      <Spinner size={12} />
      <span>Working…</span>
    </div>
  )
}

/** Empty chat: greeting and a quip, bottom-aligned above the composer. */
function ChatGreeting({ usable, name }: { usable: boolean; name?: string }) {
  const [quip, setQuip] = useState(0)
  return (
    <div
      style={{
        minHeight: '100%',
        boxSizing: 'border-box',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'flex-end',
        alignItems: 'center',
        padding: '0 28px 26px',
        textAlign: 'center'
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <svg width="26" height="26" viewBox="0 0 16 16" fill={C.accent} style={{ flex: 'none' }} aria-hidden>
          <path d="M8 1.5c.4 2.9 1.6 4.1 4.5 4.5-2.9.4-4.1 1.6-4.5 4.5-.4-2.9-1.6-4.1-4.5-4.5 2.9-.4 4.1-1.6 4.5-4.5Z" />
          <path d="M12.5 10c.2 1.3.7 1.8 2 2-1.3.2-1.8.7-2 2-.2-1.3-.7-1.8-2-2 1.3-.2 1.8-.7 2-2Z" />
        </svg>
        <span style={{ fontSize: 30, fontWeight: 500, letterSpacing: '-0.6px' }}>{greetingFor(new Date(), name)}</span>
      </div>
      {usable ? (
        <button
          type="button"
          className="bf-focus bf-quip"
          title="Another one"
          onClick={() => setQuip((i) => i + 1 + Math.floor(Math.random() * 3))}
          style={{ marginTop: 10, padding: 0, border: 'none', background: 'transparent', font: 'inherit', fontSize: 13.5, color: C.faint, cursor: 'pointer', userSelect: 'none' }}
        >
          {QUIPS[quip % QUIPS.length]}
        </button>
      ) : (
        <div style={{ marginTop: 10, fontSize: 13.5, color: C.faint }}>Create a validation pipeline to start a chat.</div>
      )}
    </div>
  )
}

/** Pills under the composer that send a starter prompt. */
function StarterPills({ starters, onPick }: { starters: { label: string; prompt: string }[]; onPick: (prompt: string) => void }) {
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: 8, marginTop: 6 }}>
      {starters.map(({ label, prompt }) => (
        <button
          key={label}
          type="button"
          className="bf-focus bf-pill"
          title={prompt}
          onClick={() => onPick(prompt)}
          style={{ display: 'flex', alignItems: 'center', gap: 7, maxWidth: '100%', padding: '7px 13px', borderRadius: 20, border: '1px solid oklch(1 0 0 / 0.09)', background: 'transparent', font: 'inherit', fontSize: 12.5, color: C.textRow, cursor: 'pointer' }}
        >
          <span style={{ width: 6, height: 6, flex: 'none', borderRadius: '50%', background: C.accent }} />
          <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{label}</span>
        </button>
      ))}
    </div>
  )
}

export default function ChatPane({
  pane,
  pipelines,
  projectPath,
  defaultProvider,
  defaultModel,
  settings,
  usage,
  onRefreshUsage,
  onMessage,
  onAnswer,
  onCancel,
  onSendPendingNow,
  onRemovePending,
  onFreshStart,
  onProviderChange,
  onModeChange,
  effort,
  onEffortChange,
  onExecutePlan,
  autoApprove,
  onAutoApproveChange,
  onApprove,
  onUndoDelegate,
  onUndoPipeline,
  onOpenPipeline,
  onViewDiff,
  onOpenBoard,
  onNewChat,
  onLeaveWatch,
  clearChatConfirm,
  onConfirmClearChat,
  onCancelClearChat,
  chatClearedNotice,
  onDismissChatCleared,
  composerRef,
  userName,
  babysit,
  insert,
  onInserted
}: Props) {
  const provider = normalizeAi(pane ? pane.provider : defaultProvider)
  const model = normalizeModel(pane ? pane.model : defaultModel)
  const [showFade, setShowFade] = useState(false)
  const scrollRef = useRef<HTMLDivElement>(null)
  const stickRef = useRef(true)

  const syncScrollChrome = (node: HTMLDivElement): void => {
    const room = node.scrollHeight - node.clientHeight
    const fromBottom = room - node.scrollTop
    stickRef.current = fromBottom < STICK_SLACK
    setShowFade(room > 8 && fromBottom > 24)
  }
  const localRef = useRef<HTMLTextAreaElement>(null)
  const textareaRef = composerRef ?? localRef
  const sendTextRef = useRef<(clean: string) => void>(() => {})

  const status = pane?.status ?? 'idle'
  const mode = pane?.mode ?? 'build'
  const isBusy = AGENT_LIVE.has(status)
  const modeLocked = isBusy || status === 'asking'
  const messages = pane?.messages ?? []
  const availableCount = pipelines.filter((p) => p.nodes.length).length
  const usable = availableCount > 0 || mode === 'plan'
  const isEmpty = messages.length === 0
  const starters = mode === 'build' ? startersFor(pipelines) : []
  const freshReason =
    onFreshStart && !showComposerFreshStartLink(pane?.usage, onFreshStart)
      ? freshStartReason(pane?.usage, messages)
      : null
  // Dismissed for this reason until the reading changes band or the chat changes.
  const freshKey = `${pane?.taskId ?? ''}:${freshReason?.key ?? ''}`
  const [dismissedFresh, setDismissedFresh] = useState<string | null>(null)

  // Follow the stream only while the reader is already at the bottom, so
  // scrolling up to read something does not get yanked back by the next event.
  useEffect(() => {
    const node = scrollRef.current
    if (!node) return
    if (stickRef.current) node.scrollTop = node.scrollHeight
    syncScrollChrome(node)
    const ro = new ResizeObserver(() => syncScrollChrome(node))
    ro.observe(node)
    if (node.firstElementChild) ro.observe(node.firstElementChild)
    return () => ro.disconnect()
  }, [messages])

  return (
    <div style={{ ...PANE, flex: '1 1 100%', position: 'relative' }}>
      {babysit?.watch.repo && (
        <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',padding:'8px 14px',borderBottom:'1px solid '+C.hair,color:C.textMuted,fontSize:12}}>
          <span>PR #{babysit.watch.pr} · {babysit.watch.branch}</span>
          <button style={{border:0,background:'transparent',color:C.accent,cursor:'pointer'}} onClick={onLeaveWatch}>Back to branch chat</button>
        </div>
      )}
      {clearChatConfirm && (
        <ClearChatOverlay
          onCancelClearChat={onCancelClearChat}
          onConfirmClearChat={onConfirmClearChat}
        />
      )}
      {chatClearedNotice && messages.length === 0 && (
        <ChatClearedBanner onDismissChatCleared={onDismissChatCleared} />
      )}
      <div style={{ flex: 1, minHeight: 0, position: 'relative', display: 'flex' }}>
        <div
          ref={scrollRef}
          className="bf-chat-scroll"
          onScroll={(e) => syncScrollChrome(e.currentTarget)}
          style={{
            flex: 1,
            minHeight: 0,
            overflow: 'auto',
            display: 'flex',
            flexDirection: 'column'
          }}
        >
          {isEmpty ? (
            <ChatGreeting usable={usable} name={userName} />
          ) : (
            <div style={{ maxWidth: 704, boxSizing: 'border-box', width: '100%', margin: '0 auto', padding: '36px 32px 24px', display: 'flex', flexDirection: 'column', gap: 32 }}>
              {messages.map((m, i) => (
                <MessageErrorBoundary key={i}>
                  <Turn m={m} i={i} messages={messages} isBusy={isBusy} provider={provider} model={model}
                    onOpenPipeline={onOpenPipeline} onViewDiff={onViewDiff} onOpenBoard={onOpenBoard} onUndoPipeline={onUndoPipeline} onNewChat={onNewChat} onAnswer={onAnswer}
                    canExecutePlan={!!m.plan?.finished && !m.plan.consumed && !isBusy}
                    onExecutePlan={onExecutePlan} onUndoDelegate={onUndoDelegate} onApprove={onApprove} />
                </MessageErrorBoundary>
              ))}
              {isBusy && status !== 'asking' && !messages[messages.length - 1]?.tool && !messages[messages.length - 1]?.delegate && !awaitsApproval(messages) && <WorkingRow />}
            </div>
          )}
        </div>
        <ScrollToLatest visible={showFade} onClick={() => {
          const node = scrollRef.current
          if (!node) return
          stickRef.current = true
          node.scrollTo({ top: node.scrollHeight, behavior: 'smooth' })
        }} />
      </div>

      {freshReason && onFreshStart && dismissedFresh !== freshKey && (
        <FreshStartBanner
          reason={freshReason.text}
          isBusy={isBusy || status === 'asking'}
          onFreshStart={onFreshStart}
          onDismiss={() => setDismissedFresh(freshKey)}
        />
      )}
      <ComposerBox
        projectPath={projectPath}
        chatId={pane?.taskId}
        availableCount={availableCount}
        isBusy={isBusy}
        modeLocked={modeLocked}
        provider={provider}
        model={model}
        mode={mode}
        settings={settings}
        usage={usage}
        contextUsage={pane?.usage}
        onRefreshUsage={onRefreshUsage}
        textareaRef={textareaRef}
        onMessage={onMessage}
        onCancel={onCancel}
        pending={pane?.pending}
        onSendPendingNow={onSendPendingNow}
        onRemovePending={onRemovePending}
        onProviderChange={onProviderChange}
        onModeChange={onModeChange}
        onFreshStart={onFreshStart}
        effort={effort}
        onEffortChange={onEffortChange}
        autoApprove={autoApprove}
        onAutoApproveChange={onAutoApproveChange}
        sendTextRef={sendTextRef}
        showFade={showFade}
        placeholder={babysit?.watch.repo ? 'Watch chat · /babysit stop' : isEmpty ? 'What are we breaking today?' : 'Reply to the agent…'}
        hasRequired={!isEmpty && pipelines.some((p) => p.mandatory && p.nodes.length > 0)}
        starters={!babysit?.watch.repo && isEmpty && usable && starters.length ? <StarterPills starters={starters} onPick={(prompt) => sendTextRef.current(prompt)} /> : undefined}
        above={babysit && pillVisible(babysit.watch, messages) ? <BabysitPill {...babysit} turnRunning={isBusy} /> : undefined}
        insert={insert}
        onInserted={onInserted}
      />
      {isEmpty && <div style={{ flex: 1, minHeight: 0 }} />}
    </div>
  )
}
