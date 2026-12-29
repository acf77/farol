import path from 'path'
import { resumableSession } from '../shared/agent-context'
import { cliFor, normalizeMode } from '../shared/ai'
import { isShellToolName } from '../shared/catalog-shell'
import { appendControlLines, blockedReason } from '../shared/control-line'
import { errorMessage } from '../shared/jev'
import { isWriteToolName, turnChangedFiles } from '../shared/mandatory'
import { isDelegateToolName } from '../shared/mcp-config'
import { providerFailure, usageLimit } from '../shared/provider-failure'
import { parseQuestionsMarker } from '../shared/questions'
import { isAgentTodoToolName } from '../shared/todos'
import { toolPolicyPrompt } from '../shared/tool-policy'
import type { AgentTaskEvent, AgentTaskStatus } from '../shared/types'
import { needsApproval, type AgentApprovals } from './agent-approvals'
import type { AgentBoard } from './agent-board'
import type { AgentSessions } from './agent-chat-session'
import { killSubagents } from './agent-delegates'
import { MAX_GIT_READS, type AgentGitRequests, type GitActions } from './agent-git-requests'
import type { AgentLauncher } from './agent-launch'
import type { AgentLifecycle } from './agent-lifecycle'
import { openingLead, standingSupplement, type PromptOffers } from './agent-prompts'
import type { AgentRetries } from './agent-retry'
import {
  continued,
  headIdentity,
  noteWrite,
  SCAN_WINDOW,
  type AgentExecutor,
  type AgentSessionIo,
  type AgentSink,
  type CycleAttemptResult,
  type CycleScan,
  type ManagedTools,
  type Opening,
  type Task,
  type TurnContext
} from './agent-task'
import type { AgentTodos } from './agent-todos'
import { observeTools, resolveToolPolicy } from './agent-tool-focus'
import { maxAttemptsFor, type AgentValidation } from './agent-validation'
import { CHECKPOINT_MAX_FILE_BYTES, startTurn, turnPreview, type TurnRecord } from './checkpoints'
import { realPath } from './confine'
import type { CustomPromptStore } from './custom-prompts'
import { captureLimited, changedPaths, type Capture } from './delegate-snapshot'
import { repoRoot } from './git'
import { killPidTree } from './kill'
import { openRouterAgent } from './openrouter-agent'

/** The status line for an agent run: the closing todo turn, the first try, or a repair. */
function attemptStatus(attempt: number, checkingTodos: boolean): [AgentTaskStatus, string] {
  if (checkingTodos) return ['working', 'Agent checking the todo list']
  return attempt === 1
    ? ['working', 'Agent working']
    : ['repairing', 'Agent repairing validation failures']
}

/** What running a turn needs from the rest of the controller. */
export interface AgentTurnDeps {
  tasks: ReadonlyMap<string, Task>
  emit(event: AgentTaskEvent): void
  /** Stands in for the CLI launch in tests. */
  executor?: AgentExecutor
  managed?: ManagedTools
  promptStore?: Pick<CustomPromptStore, 'activeBlock'>
  gitActions?: Pick<GitActions, 'branch'>
  offers: PromptOffers
  life: Pick<AgentLifecycle, 'status' | 'settleCancel' | 'finishOrContinue' | 'pauseForQuestions' | 'releaseIfDisposed'>
  approvals: Pick<AgentApprovals, 'autoApproves' | 'expireApprovals'>
  launcher: Pick<AgentLauncher, 'runAgent'>
  sessions: Pick<AgentSessions, 'recordSession' | 'abandonResume' | 'recordUsage' | 'applyHandoff'>
  todos: Pick<AgentTodos, 'loadTodos' | 'beginRequest' | 'noteTodoLine' | 'drainTodos' | 'endTodos'>
  board: Pick<AgentBoard, 'loadBoard' | 'noteBoardLines' | 'drainBoard' | 'endBoard'>
  git: Pick<AgentGitRequests, 'loadGitEnabled'>
  validation: Pick<AgentValidation, 'finishCycleAttempt'>
  retries: Pick<AgentRetries, 'shouldRetryAfterError'>
}

