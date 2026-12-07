import { useState } from 'react'
import type { AiProvider } from '@shared/types'
import { AI_LABELS, aiModelLabel, aiSelectionLabel } from '@shared/ai'
import type { AgentMessage, AgentPipelineStep } from '../../types'
import { C, MONO, ELLIPSIS, BARE_BUTTON } from '../../theme'
import { stripControlMarkers } from '../../markdown'
import { FEEDBACK_NUDGE_KEY, createNudgeSlot, nudgeDone } from '../../feedback-nudge'
import { canUndoPipeline, filesChangedLabel } from '../../pipeline-chat'
import { Button } from '../controls'
import { ProviderMark } from './ProviderMark'
import { TraceCollapsible, TraceLine } from './trace'
import {
  ChevronRight,
  Spinner,
  StatusGlyph,
  StatusMark,
  ToolIcon
} from '../icons'

function ChatCard({
  title,
  extra,
  children,
  compact,
  style
}: {
  title: React.ReactNode
  extra?: React.ReactNode
  children?: React.ReactNode
  compact?: boolean
  style?: React.CSSProperties
}) {
  return (
    <div
      style={{
        border: `1px solid ${C.hair}`,
        borderRadius: 10,
        overflow: 'hidden',
        background: 'oklch(0.21 0.005 95)',
        ...style
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: compact ? 9 : 8,
          minWidth: 0,
          padding: compact ? '7px 11px' : '11px 14px',
          borderBottom: children ? `1px solid ${C.hair}` : undefined
        }}
      >
        <ToolIcon />
        <span
          style={{
            fontFamily: MONO,
            fontSize: compact ? 11.5 : 12,
            color: C.textRow,
            flex: compact ? 'none' : undefined
          }}
        >
          {title}
        </span>
        {extra}
      </div>
      {children}
    </div>
  )
}

export function ChatBanner({
  children,
  role,
  labelledBy,
  describedBy,
  style
}: {
  children: React.ReactNode
  role?: 'alertdialog' | 'status'
  labelledBy?: string
  describedBy?: string
  style?: React.CSSProperties
}) {
  return (
    <div
      role={role}
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      style={{
        flex: 'none',
        margin: '12px 34px 0',
        maxWidth: 700,
        marginLeft: 'auto',
        marginRight: 'auto',
        width: '100%',
        boxSizing: 'border-box',
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        padding: '12px 14px',
        background: 'oklch(0.21 0.005 95)',
        border: `1px solid ${C.hair}`,
        borderRadius: 10,
        ...style
      }}
    >
      {children}
    </div>
  )
}

/**
 * One tool call, live. These arrive in bursts while the agent works, so the
 * card is a single quiet line — the point is to show that something is
 * happening and what it is touching, not to reproduce a terminal.
 */
export function ToolCard({ tool, tight }: { tool: NonNullable<AgentMessage['tool']>; tight: boolean }) {
  const icon =
    tool.state === 'running' ? (
      <Spinner size={10} />
    ) : (
      <span style={{ width: 6, height: 6, borderRadius: '50%', background: tool.state === 'done' ? C.green : C.red }} />
    )
  const status = tool.state === 'running' ? 'running' : tool.state === 'error' ? 'error' : undefined
  const line = (
    <span style={{ display: 'flex', alignItems: 'center', gap: 9, flex: 1, minWidth: 0, color: C.textRow }}>
      <TraceLine icon={icon} title={tool.name} description={tool.detail} status={status} />
      {tool.auto && (
        <span
          title="Ran without asking, because auto-approve is on"
          style={{ flex: 'none', marginLeft: 'auto', fontSize: 10.5, color: C.faint, letterSpacing: 0.2 }}
        >
          auto
        </span>
      )}
    </span>
  )
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        padding: '6px 12px',
        marginTop: tight ? -16 : 0,
        borderRadius: 8,
        background: C.sidebar,
        border: '1px solid oklch(1 0 0 / 0.05)',
        minWidth: 0
      }}
    >
      {tool.detail ? (
        <TraceCollapsible line={line}>
          <pre
            style={{ margin: 0, fontFamily: MONO, fontSize: 11, color: C.faint, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', userSelect: 'text' }}
          >
            {tool.detail}
          </pre>
        </TraceCollapsible>
      ) : (
        line
      )}
    </div>
  )
}

const BOARD_REFUSED = 'Board not changed: '

