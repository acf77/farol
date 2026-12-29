import type { AgentMode, AgentTaskEvent, GitInfo, Project } from '@shared/types'
import { isFinishedPlan } from '@shared/questions'
import { takeWakeCard } from './babysit'
import { trimAgentMessages } from './chat-context'
import { applyTurnsEvent, linkRunTurn, pipelineActivityText, upsertMessage } from './pipeline-chat'
import { applyDelegateActivity, applyDelegateEvent, isDelegateActivity } from './delegate-chat'
import { applyApprovalEvent } from './approval-chat'
import type { AgentMessage, AgentPipelineCard, AgentPane, AgentToolCard, Tab } from './types'
import { branchForTab } from './workspace-tabs'

/** Past this a single streamed turn starts a new bubble rather than growing. */
const MAX_MESSAGE_CHARS = 40_000

export function planMessage(message: AgentMessage, mode: AgentMode): AgentMessage {
  if (mode !== 'plan' || message.role !== 'assistant') return message
  if (isFinishedPlan(message.text)) return { ...message, plan: { finished: true } }
  return message.plan ? { ...message, plan: undefined } : message
}

/**
 * Mark finished plans as consumed — once a plan is executed or superseded, it can't be replayed.
 * With `onlyIndex`, only that message is touched; otherwise every finished plan is.
 */
export function consumePlans(messages: AgentMessage[], onlyIndex?: number): AgentMessage[] {
  return messages.map((message, i) =>
    (onlyIndex === undefined || i === onlyIndex) && message.plan?.finished && !message.plan.consumed
      ? { ...message, plan: { ...message.plan, consumed: true as const } }
      : message
  )
}

export function appendAgentMessages(pane: AgentPane, messages: AgentMessage[]): AgentPane {
  return { ...pane, messages: trimAgentMessages(messages) }
}

function applyAgentOutputEvent(
  pane: AgentPane,
  event: Extract<AgentTaskEvent, { kind: 'output' }>
): AgentPane {
  const chunk = event.chunk
  const messages = [...pane.messages]
  const last = messages[messages.length - 1]
  // Only plain prose keeps growing; a card or an oversized turn is closed.
  if (
    last?.role === 'assistant' &&
    !last.tool &&
    !last.pipeline &&
    !last.question &&
    last.text.length < MAX_MESSAGE_CHARS
  ) {
    messages[messages.length - 1] = planMessage({ ...last, text: last.text + chunk }, pane.mode)
  } else {
    messages.push(planMessage({ role: 'assistant', text: chunk }, pane.mode))
  }
  return appendAgentMessages(pane, messages)
}

function applyAgentQuestionEvent(
  pane: AgentPane,
  event: Extract<AgentTaskEvent, { kind: 'question' }>
): AgentPane {
  const card = {
    requestId: event.requestId,
    questions: event.questions,
    ...(event.answers ? { answers: event.answers } : {}),
    ...(event.dismissed ? { dismissed: true } : {})
  }
  const message = {
    role: 'system' as const,
    text: event.dismissed
      ? 'Questions dismissed'
      : event.answers
        ? event.questions
            .map((q, i) => `${q.header}: ${(event.answers?.[i] ?? []).join(', ')}`)
            .join('; ')
        : event.questions.map((q) => q.header).join(', '),
    question: card
  }
  return appendAgentMessages(
    pane,
    upsertMessage(pane.messages, (item) => item.question?.requestId === event.requestId, message)
  )
}

function applyAgentToolEvent(
  pane: AgentPane,
  event: Extract<AgentTaskEvent, { kind: 'tool' }>
): AgentPane {
  const existing = [...pane.messages]
    .reverse()
    .find((item) => item.tool?.toolId === event.toolId)
  // The finishing event names the tool but repeats none of its input,
  // so the card it closes keeps the detail it was opened with.
  const card: AgentToolCard = existing?.tool ?? { toolId: event.toolId, name: event.name, state: event.state }
  const now = Date.now()
  const tool: AgentToolCard = {
    ...card,
    name: event.name || card.name,
    ...(event.detail ? { detail: event.detail } : {}),
    ...(event.auto ? { auto: true } : {}),
    // The card times the call from its first event; a call first seen finished has no duration.
    ...(event.state === 'running' && !card.startedAt ? { startedAt: now } : {}),
    ...(event.state !== 'running' && card.startedAt && !card.endedAt ? { endedAt: now } : {}),
    ...(event.output ? { output: event.output, ...(event.outputLines ? { outputLines: event.outputLines } : {}) } : {}),
    ...(event.todos ? { todos: event.todos } : {}),
    state: event.state
  }
  const message = {
    role: 'system' as const,
    text: `${tool.name}${tool.detail ? ` — ${tool.detail}` : ''}`,
    tool
  }
  return appendAgentMessages(
    pane,
    upsertMessage(pane.messages, (item) => item.tool?.toolId === event.toolId, message)
  )
}

