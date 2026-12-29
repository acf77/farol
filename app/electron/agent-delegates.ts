import { aiSelectionLabel, needsFarolSandbox } from '../shared/ai'
import { applyStep, delegateRefusal, needsCopies } from '../shared/delegate-policy'
import { errorMessage } from '../shared/jev'
import { isWriteToolName } from '../shared/mandatory'
import { SUBAGENT_DEADLINE_HOURS } from '../shared/mcp-config'
import type { AgentTaskEvent, AiProvider } from '../shared/types'
import { needsApproval, type AgentApprovals } from './agent-approvals'
import {
  delegateCard,
  delegateFailure,
  delegateResult,
  delegateTasks,
  reverseRun,
  subagentChangeRefusal,
  treeChanges,
  undoNote,
  type SubagentRun,
  type SubagentTask
} from './agent-delegate-runs'
import type { AgentLauncher } from './agent-launch'
import type { DelegateRun } from './agent-records'
import { headIdentity, noteWrite, SCAN_WINDOW, type AgentExecutor, type AgentSink, type Task } from './agent-task'
import type { AgentRestores } from './agent-turn-restore'
import { checkoutLocked, trackWork } from './checkout-lock'
import { applyChange, captureTree, pinTree, treeDiff } from './delegate-snapshot'
import { alone } from './git'
import { killPidTree } from './kill'
import { openRouterAgent } from './openrouter-agent'
import { canConfine, confinementFor, protectedFolders } from './subagent-sandbox'
import { addSubagentWorktree, intactWorktree, removeSubagentWorktree } from './subagent-worktree'

/** The longest one delegate call may run its subagents before Farol kills their process groups. */
const SUBAGENT_DEADLINE_MS = SUBAGENT_DEADLINE_HOURS * 60 * 60 * 1000

/** Stop every subagent of the chat: each has its own process group. */
export function killSubagents(task: Task): void {
  for (const { proc } of task.subagents.values()) if (proc?.pid) killPidTree(proc.pid)
}

/** What the subagents of a chat need from the rest of the controller. */
export interface AgentDelegateDeps {
  tasks: ReadonlyMap<string, Task>
  emit(event: AgentTaskEvent): void
  /** Stands in for the CLI launch in tests. */
  executor?: AgentExecutor
  launcher: Pick<AgentLauncher, 'runAgent'>
  approvals: Pick<AgentApprovals, 'autoApproves'>
  restores: Pick<AgentRestores, 'claimRestore' | 'settleTurnEnds' | 'release'>
}

/** The subagents of a chat: running a `delegate` call, bringing their changes back, and undoing a run. */
export class AgentDelegates {
  constructor(private deps: AgentDelegateDeps) {}

  /**
   * Run the subagents of the agent's `delegate` or `delegate_many` call and resolve with what they
   * did. The agent is blocked on the call meanwhile. A lone subagent has the checkout to itself;
   * several, in Build mode, each work in a private copy of it, and Farol applies their changes to
   * the checkout once all have ended. `signal` aborts when the asking agent goes away.
   */
  async delegate(
    taskId: string,
    ask: { tasks: unknown },
    signal?: AbortSignal
  ): Promise<{ ok: true; text: string; failed: boolean } | { ok: false; message: string }> {
    const task = this.deps.tasks.get(taskId)
    const parentToolId = task?.delegateToolIds.shift()
    const tasks = delegateTasks(ask.tasks)
    const refusal = delegateRefusal(
      {
        running: !!task?.running && !task.cancelled,
        plan: task?.request.mode === 'plan',
        delegating: !!task?.delegating,
        canConfine: canConfine()
      },
      tasks?.map((item) => item.provider),
      (provider) => needsFarolSandbox(provider, openRouterAgent())
    )
    if (refusal || !task || !tasks) return { ok: false, message: refusal ?? 'Unavailable.' }

    task.delegating = true
    try {
      const stop = signal ? AbortSignal.any([task.abort.signal, signal]) : task.abort.signal
      return await this.runSubagents(task, tasks, parentToolId, stop)
    } finally {
      task.delegating = false
    }
  }