/** One user message from its first attempt to its end: the agent's runs, what each said, and the checkpoints around them. */
export class AgentTurns {
  constructor(private deps: AgentTurnDeps) {}

  private cycleSink(task: Task, scan: CycleScan): AgentSink {
    const check = (): void => {
      const agentStop = blockedReason(scan.control)
      const reason = agentStop ?? providerFailure(scan.noise)
      if (!scan.blocked && reason) {
        scan.blocked = reason
        scan.blockedByProvider = !agentStop
        if (task.process?.pid) killPidTree(task.process.pid)
      }
    }
    return {
      text: (chunk) => {
        this.deps.emit({ kind: 'output', taskId: task.request.id, chunk })
        scan.assistant = (scan.assistant + chunk).slice(-SCAN_WINDOW)
        scan.output = (scan.output + chunk).slice(-SCAN_WINDOW)
        appendControlLines(scan, chunk)
        this.deps.todos.noteTodoLine(task, scan)
        this.deps.board.noteBoardLines(task, scan)
        check()
      },
      turn: (text) => {
        this.deps.emit({ kind: 'assistant', taskId: task.request.id, text })
        scan.assistant = (`${scan.assistant}\n${text}`).slice(-SCAN_WINDOW)
        scan.output = (`${scan.output}\n${text}`).slice(-SCAN_WINDOW)
        appendControlLines(scan, `${text}\n`)
        this.deps.todos.noteTodoLine(task, scan)
        this.deps.board.noteBoardLines(task, scan)
        check()
      },
      tool: (event) => {
        if (event.state === 'running' && isDelegateToolName(event.name)) task.delegateToolIds.push(event.toolId)
        const auto = task.runAutoApproves && needsApproval(event.name)
        this.deps.emit({ kind: 'tool', taskId: task.request.id, ...event, ...(auto ? { auto } : {}) })
        scan.toolNames.push(event.name)
        if (!isAgentTodoToolName(event.name)) scan.workCalls += 1
        // Codex sometimes only fills command on item.completed; accept either.
        if (event.detail && isShellToolName(event.name) && event.state !== 'error') {
          scan.shellInvocations.push(event.detail)
        }
        if (event.state === 'done' && isWriteToolName(event.name)) {
          noteWrite(scan, event.detail)
          task.mandatoryOutstanding = true
        }
      },
      question: (questions) => {
        if (!questions.length) return
        scan.questions = questions
        if (!scan.questionId) {
          task.questionSeq += 1
          scan.questionId = `${task.request.id}:q${task.questionSeq}`
        }
        task.pendingQuestions = { requestId: scan.questionId, questions }
        this.deps.emit({
          kind: 'question',
          taskId: task.request.id,
          requestId: scan.questionId,
          questions
        })
        this.deps.life.status(task, 'asking', 0, 'Waiting for your answers')
        if (task.process?.pid) killPidTree(task.process.pid)
      },
      noise: (chunk) => {
        scan.output = (scan.output + chunk).slice(-SCAN_WINDOW)
        scan.noise = (scan.noise + chunk).slice(-SCAN_WINDOW)
        check()
      }
    }
  }

  private async loadCustomInstructions(task: Task): Promise<void> {
    if (!this.deps.promptStore) return
    task.customInstructions = await this.deps.promptStore.activeBlock(task.request.checkout).catch(() => '')
  }

  /**
   * Questions reach us either scanned from the stream or as a marker in the
   * final text. Returns null when the turn asked nothing.
   */
  private questionsAfterRun(
    task: Task,
    attempt: number,
    scan: CycleScan
  ): CycleAttemptResult | null {
    const marked = scan.questions ? null : parseQuestionsMarker(scan.control)
    if (marked && 'error' in marked) {
      return {
        kind: 'retry',
        opening: continued(`Farol could not show your questions because ${marked.error}`)
      }
    }
    const questions = scan.questions ?? (marked && 'questions' in marked ? marked.questions : undefined)
    if (!questions?.length) return null
    this.deps.life.pauseForQuestions(task, attempt, questions, scan.questionId)
    return { kind: 'done' }
  }

