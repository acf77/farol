/**
 * What a managed Chat run may do, the same on every harness, and when the chat agent may fall back
 * to git or gh. Modelled in shared/verified/FarolCapabilities.dfy, which lists the requirements.
 * These are the target rules: agent-controller.ts and the CLI launches do not use them yet.
 */

import { needsFarolSandbox, type OpenRouterAgent } from './ai'
import { gitActionRefusal, isGitReadAction, type GitAction } from './git-action'
import type { AiProvider } from './types'

export interface Capabilities {
  edit: boolean
  /** Shell commands, confined to the run's folder (never .git or .farol), with network. */
  shell: boolean
  git: boolean
  delegate: boolean
}

/**
 * One rule set per mode and role: Build edits and runs a shell, Plan only reads; only the chat
 * agent uses Git and delegates. A harness that cannot confine a Build run refuses it (undefined).
 */
export function capabilitiesFor(run: { plan: boolean; subagent: boolean }, confines: boolean): Capabilities | undefined {
  if (!run.plan && !confines) return undefined
  return { edit: !run.plan, shell: !run.plan, git: !run.subagent, delegate: !run.subagent }
}

/** Claude and Codex confine a run with their own sandbox; every other CLI needs Farol's, which only macOS has. */
export function harnessConfines(provider: AiProvider, canConfine: boolean, via?: OpenRouterAgent): boolean {
  return !needsFarolSandbox(provider, via) || canConfine
}

/**
 * How the Farol Git action for the same operation ended. `blocked`: a hook blocked it. `held`: Farol
 * stopped it on purpose (branch moved, files changed after validation, turn stopped). `sign-in`: a
 * pull request found no GitHub sign-in in Farol.
 */
export type GitOutcome = 'done' | 'refused' | 'blocked' | 'held' | 'failed' | 'sign-in'

/**
 * Why the chat agent may not run this git or gh command itself, or undefined when it may. `request`
 * is the Git action the command does, undefined for anything else (a force push, a reset).
 */
export function gitFallbackRefusal(
  request: GitAction | undefined,
  outcome: GitOutcome,
  turn: { enabled: boolean; running: boolean; plan: boolean; shared: boolean; subagent: boolean; outstanding: boolean }
): string | undefined {
  if (turn.subagent) return 'Subagents do not use Git; the chat agent commits their merged work.'
  if (turn.plan) return 'Plan has no shell: use Farol Git read actions.'
  if (!request) return 'git and gh may only do what a Farol Git action does: status, diff, log, show, commit, push or create_pr.'
  const refused = gitActionRefusal(request, turn)
  if (refused) return refused.message
  if (outcome !== 'failed' && !(outcome === 'sign-in' && request.action === 'create_pr')) {
    return 'Use git or gh only after the Farol Git action failed, or gh for a pull request when Farol has no GitHub sign-in.'
  }
  if (!isGitReadAction(request) && turn.outstanding) return 'A change is waiting for validation; a Git write runs only once it passes.'
  return undefined
}
