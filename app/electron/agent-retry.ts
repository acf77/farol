import { aiSelectionLabel, normalizeMode, normalizeModel } from '../shared/ai'
import type { AgentTaskEvent } from '../shared/types'
import { logAgentFailure } from './agent-failure-log'
import type { AgentLifecycle } from './agent-lifecycle'
import type { Task } from './agent-task'
import { backoffWait } from './backoff'

/**
 * Extra tries on the same provider/model after an error before Farol steps
 * down the fallback chain. A rate limit or a flaky exit often clears on its
 * own — falling back on the first hiccup burned through every fallback rung
 * on transient errors, leaving chats "needs-attention" too early.
 */
const SAME_MODEL_RETRIES = 3

/** What a provider-side failure does next: the same model again, the next rung of the fallback chain, or nothing. */
export class AgentRetries {
  constructor(
    private emit: (event: AgentTaskEvent) => void,
    private life: Pick<AgentLifecycle, 'status'>
  ) {}

  /**
   * The current provider/model gets `SAME_MODEL_RETRIES` extra tries after a
   * provider-side error before the fallback chain is consulted. A queued
   * user message takes priority over an automatic retry — returning false
   * here lets `finishOrContinue` drain it instead of silently retrying.
   * Every attempt is logged to disk and waits out a backoff delay first, so
   * a rate limit is not immediately hammered again. A usage limit skips
   * straight to the chain (FarolTurn.dfy's UsageLimitSkipsSameModel).
   */
  async shouldRetryAfterError(task: Task, attempt: number, reason: string, usageLimited = false): Promise<boolean> {
    if (task.guidance.length) return false
    task.sameModelAttempts += 1
    if (!usageLimited && task.sameModelAttempts <= SAME_MODEL_RETRIES) {
      this.life.status(
        task,
        'working',
        attempt,
        `${reason} — retrying with ${aiSelectionLabel(task.request.provider, task.request.model)} (${task.sameModelAttempts}/${SAME_MODEL_RETRIES})`
      )
      logAgentFailure({
        ts: Date.now(),
        taskId: task.request.id,
        attempt,
        provider: task.request.provider,
        model: task.request.model,
        reason,
        outcome: 'retry-same-model',
        sameModelAttempt: task.sameModelAttempts
      })
      await backoffWait(task.sameModelAttempts, task.abort.signal)
      return true
    }
    task.sameModelAttempts = 0
    return this.switchToFallback(task, attempt, reason)
  }

  /**
   * Step down the mode's fallback chain once the same-model retry budget is
   * spent — a missing CLI, a non-zero exit, or a quota/auth banner. The
   * agent's own FAROL_BLOCKED is excluded: that is a judgement about the
   * task, and every other model would reach it too. Returns false once the
   * chain is spent.
   */
  private async switchToFallback(task: Task, attempt: number, reason: string): Promise<boolean> {
    const next = task.fallbacks.shift()
    if (!next) {
      logAgentFailure({
        ts: Date.now(),
        taskId: task.request.id,
        attempt,
        provider: task.request.provider,
        model: task.request.model,
        reason,
        outcome: 'exhausted'
      })
      return false
    }
    const from = aiSelectionLabel(task.request.provider, task.request.model)
    task.request.provider = next.agent
    task.request.model = normalizeModel(next.model)
    task.request.mode = normalizeMode(task.request.mode)
    logAgentFailure({
      ts: Date.now(),
      taskId: task.request.id,
      attempt,
      provider: next.agent,
      model: task.request.model,
      reason,
      outcome: 'fallback',
      from
    })
    this.emit({
      kind: 'provider',
      taskId: task.request.id,
      provider: task.request.provider,
      model: task.request.model,
      mode: task.request.mode,
      reason: `${from} failed (${reason}) — retrying with ${aiSelectionLabel(next.agent, next.model)}.`
    })
    await backoffWait(1, task.abort.signal)
    return true
  }

}
