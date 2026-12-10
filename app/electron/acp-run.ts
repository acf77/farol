/**
 * One chat-agent turn over the Agent Client Protocol (shared/acp.ts): initialize, open or resume the session,
 * switch to the mode the turn needs, send the prompt, show its updates, answer its permission requests, and
 * end with the turn's stop reason. The session's state is shared/agent-session.ts's reducer, the model of
 * FarolSession.dfy: every step goes through it, so an approval is answered only within a started turn, by the
 * developer or by policy, and an ending settles everything pending.
 */
import type { Readable, Writable } from 'stream'
import { StringDecoder } from 'string_decoder'
import {
  ACP_PROTOCOL_VERSION,
  ACP_TOOL_KINDS,
  JsonRpcLines,
  acpExitCode,
  acpModeFor,
  acpPermissionOutcome,
  acpPermissionPolicy,
  acpShown,
  acpToolKind,
  encodeJsonRpc,
  type AcpMcpServer,
  type AcpPermissionOption,
  type AcpShown,
  type JsonRpcId,
  type JsonRpcMessage
} from '../shared/acp'
import { initialAgentSession, step, type AgentSessionEnding, type AgentSessionEvent, type AgentSessionState } from '../shared/agent-session'

/** A JSON-RPC error to send back for a request. */
class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string
  ) {
    super(message)
  }
}

interface Handlers {
  request(method: string, params: unknown): Promise<unknown>
  notify(method: string, params: unknown): void
  noise(text: string): void
}

/** A JSON-RPC peer on a process's stdin and stdout. When stdout ends, every waiting request fails. */
export class AcpConnection {
  private nextId = 1
  private readonly pending = new Map<JsonRpcId, { resolve(value: unknown): void; reject(error: Error): void }>()
  private readonly lines = new JsonRpcLines()
  private readonly decoder = new StringDecoder('utf8')
  private closed: Error | undefined

  constructor(
    private readonly input: Writable,
    output: Readable,
    private readonly handlers: Handlers
  ) {
    output.on('data', (chunk: Buffer) => this.receive(this.decoder.write(chunk)))
    output.on('end', () => this.close(new Error('The agent closed its output.')))
    // A broken pipe (the agent exited mid-write) must fail the turn, not crash the process.
    output.on('error', (error: Error) => this.close(error))
    input.on('error', (error: Error) => this.close(error))
  }

  request<T>(method: string, params: unknown): Promise<T> {
    if (this.closed) return Promise.reject(this.closed)
    const id = this.nextId++
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: (value) => resolve(value as T), reject })
      this.write({ id, method, params })
    })
  }

  notify(method: string, params: unknown): void {
    this.write({ method, params })
  }

  close(error: Error): void {
    if (this.closed) return
    this.closed = error
    for (const { reject } of this.pending.values()) reject(error)
    this.pending.clear()
  }

  private write(message: JsonRpcMessage): void {
    if (!this.closed && this.input.writable) this.input.write(encodeJsonRpc(message))
  }

  private receive(text: string): void {
    const { messages, noise } = this.lines.push(text)
    for (const line of noise) this.handlers.noise(`${line}\n`)
    for (const message of messages) {
      if (message.method && message.id !== undefined) void this.answer(message.id, message.method, message.params)
      else if (message.method) this.handlers.notify(message.method, message.params)
      else if (message.id !== undefined) this.settle(message)
    }
  }

  private settle(message: JsonRpcMessage): void {
    const waiting = this.pending.get(message.id as JsonRpcId)
    if (!waiting) return
    this.pending.delete(message.id as JsonRpcId)
    if (message.error) waiting.reject(new RpcError(message.error.code, message.error.message))
    else waiting.resolve(message.result)
  }

  private async answer(id: JsonRpcId, method: string, params: unknown): Promise<void> {
    try {
      this.write({ id, result: await this.handlers.request(method, params) })
    } catch (error) {
      const code = error instanceof RpcError ? error.code : -32603
      this.write({ id, error: { code, message: error instanceof Error ? error.message : String(error) } })
    }
  }
}