  private async runSubagents(
    task: Task,
    tasks: SubagentTask[],
    parentToolId: string | undefined,
    signal: AbortSignal
  ): Promise<{ ok: true; text: string; failed: boolean } | { ok: false; message: string }> {
    const cwd = task.request.cwd
    const before = await captureTree(cwd, false, signal).catch(() => undefined)
    if (signal.aborted) return { ok: false, message: 'Stopped before the subagents began.' }
    const copies = needsCopies(task.request.mode === 'plan', tasks.map((item) => item.provider))
    if (copies && !before) {
      return {
        ok: false,
        message:
          'Subagents that run at the same time, or on a provider other than Claude, need a Git checkout. Call delegate for one Claude task at a time.'
      }
    }
    const copyFrom = copies ? before : undefined
    const isolate = copyFrom !== undefined
    const runs = this.newRuns(task, tasks, parentToolId, isolate)
    try {
      if (copyFrom) {
        const failure = await this.copyForRuns(cwd, copyFrom, runs, signal)
        if (failure) return { ok: false, message: failure }
      }
      for (const run of runs) this.deps.emit({ ...run.card, state: 'running' })
      await this.runAll(task, runs, isolate, signal)
      await this.endRuns(task, runs, before, isolate, signal)
      return { ok: true, ...delegateResult(runs) }
    } finally {
      await Promise.all(runs.flatMap((run) => (run.copy ? [removeSubagentWorktree(cwd, run.copy.root)] : [])))
    }
  }

  /** One run for each task, in the chat's folder until it is given a private copy. */
  private newRuns(task: Task, tasks: SubagentTask[], parentToolId: string | undefined, isolate: boolean): SubagentRun[] {
    const ids = tasks.map(() => `${task.request.id}:d${++task.delegateSeq}`)
    const batchId = ids.length > 1 ? ids[0] : undefined
    return tasks.map((item, i) => {
      const who = { id: ids[i], item, provider: item.provider as AiProvider, model: item.model }
      return {
        ...who,
        card: delegateCard(task, who, { parentToolId, batchId }),
        cwd: task.request.cwd,
        said: '',
        lastTurn: '',
        diagnostics: '',
        code: 1,
        diffStat: '',
        applied: !isolate
      }
    })
  }

  /** Run every subagent at the same time. Stop, the asking agent going away, or the deadline ends them all. */
  private async runAll(task: Task, runs: SubagentRun[], isolate: boolean, signal: AbortSignal | undefined): Promise<void> {
    const stop = (): void => killSubagents(task)
    const deadline = setTimeout(() => {
      for (const run of runs) run.diagnostics = `${run.diagnostics}\nStopped: the subagents ran longer than ${SUBAGENT_DEADLINE_MS / 60000} minutes.`
      stop()
    }, SUBAGENT_DEADLINE_MS)
    signal?.addEventListener('abort', stop)
    try {
      await Promise.all(runs.map((run) => this.runSubagent(task, run, isolate, signal)))
    } finally {
      clearTimeout(deadline)
      signal?.removeEventListener('abort', stop)
    }
  }

  /** Give each run a private copy of the project as it stands now. Returns why that failed; the caller removes the copies. */
  private async copyForRuns(cwd: string, before: string, runs: SubagentRun[], signal: AbortSignal): Promise<string | undefined> {
    try {
      const confine = (run: SubagentRun): boolean => needsFarolSandbox(run.provider, openRouterAgent())
      const protect = runs.some(confine) ? await protectedFolders(cwd, signal) : []
      for (const run of runs) {
        const copy = await addSubagentWorktree(cwd, before, run.id, signal)
        run.copy = copy
        run.cwd = copy.cwd
        if (run.provider === 'codex' && copy.cwd !== copy.root) {
          return 'Codex cannot be confined to a project subfolder. Open the repository root or use another provider.'
        }
        if (confine(run)) run.sandbox = await confinementFor(protect, copy.cwd)
        signal.throwIfAborted()
      }
    } catch (error) {
      if (signal.aborted) return 'Stopped before the subagents began.'
      return `Could not make a private copy of the project for the subagents: ${errorMessage(error)}`
    }
    return undefined
  }

