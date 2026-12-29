import { pipelineSelectionState } from '../shared/jev'
import { mandatoryOptOutError, mandatoryPipelines, mergeWithMandatory } from '../shared/mandatory'
import { FINISHED_PLAN, isFinishedPlan, PIPELINES_MARKER, QUESTIONS_MARKER } from '../shared/questions'
import type { Pipeline, PipelineRunResult } from '../shared/types'
import type { AgentGitRequests } from './agent-git-requests'
import type { AgentLifecycle } from './agent-lifecycle'
import { catalogShellBypassError, parsePipelineIds, selectedPipelines } from './agent-pipeline-selection'
import { continued, type CycleAttemptResult, type CycleScan, type PipelineActivity, type Task } from './agent-task'
import type { AgentTodos } from './agent-todos'
import { selectPipelines } from './jev'

export interface ValidationRunner {
  run(
    pipeline: Pipeline,
    cwd: string,
    branch: string,
    origin: 'managed-agent',
    signal?: AbortSignal
  ): Promise<PipelineRunResult>
}

const DEFAULT_MAX_ATTEMPTS = 5

export function maxAttemptsFor(request: { maxAttempts?: number }): number {
  return Math.max(1, Math.min(20, request.maxAttempts ?? DEFAULT_MAX_ATTEMPTS))
}

/** Cap pipeline activity retained for prompt context. */
const MAX_PIPELINE_RUNS = 40

function failureContext(pipeline: Pipeline, result: PipelineRunResult): string {
  const failed = result.steps.filter((step) => !step.ok && !step.skipped)
  const detail = failed
    .map((step) => {
      const output = step.output.trim()
      return `Step ${step.nodeId} exited ${step.code}.${output ? `\n${output}` : ''}`
    })
    .join('\n\n')
  return `${pipeline.name} failed.${detail ? `\n${detail}` : ''}`
}

function repairPromptOpening(
  attempt: number,
  maxAttempts: number,
  failures: { pipeline: Pipeline; result: PipelineRunResult }[],
  guidance: string
): string {
  return [
    `Farol validation attempt ${attempt} of ${maxAttempts} failed. Fix the code, then finish so Farol can validate again. ${maxAttempts - attempt} attempt${maxAttempts - attempt === 1 ? '' : 's'} left; if validation still fails after that, Farol stops and hands the chat back to the developer.`,
    `Follow the failure report's Verify section: select the same pipelines again via ${PIPELINES_MARKER} so Farol re-runs them.`,
    ...failures.flatMap(({ pipeline, result }) => [
      result.reportPath ? `Read the full failure report at ${result.reportPath}.` : '',
      failureContext(pipeline, result)
    ]),
    guidance ? `Additional user guidance:\n${guidance}` : ''
  ]
    .filter(Boolean)
    .join('\n\n')
}

function activityStatus(result: PipelineRunResult): PipelineActivity['status'] {
  if (result.cancelled) return 'cancelled'
  return result.ok ? 'passed' : 'failed'
}

/** How the validation of one attempt ended. */
export type ValidationOutcome =
  | { kind: 'cancelled' }
  | { kind: 'stopped' }
  | { kind: 'passed' }
  | { kind: 'failed'; failures: { pipeline: Pipeline; result: PipelineRunResult }[] }

/** What validating a turn needs from the rest of the controller. */
export interface AgentValidationDeps {
  runner: ValidationRunner
  /** The pipelines a chat holds, under the same ids, as saved now: the developer may have edited them since the message. */
  savedPipelines?: (held: Pipeline[]) => Promise<Pipeline[]>
  life: Pick<AgentLifecycle, 'status' | 'pipelineStatus' | 'finishOrContinue' | 'settleCancel' | 'releaseIfDisposed'>
  todos: Pick<AgentTodos, 'checkTodos'>
  git: Pick<AgentGitRequests, 'performGitActions'>
}

/** The end of an attempt that ran cleanly: the pipelines the agent selected, their runs, and what a failure sends back. */
export class AgentValidation {
  constructor(private deps: AgentValidationDeps) {}