export interface AcpTurn {
  cwd: string
  mode: 'plan' | 'build'
  /** Ask the developer before each tool call the agent asks about (Build only). */
  asks: boolean
  mcpServers: AcpMcpServer[]
  prompt: string
  resume?: string
  model?: string
}

export interface AcpTurnHooks {
  show(shown: AcpShown): void
  noise(text: string): void
  /** Why the turn cannot run at all, shown as the agent's blocker. */
  refuse(reason: string): void
  onSession(id: string): void
  /** The developer's answer to a permission request: true to allow. */
  askDeveloper(toolName: string, input: unknown): Promise<boolean>
}

interface OpenedSession {
  sessionId: string
  modes?: { currentModeId?: string; availableModes?: { id: string }[] }
}

/** Resume the session when asked and the agent can, else open a new one. */
async function openSession(conn: AcpConnection, turn: AcpTurn, loadSession: boolean, noise: (text: string) => void): Promise<OpenedSession> {
  const base = { cwd: turn.cwd, mcpServers: turn.mcpServers }
  if (turn.resume) {
    for (const method of ['session/resume', ...(loadSession ? ['session/load'] : [])]) {
      try {
        const opened = await conn.request<Omit<OpenedSession, 'sessionId'> | null>(method, { ...base, sessionId: turn.resume })
        return { sessionId: turn.resume, ...(opened?.modes ? { modes: opened.modes } : {}) }
      } catch {
        // Try the next way in, then a new session.
      }
    }
    noise('farol: the agent could not resume its session, so this turn starts a new one.\n')
  }
  return conn.request<OpenedSession>('session/new', base)
}

/** Select the model the chat picked, by either method agents offer; a failure leaves the agent's default. */
async function selectModel(conn: AcpConnection, sessionId: string, model: string, noise: (text: string) => void): Promise<void> {
  try {
    await conn.request('session/set_config_option', { sessionId, configId: 'model', value: model })
  } catch {
    await conn.request('session/set_model', { sessionId, modelId: model }).catch(() => noise(`farol: the agent kept its own model; it did not accept ${model}.\n`))
  }
}

const ENDINGS: Record<number, AgentSessionEnding> = { 0: 'completed', 130: 'stopped' }

/** One turn's session state and the agent's requests and notifications within it. */
class AcpTurnRun {
  private state: AgentSessionState = initialAgentSession
  private approvals = 0
  /** Approvals Farol answers itself: every kind, unless the developer answers them. */
  private readonly policy: 'allow' | 'deny' | 'developer'
  private readonly auto: ReadonlySet<string>

  constructor(
    private readonly turn: AcpTurn,
    private readonly hooks: AcpTurnHooks
  ) {
    this.policy = acpPermissionPolicy(turn.mode, turn.asks)
    this.auto = new Set(this.policy === 'developer' ? [] : ACP_TOOL_KINDS)
  }

  get open(): boolean {
    return this.state.phase !== 'idle' && this.state.phase !== 'closed'
  }

  advance(event: AgentSessionEvent): void {
    this.state = step(this.state, event, this.auto)
  }

  /** A permission request, answered only within the started turn, by policy or by the developer. */
  async permission(params: unknown): Promise<unknown> {
    const { toolCall, options = [] } = (params ?? {}) as { toolCall?: { title?: string; kind?: string; rawInput?: unknown }; options?: AcpPermissionOption[] }
    if (this.state.phase !== 'inTurn') return acpPermissionOutcome(options, false)
    const id = `p${++this.approvals}`
    const kind = acpToolKind(toolCall?.kind)
    this.advance({ type: 'approvalAsked', id, kind })
    const developer = this.policy === 'developer'
    const allow = developer ? await this.hooks.askDeveloper(kind, toolCall?.rawInput ?? { title: toolCall?.title }) : this.policy === 'allow'
    // The turn ended while the developer was asked: the approval expired with it.
    if (!this.state.approvals.has(id)) return { outcome: { outcome: 'cancelled' } }
    this.advance({ type: 'approvalAnswered', id, answeredBy: developer ? 'developer' : 'policy' })
    return acpPermissionOutcome(options, allow)
  }