  private async cycleAfterRun(
    task: Task,
    attempt: number,
    scan: CycleScan,
    code: number,
    opening: Opening
  ): Promise<CycleAttemptResult> {
    if (task.cancelled) {
      this.deps.life.settleCancel(task)
      return { kind: 'done' }
    }
    this.deps.todos.endTodos(task, scan)
    this.deps.board.endBoard(task, scan)
    this.deps.sessions.applyHandoff(task, scan.control)
    const asked = this.questionsAfterRun(task, attempt, scan)
    if (asked) return asked
    // Agent prose can quote a provider banner (a plan about retries, say), so the
    // full output counts only once the run has failed.
    const exitReason = code !== 0 && !scan.blocked ? providerFailure(scan.output) : null
    if (exitReason) {
      scan.blocked = exitReason
      scan.blockedByProvider = true
    }
    if (this.deps.sessions.abandonResume(task, scan, code)) return { kind: 'retry', opening, rewindAttempt: true }
    if (scan.blocked) return this.cycleAfterBlocked(task, attempt, scan, scan.blocked, opening)
    if (code !== 0) {
      if (await this.deps.retries.shouldRetryAfterError(task, attempt, `exit code ${code}`)) {
        return { kind: 'retry', opening, rewindAttempt: true }
      }
      this.deps.life.finishOrContinue(task, attempt, 'needs-attention', `Agent exited with code ${code}`)
      return { kind: 'done' }
    }
    task.sameModelAttempts = 0
    return this.deps.validation.finishCycleAttempt(task, attempt, scan)
  }

  /**
   * A run that stopped on a blocker. A provider failure retries the same model first (up to
   * SAME_MODEL_RETRIES), then the next rung down the chain; nothing was produced to repair, so the
   * attempt counter does not move either way. A usage limit (a spent quota) skips the same-model
   * retries: no backoff clears it.
   */
  private async cycleAfterBlocked(
    task: Task,
    attempt: number,
    scan: CycleScan,
    blocked: string,
    opening: Opening
  ): Promise<CycleAttemptResult> {
    const limit = scan.blockedByProvider ? usageLimit(`${scan.noise}\n${scan.output}`) : null
    const reason = limit?.resetsAt ? `${blocked} (resets ${new Date(limit.resetsAt).toLocaleString()})` : blocked
    if (scan.blockedByProvider && (await this.deps.retries.shouldRetryAfterError(task, attempt, reason, !!limit))) {
      return { kind: 'retry', opening, rewindAttempt: true }
    }
    // A follow-up may already be queued with a switched provider (e.g. after
    // a usage limit). Surface the stop, then continue that message.
    this.deps.life.finishOrContinue(task, attempt, 'needs-attention', `Agent stopped: ${reason}`)
    return { kind: 'done' }
  }

