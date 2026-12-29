import type { ChildProcess } from 'child_process'
import { historyText, sanitizeAgentContext } from '../shared/agent-context'
import { isAiProvider, normalizeMode, normalizeModel, type AgentEffort } from '../shared/ai'
import type { BoardStore } from '../shared/board'
import { formatAnswers, validateAnswers } from '../shared/questions'
import type { TodoStore } from '../shared/todos'
import type {
  AgentTaskEvent,
  AgentTaskRequest,
  AiProvider,
  ApprovalDecision,
  ModelChoice,
  Pipeline,
  RevertOutcome,
  TurnInfo
} from '../shared/types'
import { AgentApprovals } from './agent-approvals'
import { AgentBoard } from './agent-board'
import { AgentSessions } from './agent-chat-session'
import { AgentDelegates, killSubagents } from './agent-delegates'
import { AgentGitRequests, type GitActions } from './agent-git-requests'
import { AgentLauncher } from './agent-launch'
import { AgentLifecycle } from './agent-lifecycle'
import type { McpStartAsk, McpStartConfirm } from './agent-models'
import { AgentRetries } from './agent-retry'
import { newTask, type AgentExecutor, type ManagedTools, type Task } from './agent-task'
import { AgentTodos } from './agent-todos'
import { AgentTurns } from './agent-turn'
import { AgentRestores } from './agent-turn-restore'
import { AgentValidation, type ValidationRunner } from './agent-validation'
import { CHECKOUT_LOCKED, checkoutLocked, insideCheckout, trackWork } from './checkout-lock'
import { previewRevert, releaseCheckpoints } from './checkpoints'
import type { CustomPromptStore } from './custom-prompts'
import { releaseTrees } from './delegate-snapshot'
import { killPidTree } from './kill'
import type { ProcRegistry } from './proc-sessions'
import { waitUntil } from './wait-until'

/** A request from the renderer must name where it works, as text, before any path is resolved. */
function hasProjectFolders(request: AgentTaskRequest): boolean {
  return [request.cwd, request.checkout].every((dir) => typeof dir === 'string' && dir !== '')
}

export type { AgentExecutor, AgentSessionIo, AgentToolReport, ManagedTools } from './agent-task'
export type { GitActions } from './agent-git-requests'

/**
 * The managed Chat agents of the app: one task per chat. It takes what the developer does (a message, a stop,
 * an answer, a clear) and hands each part of a turn to the module that owns it.
 */
export class AgentController {
  private tasks = new Map<string, Task>()
  private life: AgentLifecycle
  private restores: AgentRestores
  private approvals: AgentApprovals
  private launcher: AgentLauncher
  private delegates: AgentDelegates
  private sessions: AgentSessions
  private turnEngine: AgentTurns

  constructor(
    runner: ValidationRunner,
    private emit: (event: AgentTaskEvent) => void,
    executor?: AgentExecutor,
    todoStore?: TodoStore,
    promptStore?: Pick<CustomPromptStore, 'activeBlock'>,
    savedPipelines?: (held: Pipeline[]) => Promise<Pipeline[]>,
    /** Farol's managed tools for a task, for the providers that can take them per run. */
    managed?: ManagedTools,
    /** Each agent run reports here, so the memory it and its children use is counted. */
    procs?: ProcRegistry,
    /** Without it, `FAROL_GIT` lines are not offered or acted on. */
    gitActions?: GitActions,
    /** Without it, the board is not offered and `FAROL_BOARD` lines are ignored. */
    boardStore?: BoardStore
  ) {
    const { tasks } = this
    const life = new AgentLifecycle(tasks, emit, (task, first) => this.turnEngine.cycle(task, first))
    const restores = new AgentRestores(tasks, emit)
    const approvals = new AgentApprovals(tasks, emit, managed)
    const launcher = new AgentLauncher(managed, procs, approvals)
    const sessions = new AgentSessions({ tasks, emit, executor, launcher, life })
    const todos = new AgentTodos(emit, todoStore)
    const board = new AgentBoard(emit, boardStore)
    const git = new AgentGitRequests(gitActions, life)
    this.life = life
    this.restores = restores
    this.approvals = approvals
    this.launcher = launcher
    this.sessions = sessions
    this.delegates = new AgentDelegates({ tasks, emit, executor, launcher, approvals, restores })
    this.turnEngine = new AgentTurns({
      tasks,
      emit,
      executor,
      managed,
      promptStore,
      gitActions,
      offers: { subagents: managed !== undefined, board: boardStore !== undefined },
      life,
      approvals,
      launcher,
      sessions,
      todos,
      board,
      git,
      validation: new AgentValidation({ runner, savedPipelines, life, todos, git }),
      retries: new AgentRetries(emit, life)
    })
  }