  /** An update, shown only within the started turn, so a loaded session's replayed history stays out of Chat. */
  update(params: unknown): void {
    if (this.state.phase !== 'inTurn') return
    const shown = acpShown((params as { update?: unknown } | undefined)?.update)
    if (!shown) return
    if (shown.kind === 'tool') this.trackTool(shown.toolId, shown.state === 'running')
    this.hooks.show(shown)
  }

  private trackTool(id: string, running: boolean): void {
    const known = this.state.tools.has(id)
    if (running && !known) this.advance({ type: 'toolStarted', id })
    if (!running && known) this.advance({ type: 'toolSettled', id })
  }

  /** Open the session, set its mode and model, and run the prompt to its stop reason. */
  async run(conn: AcpConnection): Promise<number> {
    this.advance({ type: 'start' })
    const init = await conn.request<{ agentCapabilities?: { loadSession?: boolean } }>('initialize', {
      protocolVersion: ACP_PROTOCOL_VERSION,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: 'farol', version: '1' }
    })
    const session = await openSession(conn, this.turn, init?.agentCapabilities?.loadSession === true, this.hooks.noise)
    this.advance({ type: 'started', sessionId: session.sessionId })
    this.hooks.onSession(session.sessionId)
    const mode = acpModeFor(this.turn.mode, session.modes?.availableModes)
    if (mode.refusal) {
      this.hooks.refuse(mode.refusal)
      return 1
    }
    if (mode.modeId && session.modes?.currentModeId !== mode.modeId) {
      await conn.request('session/set_mode', { sessionId: session.sessionId, modeId: mode.modeId })
    }
    if (this.turn.model) await selectModel(conn, session.sessionId, this.turn.model, this.hooks.noise)
    // ACP has no turn-started notice: the turn is under way once the prompt is sent, and the agent may answer
    // with updates before the write returns.
    this.advance({ type: 'turnStart' })
    this.advance({ type: 'turnStarted' })
    const reply = await conn.request<{ stopReason?: string } | null>('session/prompt', {
      sessionId: session.sessionId,
      prompt: [{ type: 'text', text: this.turn.prompt }]
    })
    const code = acpExitCode(reply?.stopReason)
    this.advance({ type: 'turnEnded', ending: ENDINGS[code] ?? 'failed' })
    return code
  }
}

/**
 * Run one turn on an ACP agent whose stdio is `io`. `exited` resolves with the process's exit code. Returns the
 * turn's exit code: 0 when the agent ended its turn, 130 when it was cancelled, else non-zero.
 */
export async function runAcpTurn(
  io: { stdin: Writable; stdout: Readable },
  turn: AcpTurn,
  hooks: AcpTurnHooks,
  exited: Promise<number>
): Promise<number> {
  const run = new AcpTurnRun(turn, hooks)
  const conn = new AcpConnection(io.stdin, io.stdout, {
    request: (method, params) =>
      method === 'session/request_permission' ? run.permission(params) : Promise.reject(new RpcError(-32601, `Method not found: ${method}`)),
    notify: (method, params) => {
      if (method === 'session/update') run.update(params)
    },
    noise: hooks.noise
  })
  // A process that exits ends the session, whatever was waiting.
  let exitCode: number | undefined
  void exited.then((code) => {
    exitCode = code
    conn.close(new Error(`The agent exited with code ${code}.`))
  })
  try {
    return await run.run(conn)
  } catch (error) {
    if (run.open) run.advance({ type: 'processExited' })
    hooks.noise(`farol: ${error instanceof Error ? error.message : String(error)}\n`)
    return exitCode ? exitCode : 1
  }
}
