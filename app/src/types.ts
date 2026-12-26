import type {
  AgentEffort,
  AgentMode,
  AgentQuestion,
  AgentTaskStatus,
  AiProvider,
  ApprovalDecision,
  McpStartRequest,
  GitHookEvent,
  PipelineNode,
  PipelineTarget,
  StepState,
  TodoSnapshot
} from '@shared/types'
import type { ContextUsage, SavedAgentContext } from '@shared/agent-context'
import type { BabysitCard, BabysitWatch } from '@shared/pr-babysit'
import type { TermState } from './ansi'
import type { PaneNode } from './layout'

interface BasePane {
  id: string
  title: string
  /** Working directory — shown in the pane's title bar. */
  cwd: string
}

/** A real terminal: xterm.js in the renderer, an interactive shell behind it. */
export interface ShellPane extends BasePane {
  kind: 'shell'
  /** Dedicated interactive AI CLI — PTY runs that binary with its env, not a login shell. */
  agent?: AiProvider
}

/** A pipeline run's log, rendered by Farol rather than emulated. */
export interface RunPane extends BasePane {
  kind: 'run'
  term: TermState
}

/** One step of a pipeline run, shown as a row of the step table under the run card. */
export interface AgentPipelineStep {
  name: string
  status: 'passed' | 'failed' | 'skipped' | 'running' | 'pending'
  /** Extra result text after the status word, e.g. `exit 1`. */
  detail?: string
  durationMs?: number
}

/** A pipeline-run system message renders as a tool card instead of plain text. */
export interface AgentPipelineCard {
  runId?: string
  pipelineId: string
  pipelineName: string
  status: 'running' | 'passed' | 'failed' | 'cancelled'
  startedAt: number
  finishedAt?: number
  durationMs?: number
  /** Tab id of the run this card reports on — jumped to via "Open in terminal". */
  tabId: string
  /** Per-step results, when the run reported them. Absent on older cards and Git actions. */
  steps?: AgentPipelineStep[]
  /** Set for a Git action the agent requested: it has no run tab, and `detail` is its result. */
  git?: { detail: string }
  /** The chat's turn checkpoint the agent ran this in: what Undo reverses. Absent on older cards, runs started by hand and Git actions. */
  turn?: number
  /** Files that turn changed, known once it ends. */
  filesChanged?: number
  /** The turn's file changes were put back, from a card or the turn panel. */
  undone?: boolean
}

/** Questions the agent asked; stays interactive until the user answers. */
export interface AgentQuestionCard {
  requestId: string
  questions: AgentQuestion[]
  answers?: string[][]
  dismissed?: boolean
}

/**
 * Opens a turn Farol woke to babysit the branch's pull request, on the `user` message whose text is
 * the prompt it sent: what the agent was given, without the logs. See docs/plans/pr-babysit.md.
 */
export type AgentBabysitCard = BabysitCard

/** A tool the agent called, rendered as a compact card in the transcript. */
export interface AgentToolCard {
  /** Stable across the call's start and finish, so one card updates in place. */
  toolId: string
  name: string
  detail?: string
  state: 'running' | 'done' | 'error'
  /** Ran without asking, because auto-approve was on. */
  auto?: boolean
  /** The last lines of what the call printed; `outputLines` counts the whole output. */
  output?: string
  outputLines?: number
  /** Epoch ms the call was seen starting, and ending; a call first seen finished has no start. */
  startedAt?: number
  endedAt?: number  /** Farol's todo line: the list as it was saved. */
  todos?: TodoSnapshot[]
}

/** A tool call waiting on, or answered by, the developer. */
export interface AgentApprovalCard {
  requestId: string
  provider: AiProvider
  /** Set when a subagent asks, rather than the chat's own agent. */
  delegateId?: string
  toolName: string
  /** The developer's MCP server the tool belongs to, when it is one of theirs. */
  server?: string
  /** Set when the request is to start the MCP server `toolName`. */
  mcpStart?: McpStartRequest
  detail?: string
  decision?: ApprovalDecision
}