  /** Run one subagent to its end. Its words and tool calls go to its card. */
  private async runSubagent(task: Task, run: SubagentRun, isolated: boolean, signal: AbortSignal | undefined): Promise<void> {
    if (task.cancelled || signal?.aborted) return
    const { id, provider, model, cwd } = run
    task.subagents.set(id, { provider, cwd, proc: null })
    const sink = this.delegateSink(task, run, this.deps.approvals.autoApproves(task, provider), !isolated)
    try {
      const prompt = this.delegatePrompt(task, run, isolated)
      run.code = this.deps.executor
        ? await this.deps.executor({ ...task.request, provider, model, cwd }, prompt, sink.text, sink.tool)
        : await this.deps.launcher.runAgent(task, prompt, sink, { child: { provider, model, delegateId: id, cwd, sandbox: run.sandbox } })
    } catch (error) {
      run.diagnostics = `${run.diagnostics}\n${errorMessage(error)}`
    } finally {
      task.subagents.delete(id)
    }
  }

  /**
   * Read how each run ended, apply what the isolated ones changed to the checkout, and show every outcome on
   * its card. `stopped` is asked when its answer is used, because a Stop can land while the snapshots are taken.
   */
  private async endRuns(
    task: Task,
    runs: SubagentRun[],
    before: string | undefined,
    isolate: boolean,
    signal: AbortSignal
  ): Promise<void> {
    const stopped = (): boolean => signal.aborted
    for (const run of runs) await this.readRunChanges(run, before, signal)
    for (const run of runs) run.message ??= delegateFailure(aiSelectionLabel(run.provider, run.model), run, stopped())
    if (isolate && before) await this.applyOnTurn(task, before, runs, stopped)
    for (const run of runs) {
      if (stopped() && !run.message) run.message = 'Stopped before reporting its result.'
      await this.reportRun(task, run, before)
    }
  }

  private async readRunChanges(run: SubagentRun, before: string | undefined, signal: AbortSignal): Promise<void> {
    if (signal.aborted) {
      run.message = 'Stopped before it finished.'
      return
    }
    if (run.copy && !(await intactWorktree(run.copy))) {
      run.message = 'The private copy Git file changed. Its changes were not read or applied.'
      return
    }
    const { after, diffStat } = await treeChanges(run.copy?.root ?? run.cwd, before, !!run.copy, signal)
    run.after = after
    run.diffStat = diffStat
    if (signal.aborted) {
      run.message = 'Stopped before it finished.'
      return
    }
    if (run.copy && before && (!after || (before !== after && !diffStat))) {
      run.message = 'Could not read the private copy changes. Nothing was applied.'
    }
  }

  private reportRun(task: Task, run: SubagentRun, before: string | undefined): Promise<void> {
    return this.reportDelegate(task, run.id, run.card, {
      state: run.message ? 'error' : 'done',
      diffStat: run.applied ? run.diffStat : '',
      message: run.message,
      before,
      after: run.applied ? run.after : undefined
    })
  }

  private async applyOnTurn(task: Task, before: string, runs: SubagentRun[], stopped: () => boolean): Promise<void> {
    const cwd = task.request.cwd
    await trackWork(cwd, alone(cwd, async () => {
      const head = await headIdentity(cwd)
      if (!task.turn?.head || head !== task.turn.head || checkoutLocked(cwd)) {
        for (const run of runs) run.message ??= 'The checkout changed or its branch could not be verified. Nothing was applied.'
        return
      }
      await this.applyRuns(cwd, before, runs, stopped)
    }))
  }