  /** A new message in a chat that already has a task: it follows up unless the chat is busy. */
  private continueTask(existing: Task, request: AgentTaskRequest, mode: ReturnType<typeof normalizeMode>, clean: string): { ok: boolean; message?: string } {
    if (existing.running) return { ok: false, message: 'An agent task with this id is already running.' }
    existing.request = {
      ...(existing.pendingRequest ?? existing.request),
      ...request,
      prompt: existing.request.prompt,
      mode,
      pipelines: request.pipelines.filter((pipeline) => pipeline.nodes.length)
    }
    existing.pendingRequest = undefined
    existing.fallbacks = [...(request.fallbacks ?? [])]
    existing.sameModelAttempts = 0
    this.emit({ kind: 'user', taskId: request.id, text: clean })
    this.life.followUp(existing, clean)
    return { ok: true }
  }

  start(request: AgentTaskRequest): { ok: boolean; message?: string } {
    const clean = request.prompt.trim()
    const mode = normalizeMode(request.mode)
    if (!clean) return { ok: false, message: 'Enter a task for the agent.' }
    if (!hasProjectFolders(request)) return { ok: false, message: 'The agent needs a project folder.' }
    if (checkoutLocked(request.cwd)) return { ok: false, message: CHECKOUT_LOCKED }
    if (this.restores.restoringIn(request.cwd)) return { ok: false, message: 'Wait for the revert to finish.' }
    const existing = this.tasks.get(request.id)
    if (existing) return this.continueTask(existing, request, mode, clean)
    if (mode !== 'plan' && !request.pipelines.some((pipeline) => pipeline.nodes.length)) {
      return { ok: false, message: 'Create a non-empty validation pipeline first.' }
    }
    const task = newTask(request, mode, clean)
    this.tasks.set(request.id, task)
    this.emit({ kind: 'user', taskId: request.id, text: clean })
    // After a restart the renderer hands back the chat so far; this message
    // then continues it instead of starting over.
    const restored = sanitizeAgentContext(request.context)
    if (restored) {
      task.context = restored
      task.request.prompt = historyText(restored)
      this.life.followUp(task, clean)
      return { ok: true }
    }
    void this.turnEngine.cycle(task, { text: clean, continued: false })
    return { ok: true }
  }

  message(
    taskId: string,
    text: string,
    provider?: AiProvider,
    pipelines?: Pipeline[],
    model?: string,
    mode?: AgentTaskRequest['mode'],
    fallbacks?: ModelChoice[],
    cwd?: string,
    checkout?: string,
    effort?: AgentEffort
  ): { ok: boolean; message?: string } {
    const task = this.tasks.get(taskId)
    const clean = text.trim()
    if (!task) return { ok: false, message: 'This agent task is no longer available.' }
    if (!clean) return { ok: false, message: 'Enter a message.' }
    if (this.restores.restoringIn(cwd ?? task.request.cwd)) return { ok: false, message: 'Wait for the revert to finish.' }
    if (checkoutLocked(cwd ?? task.request.cwd)) return { ok: false, message: CHECKOUT_LOCKED }
    const next = { ...(task.pendingRequest ?? task.request) }
    this.applyMessageOverrides(next, provider, model, mode, pipelines, fallbacks)
    next.effort = effort
    if (cwd) next.cwd = cwd
    if (checkout) next.checkout = checkout
    task.pendingRequest = next
    this.emit({ kind: 'user', taskId, text: clean })
    if (task.pendingQuestions) {
      this.dismissPendingQuestions(task)
      this.life.followUp(task, clean)
      return { ok: true }
    }
    if (task.running) {
      task.guidance.push(clean)
      return { ok: true }
    }
    this.life.followUp(task, clean)
    return { ok: true }
  }

