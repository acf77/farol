import type { ChildProcess } from 'child_process'
import { newAgentContext, type AgentContext, type ContextUsage } from '../shared/agent-context'
import { normalizeMode } from '../shared/ai'
import { emptyBoard, type Board, type BoardChange } from '../shared/board'
import type { ControlLineState } from '../shared/control-line'
import type { ManagedTool, McpServerEntry } from '../shared/mcp-config'
import type { AgentQuestion } from '../shared/questions'
import type { Todo } from '../shared/todos'
import type { ToolSelection } from '../shared/tool-policy'
import type { AgentTaskRequest, AiProvider, ModelChoice } from '../shared/types'
import type { DelegateRun, PendingApproval } from './agent-records'
import { execCli } from './exec-cli'

export type AgentToolReport = {
  toolId: string
  name: string
  detail?: string
  state: 'running' | 'done' | 'error'
}

/** Resume a CLI's saved conversation, and learn the id of the one a run used. */
export interface AgentSessionIo {
  appendSystemPrompt?: string
  resume?: string
  onSession(id: string): void
  /** The latest context reading, as the run reports it. */
  onUsage?(usage: ContextUsage): void
}

export type AgentExecutor = (
  request: AgentTaskRequest,
  prompt: string,
  onOutput: (chunk: string) => void,
  onTool?: (event: AgentToolReport) => void,
  session?: AgentSessionIo
) => Promise<number>

/**
 * Where one agent invocation reports what it is doing. `text` and `turn` both
 * reach the chat and both count as the agent "speaking" — only they are
 * scanned for Farol's markers. `noise` is diagnostics (stderr, banners):
 * held back from the transcript, but still watched for provider failures.
 */
export interface AgentSink {
  /** Streaming prose, appended to the turn in progress. */
  text(chunk: string): void
  /** A complete assistant turn. */
  turn(text: string): void
  tool(event: { toolId: string; name: string; detail?: string; state: 'running' | 'done' | 'error' }): void
  question(questions: AgentQuestion[]): void
  noise(chunk: string): void
}

export interface TurnContext {
  readonly cwd: string
  readonly checkout: string
  readonly repository: string
  readonly mode: 'plan' | 'build'
  readonly head?: string
}

/** A subagent at work: who runs it, where it works, and its process. */
export interface Subagent {
  provider: AiProvider
  cwd: string
  proc: ChildProcess | null
}