  /**
   * Apply what each isolated run changed to the checkout, in task order. A run that failed is left out, and
   * so is one whose changes do not apply cleanly, or that Stop came before: whole, so that none is half done.
   */
  private async applyRuns(cwd: string, before: string, runs: SubagentRun[], stopped: () => boolean): Promise<void> {
    for (const run of runs) {
      const step = applyStep(run, stopped())
      if (step === 'stopped') run.message ??= 'Stopped before its changes were applied.'
      else if (step === 'failed') run.message = `${run.message}\nNothing it changed was applied to the checkout.`
      else if (step === 'apply' && run.after) await this.applyRun(cwd, before, run, run.after, stopped)
      else run.applied = true
    }
  }

  /** Apply one run's changes, all or nothing; changes that do not fit are held back, and their diff kept for the agent. */
  private async applyRun(cwd: string, before: string, run: SubagentRun, after: string, stopped: () => boolean): Promise<void> {
    try {
      const refusal = await subagentChangeRefusal(cwd, before, after)
      if (refusal) {
        run.message = refusal
        return
      }
      await applyChange(cwd, before, after, true)
      if (stopped()) {
        run.message = 'Stopped before its changes were applied.'
        return
      }
      await applyChange(cwd, before, after, false, stopped)
      run.applied = true
    } catch (error) {
      if (stopped()) {
        run.message = 'Stopped before its changes were applied.'
        return
      }
      run.message = `Not applied: its changes overlap with edits already in the checkout (${errorMessage(error).split('\n')[0]}).`
      run.held = await treeDiff(cwd, before, after).catch(() => '')
    }
  }

  /** Show how a subagent run ended; a run that changed files can be undone, failed or not, since a crash halfway still left edits. */
  private async reportDelegate(
    task: Task,
    delegateId: string,
    card: DelegateRun['card'],
    end: { state: DelegateRun['state']; diffStat: string; message?: string; before?: string; after?: string }
  ): Promise<void> {
    const { state, diffStat, message, before, after } = end
    const note = message ? { message } : {}
    const undoable =
      !!(before && after && diffStat) &&
      (await this.keepRun(task, delegateId, { card, state, diffStat, ...note, before: before!, after: after! }))
    this.deps.emit({ ...card, state, diffStat, ...note, ...(undoable ? { undoable } : {}) })
  }

  /** Pin a run's snapshots so Undo can use them; false when git would not keep them. */
  private async keepRun(task: Task, delegateId: string, run: DelegateRun): Promise<boolean> {
    try {
      await pinTree(task.request.cwd, task.request.id, delegateId, 'before', run.before)
      await pinTree(task.request.cwd, task.request.id, delegateId, 'after', run.after)
    } catch {
      return false
    }
    task.delegateRuns.set(delegateId, run)
    return true
  }

  /**
   * Undo one subagent run: reverse exactly its changes, keeping later edits
   * that do not overlap. With `restore`, put the whole checkout back to how
   * it was before the run, discarding everything since — the way out when
   * the plain undo would conflict. Only while the chat is idle.
   */
  async undoDelegate(
    taskId: string,
    delegateId: string,
    restore = false
  ): Promise<{ ok: true } | { ok: false; message: string; restoreFiles?: number }> {
    const task = this.deps.tasks.get(taskId)
    const run = task?.delegateRuns.get(delegateId)
    if (!task || !run) return { ok: false, message: 'This subagent run can no longer be undone.' }
    if (task.running) return { ok: false, message: 'Wait for the agent to finish, then undo.' }
    if (run.undone) return { ok: false, message: 'Already undone.' }
    const claim = this.deps.restores.claimRestore(taskId, task.request.cwd, 'undoing')
    if ('refused' in claim) return claim.refused
    try {
      await this.deps.restores.settleTurnEnds(claim.dir)
      const failure = await alone(claim.dir, () => trackWork(claim.dir, reverseRun(claim.dir, run, restore)))
      if (failure) return failure
      this.afterUndo(task, run, restore)
      return { ok: true }
    } finally {
      this.deps.restores.release(claim.dir)
    }
  }