/** What one turn did to the board, with a way to it. A refused line says so in red, and why. */
export function BoardCard({ tool, tight, onOpenBoard }: { tool: NonNullable<AgentMessage['tool']>; tight: boolean; onOpenBoard?: (() => void) | undefined }) {
  const failed = tool.state === 'error'
  const detail = tool.detail ?? ''
  const refusedOnly = failed && detail.startsWith(BOARD_REFUSED)
  const title = refusedOnly ? 'Board not changed' : 'Board'
  const description = refusedOnly ? detail.slice(BOARD_REFUSED.length) : detail
  const icon = failed ? (
    <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden>
      <path d="M2 2l6 6M8 2l-6 6" fill="none" stroke={C.red} strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  ) : (
    <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke={C.faint} strokeWidth="1" aria-hidden>
      <rect x="1" y="2" width="10" height="8" rx="1.5" />
      <path d="M4.5 2v8M7.5 2v8" />
    </svg>
  )
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 12,
        padding: '6px 12px',
        marginTop: tight ? -16 : 0,
        borderRadius: 8,
        background: C.sidebar,
        border: '1px solid oklch(1 0 0 / 0.05)',
        minWidth: 0
      }}
    >
      <span style={{ display: 'flex', flex: 1, minWidth: 0, color: C.textRow }} title={detail || undefined}>
        <TraceLine icon={icon} title={title} description={description} {...(failed ? { status: 'error' as const } : {})} />
      </span>
      {onOpenBoard && (
        <button type="button" className="bf-focus bf-chat-text-btn" onClick={onOpenBoard} style={{ ...textActionStyle, fontSize: 12 }}>
          Open board
        </button>
      )}
    </div>
  )
}

const DECIDED = {
  once: 'Allowed once',
  chat: 'Allowed for this chat',
  deny: 'Declined',
  expired: 'No longer waiting'
} as const

/**
 * The agent wants to run a tool and auto-approve is off. Claude is paused on
 * this until the developer answers; once answered it shrinks to one line.
 */
export function ApprovalCard({
  card,
  onDecide
}: {
  card: NonNullable<AgentMessage['approval']>
  onDecide?: (decision: 'once' | 'chat' | 'deny') => void
}) {
  const who = `${AI_LABELS[card.provider]}${card.delegateId ? ' subagent' : ''}`
  if (card.decision) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', gap: 9, minWidth: 0, fontSize: 12, color: C.faint }}>
        <span style={{ flex: 'none', color: card.decision === 'deny' ? C.red : undefined }}>{DECIDED[card.decision]}</span>
        <span style={{ flex: 'none', fontFamily: MONO, fontSize: 11.5, color: C.textRow }}>{card.toolName}</span>
        {card.detail && (
          <span title={card.detail} style={{ minWidth: 0, fontFamily: MONO, fontSize: 11, ...ELLIPSIS }}>
            {card.detail}
          </span>
        )}
      </div>
    )
  }
  return (
    <ChatCard title={`${who} asks to run ${card.toolName}`}>
      <div role="alert" style={{ padding: '10px 14px', display: 'flex', flexDirection: 'column', gap: 10, minWidth: 0 }}>
        {card.detail && (
          <pre style={{ margin: 0, fontFamily: MONO, fontSize: 11.5, color: C.textRow, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', userSelect: 'text' }}>
            {card.detail}
          </pre>
        )}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          <Button variant="primary" disabled={!onDecide} onClick={() => onDecide?.('once')}>
            Allow once
          </Button>
          <Button disabled={!onDecide} onClick={() => onDecide?.('chat')}>
            Allow {card.toolName} for this chat
          </Button>
          <Button variant="ghost" disabled={!onDecide} onClick={() => onDecide?.('deny')}>
            Deny
          </Button>
        </div>
      </div>
    </ChatCard>
  )
}

const COMMAND_MAX = 60

const DELEGATE_VERB = { running: 'Recruiting', done: 'Recruited', error: 'Failed recruiting' } as const

export type UndoResult = { ok: true } | { ok: false; message: string; restoreFiles?: number }

/** "2 files changed, 5 insertions(+)" from the last line of a diffstat. */
function changeSummary(diffStat: string): string {
  return diffStat.trim().split('\n').pop()?.split(',')[0].trim() ?? ''
}

/** One quiet line for a subagent: who, on which model, and what it runs now. */
export function DelegateCard({
  card,
  busy,
  onUndo
}: {
  card: NonNullable<AgentMessage['delegate']>
  busy: boolean
  onUndo?: (restore: boolean) => Promise<UndoResult>
}) {
  const last = card.tools[card.tools.length - 1]
  const tail =
    card.state === 'running'
      ? last && `${last.name} ${last.detail ?? ''}`.trim().slice(0, COMMAND_MAX)
      : card.state === 'error'
        ? card.message?.split('\n')[0]
        : undefined
  return (
    <div
      title={card.task}
      style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0, fontSize: 13, color: C.faint }}
    >
      <ProviderMark provider={card.provider} />
      <span style={{ minWidth: 0, ...ELLIPSIS }}>
        <span style={{ color: card.state === 'error' ? C.red : undefined }}>{DELEGATE_VERB[card.state]}</span>{' '}
        <b style={{ color: C.text, fontWeight: 600 }}>{AI_LABELS[card.provider]}</b> using{' '}
        <span style={{ color: C.textRow }}>{aiModelLabel(card.provider, card.model) ?? 'Default'}</span>
        {card.title && (
          <>
            {' '}
            for <span style={{ color: C.textRow }}>{card.title}</span>
          </>
        )}
        {tail && ` – ${tail}`}
      </span>
      {card.state !== 'running' && card.diffStat && (
        <span title={card.diffStat} style={{ flex: 'none', marginLeft: 'auto', fontSize: 12 }}>
          {card.undone === 'restore' ? 'Checkout restored' : card.undone ? 'Undone' : changeSummary(card.diffStat)}
        </span>
      )}
      {card.undoable && !card.undone && onUndo && <UndoAction busy={busy} onUndo={onUndo} />}
    </div>
  )
}

