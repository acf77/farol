/** The rules for a managed Chat's tool approvals, modelled in shared/verified/FarolApproval.dfy. */

import type { ApprovalDecision } from './types'

/** What the asking agent hears for the developer's decision, or for nobody being left to decide. */
export function approvalAnswer(decision: ApprovalDecision): { allow: boolean; message?: string } {
  if (decision === 'once' || decision === 'chat') return { allow: true }
  return {
    allow: false,
    message:
      decision === 'deny'
        ? 'The developer declined this tool call. Do not retry it; ask or take another approach.'
        : 'Nobody could approve this tool call (the turn was stopped), so it did not run.'
  }
}

/**
 * Whether a run approves tools without asking: always, unless the chat turned auto-approve off and
 * the CLI can ask, in Build (where there is something to approve) with the managed server to ask through.
 */
export function autoApproves(run: { canAsk: boolean; managed: boolean; autoApprove?: boolean; plan: boolean }): boolean {
  return !(run.canAsk && run.managed && run.autoApprove === false && !run.plan)
}
