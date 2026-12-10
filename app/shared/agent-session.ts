/**
 * The state machine of one long-lived coding-agent session, modelled in shared/verified/FarolSession.dfy.
 * electron/acp-run.ts drives it for the Antigravity chat agent over ACP; the Codex app-server adapter (T-12) is to.
 *
 * Pure: `step` returns a new state and never changes the one it is given. It throws when `canStep` is false,
 * like VerifiedRun in shared/verified/pipeline-core.ts. The adapter sends the provider an interrupt exactly when
 * `stopSent` turns true.
 */

export type AgentSessionPhase = 'idle' | 'starting' | 'ready' | 'turnRequested' | 'inTurn' | 'closed'

export type AgentSessionAnswerer = 'developer' | 'policy'

export type AgentSessionEnding = 'completed' | 'stopped' | 'failed' | 'usageLimit'

export type AgentSessionEvent =
  | { type: 'start' }
  | { type: 'started'; sessionId: string }
  | { type: 'turnStart' }
  | { type: 'turnStarted' }
  | { type: 'approvalAsked'; id: string; kind: string }
  | { type: 'approvalAnswered'; id: string; answeredBy: AgentSessionAnswerer }
  | { type: 'toolStarted'; id: string }
  | { type: 'toolSettled'; id: string }
  | { type: 'subagentStarted'; id: string }
  | { type: 'subagentSettled'; id: string }
  | { type: 'stopRequested' }
  | { type: 'turnEnded'; ending: AgentSessionEnding }
  | { type: 'processExited' }
  | { type: 'resume'; sessionId: string }

export interface AgentSessionState {
  readonly phase: AgentSessionPhase
  readonly sessionId: string | undefined
  /** Pending approval id -> its kind. */
  readonly approvals: ReadonlyMap<string, string>
  readonly tools: ReadonlySet<string>
  readonly subagents: ReadonlySet<string>
  /** Asked before TurnStarted, not yet sent. */
  readonly stopPending: boolean
  /** Sent to the provider in this turn. */
  readonly stopSent: boolean
}

export const initialAgentSession: AgentSessionState = {
  phase: 'idle',
  sessionId: undefined,
  approvals: new Map(),
  tools: new Set(),
  subagents: new Set(),
  stopPending: false,
  stopSent: false
}

const inATurn = (phase: AgentSessionPhase): boolean => phase === 'turnRequested' || phase === 'inTurn'

const hasProcess = (phase: AgentSessionPhase): boolean => phase !== 'idle' && phase !== 'closed'

const WITHIN_TURN: ReadonlySet<AgentSessionEvent['type']> = new Set([
  'approvalAsked',
  'approvalAnswered',
  'toolStarted',
  'toolSettled',
  'subagentStarted',
  'subagentSettled'
])

/** Whether `event` is allowed now. `autoAnswered`: the approval kinds the provider's own mode answers. */
export function canStep(state: AgentSessionState, event: AgentSessionEvent, autoAnswered: ReadonlySet<string>): boolean {
  if (WITHIN_TURN.has(event.type)) return state.phase === 'inTurn' && withinTurnAllowed(state, event, autoAnswered)
  return lifecycleAllowed(state, event)
}

/** Approvals, tool calls and subagents, once the turn has started: each id is asked once and settled once. */
function withinTurnAllowed(state: AgentSessionState, event: AgentSessionEvent, autoAnswered: ReadonlySet<string>): boolean {
  switch (event.type) {
    case 'approvalAsked':
      return !state.approvals.has(event.id)
    case 'approvalAnswered': {
      const kind = state.approvals.get(event.id)
      return kind !== undefined && (event.answeredBy === 'developer' || autoAnswered.has(kind))
    }
    case 'toolStarted':
      return !state.tools.has(event.id)
    case 'toolSettled':
      return state.tools.has(event.id)
    case 'subagentStarted':
      return !state.subagents.has(event.id)
    case 'subagentSettled':
      return state.subagents.has(event.id)
    default:
      return false
  }
}

/** The session's own events: start, turns, stop, ending and resume. */
function lifecycleAllowed(state: AgentSessionState, event: AgentSessionEvent): boolean {
  switch (event.type) {
    case 'start':
      return state.phase === 'idle'
    case 'started':
      return state.phase === 'starting' && (state.sessionId === undefined || state.sessionId === event.sessionId)
    case 'turnStart':
      return state.phase === 'ready'
    case 'turnStarted':
      return state.phase === 'turnRequested'
    case 'stopRequested':
    case 'turnEnded':
      return inATurn(state.phase)
    case 'processExited':
      return hasProcess(state.phase)
    case 'resume':
      return state.phase === 'closed' && state.sessionId === event.sessionId
    default:
      return false
  }
}

function settle(state: AgentSessionState, phase: AgentSessionPhase): AgentSessionState {
  return { ...state, phase, approvals: new Map(), tools: new Set(), subagents: new Set(), stopPending: false, stopSent: false }
}

function withAdded<T>(set: ReadonlySet<T>, item: T): Set<T> {
  return new Set(set).add(item)
}

function without<T>(set: ReadonlySet<T>, item: T): Set<T> {
  const next = new Set(set)
  next.delete(item)
  return next
}

/** The state after `event`. Throws when `canStep` is false. */
export function step(state: AgentSessionState, event: AgentSessionEvent, autoAnswered: ReadonlySet<string>): AgentSessionState {
  if (!canStep(state, event, autoAnswered)) throw new Error(`Agent session: ${event.type} is not allowed in ${state.phase}`)
  switch (event.type) {
    case 'start':
      return { ...state, phase: 'starting' }
    case 'started':
      return { ...state, phase: 'ready', sessionId: event.sessionId }
    case 'turnStart':
      return { ...state, phase: 'turnRequested', stopPending: false, stopSent: false }
    case 'turnStarted':
      return { ...state, phase: 'inTurn', stopSent: state.stopPending, stopPending: false }
    case 'approvalAsked':
      return { ...state, approvals: new Map(state.approvals).set(event.id, event.kind) }
    case 'approvalAnswered': {
      const approvals = new Map(state.approvals)
      approvals.delete(event.id)
      return { ...state, approvals }
    }
    case 'toolStarted':
      return { ...state, tools: withAdded(state.tools, event.id) }
    case 'toolSettled':
      return { ...state, tools: without(state.tools, event.id) }
    case 'subagentStarted':
      return { ...state, subagents: withAdded(state.subagents, event.id) }
    case 'subagentSettled':
      return { ...state, subagents: without(state.subagents, event.id) }
    case 'stopRequested':
      return state.phase === 'turnRequested' ? { ...state, stopPending: true } : { ...state, stopSent: true }
    case 'turnEnded':
      return settle(state, 'ready')
    case 'processExited':
      return settle(state, 'closed')
    case 'resume':
      return { ...state, phase: 'starting' }
  }
}
