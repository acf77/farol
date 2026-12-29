/** Types shared between the main process, the preload bridge, and the renderer. */

import type { RepositoryPr, PrTarget } from './pr-target'
import type { BabysitCard, BabysitWake } from './pr-babysit'
import type { BabysitRead } from './pr-babysit-read'
import type { MergeStrategy } from './merge'
import type { AgentEffort, AgentMode, AiProvider, ProviderKey } from './ai'
import type { AgentContext, ContextUsage, SavedAgentContext } from './agent-context'
import type { AgentQuestion } from './questions'
import type { FeedbackTemplate } from './feedback'
import type { ProjectSession } from './session'
import type { AgentSkill } from './skills'
import type { WorktreeRequest } from './worktree'
import type { ProjectMedia } from './media'
import type {
  AppSettings,
  JevSettings,
  ModelChoice,
  OpenRouterSettings,
  SettingsResult,
  RemoteAccount,
  RemoteBilling,
  RemotePlan,
  RemoteSignInStart
} from './settings'
import type { ProviderUsage } from './usage'
import type { SpendKeyStatus, SpendProvider, SpendReport } from './spend'
import type { Todo } from './todos'
import type { Board, BoardOp, BoardResult } from './board'
import type { IssueAction, IssueFilter, IssueList, IssueResult } from './board-issues'
import type { CustomPrompt, CustomPromptSet } from './custom-prompts'
import type { ProcSnapshot } from './proc'
import type { BrowserEvent, PickedElement } from './browser'

export type { AgentQuestion, AgentSkill, ProviderUsage }

export type { AiModel } from './ai'
export type {
  AgentEffort,
  AgentMode,
  AiProvider,
  AppSettings,
  JevSettings,
  ModelChoice,
  OpenRouterSettings,
  ProjectSession,
  SettingsResult,
  RemoteAccount,
  RemoteBilling,
  RemotePlan,
  RemoteSignInStart,
  WorktreeRequest
}
export { aiFixCommand } from './ai'
export { FAILURE_REPORT_REL } from './failure'
export { parseVerdict, VERDICT_MARKER, verdictPromptSuffix } from './verdict'
export { defaultSettings, sanitizeSettings } from './settings'
export {
  AI_LABELS,
  AI_MODELS,
  AI_PROVIDERS,
  aiSelectionLabel,
  normalizeAi,
  normalizeModel
} from './ai'

export type RepositoryAccess =
  | { state: 'connected' | 'uninstalled' | 'excluded' | 'suspended'; owner: string; repo: string }
  | { state: 'signedOut' | 'error' }

export interface Project {
  name: string
  /** Absolute path on disk. */
  path: string
  /** Home-relative display path, e.g. `~/dev/farol`. */
  display: string
}

export type StepType = 'shell' | 'ai' | 'git'

/** The fixed git operations a `git` step can run. */
export type GitOp = 'diff' | 'diff-stat' | 'log' | 'status' | 'changed-files'

export interface Step {
  name: string
  type: StepType
  /** Shell command for `shell` steps, prompt text for `ai` steps, empty for `git` steps. */
  cmd: string
  /** The operation of a `git` step. */
  op?: GitOp
  /** Ref a `git` step compares with; omitted means `HEAD`. */
  base?: string
  /** Pathspecs that limit a `git` step. */
  paths?: string[]
  /** Named stdout for later `${as}` expansion (simple id). */
  as?: string
  /** Which CLI to invoke for `ai` steps. Omitted AI steps run Claude. */
  ai?: AiProvider
  /** Model id for that CLI. Omitted AI steps use the CLI's own default. */
  model?: string
}

/** One node on the pipeline canvas. `after` is the parent ids to wait on. */
export interface PipelineNode extends Step {
  id: string
  after: string[]
  /**
   * When true, a failure skips descendants. Defaults to true for shell, false
   * for AI — reviews can fail without blocking Summarize.
   */
  gate?: boolean
  x: number
  y: number
}

/** Where shell steps run. Only `remote` is stored; absent means this machine. */
export type PipelineTarget = 'remote'
/** Git hook Farol can stand in for. Kept to the two client-side checks worth blocking on. */
export type GitHookEvent = 'pre-commit' | 'pre-push'
export const GIT_HOOK_EVENTS: readonly GitHookEvent[] = ['pre-commit', 'pre-push']

export interface Pipeline {
  id: string
  name: string
  nodes: PipelineNode[]
  /**
   * `remote` runs shell steps in a fresh sandbox on the configured Farol service,
   * holding a snapshot of the current checkout (uncommitted work included).
   * AI steps still run here.
   */
  target?: PipelineTarget
  /** With a `remote` target: run on this machine instead when the sandbox cannot be started. */
  fallbackLocal?: boolean
  /** When true, managed Chat always runs this pipeline after code-changing turns. */
  mandatory?: boolean
  /**
   * When true, Jev may add this non-mandatory pipeline to a Chat turn's run.
   * Defaults to off so release/mutation pipelines stay manual until opted in.
   */
  autoSelectable?: boolean
  /**
   * Git hook events that run this pipeline. Farol installs a `.git/hooks` script
   * for each one — shared with other worktrees of this repo, not with separate
   * clones. See `syncManagedHooks` for the no-Farol-installed fallback.
   */
  gitHooks?: GitHookEvent[]
}