function applyAgentUserEvent(
  pane: AgentPane,
  event: Extract<AgentTaskEvent, { kind: 'user' }>
): AgentPane {
  // A turn Farol woke to babysit the pull request shows as its card, not as its long prompt.
  const babysit = takeWakeCard(event.taskId, event.text)
  return appendAgentMessages(pane, [
    ...pane.messages,
    { role: 'user', text: event.text, at: Date.now(), ...(babysit ? { babysit } : {}) }
  ])
}

function applyAgentPipelineEvent(
  pane: AgentPane,
  event: Extract<AgentTaskEvent, { kind: 'pipeline' }>,
  localPipelineId: (runtimeId: string) => string | null,
  tabs: Tab[],
  project: Project | null,
  git: GitInfo
): AgentPane {
  // Runner start/end owns the card; the agent's event only names the turn it ran in.
  // Start-failed pipelines (error:) and Git actions never emit a RunEvent.
  if (!event.git && !event.runId?.startsWith('error:')) return linkRunTurn(pane, event.runId, event.turn)
  // The tab a pipeline run streams to is addressed the same way
  // runPipeline() addresses one it started directly — by pipeline
  // and the branch the owning tab is on.
  const owner = tabs.find((t) =>
    Object.values(t.panes).some((p) => p.kind === 'agent' && p.taskId === event.taskId)
  )
  const branch = owner && project ? branchForTab(owner, project.path, git) : ''
  const pipelineId = localPipelineId(event.pipelineId) ?? event.pipelineId
  const sameCard = (item: AgentMessage): boolean =>
    item.pipeline?.pipelineId === pipelineId && item.pipeline.startedAt === event.startedAt
  // Step results come from the runner's own events; keep what the card already has.
  const steps = pane.messages.find(sameCard)?.pipeline?.steps
  const pipeline: AgentPipelineCard = {
    runId: event.runId,
    pipelineId,
    pipelineName: event.pipelineName,
    status: event.status,
    startedAt: event.startedAt,
    finishedAt: event.finishedAt,
    durationMs: event.durationMs,
    tabId: `run:${pipelineId}:${branch}`,
    ...(event.git ? { git: event.git } : {}),
    ...(steps ? { steps } : {})
  }
  const message = {
    role: 'system' as const,
    text: event.git?.detail || pipelineActivityText(pipeline),
    pipeline
  }
  return appendAgentMessages(
    pane,
    upsertMessage(pane.messages, sameCard, message)
  )
}

function applyAgentStatusEvent(
  pane: AgentPane,
  event: Extract<AgentTaskEvent, { kind: 'status' }>
): AgentPane {
  const announce =
    event.status !== 'validating' && event.status !== 'completed' && event.status !== 'asking'
  const message = event.message
  return {
    ...pane,
    status: event.status,
    attempt: event.attempt,
    messages: announce
      ? trimAgentMessages([...pane.messages, { role: 'system', text: message }])
      : pane.messages
  }
}

/** Fold one agent-stream event into the pane transcript. */
export function applyAgentEvent(
  pane: AgentPane,
  event: AgentTaskEvent,
  localPipelineId: (runtimeId: string) => string | null,
  tabs: Tab[],
  project: Project | null,
  git: GitInfo
): AgentPane {
  // A subagent's own activity stays on its card.
  if (isDelegateActivity(event)) return appendAgentMessages(pane, applyDelegateActivity(pane.messages, event))
  if (event.kind === 'delegate') return appendAgentMessages(pane, applyDelegateEvent(pane.messages, event))
  if (event.kind === 'approval') return appendAgentMessages(pane, applyApprovalEvent(pane.messages, event))
  if (event.kind === 'output') return applyAgentOutputEvent(pane, event)
  if (event.kind === 'assistant') {
    return appendAgentMessages(pane, [
      ...pane.messages,
      planMessage({ role: 'assistant', text: event.text }, pane.mode)
    ])
  }
  if (event.kind === 'tool') return applyAgentToolEvent(pane, event)
  if (event.kind === 'question') return applyAgentQuestionEvent(pane, event)
  if (event.kind === 'user') return applyAgentUserEvent(pane, event)
  if (event.kind === 'provider') {
    // A new provider starts its own session; the old reading no longer applies.
    return appendAgentMessages(
      { ...pane, provider: event.provider, model: event.model, mode: event.mode, usage: undefined },
      [...pane.messages, { role: 'system', text: event.reason }]
    )
  }
  if (event.kind === 'context') return { ...pane, context: event.context }
  if (event.kind === 'usage') return { ...pane, usage: event.usage ?? undefined }
  // The turn panel listens for this itself; pipeline cards keep their turn's file count and undo state.
  if (event.kind === 'turns') return applyTurnsEvent(pane, event)
  if (event.kind === 'pipeline') return applyAgentPipelineEvent(pane, event, localPipelineId, tabs, project, git)
  return applyAgentStatusEvent(pane, event)
}