export interface Task {
  request: AgentTaskRequest
  /** The developer's MCP servers this turn's chat agent loads on Claude (Build only); their tools always ask. */
  developerMcp?: Record<string, unknown>
  /** User overrides wait until the active turn ends. */
  pendingRequest?: AgentTaskRequest
  turn?: TurnContext
  process: ChildProcess | null
  /** The subagents of the `delegate` call in flight, by run id; the agent waits on them. */
  subagents: Map<string, Subagent>
  delegating: boolean
  delegateSeq: number
  /** The agent's open `delegate` and `delegate_many` tool calls, oldest first, so each call's cards can sit under its own. */
  delegateToolIds: string[]
  /** The attempt in flight, so a subagent's file writes count as this turn's. */
  activeScan?: CycleScan
  /** Subagent runs that changed files, kept so Undo can reverse exactly them. */
  delegateRuns: Map<string, DelegateRun>
  /** The tree at the start of the turn, handed to its first attempt so it is not captured twice. */
  turnBefore?: string
  /** The previous turn's end snapshot, still being taken; the next turn waits for it so its edits are not in it. */
  turnEnded?: Promise<void>
  /** The running turn's checkpoint number, once saved: pipeline runs name it so their cards can undo the turn. */
  turnNumber?: number
  /** Paths the agent changed in this turn, across its attempts: what an agent commit contains. */
  turnFiles: Set<string>
  /** The working copy when the turn's last attempt ended, which validation saw: what an agent commit must match. */
  validatedTree?: string
  /** The branch the checkout was on when the turn began: Git actions hold to it. */
  turnBranch?: string
  /** Another chat ran in this checkout while this turn did, so the turn's files cannot be told from theirs. */
  sharedCheckout: boolean
  /** Git actions are on for this turn, so the agent is told to request them. */
  gitEnabled: boolean
  gitSeq: number
  /** What the agent should hear first on the next turn (e.g. an Undo). */
  notes: string[]
  /** Approval requests waiting on the developer, by request id. */
  approvals: Map<string, PendingApproval>
  approvalSeq: number
  /** Tools the developer allowed for the rest of this chat. */
  allowedTools: Set<string>
  /** The developer's MCP servers whose every tool was allowed for this chat, each with the `mcpPrint` it had then. */
  allowedServers: Map<string, string>
  /** Whether the agent's run in flight approves tools without asking; fixed when the run starts. */
  runAutoApproves: boolean
  running: boolean
  cancelled: boolean
  /** Drop from the map once the in-flight cycle settles (cleared chats). */
  disposeWhenIdle: boolean
  guidance: string[]
  pipelineRuns: PipelineActivity[]
  todos: Todo[]
  /** The repository's board as of the attempt's start; refreshed after each saved change. */
  board: Board
  boardSeq: number
  /** Why the agent's last board line was refused; told to it on the next turn, then cleared. */
  boardRefusal?: string
  /** The `<custom_instructions>` block, re-read every attempt; never stored in the chat. */
  customInstructions: string
  /** The chat so far, and the CLI session that already holds it. */
  context: AgentContext
  /** A failed resume already fell back to a new session this cycle. */
  resumeAbandoned: boolean
  /** Last context reading sent to the renderer. */
  usage?: ContextUsage
  abort: AbortController
  /** Set on file writes / failed mandatory runs; cleared when they pass. */
  mandatoryOutstanding: boolean
  /** Rungs of the mode's chain not yet tried; refilled when a turn begins. */
  fallbacks: ModelChoice[]
  /**
   * Consecutive provider-side failures (rate limit, exit code, ...) on the
   * current provider/model. Reset on success or whenever the provider
   * changes; drives same-model retries before `fallbacks` is consulted.
   */
  sameModelAttempts: number
  /**
   * Jev's tool-focus selection for the current attempt. `toolPolicyFor`
   * re-checks the prepared focus set before each launch
   * without a new Jev call; cleared when the attempt number advances
   * (repair turns re-ask).
   */
  toolSelection?: ToolSelection
  toolSelectionAttempt?: number
  /** The standing rules last sent into this chat's CLI session, so a resumed turn does not repeat them. */
  rulesSent?: string
  /** Bumped when a follow-up starts so a dying cycle cannot clobber it. */
  askEpoch: number
  questionSeq: number
  todoSeq: number
  /** When the user message being worked on began; todo notes count "earlier request" from here. */
  requestStart: number
  /** The last agent turn ended with a saved todo line and no tool call after it. */
  todoEndOk: boolean
  /** Set once the closing todo turn is asked for this message; holds the completion message it delays. */
  todoClosing?: string
  pendingQuestions?: { requestId: string; questions: AgentQuestion[] }
}

export interface PipelineActivity {
  pipelineId: string
  pipelineName: string
  status: 'running' | 'passed' | 'failed' | 'cancelled'
  startedAt: number
  finishedAt?: number
  durationMs?: number
  runId?: string
  git?: { detail: string }
}

export type CycleScan = ControlLineState & {
  /** This run continued the CLI's saved conversation instead of starting one. */
  resumed: boolean
  assistant: string
  output: string
  /** Diagnostics from the CLI (stderr, banners) only — never the agent's own words. */
  noise: string
  blocked: string | null
  /** The stop came from the CLI itself (quota, auth, context), not the agent. */
  blockedByProvider: boolean
  shellInvocations: string[]
  filesChanged: boolean
  /** Paths or targets reported by completed write tools this turn. */
  changedTargets: string[]
  /** Tool card names observed this turn — for policy violation diagnostics. */
  toolNames: string[]
  /** How much of `control` the todo scan has read, so a line is handled once. */
  controlSeen: number
  /** Todo saves in the order their lines came; the turn waits for them. */
  todoSaves: Promise<void>
  /** Tool events this turn, not counting the CLI's own todo tools. */
  workCalls: number
  /** `workCalls` when the last todo line was saved; unset if none was, or the last one failed. */
  todoAt?: number
  /** Why the last todo save failed. */
  todoFailure?: string
  /** How much of `control` the board scan has read, so a line is applied once. */
  boardSeen: number
  /** Board changes in the order their lines came; the turn waits for them. */
  boardSaves: Promise<void>
  /** What this run's board lines changed, for the one card the run shows. */
  boardChanges: BoardChange[]
  /** Why board lines of this run were refused. */
  boardErrors: string[]
  questions?: AgentQuestion[]
  questionId?: string
}