  private async runCycleAttempt(
    task: Task,
    opening: Opening,
    attempt: number
  ): Promise<CycleAttemptResult> {
    const [status, message] = attemptStatus(attempt, task.todoClosing !== undefined)
    this.deps.life.status(task, status, attempt, message)
    // Decided per run: a fallback or a provider switch since the opening was
    // chosen means this CLI has no session and needs the rebuilt history.
    const resume = resumableSession(task.context, cliFor(task.request.provider, openRouterAgent()), task.request.cwd)
    const lead = openingLead(task, opening, resume !== undefined)
    const supplement = standingSupplement(task, resume !== undefined, this.deps.offers)
    // What the agent said, which is what the markers are read from, and
    // everything it printed, which is where provider failures show up.
    const scan: CycleScan = {
      resumed: resume !== undefined,
      assistant: '',
      buffer: '',
      fenced: false,
      control: '',
      output: '',
      noise: '',
      blocked: null,
      blockedByProvider: false,
      shellInvocations: [],
      filesChanged: false,
      changedTargets: [],
      toolNames: [],
      controlSeen: 0,
      todoSaves: Promise.resolve(),
      boardSeen: 0,
      boardSaves: Promise.resolve(),
      boardChanges: [],
      boardErrors: [],
      workCalls: 0
    }
    const policy = await resolveToolPolicy(task, opening.text, attempt)
    task.runAutoApproves = this.deps.approvals.autoApproves(task, task.request.provider)
    // Only the chat agent on Claude in Build loads them (agentCommand), so only then may their tools be approved.
    const loads = task.request.provider === 'claude' && task.request.mode !== 'plan'
    task.developerMcp = loads ? await this.deps.managed?.developerMcp?.read(task.request.cwd, task.abort.signal, task.request.id) : undefined
    const clause = toolPolicyPrompt(policy)
    const instructions = clause ? `${supplement}\n\n${clause}` : supplement
    const separate = task.request.provider === 'claude'
    const effective = separate ? lead : `${lead}\n${instructions}`
    const sink = this.cycleSink(task, scan)
    task.activeScan = scan
    task.delegateToolIds = []
    const epoch = task.askEpoch
    const before = task.turnBefore ?? (await this.turnCapture(task))?.tree
    task.turnBefore = undefined
    const { provider, model } = task.request
    const session: AgentSessionIo = {
      ...(resume ? { resume } : {}),
      ...(separate ? { appendSystemPrompt: instructions } : {}),
      onSession: (id) => this.deps.sessions.recordSession(task, provider, id),
      onUsage: (usage) => this.deps.sessions.recordUsage(task, provider, model, usage)
    }
    const code = this.deps.executor
      ? await this.deps.executor(task.request, effective, sink.text, sink.tool, session)
      : await this.deps.launcher.runAgent(task, effective, sink, {
          tools: policy.nativeTools,
          session
        })
    observeTools(task, policy, scan.toolNames, attempt)
    await this.deps.todos.drainTodos(task, scan)
    await this.deps.board.drainBoard(task, scan)
    // The drains flushed a last line that had no newline; it may be the agent's stop.
    scan.blocked ??= blockedReason(scan.control)
    if (task.askEpoch !== epoch) return { kind: 'done' }
    await this.noteTreeChange(task, scan, before)
    return await this.cycleAfterRun(task, attempt, scan, code, opening)
  }

  /** The working copy at the start or end of a Build turn; undefined in Plan mode or outside git. */
  private async turnCapture(task: Task, turn = task.turn): Promise<Capture | undefined> {
    if (!turn || turn.mode === 'plan') return undefined
    return captureLimited(turn.cwd, CHECKPOINT_MAX_FILE_BYTES).catch(() => undefined)
  }

  /**
   * A turn that changed the working copy, however it wrote — an edit tool, `sed -i`, a formatter —
   * changed files: mandatory pipelines must run, and Jev sees the changed paths.
   */
  private async noteTreeChange(task: Task, scan: CycleScan, before: string | undefined): Promise<void> {
    if (!before) return
    const cwd = task.request.cwd
    const after = (await this.turnCapture(task))?.tree
    if (!after || !turnChangedFiles(false, before, after)) return
    task.validatedTree = after
    scan.filesChanged = true
    task.mandatoryOutstanding = true
    for (const target of await changedPaths(cwd, before, after).catch(() => [])) {
      task.turnFiles.add(target)
      if (!scan.changedTargets.includes(target)) scan.changedTargets.push(target)
    }
  }

  private handleCycleError(task: Task, attempt: number, error: unknown): void {
    if (task.cancelled) {
      this.deps.life.settleCancel(task)
      return
    }
    task.running = false
    if (task.process?.pid) killPidTree(task.process.pid)
    killSubagents(task)
    this.deps.approvals.expireApprovals(task)
    this.deps.life.status(
      task,
      'failed',
      attempt,
      `Agent stopped: ${errorMessage(error)}`
    )
    this.deps.life.releaseIfDisposed(task)
  }

  /**
   * A chat that runs in this checkout while this turn does may write files too, and a snapshot cannot
   * tell whose: the turn's files, and an agent commit of them, are then in doubt. Both chats are
   * marked, whichever began first.
   */
  private markSharedCheckout(task: Task, turn: TurnContext): void {
    task.sharedCheckout = false
    for (const other of this.deps.tasks.values()) {
      if (other === task || !other.running || other.turn?.repository !== turn.repository) continue
      task.sharedCheckout = true
      other.sharedCheckout = true
    }
  }

