import { GIT_MARKER } from '../shared/control-line'
import {
  formatGitResult,
  GIT_ACTION_NAMES,
  gitActionRefusal,
  gitActionsFrom,
  isGitReadAction,
  type GitAction,
  type GitActionResult
} from '../shared/git-action'
import type { AgentLifecycle } from './agent-lifecycle'
import type { CycleScan, Task } from './agent-task'
import type { GitScope } from './git'

/** How the app performs a Git action a managed Chat asked for with a `FAROL_GIT` line. */
export interface GitActions {
  /** Whether Farol performs agent Git actions on this machine (a Settings switch). */
  enabled(): Promise<boolean>
  /** The branch the checkout in `cwd` is on, or undefined when it is on none. */
  branch(cwd: string): Promise<string | undefined>
  /**
   * `cwd` is the chat's folder as the renderer sent it, so it decides nothing: the app finds the
   * open project that holds the folder, and the action may touch only that repository. `scope` is
   * what the turn's actions hold fixed.
   */
  run(cwd: string, action: GitAction, scope: GitScope): Promise<GitActionResult>
}

/** Replies with Git reads one message may make before Farol stops the turn. */
export const MAX_GIT_READS = 32

/** The Git actions a chat's agent asks for with `FAROL_GIT` lines, performed once its turn is validated. */
export class AgentGitRequests {
  constructor(
    /** Without it, `FAROL_GIT` lines are not offered or acted on. */
    private gitActions: GitActions | undefined,
    private life: Pick<AgentLifecycle, 'pipelineStatus'>
  ) {}

  async loadGitEnabled(task: Task): Promise<void> {
    task.gitEnabled = !!(await this.gitActions?.enabled().catch(() => false))
  }

  /**
   * Perform the turn's `FAROL_GIT` requests in order, stopping at the first that fails. Returns
   * what the agent must fix when a hook pipeline blocked one or a line could not be read; any
   * other refusal is shown in Chat and told to the agent at the start of its next turn.
   * Stop ends the queue: the action in flight finishes, since a commit or push is not safe to
   * tear down halfway, but none that the agent queued after it runs, nor one still waiting for
   * its turn on the checkout. The actions hold to the branch the checkout was on when they began:
   * a branch switch that ran between two of them stops the rest, instead of moving them. A commit
   * holds only files as validation saw them (the scope's tree), and none when another chat shared
   * the checkout, since a snapshot cannot tell whose files are whose.
   */
  async performGitActions(task: Task, scan: CycleScan): Promise<{ message: string; read?: true } | undefined> {
    const { actions, errors } = gitActionsFrom(scan.control)
    if (errors.length) return { message: `Farol could not read a ${GIT_MARKER} line. ${errors.join(' ')} Send it again.` }
    if (!actions.length) return undefined
    const scope: GitScope = {
      taskId: task.request.id,
      branch: task.turnBranch,
      tree: task.validatedTree,
      signal: task.abort.signal
    }
    const reads: string[] = []
    for (const request of actions) {
      if (task.cancelled) return undefined
      task.gitSeq += 1
      const seq = task.gitSeq
      const startedAt = Date.now()
      this.reportGitAction(task, request, seq, startedAt)
      const result = await this.runGitRequest(task, request, scope)
      this.reportGitAction(task, request, seq, startedAt, result)
      if (isGitReadAction(request) && !result.refused) reads.push(formatGitResult(request.action, result))
      if (result.ok) continue
      if (result.hookRun) return { message: `${formatGitResult(request.action, result)}\nFix what it reports, then send the ${GIT_MARKER} line again.` }
      task.notes.push(`Note from Farol: ${formatGitResult(request.action, result)}`)
      break
    }
    return reads.length ? { read: true, message: `${reads.join('\n\n')}\nContinue with these results. Do not repeat completed actions. Request another read only if needed.` } : undefined
  }

  /**
   * One `FAROL_GIT` request. A commit holds the files this turn changed, whatever the line says, and
   * none at all when another chat shared the checkout.
   */
  private async runGitRequest(task: Task, request: GitAction, scope: GitScope): Promise<GitActionResult> {
    const git = this.gitActions
    const turn = task.turn
    const refusal = gitActionRefusal(request, {
      enabled: !!git && task.gitEnabled,
      running: !!turn,
      plan: turn?.mode === 'plan',
      shared: task.sharedCheckout
    })
    if (refusal || !git || !turn) return refusal ?? { ok: false, refused: true, message: 'No Git turn is active.' }
    if (request.action !== 'commit') return git.run(turn.cwd, request, scope)
    return git.run(turn.cwd, { ...request, files: [...task.turnFiles] }, scope)
  }

  /** A Git action shows in Chat as a pipeline run does: running first, then passed or failed. */
  private reportGitAction(task: Task, action: GitAction, seq: number, startedAt: number, result?: GitActionResult): void {
    const finishedAt = Date.now()
    this.life.pipelineStatus(task, {
      pipelineId: `git:${action.action}`,
      pipelineName: `Git ${GIT_ACTION_NAMES[action.action]}`,
      status: !result ? 'running' : result.ok ? 'passed' : 'failed',
      startedAt,
      runId: `git:${task.request.id}:${seq}`,
      ...(result ? { finishedAt, durationMs: finishedAt - startedAt } : {}),
      git: { detail: result ? formatGitResult(action.action, result) : '' }
    })
  }

}