export type StepState = 'pending' | 'running' | 'pass' | 'fail' | 'skip'

export interface GitInfo {
  isRepo: boolean
  /** Branch name, or the short sha when HEAD is detached. */
  branch: string
  branches: string[]
  /** Remote-tracking branches with no local counterpart, e.g. `origin/staging`. */
  remotes?: string[]
  detached?: boolean
  /** True when this path is a bare hub — open worktrees as projects instead of checking out. */
  bare?: boolean
  /** Other checkouts of this repo — closing a tab does not remove these. */
  worktrees?: { path: string; branch: string | null }[]
}

export interface GitChanged {
  projectPath: string
  info: GitInfo
}

/** An agent had Farol perform a Git action: the Git log and the status follow it. */
/** One item of a chat's todo list, as its line in Chat shows it. */
export interface TodoSnapshot {
  content: string
  status: 'pending' | 'in_progress' | 'completed' | 'cancelled'
}

export interface GitActionEvent {
  projectPath: string
  action:
    | 'status' | 'diff' | 'log' | 'show' | 'commit' | 'push'
    | 'create_pr' | 'pr_list' | 'pr_view' | 'pr_comments' | 'ci_log' | 'edit_pr' | 'comment_pr'
    | 'issue_list' | 'issue_view'
  ok: boolean
  message: string
  /** The id of the comment a comment_pr made, when GitHub said it. */
  commentId?: number
}

export type GitFileKind = 'modified' | 'added' | 'deleted' | 'renamed' | 'untracked' | 'conflict'

export interface GitStatusFile {
  path: string
  kind: GitFileKind
  staged: boolean
  /** Lines added / removed against HEAD. Absent for binary or unreadable files. */
  added?: number
  removed?: number
}

export interface GitStatus {
  clean: boolean
  staged: GitStatusFile[]
  unstaged: GitStatusFile[]
  untracked: GitStatusFile[]
  conflicts: GitStatusFile[]
  ahead: number
  behind: number
  /** Whether the branch tracks a remote branch that exists. */
  upstream: boolean
  /** Remote to publish this branch to when it has no upstream. */
  remote?: string
  /** Merge-tree vs the default base (`staging`). Absent when that ref does not exist. */
  baseMerge?: { base: string; conflicts: boolean }
}

export interface GitCommit {
  hash: string
  subject: string
  author: string
  when: string
}

export interface GitHookInfo {
  /** Hook filename, e.g. `pre-commit`. */
  name: string
  path: string
  /** Executable and not a `.sample` template — git will actually run it. */
  enabled: boolean
}

/** Hooks that were active for a commit/push that failed, and what they printed. */
export interface GitHookRun {
  hooks: string[]
  output: string
}


/** Normalized GitHub Actions / status-check outcome for Source Control. */
export type PrCheckState = 'pending' | 'passed' | 'failed' | 'skipped' | 'neutral'

export interface PrCheck {
  name: string
  state: PrCheckState
  /** True when branch protection lists this check as required. */
  required?: boolean
  url?: string
  /** The GitHub Actions job id, when the check is an Actions job: what an agent's `ci_log` reads. */
  job?: number
}

/** Roll-up of check rows used for merge gating and the Actions summary. */
export interface PrCheckSummary {
  /** Overall required-check readiness; `none` when GitHub reported no checks. */
  state: 'pending' | 'passed' | 'failed' | 'none' | 'unavailable'
  pending: number
  passed: number
  failed: number
  skipped: number
  neutral: number
  checks: PrCheck[]
}

export { MERGE_STRATEGIES, type MergeStrategy } from './merge'

/** Session draft for opening a pull request (title + description). */
export interface PrDraft {
  title: string
  description: string
}

export interface PullRequest {
  number: number
  /** PR title, when GitHub reported it. */
  title?: string
  hasConflicts: boolean
  /** PR base branch, when GitHub reported it. */
  base?: string
  /** GitHub HTML URL for this PR, when GitHub reported it. */
  url?: string
  /** True when the PR is still a draft on GitHub. */
  isDraft?: boolean
  /** GitHub Actions / status checks for this PR, when available. */
  checks?: PrCheckSummary
}

export interface GitHubInfo {
  available: boolean
  message?: string
  /** Farol holds no usable GitHub token and the gh CLI could not stand in: the panel offers Sign in. */
  signInRequired?: true
  prs: PullRequest[]
  /** Paths that would conflict if the open PR's base were merged into HEAD. */
  conflictFiles?: string[]
}