  /** One user message, with a setup failure ending the task as a failed run instead of escaping unhandled. */
  async cycle(task: Task, first: Opening): Promise<void> {
    try {
      await this.runCycle(task, first)
    } catch (error) {
      this.handleCycleError(task, 0, error)
    }
  }

  /** Checkpoint the files before the message runs and after it ends, around the attempts. */
  private async runCycle(task: Task, first: Opening): Promise<void> {
    const request = task.request
    const cwd = (await realPath(request.cwd)) ?? path.resolve(request.cwd)
    const turn: TurnContext = Object.freeze({
      cwd,
      checkout: (await realPath(request.checkout)) ?? path.resolve(request.checkout),
      repository: (await repoRoot(cwd).catch(() => undefined)) ?? cwd,
      mode: normalizeMode(request.mode),
      head: await headIdentity(cwd)
    })
    task.turn = turn
    task.request = { ...request, cwd: turn.cwd, checkout: turn.checkout }
    task.turnFiles.clear()
    task.validatedTree = undefined
    await task.turnEnded
    task.turnBranch = await this.deps.gitActions?.branch(turn.cwd).catch(() => undefined)
    this.markSharedCheckout(task, turn)
    const before = await this.turnCapture(task)
    task.turnBefore = before?.tree
    task.turnNumber = undefined
    const record = before ? startTurn(turn.cwd, task.request.id, before, turnPreview(first.text)) : undefined
    void record?.started.then((number) => {
      if (task.turn === turn) task.turnNumber = number
      this.deps.emit({ kind: 'turns', taskId: task.request.id })
    })
    try {
      await this.runAttempts(task, first)
    } finally {
      if (task.turn === turn) {
        task.turnBefore = undefined
        task.turnNumber = undefined
      }
      if (record) task.turnEnded = this.endTurn(task, record, turn).catch(() => undefined)
    }
  }

  /** Off the agent's path: the end snapshot and the writes happen after the chat has moved on. */
  private async endTurn(task: Task, record: TurnRecord, turn: TurnContext): Promise<void> {
    const after = await this.turnCapture(task, turn)
    // A cleared chat has released its checkpoints; writing now would bring them back.
    if (task.disposeWhenIdle) return
    const done = await record.finish(after, task.request.checkpointLimit)
    this.deps.emit({
      kind: 'turns',
      taskId: task.request.id,
      ...(done ? { finished: { turn: done.turn, fileCount: done.fileCount } } : {})
    })
  }

  private async runAttempts(task: Task, first: Opening): Promise<void> {
    const maxAttempts = maxAttemptsFor(task.request)
    let opening = first
    let attempt = 0
    let gitReads = 0
    task.resumeAbandoned = false
    this.deps.todos.beginRequest(task)
    // Fresh cycle → fresh tool ask; within the cycle, same-attempt retries remap.
    task.toolSelection = undefined
    task.toolSelectionAttempt = undefined
    try {
      for (attempt = 1; attempt <= maxAttempts && !task.cancelled; attempt++) {
        await this.deps.todos.loadTodos(task)
        await this.deps.board.loadBoard(task)
        await this.loadCustomInstructions(task)
        await this.deps.git.loadGitEnabled(task)
        const result = await this.runCycleAttempt(task, opening, attempt)
        if (result.kind === 'done') return
        opening = result.opening
        if (result.gitRead && ++gitReads > MAX_GIT_READS) {
          this.deps.life.finishOrContinue(task, attempt, 'needs-attention', 'Git read limit reached for this turn')
          return
        }
        if (result.rewindAttempt || result.gitRead) attempt--
      }

      if (task.cancelled) {
        this.deps.life.settleCancel(task)
        return
      }
      this.deps.life.finishOrContinue(task, maxAttempts, 'needs-attention', `Validation still fails after ${maxAttempts} attempts`)
    } catch (error) {
      this.handleCycleError(task, attempt, error)
    }
  }

}