/**
 * Undo, and the way out when it cannot apply: later edits overlap, so the
 * only clean option left is restoring the checkout, which discards them too.
 */
function UndoAction({ busy, onUndo }: { busy: boolean; onUndo: (restore: boolean) => Promise<UndoResult> }) {
  const [phase, setPhase] = useState<
    { kind: 'idle' } | { kind: 'working' } | { kind: 'conflict'; files: number; message: string } | { kind: 'failed'; message: string }
  >({ kind: 'idle' })
  const run = async (restore: boolean) => {
    setPhase({ kind: 'working' })
    const result = await onUndo(restore)
    if (result.ok) return
    setPhase(
      result.restoreFiles !== undefined && !restore
        ? { kind: 'conflict', files: result.restoreFiles, message: result.message }
        : { kind: 'failed', message: result.message }
    )
  }
  const disabled = busy || phase.kind === 'working'
  const waitTitle = busy ? 'Wait for the agent to finish' : undefined

  if (phase.kind === 'conflict') {
    return (
      <span role="alert" style={{ flex: 'none', display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
        <span title={phase.message} style={{ color: C.red }}>Overlaps later edits</span>
        <Button
          variant="danger"
          disabled={disabled}
          title={waitTitle ?? `Discards every change since this subagent ran, in ${phase.files} file${phase.files === 1 ? '' : 's'}`}
          onClick={() => void run(true)}
        >
          Restore checkout ({phase.files} file{phase.files === 1 ? '' : 's'})
        </Button>
        <Button variant="ghost" onClick={() => setPhase({ kind: 'idle' })}>
          Cancel
        </Button>
      </span>
    )
  }
  return (
    <span style={{ flex: 'none', display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
      {phase.kind === 'failed' && <span style={{ color: C.red }}>{phase.message}</span>}
      <Button variant="ghost" disabled={disabled} title={waitTitle ?? 'Revert only what this subagent changed'} onClick={() => void run(false)}>
        {phase.kind === 'working' ? <Spinner size={10} /> : 'Undo'}
      </Button>
    </span>
  )
}

/** The 16px status glyphs Paper draws with a 1.25 stroke: check (passed), cross (failed), dash (cancelled). */
function PipelineStatusMark({ status }: { status: 'passed' | 'failed' | 'cancelled' | 'running' }) {
  return <StatusGlyph status={status === 'passed' ? 'pass' : status === 'failed' ? 'fail' : 'cancelled'} />
}

/** `38s`, `1m 49s`: whole seconds, since a step table is read at a glance. */
function fmtStepTime(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`
  const s = Math.round(ms / 1000)
  if (s < 60) return `${s}s`
  return `${Math.floor(s / 60)}m ${s % 60}s`
}

const STEP_WORD: Record<AgentPipelineStep['status'], string> = {
  passed: 'Passed',
  failed: 'Failed',
  skipped: 'Skipped',
  running: 'Running',
  pending: 'Waiting'
}

function StepGlyph({ status }: { status: AgentPipelineStep['status'] }) {
  if (status === 'running') return <Spinner size={16} color={C.accent} />
  // A step that did not run reads as a dash, like a cancelled run.
  return <PipelineStatusMark status={status === 'passed' || status === 'failed' ? status : 'cancelled'} />
}

/** Paper's step table: 40px rows of glyph, 96px name, result and duration, split by hairlines. */
function PipelineStepTable({ steps }: { steps: AgentPipelineStep[] }) {
  return (
    <div role="list" aria-label="Pipeline steps" style={{ display: 'flex', flexDirection: 'column', marginTop: 8 }}>
      {steps.map((step, i) => {
        const idle = step.status === 'skipped' || step.status === 'pending'
        return (
          <div
            key={i}
            role="listitem"
            style={{ display: 'flex', alignItems: 'center', gap: 14, height: 40, boxSizing: 'border-box', borderTop: i ? `1px solid ${C.hair}` : undefined }}
          >
            <span aria-hidden style={{ width: 16, height: 16, flex: 'none', display: 'grid', placeItems: 'center' }}>
              <StepGlyph status={step.status} />
            </span>
            <span style={{ ...ELLIPSIS, width: 96, flex: 'none', fontSize: 14, lineHeight: '20px', color: idle ? C.textMuted : C.text }} title={step.name}>
              {step.name}
            </span>
            <span style={{ ...ELLIPSIS, flex: 1, minWidth: 0, fontSize: 14, lineHeight: '20px', fontWeight: 300, color: C.textMuted, userSelect: 'text' }}>
              {STEP_WORD[step.status] ?? step.status}
              {step.detail ? ` · ${step.detail}` : ''}
            </span>
            {step.durationMs !== undefined && (
              <span style={{ flex: 'none', fontFamily: MONO, fontSize: 12, lineHeight: '16px', color: C.faint }}>
                {fmtStepTime(step.durationMs)}
              </span>
            )}
          </div>
        )
      })}
    </div>
  )
}

const textActionStyle: React.CSSProperties = {
  ...BARE_BUTTON, flex: 'none', fontSize: 13, lineHeight: '20px', color: C.textMuted, fontFamily: 'inherit', cursor: 'pointer'
}

/** Undo for the turn a run validated: one quiet text button that says, in place, why it could not. */
function PipelineUndo({ busy, onUndo }: { busy: boolean; onUndo: () => Promise<UndoResult> }) {
  const [phase, setPhase] = useState<{ kind: 'idle' } | { kind: 'working' } | { kind: 'failed'; message: string }>({ kind: 'idle' })
  const run = async () => {
    setPhase({ kind: 'working' })
    const result = await onUndo().catch((error: unknown): UndoResult => ({ ok: false, message: String(error) }))
    setPhase(result.ok ? { kind: 'idle' } : { kind: 'failed', message: result.message })
  }
  const disabled = busy || phase.kind === 'working'
  return (
    <>
      {phase.kind === 'failed' && (
        <span role="alert" style={{ flex: '0 1 auto', minWidth: 0, overflowWrap: 'anywhere', fontSize: 12, color: C.red }}>{phase.message}</span>
      )}
      <button
        type="button"
        className="bf-focus bf-chat-text-btn"
        disabled={disabled}
        title={busy ? 'Wait for the agent to finish' : 'Revert only what this turn changed'}
        onClick={() => void run()}
        style={{ ...textActionStyle, ...(disabled ? { cursor: 'default', opacity: 0.5 } : {}) }}
      >
        {phase.kind === 'working' ? <Spinner size={10} /> : 'Undo'}
      </button>
    </>
  )
}

/** The line under a finished run: outcome, step count, time, files its turn changed, then View diff and Undo when wired. */
function PipelineSummary({
  pc,
  steps,
  busy,
  onViewDiff,
  onUndo
}: {
  pc: NonNullable<AgentMessage['pipeline']>
  steps: AgentPipelineStep[]
  busy: boolean
  onViewDiff?: (() => void) | undefined
  onUndo?: (() => Promise<UndoResult>) | undefined
}) {
  const changed = filesChangedLabel(pc.filesChanged)
  const facts = [
    `${steps.length} step${steps.length === 1 ? '' : 's'}`,
    ...(pc.durationMs !== undefined ? [fmtStepTime(pc.durationMs)] : []),
    ...(changed ? [changed] : [])
  ]
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 14, minHeight: 20, marginTop: 12, fontSize: 14, lineHeight: '20px' }}>
      <span aria-hidden style={{ width: 16, height: 16, flex: 'none', display: 'grid', placeItems: 'center' }}>
        <PipelineStatusMark status={pc.status} />
      </span>
      <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere', fontWeight: 300, color: C.textMuted }}>
        <span style={{ fontWeight: 400, color: C.text }}>{pc.pipelineName} {pc.status}</span>
        {` · ${facts.join(' · ')}`}
      </span>
      {onViewDiff && (
        <button type="button" className="bf-focus bf-chat-text-btn" onClick={onViewDiff} style={textActionStyle}>
          View diff
        </button>
      )}
      {pc.undone && <span style={{ flex: 'none', fontSize: 13, lineHeight: '20px', color: C.faint }}>Undone</span>}
      {onUndo && canUndoPipeline(pc) && <PipelineUndo busy={busy} onUndo={onUndo} />}
    </div>
  )
}

export function PipelineMsgCard({
  pc,
  text,
  busy = false,
  onOpenPipeline,
  onViewDiff,
  onUndo
}: {
  pc: NonNullable<AgentMessage['pipeline']>
  text: string
  /** The agent is working, so Undo waits. */
  busy?: boolean
  onOpenPipeline: (tabId: string) => void
  /** Opens the Code view; the summary row offers "View diff" only when this is passed. */
  onViewDiff?: () => void
  /**
   * Reverses the file changes of the turn the run validated. The summary row offers "Undo" only when
   * this is passed and the card names a turn that ended with changes still in place.
   */
  onUndo?: () => Promise<UndoResult>
}) {
  const nudge = useFeedbackNudge(pc.runId ?? pc.tabId, pc.status === 'passed' && !pc.git)
  const [open, setOpen] = useState(false)
  const toggle = () => setOpen((o) => !o)
  // A Git result keeps its first line in the row; its second line names what folds under it (the file list, the hook output).
  const [head, label, ...body] = pc.git ? text.split('\n') : [text]
  const more = body.join('\n').trim()
  // A status reads "Git status - branch main  2 changed files >": the branch inline, the file list folded.
  const branch = pc.pipelineId === 'git:status' ? /Branch (.+?): /.exec(head)?.[1] : undefined
  const rowText = branch ? `- branch ${branch}${label && !more ? ` · ${label}` : ''}` : label && !more ? `${head} ${label}` : head
  const row = (
    <div
      {...(more
        ? {
            role: 'button',
            tabIndex: 0,
            'aria-expanded': open,
            'aria-label': `${open ? 'Hide' : 'Show'} ${label.replace(/:$/, '')}`,
            className: 'bf-focus bf-icon-btn',
            onClick: toggle,
            onKeyDown: (e: React.KeyboardEvent) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                toggle()
              }
            }
          }
        : {})}
      style={{ display: 'flex', alignItems: 'center', gap: 14, minHeight: 20, fontSize: 14, lineHeight: '20px', ...(more ? { cursor: 'pointer', borderRadius: 6 } : {}) }}
    >
      <span aria-hidden style={{ width: 16, height: 16, flex: 'none', display: 'grid', placeItems: 'center' }}>
        {pc.status === 'running' ? <Spinner size={16} color={C.accent} /> : <PipelineStatusMark status={pc.status} />}
      </span>
      <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere', fontWeight: 300, color: C.textMuted, userSelect: 'text' }}>
        <span style={{ fontWeight: 400, color: C.text }}>{pc.pipelineName}</span>
        <span style={{ marginLeft: 6, whiteSpace: 'pre-wrap' }}>{rowText}</span>
        {more && <span style={{ marginLeft: 6, color: C.faint }}>{label.replace(/:$/, '')}</span>}
      </span>
      {more && (
        <span aria-hidden style={{ flex: 'none', display: 'grid', placeItems: 'center', color: C.textMuted }}>
          <ChevronRight size={13} style={{ transition: 'transform 150ms', transform: open ? 'rotate(90deg)' : undefined }} />
        </span>
      )}
      {!pc.git && (
        <button
          type="button"
          className="bf-focus bf-chat-text-btn"
          onClick={() => onOpenPipeline(pc.tabId)}
          title="Jump to this run's terminal tab"
          style={{ flex: 'none', fontSize: 13, lineHeight: '20px', color: C.textMuted, padding: 0, border: 'none', background: 'transparent', fontFamily: 'inherit', cursor: 'pointer' }}
        >
          Logs
        </button>
      )}
    </div>
  )
  const list = more && open && (
    <pre style={{ margin: '8px 0 0 30px', paddingLeft: 14, borderLeft: `1px solid ${C.hair}`, fontFamily: MONO, fontSize: 12, color: C.faint, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', userSelect: 'text' }}>{more}</pre>
  )
  const steps = !pc.git && pc.steps?.length ? pc.steps : undefined
  const table = steps && <PipelineStepTable steps={steps} />
  const summary = steps && pc.status !== 'running' && (
    <PipelineSummary pc={pc} steps={steps} busy={busy} onViewDiff={onViewDiff} onUndo={onUndo} />
  )
  if (!nudge.show) return list || table ? <div>{row}{list}{table}{summary}</div> : row
  return (
    <div>
      {row}
      {list}
      {table}
      {summary}
      <div
        role="status"
        style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8, margin: '8px 0 0 30px', fontSize: 12.5, color: C.textMuted }}
      >
        <span style={{ marginRight: 4 }}>Green. Did Farol do what you expected?</span>
        <Button
          variant="secondary"
          onClick={() => {
            void window.farol.feedback.open('feedback.yml').then((opened) => {
              if (opened) nudge.finish()
            })
          }}
        >
          Tell us how it went
        </Button>
        <Button variant="ghost" onClick={nudge.finish}>
          Not now
        </Button>
      </div>
    </div>
  )
}

const nudgeSlot = createNudgeSlot()

/** Asks once, on the first green pipeline, how it went; never again after an answer or "Not now". */
function useFeedbackNudge(cardKey: string, passed: boolean): { show: boolean; finish: () => void } {
  const [done, setDone] = useState(() => nudgeDone(globalThis.localStorage))
  const finish = () => {
    try {
      localStorage.setItem(FEEDBACK_NUDGE_KEY, '1')
    } catch {
      // Storage unavailable: it just won't ask again until the next launch.
    }
    setDone(true)
  }
  return { show: !done && nudgeSlot.claim(cardKey, passed), finish }
}

export function AssistantFooter({
  text,
  provider,
  model,
  onNewChat
}: {
  text: string
  provider: AiProvider
  model?: string
  onNewChat: () => void
}) {
  const action: React.CSSProperties = {
    width: 24,
    height: 24,
    display: 'grid',
    placeItems: 'center',
    border: 'none',
    borderRadius: 6,
    background: 'transparent',
    color: 'inherit',
    padding: 0,
    cursor: 'pointer'
  }
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 12, color: C.faint, fontSize: 11.5 }}>
      <span>{aiSelectionLabel(provider, model)}</span>
      <span style={{ flex: 1 }} />
      <button
        type="button"
        className="bf-focus bf-composer-btn"
        title="Clear chat"
        aria-label="Clear chat and start fresh"
        onClick={onNewChat}
        style={action}
      >
        <svg width="12" height="12" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden>
          <path d="M2 3.5h10M5.5 3.5V2h3v1.5M3.5 3.5l.6 8.5h5.8l.6-8.5" />
        </svg>
      </button>
      <button
        type="button"
        className="bf-focus bf-composer-btn"
        title="Copy"
        aria-label="Copy message"
        onClick={() => void navigator.clipboard?.writeText(stripControlMarkers(text))}
        style={action}
      >
        <svg width="12" height="12" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden>
          <rect x="4.5" y="4.5" width="8" height="8" rx="1.5" />
          <path d="M9.5 4.5V3a1.5 1.5 0 0 0-1.5-1.5H3A1.5 1.5 0 0 0 1.5 3v5A1.5 1.5 0 0 0 3 9.5h1.5" />
        </svg>
      </button>
    </div>
  )
}

function QuestionOptionButton({
  option,
  selected,
  locked,
  onSelect
}: {
  option: { label: string; description: string }
  selected: boolean
  locked: boolean
  onSelect: () => void
}) {
  return (
    <button
      type="button"
      className="bf-focus"
      disabled={locked}
      aria-pressed={selected}
      onClick={onSelect}
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'flex-start',
        gap: 2,
        width: '100%',
        padding: '8px 10px',
        border: selected ? `1px solid ${C.accent}` : `1px solid ${C.border}`,
        borderRadius: 8,
        background: selected ? 'rgba(207, 184, 255, 0.12)' : 'transparent',
        color: C.textSoft,
        cursor: locked ? 'default' : 'pointer',
        textAlign: 'left',
        fontFamily: 'inherit'
      }}
    >
      <span style={{ fontSize: 12, fontWeight: 600 }}>{option.label}</span>
      {option.description && (
        <span style={{ fontSize: 12, lineHeight: 1.4, color: C.textMuted }}>{option.description}</span>
      )}
    </button>
  )
}

export function QuestionCard({
  card,
  onAnswer
}: {
  card: NonNullable<AgentMessage['question']>
  onAnswer: (requestId: string, answers: string[][] | null) => void
}) {
  const locked = !!card.answers || !!card.dismissed
  const [picks, setPicks] = useState<string[][]>(() =>
    card.questions.map((_, i) => card.answers?.[i] ?? [])
  )
  const [custom, setCustom] = useState<string[]>(() => card.questions.map(() => ''))

  const toggle = (qi: number, label: string): void => {
    if (locked) return
    setPicks((prev) =>
      prev.map((row, i) => {
        if (i !== qi) return row
        if (card.questions[qi].multiple) {
          return row.includes(label) ? row.filter((item) => item !== label) : [...row, label]
        }
        return row[0] === label ? [] : [label]
      })
    )
    if (!card.questions[qi].multiple) {
      setCustom((prev) => prev.map((value, i) => (i === qi ? '' : value)))
    }
  }

  const answers = card.questions.map((question, i) => {
    const typed = custom[i].trim()
    if (question.multiple) return typed ? [...picks[i], typed] : picks[i]
    return typed ? [typed] : picks[i]
  })
  const ready = answers.every((row) => row.length > 0)

  return (
    <ChatCard
      title={
        card.dismissed
          ? 'questions dismissed'
          : `question${card.questions.length === 1 ? '' : 's'}`
      }
      extra={locked && !card.dismissed ? <StatusMark done size={18} /> : null}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16, padding: '13px 15px' }}>
        {card.questions.map((question, qi) => {
          const selected = new Set(card.answers?.[qi] ?? picks[qi])
          const extras = (card.answers?.[qi] ?? []).filter(
            (label) => !question.options.some((option) => option.label === label)
          )
          return (
            <div key={`${card.requestId}-${qi}`} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ fontSize: 11, fontWeight: 600, color: C.faint, letterSpacing: '0.02em' }}>
                {question.header}
              </div>
              <div style={{ fontSize: 13, lineHeight: 1.45, color: C.textSoft }}>{question.question}</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                {question.options.map((option) => (
                  <QuestionOptionButton
                    key={option.label}
                    option={option}
                    selected={selected.has(option.label)}
                    locked={locked}
                    onSelect={() => toggle(qi, option.label)}
                  />
                ))}
              </div>
              {question.custom !== false && !locked && (
                <input
                  className="bf-focus"
                  value={custom[qi]}
                  onChange={(e) => {
                    const value = e.target.value
                    setCustom((prev) => prev.map((item, i) => (i === qi ? value : item)))
                    if (!question.multiple) {
                      setPicks((prev) => prev.map((row, i) => (i === qi ? [] : row)))
                    }
                  }}
                  placeholder="Type your own answer"
                  aria-label={`Custom answer for ${question.header}`}
                  style={{
                    width: '100%',
                    boxSizing: 'border-box',
                    border: `1px solid ${C.border}`,
                    borderRadius: 8,
                    background: C.app,
                    color: C.text,
                    fontSize: 12,
                    padding: '7px 10px',
                    outline: 'none',
                    fontFamily: 'inherit'
                  }}
                />
              )}
              {locked && extras.length > 0 && (
                <div style={{ fontSize: 12, color: C.textMuted }}>{extras.join(', ')}</div>
              )}
            </div>
          )
        })}
        {!locked && (
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <Button onClick={() => onAnswer(card.requestId, null)}>Skip</Button>
            <Button
              variant="primary"
              disabled={!ready}
              onClick={() => onAnswer(card.requestId, answers)}
            >
              Continue
            </Button>
          </div>
        )}
      </div>
    </ChatCard>
  )
}
