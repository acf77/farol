import type { AgentTaskEvent, RunEvent } from '@shared/types'
import type { AgentMessage, AgentPane, AgentPipelineCard, AgentPipelineStep, Tab } from './types'
import { trimAgentMessages } from './chat-context'

function fmtEventTime(epoch: number): string {
  return new Date(epoch).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  })
}

export function fmtDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`
  const s = ms / 1000
  if (s < 60) return `${s.toFixed(1)}s`
  const m = Math.floor(s / 60)
  return `${m}m ${String(Math.round(s - m * 60)).padStart(2, '0')}s`
}

/** Same body text whether the run was started from Chat or the sidebar. */
export function pipelineActivityText(
  card: Pick<AgentPipelineCard, 'status' | 'startedAt' | 'finishedAt' | 'durationMs'>
): string {
  if (card.status === 'running') return `$ pipeline run — started ${fmtEventTime(card.startedAt)}`
  return `${card.status} — ${fmtEventTime(card.finishedAt ?? card.startedAt)}${
    card.durationMs === undefined ? '' : ` · ${fmtDuration(card.durationMs)}`
  }`
}

function runCardStatus(
  event: Extract<RunEvent, { kind: 'start' | 'end' }>
): AgentPipelineCard['status'] {
  if (event.kind === 'start') return 'running'
  if (event.cancelled) return 'cancelled'
  return event.ok ? 'passed' : 'failed'
}

export function upsertMessage(
  messages: AgentMessage[],
  match: (message: AgentMessage) => boolean,
  next: AgentMessage
): AgentMessage[] {
  const copy = [...messages]
  for (let i = copy.length - 1; i >= 0; i--) {
    if (match(copy[i])) {
      copy[i] = next
      return copy
    }
  }
  copy.push(next)
  return copy
}

type StepNode = { id: string; name: string }
type RunProgressEvent = Extract<RunEvent, { kind: 'start' | 'end' | 'step-start' | 'step-end' }>

const pendingSteps = (nodes: readonly StepNode[]): AgentPipelineStep[] =>
  nodes.map((node) => ({ name: node.name, status: 'pending' }))

/** The step a `step-end` event settles: its outcome, the failing exit code, and how long it took. */
function endedStep(step: AgentPipelineStep, event: Extract<RunProgressEvent, { kind: 'step-end' }>): AgentPipelineStep {
  const skipped = event.skipped || event.cancelled
  const status: AgentPipelineStep['status'] = skipped ? 'skipped' : event.ok ? 'passed' : 'failed'
  return {
    name: step.name,
    status,
    ...(status === 'failed' ? { detail: `exit ${event.code}` } : {}),
    ...(skipped ? {} : { durationMs: event.durationMs })
  }
}

/** A gated failure or a cancel leaves later steps unrun: they were skipped, not pending. */
const settleUnrun = (steps: AgentPipelineStep[]): AgentPipelineStep[] =>
  steps.map((step) => (step.status === 'pending' || step.status === 'running' ? { ...step, status: 'skipped' } : step))

/** Fold a step event into the card's step list; start and end settle what never ran. */
function foldSteps(
  previous: AgentPipelineStep[] | undefined,
  event: RunProgressEvent,
  nodes: readonly StepNode[] | undefined
): AgentPipelineStep[] | undefined {
  if (!nodes?.length || (event.kind === 'end' && !previous)) return previous
  const steps = previous ?? pendingSteps(nodes)
  if (event.kind === 'start') return steps
  if (event.kind === 'end') return settleUnrun(steps)
  const index = nodes.findIndex((node) => node.id === event.nodeId)
  if (!steps[index]) return steps
  const changed = event.kind === 'step-start' ? { ...steps[index], status: 'running' as const } : endedStep(steps[index], event)
  return steps.map((step, i) => (i === index ? changed : step))
}

/** The pane with the message at `index` carrying `pipeline` instead. */
function withCard(pane: AgentPane, index: number, pipeline: AgentPipelineCard) {
  return {
    ...pane,
    messages: pane.messages.map((existing, i) => (i === index ? { ...existing, pipeline } : existing))
  }
}

/** A card that already exists only gains steps: from step events, or from the runner's start after the agent's own card. */
function refineCard(
  pane: AgentPane,
  index: number,
  previous: AgentPipelineCard,
  event: RunProgressEvent,
  nodes?: readonly StepNode[]
): Tab['panes'][string] | null {
  const stepEvent = event.kind === 'step-start' || event.kind === 'step-end'
  if (previous.git || (!stepEvent && (previous.steps || !nodes?.length))) return null
  const steps = foldSteps(stepEvent ? previous.steps : undefined, event, nodes)
  if (!steps || steps === previous.steps) return null
  return withCard(pane, index, { ...previous, steps })
}

type TurnLink = Pick<AgentPipelineCard, 'turn' | 'filesChanged' | 'undone'>

/** What ties a card to its turn checkpoint; a later run event rebuilds the card and must keep it. */
function turnLink(card: AgentPipelineCard | undefined): TurnLink {
  if (!card) return {}
  return {
    ...(card.turn === undefined ? {} : { turn: card.turn }),
    ...(card.filesChanged === undefined ? {} : { filesChanged: card.filesChanged }),
    ...(card.undone ? { undone: true } : {})
  }
}

/** The card for a run's `start` or `end` event; `end` always has a `previous` card. */
function runCard(
  event: Extract<RunEvent, { kind: 'start' | 'end' }>,
  previous: AgentPipelineCard | undefined,
  steps: AgentPipelineStep[] | undefined,
  pipelineId: string,
  pipelineName: string
): AgentPipelineCard {
  const finishedAt = event.kind === 'end' ? Date.now() : undefined
  const startedAt = event.kind === 'start' ? event.startedAt : previous!.startedAt
  return {
    runId: event.runId,
    pipelineId,
    pipelineName,
    status: runCardStatus(event),
    startedAt,
    finishedAt,
    durationMs: finishedAt === undefined ? undefined : finishedAt - startedAt,
    tabId: `run:${pipelineId}:${event.branch}`,
    ...(steps ? { steps } : {}),
    ...turnLink(previous)
  }
}

function upsertRunMessage(
  pane: Tab['panes'][string],
  event: RunProgressEvent,
  pipelineId: string,
  pipelineName: string,
  nodes?: readonly StepNode[]
): Tab['panes'][string] | null {
  if (pane.kind !== 'agent') return null
  const index = pane.messages.findIndex((message) => message.pipeline?.runId === event.runId)
  const previous = pane.messages[index]?.pipeline
  if (event.kind === 'step-start' || event.kind === 'step-end') {
    // Step progress only refines a card that already exists.
    return previous ? refineCard(pane, index, previous, event, nodes) : null
  }
  if (event.kind === 'start' && previous) return refineCard(pane, index, previous, event, nodes)
  if (event.kind === 'end' && !previous) return null
  const pipeline = runCard(event, previous, foldSteps(previous?.steps, event, nodes), pipelineId, pipelineName)
  const message: AgentMessage = { role: 'system', text: pipelineActivityText(pipeline), pipeline }
  const messages = index < 0 ? [...pane.messages, message] : pane.messages.map((existing, i) => (i === index ? message : existing))
  return { ...pane, messages: trimAgentMessages(messages) }
}

/**
 * Project the runner lifecycle into existing chats on its branch. Never creates chats.
 * With `nodes`, cards also carry per-step results from step events.
 */
export function projectRunChat(
  tabs: Tab[],
  event: RunProgressEvent,
  pipelineId: string,
  pipelineName: string,
  nodes?: readonly StepNode[]
): Tab[] {
  return tabs.map((tab) => {
    if (tab.kind !== 'agent') return tab
    if (event.kind === 'start' && tab.branch !== event.branch) return tab
    let panes = tab.panes
    for (const pane of Object.values(tab.panes)) {
      const next = upsertRunMessage(pane, event, pipelineId, pipelineName, nodes)
      if (next) panes = { ...panes, [pane.id]: next }
    }
    return panes === tab.panes ? tab : { ...tab, panes }
  })
}

/** `2 files changed` for a card's summary row; blank when the count is zero or unknown. */
export function filesChangedLabel(count: number | undefined): string {
  if (!count || count < 0) return ''
  return `${count} file${count === 1 ? '' : 's'} changed`
}

/** Undo is offered once the card's turn has ended with file changes that are still in place. */
export function canUndoPipeline(card: TurnLink): boolean {
  return card.turn !== undefined && (card.filesChanged ?? 0) > 0 && !card.undone
}

/** The pane with every pipeline card run through `change`; the same pane when none came back different. */
function mapCards(pane: AgentPane, change: (card: AgentPipelineCard) => AgentPipelineCard): AgentPane {
  let touched = false
  const messages = pane.messages.map((message) => {
    const next = message.pipeline ? change(message.pipeline) : undefined
    if (!next || next === message.pipeline) return message
    touched = true
    return { ...message, pipeline: next }
  })
  return touched ? { ...pane, messages } : pane
}

/** The agent ran `runId` inside turn `turn`: the run's card in that agent's chat now names the checkpoint. */
export function linkRunTurn(pane: AgentPane, runId: string | undefined, turn: number | undefined): AgentPane {
  if (!runId || turn === undefined) return pane
  return mapCards(pane, (card) => (card.runId === runId && !card.git && card.turn !== turn ? { ...card, turn } : card))
}

type TurnsEvent = Extract<AgentTaskEvent, { kind: 'turns' }>

/** Whether an undo event covers the card's turn: that turn alone, or with `later` every turn from it on. */
function undoCovers(card: AgentPipelineCard, undone: NonNullable<TurnsEvent['undone']>): boolean {
  if (card.turn === undefined) return false
  return undone.later ? card.turn >= undone.turn : card.turn === undone.turn
}

/** Fold a checkpoint change into a chat's cards: a finished turn's file count, or that a turn's changes were put back. */
export function applyTurnsEvent(pane: AgentPane, event: Pick<TurnsEvent, 'finished' | 'undone'>): AgentPane {
  const { finished, undone } = event
  let next = pane
  if (finished) {
    next = mapCards(next, (card) =>
      card.turn === finished.turn && card.filesChanged !== finished.fileCount ? { ...card, filesChanged: finished.fileCount } : card
    )
  }
  if (undone) next = mapCards(next, (card) => (!card.undone && undoCovers(card, undone) ? { ...card, undone: true } : card))
  return next
}