  private async runValidationPipelines(
    task: Task,
    pipelines: Pipeline[],
    attempt: number
  ): Promise<ValidationOutcome> {
    const failures: { pipeline: Pipeline; result: PipelineRunResult }[] = []
    // The chat may have started on another branch: a run is shown under the branch it checks.
    const branch = task.turnBranch ?? task.request.branch
    for (const pipeline of pipelines) {
      const activity: PipelineActivity = {
        pipelineId: pipeline.id,
        pipelineName: pipeline.name,
        status: 'running',
        startedAt: Date.now()
      }
      task.pipelineRuns.push(activity)
      if (task.pipelineRuns.length > MAX_PIPELINE_RUNS) {
        task.pipelineRuns.splice(0, task.pipelineRuns.length - MAX_PIPELINE_RUNS)
      }
      this.deps.life.pipelineStatus(task, activity)
      let result: PipelineRunResult
      try {
        result = await this.deps.runner.run(
          pipeline,
          task.request.cwd,
          branch,
          'managed-agent',
          task.abort.signal
        )
      } catch (error) {
        activity.status = 'failed'
        activity.finishedAt = Date.now()
        activity.durationMs = activity.finishedAt - activity.startedAt
        activity.runId ??= `error:${activity.startedAt}`
        this.deps.life.pipelineStatus(task, activity)
        throw error
      }
      activity.status = activityStatus(result)
      activity.finishedAt = Date.now()
      activity.durationMs = activity.finishedAt - activity.startedAt
      activity.runId = result.runId
      this.deps.life.pipelineStatus(task, activity)
      if (task.cancelled) return { kind: 'cancelled' }
      if (result.cancelled) {
        task.running = false
        this.deps.life.status(task, 'needs-attention', attempt, 'Validation stopped unexpectedly')
        this.deps.life.releaseIfDisposed(task)
        return { kind: 'stopped' }
      }
      if (!result.ok) failures.push({ pipeline, result })
    }
    if (!failures.length) return { kind: 'passed' }
    return { kind: 'failed', failures }
  }

  private completeCycle(task: Task, attempt: number, message: string): CycleAttemptResult {
    if (!task.guidance.length) {
      const closing = this.deps.todos.checkTodos(task, message)
      if (closing) return closing
    }
    this.deps.life.finishOrContinue(task, attempt, 'completed', task.todoClosing ?? message)
    return { kind: 'done' }
  }

  /**
   * The request holds the pipelines as they were at the last user message, but the user can edit one (say,
   * switch it from remote to this machine) while fixes and validation cycles go on. Run what is saved now.
   */
  private async refreshPipelines(task: Task): Promise<void> {
    if (!this.deps.savedPipelines) return
    const saved = new Map((await this.deps.savedPipelines(task.request.pipelines)).map((pipeline) => [pipeline.id, pipeline]))
    task.request.pipelines = task.request.pipelines.map((pipeline) => {
      // One that is no longer found, for example because its project closed, stays as the chat holds it.
      const next = saved.get(pipeline.id)
      return next?.nodes.length ? next : pipeline
    })
  }

  /** Pick pipelines from the agent's marker and run them, or retry if invalid. */
  async finishCycleAttempt(
    task: Task,
    attempt: number,
    scan: CycleScan
  ): Promise<CycleAttemptResult> {
    if (task.request.mode === 'plan') return this.finishPlanCycleAttempt(task, attempt, scan)
    await this.refreshPipelines(task)
    const selection = selectedPipelines(scan.control, task.request.pipelines)
    const retryInvalid = (reason: string): CycleAttemptResult => ({
      kind: 'retry',
      opening: continued(`Farol could not validate because ${reason}`)
    })
    if (selection.error) {
      return retryInvalid(`your pipeline selection was invalid: ${selection.error}`)
    }

    const bypass = catalogShellBypassError(
      scan.shellInvocations,
      task.request.pipelines,
      selection.pipelines
    )
    if (bypass) return retryInvalid(`you bypassed pipelines: ${bypass}`)

    const mustRunMandatory = scan.filesChanged || task.mandatoryOutstanding
    const mandatoryBypass = mandatoryOptOutError(
      task.request.pipelines,
      selection.pipelines,
      mustRunMandatory
    )
    if (mandatoryBypass) return retryInvalid(`you skipped mandatory pipelines: ${mandatoryBypass}`)

    // Jev may only add to what the agent already picked, never drop from it —
    // it has no say when there is nothing to validate (no file change, no
    // outstanding mandatory retry).
    const advised = mustRunMandatory
      ? await this.jevAdvisedPipelines(task, scan, selection.pipelines, attempt)
      : []
    const withJev = advised.length ? [...selection.pipelines, ...advised] : selection.pipelines

    const pipelines = mustRunMandatory
      ? mergeWithMandatory(task.request.pipelines, withJev)
      : withJev.filter((pipeline) => pipeline.mandatory !== true)

    // Mandatory pipelines do not run unless files changed (or a previous
    // mandatory run is still waiting to pass).
    if (!pipelines.length) return this.completeWithGit(task, attempt, scan, 'No validation needed')

    const names = pipelines.map((pipeline) => pipeline.name).join(', ')
    this.deps.life.status(task, 'validating', attempt, `Running ${names}`)
    const outcome = await this.runValidationPipelines(task, pipelines, attempt)
    return this.handleValidationOutcome(task, attempt, scan, outcome, names)
  }

