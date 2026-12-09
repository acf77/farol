/** The rules for a managed Chat's subagents, modelled in shared/verified/FarolDelegate.dfy. */

import { AI_PROVIDERS, isAiProvider } from './ai'
import { MAX_PARALLEL_SUBAGENTS } from './mcp-config'
import type { AiProvider } from './types'

/**
 * Several writers each need a copy of their own, and so does one on a CLI Farol confines by copy; read-only runs
 * share the checkout. A lone Claude subagent shares it too, though its Build shell runs commands: Claude's sandbox
 * keeps them in the checkout and out of .git and .farol (a developer decision, kept as FarolDelegate.dfy models it).
 */
export function needsCopies(plan: boolean, providers: string[]): boolean {
  return !plan && (providers.length > 1 || providers.some((provider) => provider !== 'claude'))
}

/** Why a `delegate` call cannot start, or undefined when it can. `providers` is undefined when a task says nothing to do. */
export function delegateRefusal(
  turn: { running: boolean; plan: boolean; delegating: boolean; canConfine: boolean },
  providers: string[] | undefined,
  needsSandbox: (provider: AiProvider) => boolean
): string | undefined {
  if (!turn.running) return 'No Chat turn is running for this task.'
  if (!providers) return 'Describe each task for the subagents.'
  const unknown = providers.find((provider) => !isAiProvider(provider))
  if (unknown !== undefined) return `Unknown provider: ${unknown}. Use one of ${AI_PROVIDERS.join(', ')}.`
  const loose = !turn.plan && !turn.canConfine && providers.find((provider) => needsSandbox(provider as AiProvider))
  if (loose) return `Farol can confine a ${loose} subagent that writes only on macOS. Use Claude or Codex, or Plan mode.`
  if (providers.length > MAX_PARALLEL_SUBAGENTS) {
    return `At most ${MAX_PARALLEL_SUBAGENTS} subagents run at the same time. Send the rest in a later call.`
  }
  if (turn.delegating) return 'Subagents are already running. Wait for them to finish.'
  return undefined
}

/**
 * What applying an isolated run's changes to the checkout comes to, taken in task order: nothing
 * once Stop came, nothing for a run that failed, done for one that changed nothing, else apply it.
 */
export function applyStep(run: { message?: string; after?: string; diffStat: string }, stopped: boolean): 'stopped' | 'failed' | 'nothing' | 'apply' {
  if (stopped) return 'stopped'
  if (run.message) return 'failed'
  if (!run.after || !run.diffStat) return 'nothing'
  return 'apply'
}
