import type { AiProvider } from '@shared/types'
import type { AgentMessage } from '../../types'
import { C } from '../../theme'
import { MarkdownBody, stripControlMarkers } from '../../markdown'
import { lineAbove, toolGroupAt } from '../../tool-groups'
import { gitGroupAt, isGitRead, todoLineHidden } from '../../git-lines'
import { BoardLine, GitLine, GitReadGroup, TodoLine } from './farol-lines'
import { Button } from '../controls'
import { ApprovalCard, AssistantFooter, BabysitCard, DelegateCard, PipelineMsgCard, QuestionCard, ToolGroup, type ApprovalChoice, type UndoResult } from './cards'

/**
 * An assistant message that says nothing once Farol's control lines are gone, such as a todo line sent
 * just before a tool call. A finished plan stays, because Execute plan hangs under it.
 */
const quiet = (x: AgentMessage): boolean =>
  x.role === 'assistant' && !x.pipeline && !x.plan && !stripControlMarkers(x.text).trim()

export function Turn({
  m,
  i,
  messages,
  isBusy,
  provider,
  model,
  onOpenPipeline,
  onViewDiff,
  onOpenBoard,
  onUndoPipeline,
  onNewChat,
  onAnswer,
  canExecutePlan,
  onExecutePlan,
  onUndoDelegate,
  onApprove
}: {
  m: AgentMessage
  i: number
  messages: AgentMessage[]
  isBusy: boolean
  provider: AiProvider
  model?: string
  onOpenPipeline: (tabId: string) => void
  onViewDiff?: (() => void) | undefined
  /** Show the Board surface, from the card of a turn that changed the board. */
  onOpenBoard?: (() => void) | undefined
  /** Undo the file changes of a turn, from the card of a pipeline run that validated it. */
  onUndoPipeline?: ((turn: number) => Promise<UndoResult>) | undefined
  onNewChat: () => void
  onAnswer: (requestId: string, answers: string[][] | null) => void
  canExecutePlan: boolean
  onExecutePlan: (index: number) => void
  onUndoDelegate?: (delegateId: string, restore: boolean) => Promise<UndoResult>
  onApprove?: (requestId: string, decision: ApprovalChoice) => void
}) {
  if (m.babysit) {
    // A woken turn's prompt carries logs, so it shows as its card. Open while that turn is the one running.
    const live = isBusy && !messages.slice(i + 1).some((x) => x.role === 'user')
    return <BabysitCard card={m.babysit} defaultOpen={live} />
  }
  if (m.role === 'user') {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 8 }}>
        <div
          style={{
            maxWidth: 480,
            padding: '12px 18px',
            background: C.sidebar,
            borderRadius: 14,
            fontSize: 15,
            lineHeight: '24px',
            color: C.text,
            whiteSpace: 'pre-wrap',
            overflowWrap: 'anywhere',
            userSelect: 'text'
          }}
        >
          {m.text}
        </div>
      </div>
    )
  }

  if (m.question) return <QuestionCard card={m.question} onAnswer={onAnswer} />
  if (m.approval) {
    const { requestId } = m.approval
    return <ApprovalCard card={m.approval} {...(onApprove ? { onDecide: (d) => onApprove(requestId, d) } : {})} />
  }
  // What draws nothing: an empty reply between calls, and a todo line that repeats the list above it.
  const hidden = (x: AgentMessage, j: number): boolean => quiet(x) || todoLineHidden(messages, j)
  if (m.tool?.name === 'board') return <BoardLine tool={m.tool} tight={lineAbove(messages, i, hidden)} onOpenBoard={onOpenBoard} />
  if (m.tool?.name === 'todo') return todoLineHidden(messages, i) ? null : <TodoLine tool={m.tool} tight={lineAbove(messages, i, hidden)} />
  if (m.tool) {
    // A burst of calls of one kind is one line, drawn by the first; the rest draw nothing.
    const group = toolGroupAt(messages, i, hidden)
    return group ? <ToolGroup tools={group.tools} tight={group.tight} /> : null
  }
  if (m.pipeline?.git) {
    // Git reads next to each other fold into one line, drawn by the first; a write stands alone.
    if (!isGitRead(m.pipeline)) return <GitLine pc={m.pipeline} tight={lineAbove(messages, i, hidden)} onViewDiff={onViewDiff} />
    const group = gitGroupAt(messages, i, hidden)
    return group ? <GitReadGroup cards={group.cards.map((c) => c.pc)} tight={group.tight} onViewDiff={onViewDiff} /> : null
  }
  if (m.delegate) return <DelegateTurn card={m.delegate} i={i} messages={messages} busy={isBusy} onUndo={onUndoDelegate} />

  const pc = m.pipeline
  if (quiet(m)) return null
  // The footer closes an answer: the last plain reply that says something, once nothing newer has been said.
  const plain = (x: AgentMessage): boolean =>
    x.role === 'assistant' && !x.tool && !x.question && !x.pipeline && !quiet(x)
  const showFooter = plain(m) && !isBusy && !messages.slice(i + 1).some((x) => x.role === 'user' || plain(x))

  return (
    <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
      {pc ? (
        <PipelineTurn pc={pc} text={m.text} busy={isBusy} onOpenPipeline={onOpenPipeline} onViewDiff={onViewDiff} onUndoPipeline={onUndoPipeline} />
      ) : m.role === 'assistant' ? (
        <MarkdownBody text={m.text} />
      ) : (
        <div
          style={{
            fontSize: 15,
            lineHeight: '24px',
            fontWeight: 300,
            color: C.textMuted,
            textWrap: 'pretty',
            whiteSpace: 'pre-wrap',
            overflowWrap: 'anywhere',
            userSelect: 'text'
          }}
        >
          {m.text}
        </div>
      )}

      {canExecutePlan && <ExecutePlanButton onExecute={() => onExecutePlan(i)} />}
      {showFooter && <AssistantFooter text={m.text} provider={provider} model={model} onNewChat={onNewChat} />}
    </div>
  )
}