/** A subagent run from the agent's `delegate` or `delegate_many` call, with what it is doing folded in. */
export interface AgentDelegateCard {
  delegateId: string
  /** Shared by the runs of one `delegate_many` call, which are shown together. */
  batchId?: string
  title?: string
  provider: AiProvider
  model?: string
  task: string
  state: 'running' | 'done' | 'error'
  diffStat?: string
  message?: string
  undoable?: boolean
  undone?: 'undo' | 'restore'
  /** The subagent's own tool calls, latest last. */
  tools: AgentToolCard[]
  /** What the subagent last said. */
  said: string
}

export interface AgentMessage {
  role: 'user' | 'assistant' | 'system'
  text: string
  pipeline?: AgentPipelineCard
  tool?: AgentToolCard
  delegate?: AgentDelegateCard
  approval?: AgentApprovalCard
  question?: AgentQuestionCard
  babysit?: AgentBabysitCard
  /**
   * Epoch ms, shown under user bubbles. Render-only — the session sanitizer
   * rebuilds messages as `{role, text}`, so this does not survive a restart.
   */
  at?: number
  /** A completed Plan response, optionally invalidated or executed. */
  plan?: { finished: true; consumed?: true }
}

export interface PendingMessage {
  id: string
  text: string
  provider: AiProvider
  model?: string
  mode: AgentMode
}

export interface AgentPane extends BasePane {
  kind: 'agent'
  taskId: string
  status: AgentTaskStatus | 'idle'
  attempt: number
  provider: AiProvider
  mode: AgentMode
  /** Model id for `provider`. Omitted uses the CLI's own default. */
  model?: string
  /** Thinking level. Omitted uses the CLI's own default. */
  effort?: AgentEffort
  /** Run tools without asking. Absent follows the Settings default. */
  autoApprove?: boolean
  messages: AgentMessage[]
  /** Messages typed while the agent worked; sent when it finishes or on "Send now". Not saved. */
  pending?: PendingMessage[]
  /** The agent's handoff note and CLI session, so the chat continues after a restart. */
  context?: SavedAgentContext
  /** The branch's pull request this chat watches, or last watched. */
  babysit?: BabysitWatch
  /** How full the agent's context was at its latest model call. Not saved. */
  usage?: ContextUsage
}

export type Pane = ShellPane | RunPane | AgentPane

export interface Tab {
  id: string
  kind: 'shell' | 'run' | 'agent'
  title: string
  status: null | 'running' | 'pass' | 'fail' | 'cancelled'
  /** Agent tabs are hidden conversations owned by one shell/worktree tab. */
  ownerTabId?: string
  /** Run tabs: the branch the run started on. Shell tabs: a worktree's branch. */
  branch?: string
  /** Split layout — leaves are pane ids. */
  root: PaneNode
  /** Pane that takes keyboard input. */
  focus: string
  panes: Record<string, Pane>
}

export interface RunState {
  runId: string
  status: 'running' | 'pass' | 'fail' | 'cancelled'
  label: string
  /** Epoch ms when the run started. */
  startedAt: number
  stepResults: Record<string, StepState>
}

/** Runs are tracked per pipeline, then per branch. */
export type RunsByBranch = Record<string, Record<string, RunState>>

/**
 * The toolbar's layout presets. `chat-browser` is chat beside the browser and `split` is
 * chat beside terminal — not a split within a terminal tab.
 */
export type View = 'chat' | 'code' | 'terminal' | 'browser' | 'board' | 'chat-browser' | 'split'

/** One line in the pipelines rail's live log block. */
export interface DetailLog {
  /** Wall-clock stamp, `HH:MM:SS`. */
  t: string
  text: string
  color: string
}

export interface EditorState {
  /** null when creating a new pipeline. */
  id: string | null
  name: string
  nodes: PipelineNode[]
  mandatory?: boolean
  /** When true, Jev may auto-add this pipeline in Chat. */
  autoSelectable?: boolean
  /** `remote` runs shell steps on the Farol service. */
  target?: PipelineTarget
  /** With a `remote` target: run locally when the sandbox cannot start. */
  fallbackLocal?: boolean
  /** Git hook events that run this pipeline; see `Pipeline['gitHooks']`. */
  gitHooks?: GitHookEvent[]
}