  /**
   * The turn is validated: perform the Git actions the agent asked for, then finish. A hook
   * pipeline that blocks one is a failure for the agent to repair, like a failed validation.
   */
  private async completeWithGit(
    task: Task,
    attempt: number,
    scan: CycleScan,
    message: string
  ): Promise<CycleAttemptResult> {
    const repair = await this.deps.git.performGitActions(task, scan)
    if (task.cancelled) {
      this.deps.life.settleCancel(task)
      return { kind: 'done' }
    }
    return repair ? { kind: 'retry', opening: continued(repair.message), gitRead: repair.read } : this.completeCycle(task, attempt, message)
  }

  private async handleValidationOutcome(
    task: Task,
    attempt: number,
    scan: CycleScan,
    outcome: ValidationOutcome,
    names: string
  ): Promise<CycleAttemptResult> {
    if (outcome.kind === 'cancelled') {
      this.deps.life.settleCancel(task)
      return { kind: 'done' }
    }
    if (outcome.kind === 'stopped') return { kind: 'done' }
    if (outcome.kind === 'passed') {
      task.mandatoryOutstanding = false
      return this.completeWithGit(task, attempt, scan, `${names} passed`)
    }

    if (outcome.failures.some(({ pipeline }) => pipeline.mandatory === true)) task.mandatoryOutstanding = true
    return {
      kind: 'retry',
      opening: continued(repairPromptOpening(attempt, maxAttemptsFor(task.request), outcome.failures, ''))
    }
  }

  /**
   * Pipelines the agent did not select but Jev is confident belong in this
   * turn's run. Only opted-in (`autoSelectable`) non-mandatory pipelines are
   * offered — Jev is never asked about one the agent (or `mergeWithMandatory`
   * later) already covers. Any failure — no key, a slow gateway, a bad answer
   * — yields `[]`, leaving the agent's own selection exactly as it was.
   */
  private async jevAdvisedPipelines(
    task: Task,
    scan: CycleScan,
    selected: Pipeline[],
    attempt: number
  ): Promise<Pipeline[]> {
    const candidates = task.request.pipelines.filter(
      (pipeline) =>
        pipeline.mandatory !== true &&
        pipeline.autoSelectable === true &&
        !selected.includes(pipeline)
    )
    if (!candidates.length) return []
    const state = pipelineSelectionState({
      task: task.request.prompt,
      assistant: scan.assistant,
      changedTargets: scan.changedTargets,
      selected,
      mandatory: mandatoryPipelines(task.request.pipelines)
    })
    const ids = await selectPipelines(candidates, state, { attempt })
    return candidates.filter((pipeline) => ids?.includes(pipeline.id))
  }

  /** Plan permits Git reads and never runs validation or Git writes. */
  private async finishPlanCycleAttempt(task: Task, attempt: number, scan: CycleScan): Promise<CycleAttemptResult> {
    const result = await this.deps.git.performGitActions(task, scan)
    if (task.cancelled) {
      this.deps.life.settleCancel(task)
      return { kind: 'done' }
    }
    if (result) return { kind: 'retry', opening: continued(result.message), gitRead: result.read }
    if (isFinishedPlan(scan.assistant)) {
      return this.completeCycle(task, attempt, 'Plan ready to execute')
    }
    const marker = parsePipelineIds(scan.control)
    if ('error' in marker) {
      return {
        kind: 'retry',
        opening: continued(
          `End this Plan response with ${FINISHED_PLAN}, ${QUESTIONS_MARKER} if you need a decision, or ${PIPELINES_MARKER} [] when it is not yet a finished plan.`
        )
      }
    }
    return this.completeCycle(task, attempt, 'Plan response complete')
  }

}