/** Fired when `.farol/pipelines.json` changes on disk (including outside the app). */
export interface PipelinesChanged {
  projectPath: string
  pipelines: Pipeline[]
}

export interface OpenProjects {
  paths: string[]
  activePath: string | null
}

/** One styled run of characters within a terminal line. */
export interface Segment {
  text: string
  color?: string
  bold?: boolean
  dim?: boolean
}

/** A shell command finished (or was killed). */
export interface ShellExit {
  tabId: string
  code: number
  signal?: number
  /** Working directory after the command — `cd` persists per tab. */
  cwd: string
  durationMs: number
  /** The shell itself exited (the user ran `exit`), not just one command. */
  sessionEnded?: boolean
}

export interface ShellData {
  tabId: string
  chunk: string
}

/** The shell reported a new working directory (OSC 7). */
export interface ShellCwd {
  paneId: string
  cwd: string
}

/** Whether the PTY's foreground process is doing work rather than waiting at the shell prompt. */
export interface ShellActivity {
  paneId: string
  active: boolean
}

/** Who asked for the run. Agent runs must not re-trigger the failure hand-off. */
export type RunOrigin = 'app' | 'agent' | 'managed-agent'

export interface PipelineStepResult {
  nodeId: string
  ok: boolean
  code: number
  skipped?: boolean
  output: string
}

export interface PipelineRunResult {
  runId: string
  pipelineId: string
  ok: boolean
  cancelled?: boolean
  failedNodeId?: string
  reportPath?: string
  steps: PipelineStepResult[]
}

export type AgentTaskStatus =
  | 'working'
  | 'asking'
  | 'validating'
  | 'repairing'
  | 'completed'
  | 'needs-attention'
  | 'cancelled'
  | 'failed'

/** Statuses that mean the agent is still in flight. */
export const AGENT_LIVE: ReadonlySet<string> = new Set(['working', 'validating', 'repairing'])

/**
 * How the developer answered an approval request; `expired` when nobody can answer any more. `start` answers
 * only a request to start an MCP server (`mcpStart`), which takes nothing else but `deny`.
 */
export type ApprovalDecision = 'once' | 'chat' | 'server' | 'start' | 'deny' | 'expired'

/** Farol asks to start one of the developer's MCP servers for a chat, or says why it does not. */
export interface McpStartRequest {
  /** The checkout the server would start for. */
  folder: string
  /** Why it is never started; the request then comes already declined. */
  refused?: string
}

/** One piece of work for a subagent, as the agent's `delegate` or `delegate_many` call states it. */
export interface DelegateTask {
  /** A short label for the card; the first line of `task` when absent. */
  title?: string
  /** The coding CLI that runs it; Claude when absent. */
  provider?: string
  task: string
  model?: string
  context?: string
}

export interface AgentTaskRequest {
  id: string
  prompt: string
  provider: AiProvider
  /** Build can change files; Plan is enforced read-only by a Review gate. */
  mode?: AgentMode
  /**
   * Run tools without asking. Absent means on. Off only changes providers that
   * can ask for approval headlessly (Claude); the rest always auto-approve.
   */
  autoApprove?: boolean
  /** Model id for `provider`. Omitted uses the CLI's own default. */
  model?: string
  /** Thinking level; omitted uses the CLI's own default. Claude, Codex and OMP only. */
  effort?: AgentEffort
  /** Rungs to try, in order, if `provider`/`model` fails for provider-side reasons. */
  fallbacks?: ModelChoice[]
  /** Snapshot of every pipeline the agent may select for validation. */
  pipelines: Pipeline[]
  /** Execution directory; may be a subdirectory of the checkout. */
  cwd: string
  /** Checkout that owns the task, so todos are shared across its subdirectories. */
  checkout: string
  branch: string
  maxAttempts?: number
  /** Turn checkpoints kept per chat; older ones are pruned. Defaults to 100. */
  checkpointLimit?: number
  /**
   * The chat so far, rebuilt from a restored pane when the main process no
   * longer holds the task (after a restart). Ignored for a task it still has.
   */
  context?: AgentContext
}

/** One file a turn changed; `added`/`removed` are null for binary files. */
export interface TurnFile {
  path: string
  added: number | null
  removed: number | null
}

/** A per-turn checkpoint of a chat's working copy, as the turn panel lists it. */
export interface TurnInfo {
  turn: number
  /** Epoch ms when the turn began. */
  at: number
  prompt: string
  /** `revert` turns are the safety checkpoint a revert takes first. */
  kind: 'turn' | 'revert'
  /** False while the turn runs, or when the app quit before it ended. */
  done: boolean
  /** The working copy differs between the start and the end of the turn. */
  changed: boolean
  /** Capped; `fileCount` is the true number. */
  files: TurnFile[]
  fileCount: number
  /** Files over the size limit, left out of the checkpoint. */
  skipped: string[]
}

