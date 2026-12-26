import { AI_LABELS } from '@shared/ai'
import type { AgentTaskEvent, ApprovalDecision } from '@shared/types'
import type { AgentApprovalCard, AgentMessage } from './types'
import { upsertMessage } from './pipeline-chat'

const DECIDED: Record<NonNullable<AgentApprovalCard['decision']>, string> = {
  start: 'Allowed to start in this folder',
  once: 'Allowed once',
  chat: 'Allowed for this chat',
  server: 'Allowed with every tool of its server for this chat',
  deny: 'Declined',
  expired: 'No longer waiting'
}

/** What an answered request says: an MCP server was started or not, and Farol itself never starts some. */
export function decidedText(card: AgentApprovalCard & { decision: ApprovalDecision }): string {
  if (card.mcpStart?.refused) return 'Farol does not start'
  return card.mcpStart && card.decision === 'deny' ? 'Not started' : DECIDED[card.decision]
}

/** Whether a request in this chat still waits for the developer. */
export const awaitsApproval = (messages: readonly AgentMessage[]): boolean =>
  messages.some((message) => message.approval && !message.approval.decision)

function approvalText(card: AgentApprovalCard): string {
  const { decision } = card
  // The transcript is saved, and a server's arguments can hold a key: only its name goes in.
  if (card.mcpStart) {
    const said = decision ? decidedText({ ...card, decision }) : 'Farol asks to start'
    return `${said}: MCP server ${card.toolName}${card.mcpStart.refused ? ` — ${card.mcpStart.refused}` : ''}`
  }
  const who = `${AI_LABELS[card.provider]}${card.delegateId ? ' subagent' : ''}`
  const what = `${card.toolName}${card.detail ? ` — ${card.detail}` : ''}`
  return decision ? `${decidedText({ ...card, decision })}: ${what}` : `${who} asks to run ${what}`
}

/** An approval request opening, or closing in place once answered. */
export function applyApprovalEvent(
  messages: AgentMessage[],
  event: Extract<AgentTaskEvent, { kind: 'approval' }>
): AgentMessage[] {
  const card: AgentApprovalCard = {
    requestId: event.requestId,
    provider: event.provider,
    ...(event.delegateId ? { delegateId: event.delegateId } : {}),
    toolName: event.toolName,
    ...(event.server ? { server: event.server } : {}),
    ...(event.mcpStart ? { mcpStart: event.mcpStart } : {}),
    ...(event.detail ? { detail: event.detail } : {}),
    ...(event.decision ? { decision: event.decision } : {})
  }
  return upsertMessage(
    messages,
    (item) => item.approval?.requestId === event.requestId,
    { role: 'system', text: approvalText(card), approval: card }
  )
}

/** The transcript line for turning auto-approve on or off mid-chat. */
export function autoApproveNotice(on: boolean): AgentMessage {
  return {
    role: 'system',
    text: on
      ? 'Auto-approve on: tools run without asking, from the next turn.'
      : 'Auto-approve off: Claude asks in Chat before running tools, from the next turn.'
  }
}