  /** Build a follow-up request without changing the active turn. */
  private applyMessageOverrides(
    request: AgentTaskRequest,
    provider: AiProvider | undefined,
    model: string | undefined,
    mode: AgentTaskRequest['mode'] | undefined,
    pipelines: Pipeline[] | undefined,
    fallbacks: ModelChoice[] | undefined
  ): void {
    if (isAiProvider(provider)) {
      request.provider = provider
      request.model = normalizeModel(model)
    }
    if (fallbacks) request.fallbacks = [...fallbacks]
    request.mode = normalizeMode(mode ?? request.mode)
    if (pipelines) {
      const next = pipelines.filter((pipeline) => pipeline.nodes.length)
      if (next.length) request.pipelines = next
    }
  }

  /** Dismiss a stale question card and clear the in-flight process before resuming. */
  private dismissPendingQuestions(task: Task): void {
    if (!task.pendingQuestions) return
    this.emit({
      kind: 'question',
      taskId: task.request.id,
      requestId: task.pendingQuestions.requestId,
      questions: task.pendingQuestions.questions,
      dismissed: true
    })
    task.pendingQuestions = undefined
    if (task.process?.pid) killPidTree(task.process.pid)
  }

  /** Switch provider on an existing task without sending a message. */
  setProvider(
    taskId: string,
    provider: AiProvider,
    model?: string,
    mode?: AgentTaskRequest['mode']
  ): { ok: boolean; message?: string } {
    const task = this.tasks.get(taskId)
    if (!task) return { ok: false, message: 'This agent task is no longer available.' }
    if (!isAiProvider(provider)) return { ok: false, message: 'Unknown agent provider.' }
    const next = { ...(task.pendingRequest ?? task.request) }
    next.provider = provider
    next.model = normalizeModel(model)
    next.mode = normalizeMode(mode ?? next.mode)
    // While a turn runs, the new provider waits for the next message, and followUp resets the
    // same-model count then; resetting it now would give the running turn extra retries.
    if (task.running) task.pendingRequest = next
    else {
      task.request = next
      task.pendingRequest = undefined
      task.sameModelAttempts = 0
    }
    return { ok: true }
  }

  cancel(taskId: string): void {
    const task = this.tasks.get(taskId)
    if (!task) return
    task.cancelled = true
    task.pendingQuestions = undefined
    task.abort.abort()
    if (task.process?.pid) killPidTree(task.process.pid)
    killSubagents(task)
    this.approvals.expireApprovals(task)
    this.life.status(task, 'cancelled', 0, 'Cancelled by user')
  }

  /** Turn auto-approve on or off; the next run picks it up, a running one keeps its own. */
  setAutoApprove(taskId: string, on: boolean): { ok: boolean; message?: string } {
    const task = this.tasks.get(taskId)
    if (!task) return { ok: false, message: 'This agent task is no longer available.' }
    task.request.autoApprove = on
    return { ok: true }
  }

  /**
   * Resume after an `asking` turn. `answers: null` means the user dismissed
   * the chooser; otherwise one string[] of labels per question, OpenCode-style.
   */
  answer(
    taskId: string,
    requestId: string,
    answers: string[][] | null
  ): { ok: boolean; message?: string } {
    const task = this.tasks.get(taskId)
    if (!task?.pendingQuestions) return { ok: false, message: 'There is no question waiting.' }
    if (task.pendingQuestions.requestId !== requestId) {
      return { ok: false, message: 'These questions are no longer current.' }
    }
    const pending = task.pendingQuestions
    let resolved: string[][] | null = null
    if (answers !== null) {
      const checked = validateAnswers(pending.questions, answers)
      if ('error' in checked) return { ok: false, message: checked.error }
      resolved = checked.answers
    }
    task.pendingQuestions = undefined
    this.emit({
      kind: 'question',
      taskId,
      requestId,
      questions: pending.questions,
      ...(resolved ? { answers: resolved } : { dismissed: true })
    })
    if (task.process?.pid) killPidTree(task.process.pid)
    this.life.followUp(task, formatAnswers(pending.questions, resolved))
    return { ok: true }
  }