/**
 * What a turn asks the agent to do. A `continued` opening builds on earlier
 * turns: a resumed CLI session already holds them; any other run gets the
 * rebuilt history (`historyText`) and handoff note in front of it.
 */
export interface Opening {
  text: string
  continued: boolean
}

export function continued(text: string): Opening {
  return { text, continued: true }
}

export type CycleAttemptResult =
  | { kind: 'done' }
  | { kind: 'retry'; opening: Opening; rewindAttempt?: boolean; gitRead?: true }

/** How much trailing output the marker and failure scans keep in memory. */
export const SCAN_WINDOW = 16_384

/** How a run reaches Farol's managed tools; `delegateId` names a subagent's run. */
export interface ManagedTools {
  /** The managed MCP server offering only the tools of this run. */
  mcp(taskId: string, delegateId: string | undefined, tools: readonly ManagedTool[]): McpServerEntry
  /** The developer's own MCP servers, read at each launch of the Claude chat agent. */
  developerMcp?: {
    /** Those the developer let Farol start for the chat `taskId` in `cwd`; none once `signal` aborts. */
    read(cwd: string, signal?: AbortSignal, taskId?: string): Promise<Record<string, unknown> | undefined> | Record<string, unknown> | undefined
    /** A config file holding exactly `servers` for one launch, removed by `release` when it ends. */
    write(servers: Record<string, unknown>): { config: string; release(): void } | undefined
  }
}

/** Record a file the agent wrote on the turn's scan. */
export function noteWrite(scan: { filesChanged: boolean; changedTargets: string[] }, detail?: string): void {
  scan.filesChanged = true
  const target = detail?.trim()
  if (target && !scan.changedTargets.includes(target)) scan.changedTargets.push(target)
}

/** A branch ref, or the exact detached commit; undefined when Git cannot identify HEAD. */
export async function headIdentity(cwd: string): Promise<string | undefined> {
  const options = ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null']
  const ref = await execCli('git', cwd, [...options, 'symbolic-ref', '--quiet', 'HEAD'], 10_000)
  if (ref.code === 0) return ref.out.trim() || undefined
  const commit = await execCli('git', cwd, [...options, 'rev-parse', '--verify', 'HEAD'], 10_000)
  return commit.code === 0 ? commit.out.trim() || undefined : undefined
}

/** A chat's task as its first message leaves it: nothing run yet, the first turn about to start. */
export function newTask(request: AgentTaskRequest, mode: ReturnType<typeof normalizeMode>, clean: string): Task {
  return {
    request: {
      ...request,
      prompt: request.prompt.trim(),
      mode,
      pipelines: request.pipelines.filter((pipeline) => pipeline.nodes.length)
    },
    process: null,
    subagents: new Map(),
    delegating: false,
    delegateSeq: 0,
    delegateToolIds: [],
    delegateRuns: new Map(),
    notes: [],
    turnFiles: new Set(),
    sharedCheckout: false,
    gitEnabled: false,
    gitSeq: 0,
    approvals: new Map(),
    approvalSeq: 0,
    allowedTools: new Set(),
    allowedServers: new Map(),
    runAutoApproves: true,
    running: true,
    cancelled: false,
    disposeWhenIdle: false,
    guidance: [],
    pipelineRuns: [],
    todos: [],
    board: emptyBoard(),
    boardSeq: 0,
    customInstructions: '',
    context: newAgentContext(clean),
    resumeAbandoned: false,
    abort: new AbortController(),
    mandatoryOutstanding: false,
    fallbacks: [...(request.fallbacks ?? [])],
    sameModelAttempts: 0,
    askEpoch: 0,
    questionSeq: 0,
    todoSeq: 0,
    requestStart: Date.now(),
    todoEndOk: false
  }
}
