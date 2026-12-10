/**
 * The Agent Client Protocol (ACP, https://agentclientprotocol.com), as far as Farol speaks it to run a chat
 * agent over a session: JSON-RPC 2.0 lines on stdio, the `session/update` notifications it shows, how it
 * answers `session/request_permission`, and which agent mode a Farol mode needs. Pure: the process and the
 * connection are in electron/acp-run.ts.
 */
import type { McpServerEntry } from './mcp-config'

export const ACP_PROTOCOL_VERSION = 1

/** A stdio MCP server as `session/new` takes it. */
export interface AcpMcpServer {
  name: string
  command: string
  args: string[]
  env: { name: string; value: string }[]
}

export function acpMcpServer(name: string, entry: McpServerEntry): AcpMcpServer {
  return { name, command: entry.command, args: entry.args, env: Object.entries(entry.env ?? {}).map(([key, value]) => ({ name: key, value })) }
}

// ------------------------------------------------------------ JSON-RPC lines

export type JsonRpcId = number | string

export interface JsonRpcMessage {
  jsonrpc?: '2.0'
  id?: JsonRpcId
  method?: string
  params?: unknown
  result?: unknown
  error?: { code: number; message: string; data?: unknown }
}

/** Splits stdout into JSON-RPC messages, one per line; a line that is not JSON is returned as noise. */
export class JsonRpcLines {
  private rest = ''

  push(chunk: string): { messages: JsonRpcMessage[]; noise: string[] } {
    const lines = (this.rest + chunk).split('\n')
    this.rest = lines.pop() ?? ''
    const messages: JsonRpcMessage[] = []
    const noise: string[] = []
    for (const line of lines.map((l) => l.trim()).filter(Boolean)) {
      try {
        const parsed: unknown = JSON.parse(line)
        if (parsed && typeof parsed === 'object') messages.push(parsed as JsonRpcMessage)
        else noise.push(line)
      } catch {
        noise.push(line)
      }
    }
    return { messages, noise }
  }
}

export const encodeJsonRpc = (message: JsonRpcMessage): string => `${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`

// ------------------------------------------------------------ session updates

/** What an update shows in Chat: streamed prose, or a tool card. */
export type AcpShown =
  | { kind: 'text'; text: string }
  | { kind: 'tool'; toolId: string; name: string; detail?: string; state: 'running' | 'done' | 'error' }

/** The tool kinds ACP names; anything else counts as `other`. */
export const ACP_TOOL_KINDS = ['read', 'edit', 'delete', 'move', 'search', 'execute', 'think', 'fetch', 'switch_mode', 'other'] as const

export function acpToolKind(kind: unknown): string {
  return typeof kind === 'string' && (ACP_TOOL_KINDS as readonly string[]).includes(kind) ? kind : 'other'
}

const toolState = (status: unknown): 'running' | 'done' | 'error' | undefined =>
  status === 'completed' ? 'done' : status === 'failed' ? 'error' : status === 'pending' || status === 'in_progress' ? 'running' : undefined

interface AcpUpdate {
  sessionUpdate?: string
  content?: { type?: string; text?: string }
  toolCallId?: string
  title?: string
  kind?: string
  status?: string
}

/**
 * What one `session/update` shows: the agent's message chunks as text, tool calls as cards (a tool call
 * update only when it changes the state). Thoughts, plans, usage and mode notices show nothing.
 */
export function acpShown(update: unknown): AcpShown | undefined {
  const u = (update ?? {}) as AcpUpdate
  if (u.sessionUpdate === 'agent_message_chunk') {
    return u.content?.type === 'text' && u.content.text ? { kind: 'text', text: u.content.text } : undefined
  }
  if ((u.sessionUpdate === 'tool_call' || u.sessionUpdate === 'tool_call_update') && u.toolCallId) {
    const state = toolState(u.status) ?? (u.sessionUpdate === 'tool_call' ? 'running' : undefined)
    if (!state) return undefined
    return { kind: 'tool', toolId: u.toolCallId, name: acpToolKind(u.kind), ...(u.title ? { detail: u.title } : {}), state }
  }
  return undefined
}

/** The exit code a turn's `stopReason` stands for: 0 only when the agent ended its turn. */
export function acpExitCode(stopReason: unknown): number {
  if (stopReason === 'end_turn') return 0
  return stopReason === 'cancelled' ? 130 : 1
}

// ------------------------------------------------------------ permissions

export interface AcpPermissionOption {
  optionId: string
  name?: string
  kind: 'allow_once' | 'allow_always' | 'reject_once' | 'reject_always'
}

/**
 * Who answers a permission request (FarolSession.dfy's answeredBy). Plan: Farol, no, so Plan stays read-only
 * even if the agent's plan mode would ask to write. Build: the developer when Ask first is on, else Farol, yes,
 * inside Farol's confinement.
 */
export function acpPermissionPolicy(mode: 'plan' | 'build', asks: boolean): 'allow' | 'deny' | 'developer' {
  if (mode === 'plan') return 'deny'
  return asks ? 'developer' : 'allow'
}

/**
 * The response to a permission request. Only one-time options are chosen, so nothing is remembered past this
 * call; with no such option, a refusal cancels and an allow is impossible.
 */
export function acpPermissionOutcome(options: readonly AcpPermissionOption[], allow: boolean): { outcome: { outcome: 'selected'; optionId: string } | { outcome: 'cancelled' } } {
  const kinds = allow ? ['allow_once'] : ['reject_once', 'reject_always']
  const option = kinds.map((kind) => options.find((o) => o.kind === kind)).find(Boolean)
  return { outcome: option ? { outcome: 'selected', optionId: option.optionId } : { outcome: 'cancelled' } }
}

// ------------------------------------------------------------ modes

/**
 * The agent mode to switch to. Plan needs the agent's own `plan` mode, and is refused without one: Farol does
 * not fake a mode by answering approvals alone (FarolCapabilities.dfy's NoFakedMode). Build stays in the
 * agent's default mode, where Farol answers what it asks.
 */
export function acpModeFor(mode: 'plan' | 'build', available: readonly { id: string }[] | undefined): { modeId?: string; refusal?: string } {
  if (mode === 'build') return {}
  return available?.some((m) => m.id === 'plan') ? { modeId: 'plan' } : { refusal: 'This agent has no plan mode, so Plan cannot run on it.' }
}