/** A subagent's card. The runs of one `delegate_many` call sit together under one label. */
function DelegateTurn({
  card,
  i,
  messages,
  busy,
  onUndo
}: {
  card: NonNullable<AgentMessage['delegate']>
  i: number
  messages: AgentMessage[]
  busy: boolean
  onUndo?: ((delegateId: string, restore: boolean) => Promise<UndoResult>) | undefined
}) {
  const { delegateId, batchId } = card
  const row = (
    <DelegateCard card={card} busy={busy} {...(onUndo ? { onUndo: (restore: boolean) => onUndo(delegateId, restore) } : {})} />
  )
  if (batchId === undefined) return row
  const first = messages[i - 1]?.delegate?.batchId !== batchId
  const count = messages.filter((x) => x.delegate?.batchId === batchId).length
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: first ? 0 : -16 }}>
      {first && <span style={{ fontSize: 12, color: C.faint }}>{count} subagents at the same time</span>}
      {row}
    </div>
  )
}

/** A pipeline run's card; Undo is wired only when the card names the turn checkpoint to reverse. */
function PipelineTurn({
  pc,
  text,
  busy,
  onOpenPipeline,
  onViewDiff,
  onUndoPipeline
}: {
  pc: NonNullable<AgentMessage['pipeline']>
  text: string
  busy: boolean
  onOpenPipeline: (tabId: string) => void
  onViewDiff?: (() => void) | undefined
  onUndoPipeline?: ((turn: number) => Promise<UndoResult>) | undefined
}) {
  const turn = pc.turn
  return (
    <PipelineMsgCard
      pc={pc}
      text={text}
      busy={busy}
      onOpenPipeline={onOpenPipeline}
      {...(onViewDiff ? { onViewDiff } : {})}
      {...(onUndoPipeline && turn !== undefined ? { onUndo: () => onUndoPipeline(turn) } : {})}
    />
  )
}

function ExecutePlanButton({ onExecute }: { onExecute: () => void }) {
  return (
    <Button variant="primary" onClick={onExecute} style={{ alignSelf: 'flex-start', marginTop: 12 }}>
      Execute plan
    </Button>
  )
}