export type RevertOutcome =
  | { ok: true; fileCount: number }
  | { ok: false; message: string }

export type AgentTaskEvent =
  | {
      kind: 'status'
      taskId: string
      status: AgentTaskStatus
      attempt: number
      message: string
    }
  | {
      kind: 'pipeline'
      taskId: string
      pipelineId: string
      pipelineName: string
      status: 'running' | 'passed' | 'failed' | 'cancelled'
      startedAt: number
      finishedAt?: number
      durationMs?: number
      runId?: string
      /** A Git action Farol ran for the agent; `detail` is its result. Not a pipeline run. */
      git?: { detail: string }
      /** The chat's turn checkpoint the run belongs to; absent when the turn has none (Plan mode, outside git). */
      turn?: number
    }
  /**
   * Plain-text stdout, appended to the assistant turn in progress.
   * `output`, `assistant` and `tool` carry `delegateId` when a subagent said
   * or did it; they belong under that `delegate` card, not the main transcript.
   */
  | { kind: 'output'; taskId: string; chunk: string; delegateId?: string }
  /** One complete assistant turn from a streaming provider. */
  | { kind: 'assistant'; taskId: string; text: string; delegateId?: string }
  /** A tool the agent invoked; `toolId` repeats when the call finishes. */
  | {
      kind: 'tool'
      taskId: string
      toolId: string
      name: string
      detail?: string
      state: 'running' | 'done' | 'error'
      delegateId?: string
      /** A write or shell call that ran without asking, because auto-approve was on. */
      auto?: boolean
      /** The last lines of what the call printed, once it ends; `outputLines` counts them all. */
      output?: string
      outputLines?: number
      /** On Farol's `todo` card: the list as it was saved, for the line's progress and its open list. */
      todos?: TodoSnapshot[]
    }
  /**
   * The agent (or a subagent, `delegateId`) asks to run a tool; repeats with
   * `decision` once the developer answers or the request lapses.
   */
  | {
      kind: 'approval'
      taskId: string
      requestId: string
      provider: AiProvider
      delegateId?: string
      toolName: string
      /** The developer's MCP server the tool belongs to: `server` then allows all its tools for the chat. */
      server?: string
      /** Set when the request is to start the MCP server `toolName`, not to run a tool. */
      mcpStart?: McpStartRequest
      detail?: string
      decision?: ApprovalDecision
    }
  /**
   * A subagent run the agent asked for with `delegate` or `delegate_many`; repeats when it ends.
   * `parentToolId` is the agent's own tool call, when its stream named one. `batchId` is shared by
   * the runs of one `delegate_many` call, whose cards belong together.
   */
  | {
      kind: 'delegate'
      taskId: string
      delegateId: string
      parentToolId?: string
      batchId?: string
      title?: string
      provider: AiProvider
      model?: string
      task: string
      state: 'running' | 'done' | 'error'
      /** `git diff --stat` of what the subagent changed; empty when nothing. */
      diffStat?: string
      message?: string
      /** Its changes can be undone from the card. */
      undoable?: boolean
      /** Set once the developer undid the run, or restored the checkout to before it. */
      undone?: 'undo' | 'restore'
    }
  | { kind: 'user'; taskId: string; text: string }
  /** The chat's turn checkpoints changed; the turn panel should list them again. */
  | {
      kind: 'turns'
      taskId: string
      /** A turn ended: how many files it changed. */
      finished?: { turn: number; fileCount: number }
      /** A turn's file changes were put back; with `later`, so were those of every turn after it. */
      undone?: { turn: number; later?: boolean }
    }
  /** The task moved down its fallback chain after a provider-side failure. */
  | {
      kind: 'provider'
      taskId: string
      provider: AiProvider
      model?: string
      mode: AgentMode
      reason: string
    }
  /** What the pane saves so the chat can continue after a restart. */
  | { kind: 'context'; taskId: string; context: SavedAgentContext }
  /** How full the agent's context is; `null` once the session it measured is gone. */
  | { kind: 'usage'; taskId: string; usage: ContextUsage | null }
  /** Agent asked the user; `answers` is set when they reply or dismiss. */
  | {
      kind: 'question'
      taskId: string
      requestId: string
      questions: AgentQuestion[]
      answers?: string[][]
      dismissed?: boolean
    }

/** Every run event carries the branch the run started on. */
interface RunEventBase {
  runId: string
  pipelineId: string
  branch: string
  origin: RunOrigin
}

export type RunEvent =
  | (RunEventBase & { kind: 'start'; steps: number; cwd: string; startedAt: number })
  | (RunEventBase & { kind: 'step-start'; index: number; nodeId: string })
  | (RunEventBase & { kind: 'output'; index: number; nodeId: string; chunk: string })
  | (RunEventBase & {
      kind: 'step-end'
      index: number
      nodeId: string
      ok: boolean
      code: number
      durationMs: number
      cancelled?: boolean
      skipped?: boolean
    })
  | (RunEventBase & {
      kind: 'end'
      ok: boolean
      /** Index of a gated failure, if any. */
      failedAt?: number
      failedNodeId?: string
      cancelled?: boolean
      /** Absolute path to the failure report, written only when a step failed. */
      reportPath?: string
    })

