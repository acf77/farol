/** The rules for a managed Chat's tool approvals, modelled in shared/verified/FarolApproval.dfy. */

import type { ApprovalDecision } from './types'

/** What the asking agent hears for the developer's decision, or for nobody being left to decide. */
export function approvalAnswer(decision: ApprovalDecision): { allow: boolean; message?: string } {
  if (decision === 'once' || decision === 'chat' || decision === 'server') return { allow: true }
  return {
    allow: false,
    message:
      decision === 'deny'
        ? 'The developer declined this tool call. Do not retry it; ask or take another approach.'
        : 'Nobody could approve this tool call (the turn was stopped), so it did not run.'
  }
}

/** The decisions the developer can give; `server` only for a tool of one of their MCP servers. */
export function isApprovalChoice(decision: unknown): decision is Exclude<ApprovalDecision, 'expired'> {
  return decision === 'once' || decision === 'chat' || decision === 'server' || decision === 'deny'
}

/**
 * What Chat shows of a developer MCP tool's input, which can hold anything, a key or a token included:
 * the names of its arguments only, never a value.
 */
export function mcpApprovalDetail(input: unknown): string | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined
  const names = Object.keys(input).map((name) => name.replace(/[^\w.-]/g, '').slice(0, 40)).filter(Boolean)
  return names.length ? `arguments: ${names.slice(0, 20).join(', ')}` : undefined
}

/**
 * Whether a run approves tools without asking: always, unless the chat turned auto-approve off and
 * the CLI can ask, in Build (where there is something to approve) with the managed server to ask through.
 */
export function autoApproves(run: { canAsk: boolean; managed: boolean; autoApprove?: boolean; plan: boolean }): boolean {
  return !(run.canAsk && run.managed && run.autoApprove === false && !run.plan)
}
