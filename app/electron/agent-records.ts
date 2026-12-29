import type { AgentTaskEvent, AiProvider, ApprovalDecision } from '../shared/types'

/** What a chat's task keeps about its approvals and subagents. Types only, so the modules that act on them need not import each other. */

export interface PendingApproval {
  event: Extract<AgentTaskEvent, { kind: 'approval' }>
  /** What a grant of the tool is kept under: see `grantKey`. */
  grant: string
  /** Set on a server start: the native dialog a `start` from Chat opens, whose answer settles the request. */
  confirm?: () => Promise<boolean | undefined>
  /** That dialog is open, so Chat can answer nothing more. */
  confirming?: boolean
  resolve: (decision: ApprovalDecision) => void
}

/** What every event about one subagent repeats, so Chat can show its card. */
export interface DelegateCard {
  kind: 'delegate'
  taskId: string
  delegateId: string
  parentToolId?: string
  batchId?: string
  title: string
  provider: AiProvider
  model?: string
  task: string
}

/** A finished subagent run that changed files, as Undo needs it. */
export interface DelegateRun {
  card: DelegateCard
  state: 'done' | 'error'
  diffStat: string
  message?: string
  before: string
  after: string
  undone?: 'undo' | 'restore'
}