  /** Tell the agent what the developer undid, and mark the runs that are gone: after a restore, the other runs of its call too. */
  private afterUndo(task: Task, run: DelegateRun, restore: boolean): void {
    task.notes.push(undoNote(run, restore))
    const gone = restore ? [...task.delegateRuns.values()].filter((other) => other.before === run.before && !other.undone) : [run]
    for (const other of gone) {
      other.undone = restore ? 'restore' : 'undo'
      this.deps.emit({
        ...other.card,
        state: other.state,
        diffStat: other.diffStat,
        ...(other.message ? { message: other.message } : {}),
        undone: other.undone
      })
    }
  }

  /** Routes a subagent's output to its card and records what it wrote and said. */
  private delegateSink(task: Task, run: SubagentRun, autoApproves: boolean, shared: boolean): AgentSink {
    const taskId = task.request.id
    const delegateId = run.id
    // A private copy's write targets are paths in the copy; the turn's own scan reads the checkout afterwards.
    const scan = shared ? task.activeScan : undefined
    return {
      text: (chunk) => {
        run.said = (run.said + chunk).slice(-SCAN_WINDOW)
        this.deps.emit({ kind: 'output', taskId, chunk, delegateId })
      },
      turn: (text) => {
        run.lastTurn = text
        run.said = `${run.said}\n${text}`.slice(-SCAN_WINDOW)
        this.deps.emit({ kind: 'assistant', taskId, text, delegateId })
      },
      tool: (event) => {
        const auto = autoApproves && needsApproval(event.name)
        this.deps.emit({ kind: 'tool', taskId, ...event, toolId: `${delegateId}:${event.toolId}`, delegateId, ...(auto ? { auto } : {}) })
        if (event.state !== 'done' || !isWriteToolName(event.name)) return
        task.mandatoryOutstanding = true
        if (scan) noteWrite(scan, event.detail)
      },
      // A subagent cannot stop to ask; its prompt says to report open questions instead.
      question: () => undefined,
      noise: (chunk) => {
        run.diagnostics = (run.diagnostics + chunk).slice(-SCAN_WINDOW)
      }
    }
  }

  private delegatePrompt(task: Task, run: SubagentRun, isolated: boolean): string {
    const plan = task.request.mode === 'plan'
    const handoff = task.context.handoff?.trim()
    const { context, task: work } = run.item
    return [
      `You are a subagent. Another coding agent, working in Farol, handed you the task below and is waiting for your result.`,
      `Work only in ${run.cwd}. ${
        isolated
          ? `This is a private copy of the project; nothing outside it is yours to change. Farol applies your changes to the project when you finish, together with those of any other subagent working at the same time in a copy of its own, so change only what your task needs.`
          : `Nobody else edits these files while you run.`
      }`,
      plan
        ? `This is read-only: inspect and report, but do not change project files or modify external systems.`
        : `You may change files as the task needs.`,
      plan
        ? `You have no shell: do not run commands. Report any command that must run to the calling agent.`
        : `You may run shell commands in your folder (never in .git or .farol), with network. Farol still validates your work after you finish.`,
      `Never run Git or GitHub commands, directly or through scripts, code, external tools, or other agents. Do not edit Git metadata. The calling agent commits your work through Farol Git actions.`,
      `You cannot ask the user anything. If something is unclear, make the most reasonable choice and say so, or stop and report what you need.`,
      `Do not run Farol pipelines and do not print Farol control lines (lines starting with FAROL_). The agent that called you decides on validation.`,
      `Finish with a short summary: what you did, what you found, and anything left open. If the task or this environment looks broken (a file the task names is missing, a tool fails without an error, access is refused), say so under Problems, with no secrets or file contents.`,
      `Farol stops a subagent that runs longer than ${SUBAGENT_DEADLINE_HOURS} hours.`,
      handoff ? `\nWhere the chat stands (the calling agent's handoff note):\n${handoff}` : '',
      context ? `\nContext from the calling agent:\n${context}` : '',
      `\nTask:\n${work}`
    ]
      .filter(Boolean)
      .join('\n')
  }

}