export type UpdateStatus =
  | { state: 'idle' }
  | { state: 'ready'; version: string }
  | { state: 'error'; message: string }

export type Platform = 'darwin' | 'win32' | 'linux' | (string & {})

/** One child of a project directory, relative to the project root. */
export interface ProjectDirEntry {
  name: string
  path: string
  kind: 'file' | 'dir'
}

export type ProjectLineEnding = 'lf' | 'crlf'

export interface ProjectFileRead {
  path: string
  content: string
  mtimeMs: number
  lineEnding: ProjectLineEnding
}

export interface ProjectFileWrite {
  mtimeMs: number
}

export interface ProjectWriteOpts {
  expectedMtimeMs?: number
  overwrite?: boolean
}

export type ProjectFsFailure = { ok: false; error: string; conflict?: boolean }
export type ProjectFsSuccess<T> = { ok: true } & T
export type ProjectFsResult<T> = ProjectFsSuccess<T> | ProjectFsFailure

export interface FarolApi {
  platform: Platform
  /** The machine's default shell, e.g. `zsh` — used to label terminal tabs. */
  shellName: string
  project: {
    open(): Promise<Project | null>
    recents(): Promise<Project[]>
    openPath(path: string): Promise<Project | null>
    /** Relative paths under the project root, filtered by an optional query. */
    listFiles(projectPath: string, query?: string): Promise<string[]>
    /** Immediate children of one directory under the project root. */
    listDir(projectPath: string, relDir?: string): Promise<ProjectFsResult<{ entries: ProjectDirEntry[] }>>
    /** UTF-8 text of an existing project file. */
    readFile(projectPath: string, relPath: string): Promise<ProjectFsResult<ProjectFileRead>>
    /**
     * An address for an image or video. `path` is relative to `cwd`, or absolute; it must be in the checkout that
     * holds `cwd`: an open project or one of its linked worktrees.
     */
    openMedia(cwd: string, path: string): Promise<ProjectFsResult<ProjectMedia>>
    /** End an address `openMedia` gave out, once nothing shows it. */
    releaseMedia(url: string): Promise<void>
    /** Overwrite a file previously read in this session. */
    writeFile(
      projectPath: string,
      relPath: string,
      content: string,
      opts?: ProjectWriteOpts
    ): Promise<ProjectFsResult<ProjectFileWrite>>
    /** User-invocable skills for the selected agent, from its native scopes. */
    listSkills(projectPath: string, provider: AiProvider): Promise<AgentSkill[]>
    /** Persist a dropped chat image; returns the absolute path on disk. */
    saveAttachment(
      projectPath: string,
      name: string,
      data: ArrayBuffer
    ): Promise<string | null>
    /** Fires when a project is opened from the application menu. */
    onOpened(cb: (p: Project) => void): () => void
  }
  session: {
    last(): Promise<string | null>
    openProjects(): Promise<OpenProjects>
    saveOpenProjects(paths: string[], activePath: string | null): Promise<void>
    load(projectPath: string): Promise<ProjectSession | null>
    save(projectPath: string, session: ProjectSession, last: boolean): Promise<void>
    clearLast(): Promise<void>
  }
  todos: {
    load(projectPath: string): Promise<{ checkout: string; todos: Todo[] }>
    save(checkout: string, todos: Todo[], expected: Todo[]): Promise<void>
    onChanged(cb: (event: { checkout: string; todos: Todo[] }) => void): () => void
  }
  /** The repository's board; `key` names the repo, so events for other repos can be ignored. */
  board: {
    load(projectPath: string): Promise<{ key: string; board: Board }>
    /** The developer's edit, applied all or nothing to the newest board. */
    apply(projectPath: string, ops: BoardOp[]): Promise<BoardResult>
    /** Open issues the import panel lists, or why GitHub cannot be asked. */
    issues(projectPath: string, filter: IssueFilter): Promise<IssueList>
    /** Bring issues onto the board, read fresh from GitHub. */
    importIssues(projectPath: string, numbers: number[]): Promise<IssueResult>
    /** Bring linked tickets in line with GitHub; a board with no issues asks nothing. */
    syncIssues(projectPath: string): Promise<IssueResult>
    issueAction(projectPath: string, id: string, action: IssueAction): Promise<IssueResult>
    /** Read one linked ticket's issue again. */
    refreshIssue(projectPath: string, ticketId: string): Promise<IssueResult>
    onChanged(cb: (event: { key: string; board: Board }) => void): () => void
  }
  pipelines: {
    load(projectPath: string): Promise<Pipeline[]>
    save(projectPath: string, pipelines: Pipeline[]): Promise<void>
    /** Fires when pipelines.json changes, including from outside the app. */
    onChanged(cb: (changed: PipelinesChanged) => void): () => void
  }
  shell: {
    /** Start an interactive shell — or a dedicated AI CLI when `provider` is set. */
    open(
      paneId: string,
      cwd: string,
      cols?: number,
      rows?: number,
      provider?: AiProvider
    ): Promise<void>
    /** Keystrokes from xterm, straight through to the PTY. */
    write(paneId: string, data: string): Promise<void>
    resize(paneId: string, cols: number, rows: number): Promise<void>
    dispose(paneId: string): Promise<void>
    /**
     * Like `write`, but held until the PTY exists — so a command aimed at a
     * pane that is still starting up is not silently dropped.
     */
    send(paneId: string, data: string): Promise<void>
    onData(cb: (e: ShellData) => void): () => void
    onExit(cb: (e: ShellExit) => void): () => void
    onCwd(cb: (e: ShellCwd) => void): () => void
    onActivity(cb: (e: ShellActivity) => void): () => void
  }
  git: {
    info(projectPath: string): Promise<GitInfo>
    checkout(projectPath: string, branch: string): Promise<{ ok: boolean; message: string }>
    /**
     * Create or reuse a worktree for `req.branch` and return its path. The
     * project's current checkout is not switched. `reused` marks a worktree
     * that already existed, so nothing was branched.
     */
    worktree(
      projectPath: string,
      req: WorktreeRequest
    ): Promise<{
      ok: boolean
      path?: string
      branch?: string
      reused?: boolean
      message: string
    }>
    /**
     * Delete a linked worktree folder; its branch stays. Refuses the main
     * checkout. `dirty` means git refused because of uncommitted changes —
     * retry with `force` to discard them.
     */
    removeWorktree(
      projectPath: string,
      force?: boolean
    ): Promise<{ ok: boolean; message: string; dirty?: boolean }>
    /** `base` is the branch the conflict check compares against (default `staging`). */
    status(projectPath: string, base?: string): Promise<GitStatus>
    recentCommits(projectPath: string): Promise<GitCommit[]>
    draftCommit(
      projectPath: string,
      provider: AiProvider,
      model?: string,
      files?: string[]
    ): Promise<{
      ok: boolean
      message?: string
      files?: string[]
      skipped?: string[]
      error?: string
    }>
    commit(
      projectPath: string,
      message: string,
      files?: string[]
    ): Promise<{ ok: boolean; message?: string; error?: string; hookRun?: GitHookRun }>
    push(projectPath: string): Promise<{ ok: boolean; message: string; hookRun?: GitHookRun }>
    pull(projectPath: string): Promise<{ ok: boolean; message: string }>
    /** Hooks installed in this repo's hooks directory (respects `core.hooksPath`). */
    hooks(projectPath: string): Promise<GitHookInfo[]>
    github(projectPath: string): Promise<GitHubInfo>
    /** One babysitting poll of pull request `number`, read for checkout `cwd`. */
    cleanupWatch(cwd:string,number:number,task:string):Promise<{ok:boolean;message:string}>
    repositoryPrs(cwd: string, number?: number): Promise<{ok:true; value: RepositoryPr[]} | {ok:false; message:string}>
    babysitRead(cwd: string, number: number, repo?: string): Promise<{ ok: true; value: BabysitRead } | { ok: false; message: string }>
    /** The prompt and card of a turn woken on pull request `number`. */
    babysitWake(
      cwd: string,
      number: number,
      wake: BabysitWake,
      allow: { push: boolean; reply: boolean },
      selected?: {target: PrTarget; task: string}
    ): Promise<{ ok: true; value: { prompt: string; card: BabysitCard; worktree?: string } } | { ok: false; message: string }>
    /** Merge pull request `number` for checkout `cwd`, only while it is that branch's open pull request. */
    babysitMerge(cwd: string, number: number, strategy: MergeStrategy, target?: PrTarget): Promise<{ ok: boolean; message: string }>
    createPr(
      projectPath: string,
      base?: string,
      title?: string,
      body?: string
    ): Promise<{ ok: boolean; message: string; github?: GitHubInfo }>
    draftPr(
      projectPath: string,
      provider: AiProvider,
      model?: string,
      base?: string
    ): Promise<{
      ok: boolean
      title?: string
      description?: string
      error?: string
    }>
    mergePr(
      projectPath: string,
      strategy: MergeStrategy
    ): Promise<{ ok: boolean; message: string }>
    bringConflicts(
      projectPath: string,
      base?: string
    ): Promise<{ ok: boolean; message: string; prompt?: string }>
    /** Fires when HEAD changes, including from outside the app. */
    onChanged(cb: (changed: GitChanged) => void): () => void
    /** Fires when an agent had Farol perform a Git action, so the Git log and status follow. */
    onAction(cb: (event: GitActionEvent) => void): () => void
  }
  run: {
    /** Runs the pipeline as it is saved in the project. `pipelineId` is its runner slot id. */
    start(pipelineId: string, cwd: string, branch: string): Promise<string>
    cancel(pipelineId: string): Promise<void>
    onEvent(cb: (e: RunEvent) => void): () => void
  }
  agent: {
    start(request: AgentTaskRequest): Promise<{ ok: boolean; message?: string }>
    message(
      taskId: string,
      text: string,
      provider?: AiProvider,
      pipelines?: Pipeline[],
      model?: string,
      mode?: AgentMode,
      fallbacks?: ModelChoice[],
      cwd?: string,
      checkout?: string,
      effort?: AgentEffort
    ): Promise<{ ok: boolean; message?: string }>
    setProvider(
      taskId: string,
      provider: AiProvider,
      model?: string,
      mode?: AgentMode
    ): Promise<{ ok: boolean; message?: string }>
    cancel(taskId: string): Promise<void>
    /** Cancel and drop the task so cleared chats cannot retain prompt history. */
    dispose(taskId: string): Promise<void>
    /**
     * Undo one subagent run's changes. Fails with `restoreFiles` when later
     * edits overlap; calling again with `restore` puts the checkout back to
     * before the run, discarding that many files' changes.
     */
    /** Answer a pending approval request. */
    respondApproval(taskId: string, requestId: string, decision: Exclude<ApprovalDecision, 'expired'>): Promise<{ ok: boolean; message?: string }>
    /** Turn auto-approve on or off for the chat's next turn. */
    setAutoApprove(taskId: string, on: boolean): Promise<{ ok: boolean; message?: string }>
    undoDelegate(
      taskId: string,
      delegateId: string,
      restore?: boolean
    ): Promise<{ ok: true } | { ok: false; message: string; restoreFiles?: number }>
    /** The chat's turn checkpoints, oldest first. `cwd` is used when the main process no longer holds the task. */
    turns(taskId: string, cwd?: string): Promise<TurnInfo[]>
    /** Files that reverting to before `turn` would change, as of now. */
    revertPreview(taskId: string, turn: number, cwd?: string): Promise<{ files: TurnFile[]; fileCount: number } | { message: string }>
    /** Put the working copy back to before `turn`, after a safety checkpoint. Files only; refused while the agent works. */
    revertTurn(taskId: string, turn: number, cwd?: string): Promise<RevertOutcome>
    /** Reverse exactly what `turn` changed, keeping later edits. Changes nothing when they overlap or while the agent works. */
    undoTurn(taskId: string, turn: number, cwd?: string): Promise<RevertOutcome>
    /** Reply to an `asking` turn. `answers: null` dismisses the questions. */
    answer(
      taskId: string,
      requestId: string,
      answers: string[][] | null
    ): Promise<{ ok: boolean; message?: string }>
    /**
     * Have the agent write a handoff note, then drop its CLI session so the
     * next message starts a new one from the task, latest requests and note.
     * `missing` means the main process no longer holds the task (a restart).
     */
    freshStart(taskId: string): Promise<{ ok: boolean; message?: string; missing?: boolean }>
    onEvent(cb: (e: AgentTaskEvent) => void): () => void
  }
  settings: {
    load(): Promise<AppSettings>
    save(settings: AppSettings): Promise<void>
  }
  /** Custom prompts; each mutation hands back the fresh set for `projectPath`. */
  prompts: {
    load(projectPath: string | null): Promise<CustomPromptSet>
    saveGlobal(projectPath: string | null, prompts: CustomPrompt[]): Promise<CustomPromptSet>
    saveProject(projectPath: string, prompts: CustomPrompt[]): Promise<CustomPromptSet>
    setProjectActive(projectPath: string, ids: string[]): Promise<CustomPromptSet>
  }
  openrouter: {
    saveKey(key: string): Promise<SettingsResult>
    clearKey(): Promise<SettingsResult>
    refresh(): Promise<SettingsResult>
    setPinned(ids: string[]): Promise<SettingsResult>
  }
  /** Which coding CLIs are installed on this machine. */
  agents: {
    scan(): Promise<AgentScanResult[]>
  }
  /** Refresh live `--model` lists from each installed coding CLI. */
  agentModels: {
    refresh(force?: boolean): Promise<SettingsResult>
  }
  /** Desktop GitHub account and optional remote pipeline service. */
  remote: {
    /** Who the stored session belongs to. */
    account(): Promise<RemoteAccount>
    repositoryAccess(projectPath: string): Promise<RepositoryAccess>
    githubSettings(page: 'install' | 'manage' | 'authorizations'): Promise<{ error?: string }>
    /** Start signing in with GitHub; opens the browser. */
    signInStart(): Promise<RemoteSignInStart>
    /** Wait for the browser approval, then keep the session. */
    signInWait(): Promise<{ error?: string }>
    /** Stop waiting for a sign-in started with `signInStart`. */
    signInCancel(): Promise<void>
    /** Forget this machine's session. */
    signOut(): Promise<void>
    /** The plan and which billing links exist; never the links themselves. */
    billing(): Promise<RemoteBilling>
    /** Open the upgrade or customer-portal page in the system browser. */
    openBilling(kind: 'upgrade' | 'portal'): Promise<{ error?: string }>
    /** The service answered a run or workspace call with 402. `canUpgrade`: it sent an upgrade link. */
    onPaymentRequired(cb: (e: { canUpgrade: boolean }) => void): () => void
  }
  /** Direct Anthropic and OpenAI API keys, passed to the Claude and Codex CLIs. */
  providerKey: {
    save(name: ProviderKey, key: string): Promise<SettingsResult>
    clear(name: ProviderKey): Promise<SettingsResult>
  }
  /** Jev is internal-only: a key to store and a probe to prove it works. */
  jev: {
    saveKey(key: string): Promise<SettingsResult>
    clearKey(): Promise<SettingsResult>
    check(): Promise<SettingsResult>
  }
  usage: {
    /** Plan limits and balance for every provider, cached in the main process. */
    read(): Promise<ProviderUsage[]>
    /** API spend by day and model from the providers' admin endpoints. */
    spend(force?: boolean): Promise<SpendReport>
    /** Which admin keys are stored. */
    spendKeys(): Promise<SpendKeyStatus>
    saveSpendKey(name: SpendProvider, key: string): Promise<{ status: SpendKeyStatus; error?: string }>
    clearSpendKey(name: SpendProvider): Promise<{ status: SpendKeyStatus }>
  }
  update: {
    check(): Promise<UpdateStatus>
    install(): void
    onStatus(cb: (s: UpdateStatus) => void): () => void
  }
  /** Memory and CPU of what each agent session started, and cleaning it up. */
  proc: {
    snapshot(): Promise<ProcSnapshot>
    /** Listening TCP ports by pid, for one session. Read when a details view opens. */
    ports(sessionId: string): Promise<Record<number, number[]>>
    /** Stop a session's leftovers, or one of its processes: SIGTERM, then SIGKILL after 3 s. */
    kill(sessionId: string, pid?: number): Promise<{ ok: boolean; message?: string; terminated: number; killed: number }>
    onSnapshot(cb: (snapshot: ProcSnapshot) => void): () => void
  }
  ui: {
    onSettings(cb: () => void): () => void
  }
  /** The Browser panel. Each checkout owns an isolated guest. */
  browser: {
    /** Opens an http(s) address; false when it is not one. */
    navigate(checkout: string, input: string): Promise<boolean>
    back(checkout: string): Promise<void>
    forward(checkout: string): Promise<void>
    reload(checkout: string): Promise<void>
    /** Closes the checkout's page. */
    dispose(checkout: string): Promise<void>
    /** Lets the developer point at one element of the page and click it; null when cancelled or the page left. */
    pick(checkout: string): Promise<PickedElement | null>
    /** Ends a pick in progress, which then answers null. */
    cancelPick(checkout: string): Promise<void>
    /** Whether something accepts connections on this port of 127.0.0.1 (400ms limit; no other host). */
    probe(port: number): Promise<boolean>
    onState(cb: (event: BrowserEvent) => void): () => void
    onOpen(cb: (url: string) => void): () => void
  }
  feedback: {
    /** Opens a GitHub issue form in the browser with this build's version filled in; false if the browser did not open. */
    open(template: FeedbackTemplate): Promise<boolean>
  }
  voice: {
    /** Starts on-device dictation and returns its session id, ending any running session; null when this is not a Mac. */
    start(): Promise<number | null>
    /** Stops the session with this id; any other session keeps running. */
    stop(session: number): Promise<void>
    onEvent(cb: (message: VoiceMessage) => void): () => void
  }
}

/** Why dictation stopped without text: the user refused, the Mac cannot transcribe on-device, or the helper failed. */
export type VoiceErrorCode = 'denied' | 'unsupported' | 'no-model' | 'failed'

/** One event of a dictation session. `partial` replaces the previous partial; `final` settles text and clears it. */
export type VoiceEvent =
  | { type: 'installing' | 'ready' | 'end' }
  | { type: 'partial' | 'final'; text: string }
  /** Microphone loudness from 0 (silence) to 1. */
  | { type: 'level'; value: number }
  | { type: 'error'; code: VoiceErrorCode }

/** An event of the dictation session with this id. */
export interface VoiceMessage {
  session: number
  event: VoiceEvent
}

/** One coding CLI as found on this machine's PATH. `found` false means not installed. */
export interface AgentScanResult {
  provider: AiProvider
  found: boolean
  version?: string
  path?: string
}