  /**
   * Cancel and release the task. Cleared/closed chats must not leave prompt
   * history and pipeline catalogs resident for the rest of the session.
   */
  dispose(taskId: string): void {
    const task = this.tasks.get(taskId)
    if (!task) return
    task.disposeWhenIdle = true
    task.guidance.length = 0
    if (task.delegateRuns.size) {
      task.delegateRuns.clear()
      void trackWork(task.request.cwd, releaseTrees(task.request.cwd, taskId)).catch(() => undefined)
    }
    void trackWork(task.request.cwd, releaseCheckpoints(task.request.cwd, taskId))
    this.cancel(taskId)
    if (!task.running) this.tasks.delete(taskId)
  }

  /** Dispose every chat working inside `dir`. Resolves false when one has not let go within `timeoutMs`. */
  disposeIn(dir: string, timeoutMs = 5000): Promise<boolean> {
    const ids = [...this.tasks.values()].filter((t) => insideCheckout(dir, t.request.cwd)).map((t) => t.request.id)
    ids.forEach((id) => this.dispose(id))
    return waitUntil(() => !ids.some((id) => this.tasks.has(id)), timeoutMs)
  }

  busyIn(dir: string): boolean {
    return [...this.tasks.values()].some(task => (task.running || task.pendingQuestions) && insideCheckout(dir,task.request.cwd))
  }

  /** Chats the main process still holds, whatever their state. */
  taskIds(): string[] {
    return [...this.tasks.keys()]
  }

  cancelAll(): void {
    for (const id of this.tasks.keys()) this.cancel(id)
  }

  /** Run the subagents of the agent's `delegate` or `delegate_many` call and resolve with what they did. */
  delegate(taskId: string, ask: { tasks: unknown }, signal?: AbortSignal): ReturnType<AgentDelegates['delegate']> {
    return this.delegates.delegate(taskId, ask, signal)
  }

  /** Undo one subagent run, or with `restore` put the whole checkout back to before it. Only while the chat is idle. */
  undoDelegate(taskId: string, delegateId: string, restore?: boolean): ReturnType<AgentDelegates['undoDelegate']> {
    return this.delegates.undoDelegate(taskId, delegateId, restore)
  }

  /** Ask the developer whether a tool call may run, for Claude's permission prompt or an ACP agent's (`native`). */
  requestApproval(
    taskId: string,
    ask: { toolName: string; input: unknown; delegateId?: string },
    signal?: AbortSignal,
    native?: boolean
  ): Promise<{ allow: boolean; message?: string }> {
    return this.approvals.requestApproval(taskId, ask, signal, native)
  }

  /** Ask in the chat that is starting whether Farol may start one of the developer's MCP servers. */
  confirmMcpStart(ask: McpStartAsk, native: McpStartConfirm): Promise<boolean | undefined> {
    return this.approvals.confirmMcpStart(ask, native)
  }

  /** The developer's answer to an approval request. */
  respondApproval(taskId: string, requestId: string, decision: Exclude<ApprovalDecision, 'expired'>): { ok: boolean; message?: string } {
    return this.approvals.respondApproval(taskId, requestId, decision)
  }

  /** Start the chat over in a new CLI session without clearing it. */
  freshStart(taskId: string): Promise<{ ok: boolean; message?: string; missing?: boolean }> {
    return this.sessions.freshStart(taskId)
  }

  turns(taskId: string, cwd?: string): Promise<TurnInfo[]> {
    return this.restores.turns(taskId, cwd)
  }

  revertPreview(taskId: string, turn: number, cwd?: string): ReturnType<typeof previewRevert> {
    return this.restores.revertPreview(taskId, turn, cwd)
  }

  /** Put the files back to before a turn. Refused while any agent works in the checkout. */
  revertTurn(taskId: string, turn: number, cwd?: string): Promise<RevertOutcome> {
    return this.restores.revertTurn(taskId, turn, cwd)
  }

  /** Undo one turn: reverse exactly its file changes, keeping every later edit. */
  undoTurn(taskId: string, turn: number, cwd?: string): Promise<RevertOutcome> {
    return this.restores.undoTurn(taskId, turn, cwd)
  }

  /** The launcher's process record and last check before a start, which tests reach through the controller. */
  protected setProcess(task: Task, delegateId: string | undefined, proc: ChildProcess | null): void {
    this.launcher.setProcess(task, delegateId, proc)
  }

  protected launchRefusal(task: Task, provider: AiProvider, subagent: { sandbox?: string } | undefined): string | undefined {
    return this.launcher.launchRefusal(task, provider, subagent)
  }
}
