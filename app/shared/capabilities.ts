/**
 * When the chat agent may run a git or gh command itself instead of a Farol Git action (R5), modelled
 * by FallbackAllowed in shared/verified/FarolCapabilities.dfy. The classifier that maps a shell
 * command to a Git action and calls this is not built yet; until then the rule reaches the agent as
 * a prompt (GIT_FALLBACK_RULE in electron/agent-controller.ts).
 */

import { gitActionRefusal, isGitHubAction, isGitReadAction, type GitAction } from './git-action'

/**
 * How the Farol Git action for the same operation ended. `blocked`: a hook blocked it. `held`: Farol
 * stopped it on purpose (branch moved, files changed after validation, turn stopped). `sign-in`: a
 * pull request action found no GitHub sign-in in Farol.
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
  if (!request) {
    return 'git and gh may only do what a Farol Git action does: status, diff, log, show, commit, push, or open, view, comment on or edit the pull request and read its CI logs.'
  }
  const refused = gitActionRefusal(request, turn)
  if (refused) return refused.message
  if (outcome !== 'failed' && !(outcome === 'sign-in' && isGitHubAction(request))) {
    return 'Use git or gh only after the Farol Git action failed, or gh for a pull request action when Farol has no GitHub sign-in.'
  }
  if (!isGitReadAction(request) && turn.outstanding) return 'A change is waiting for validation; a Git write runs only once it passes.'
  return undefined
}
