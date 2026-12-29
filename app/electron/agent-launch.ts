import { spawn, type ChildProcess } from 'child_process'
import { StringDecoder } from 'string_decoder'
import type { ContextUsage } from '../shared/agent-context'
import { AgentStreamParser } from '../shared/agent-stream'
import {
  AI_LABELS,
  managedAiCommand,
  managedGitRefusal,
  needsFarolSandbox,
  normalizeEffort,
  subagentCommand,
  type AcpLaunch
} from '../shared/ai'
import { errorMessage } from '../shared/jev'
import { MANAGED_TOOL_TIMEOUT_SEC, managedToolsFor, type DeveloperMcp } from '../shared/mcp-config'
import { applyOpencodeConfig } from '../shared/opencode-config'
import { BLOCK_MARKER } from '../shared/questions'
import { plainText } from '../shared/terminal'
import type { AiProvider } from '../shared/types'
import { runAcpTurn } from './acp-run'
import type { AgentApprovals } from './agent-approvals'
import { SCAN_WINDOW, type AgentSessionIo, type AgentSink, type ManagedTools, type Task } from './agent-task'
import { aiEnv, resolveBinFrom } from './bin'
import { codexProfileRefusal } from './codex-config'
import { isInside, realPath } from './confine'
import { killPidTree } from './kill'
import { openRouterAgent } from './openrouter-agent'
import type { ProcRegistry } from './proc-sessions'
import { canConfine, confined, protectedFolders, seatbeltProfile } from './subagent-sandbox'

/** Turns an agent's stream events into chat output, reporting context use when it changes. */
function streamConsumer(
  parser: AgentStreamParser | null,
  sink: AgentSink,
  onUsage: ((usage: ContextUsage) => void) | undefined
): (events: ReturnType<AgentStreamParser['push']>) => void {
  let reported: ContextUsage | undefined
  return (events) => {
    if (parser?.contextTokens) {
      const usage = { tokens: parser.contextTokens, ...(parser.contextWindow ? { window: parser.contextWindow } : {}) }
      if (reported?.tokens !== usage.tokens || reported.window !== usage.window) {
        reported = usage
        onUsage?.(usage)
      }
    }
    for (const event of events) {
      if (event.kind === 'text') sink.turn(event.text)
      else if (event.kind === 'raw') sink.text(plainText(event.text))
      else if (event.kind === 'question') sink.question(event.questions)
      else sink.tool(event)
    }
  }
}

/** What one run may be given beyond its prompt. */
export interface AgentRunOptions {
  tools?: string[]
  session?: AgentSessionIo
  /** Run a subagent with this provider/model, in `cwd` under the Seatbelt profile `sandbox`, instead of the task's own agent. */
  child?: { provider: AiProvider; model?: string; delegateId: string; cwd: string; sandbox?: string }
}

/** Starts the CLI of a managed run, the chat's own agent or a subagent, and reports what it prints. */
export class AgentLauncher {
  constructor(
    /** Farol's managed tools for a task, for the providers that can take them per run. */
    private managed: ManagedTools | undefined,
    /** Each agent run reports here, so the memory it and its children use is counted. */
    private procs: ProcRegistry | undefined,
    private approvals: Pick<AgentApprovals, 'autoApproves' | 'requestApproval'>
  ) {}

  /** Record the process of the chat's own agent, or of the subagent `delegateId` names. */
  setProcess(task: Task, delegateId: string | undefined, proc: ChildProcess | null): void {
    const subagent = delegateId ? task.subagents.get(delegateId) : undefined
    const prev = subagent ? subagent.proc : task.process
    if (subagent) subagent.proc = proc
    else task.process = proc
    if (proc?.pid) this.procs?.register(`${task.request.id}:${proc.pid}`, task.request.checkout, proc.pid)
    else if (prev?.pid) this.procs?.finish(`${task.request.id}:${prev.pid}`)
  }

  /**
   * The Claude chat agent's own file of the developer's MCP servers the turn recorded, removed when the
   * launch ends (`held`). Their tools always ask, through `approve`.
   */
  private developerMcpFile(task: Task, held: (() => void)[]): DeveloperMcp | undefined {
    const servers = task.developerMcp
    const file = servers && this.managed?.developerMcp?.write(servers)
    // Not written, so not loaded: none of their tools can be approved in this turn either.
    if (!file) return void (task.developerMcp = undefined)
    // Registered the moment the file exists, so nothing that fails later can leave it behind.
    held.push(file.release)
    return { config: file.config, servers: Object.keys(servers) }
  }

  /** The CLI command and environment for a managed run: tools, Farol's server, approvals and mode. */
  private agentCommand(
    task: Task,
    prompt: string,
    opts: AgentRunOptions | undefined,
    who: { provider: AiProvider; model: string | undefined },
    /** What the launch holds beyond its process; its owner lets each go when the run ends, however it ends. */
    held: (() => void)[]
  ) {
    const { provider, model } = who
    const child = opts?.child
    const askApproval = !this.approvals.autoApproves(task, provider)
    const developerMcp = child || provider !== 'claude' ? undefined : this.developerMcpFile(task, held)
    const tools = managedToolsFor({ subagent: !!child, claudeAsks: provider === 'claude' && (askApproval || !!developerMcp) })
    // A server with no tools shows up as broken, so a run with nothing to offer gets none.
    const mcp = this.managed && tools.length ? this.managed.mcp(task.request.id, child?.delegateId, tools) : undefined
    const options = {
      mode: task.request.mode,
      developerMcp,
      ...(child ? {} : { effort: normalizeEffort(task.request.effort) }),
      tools: opts?.tools,
      resume: opts?.session?.resume,
      appendSystemPrompt: opts?.session?.appendSystemPrompt,
      mcp,
      askApproval
    }
    // A subagent runs under its CLI's own limits; the chat agent under its managed launch.
    const spec = child
      ? subagentCommand(provider, prompt, model, { ...options, via: openRouterAgent() })
      : managedAiCommand(provider, prompt, model, options)
    const env = aiEnv(provider, openRouterAgent())
    applyOpencodeConfig(env, spec.opencodeConfig)
    Object.assign(env, spec.env)
    // Claude's limit on one MCP call; a `delegate` waits as long as its subagent runs.
    if (mcp) env.MCP_TOOL_TIMEOUT = String(MANAGED_TOOL_TIMEOUT_SEC * 1000)
    return { spec, env }
  }

  /**
   * Why a run must not start, or undefined. The chat's own agent runs on CHAT_AGENT_PROVIDERS only, and a subagent that
   * writes never starts without the confinement its CLI needs: this holds whoever asks, as a last check.
   */
  launchRefusal(task: Task, provider: AiProvider, subagent: { sandbox?: string } | undefined): string | undefined {
    if (!subagent) {
      const confinable = task.request.mode === 'plan' || !needsFarolSandbox(provider) || canConfine()
      return managedGitRefusal(provider) ?? (confinable ? undefined : `${AI_LABELS[provider]} needs Farol's confinement to build here, which only macOS has. Use Plan, or Claude.`)
    }
    const unconfined = task.request.mode !== 'plan' && needsFarolSandbox(provider, openRouterAgent()) && !subagent.sandbox
    return unconfined ? `${provider} would run without Farol's confinement, so it was not started.` : undefined
  }

  /**
   * The chat agent's turn over ACP (Antigravity): its own process, resumed into the chat's session. In Build it
   * runs under Farol's confinement: writes only in the chat's folder, never in .git, .farol or another checkout.
   */
  private async runAcpAgent(
    task: Task,
    launch: { bin: string; args: string[]; acp: AcpLaunch },
    env: Record<string, string | undefined>,
    sink: AgentSink,
    session: AgentSessionIo | undefined
  ): Promise<number> {
    const cwd = task.request.cwd
    const start = await this.acpStart(task, launch)
    if ('refusal' in start) {
      if (start.refusal) sink.text(`${BLOCK_MARKER} ${start.refusal}\n`)
      return 1
    }
    if (task.cancelled || task.abort.signal.aborted) return 1
    let child: ChildProcess
    try {
      child = spawn(start.bin, start.args, { cwd, env, windowsHide: true, detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe'] })
    } catch (error) {
      sink.text(`farol: ${errorMessage(error)}\n`)
      return 127
    }
    this.setProcess(task, undefined, child)
    const exited = new Promise<number>((resolve) => {
      child.on('error', (error) => {
        sink.text(`farol: ${error.message}\n`)
        resolve(127)
      })
      child.on('close', (code) => resolve(code ?? 127))
    })
    const stderrText = new StringDecoder('utf8')
    child.stderr?.on('data', (chunk: Buffer) => sink.noise(plainText(stderrText.write(chunk))))
    // Approvals asked in this turn expire when the turn ends or the task stops.
    const turn = new AbortController()
    const approvals = AbortSignal.any([task.abort.signal, turn.signal])
    try {
      return await runAcpTurn({ stdin: child.stdin!, stdout: child.stdout! }, { cwd, ...launch.acp }, {
        show: (shown) => (shown.kind === 'text' ? sink.text(shown.text) : sink.tool(shown)),
        noise: (text) => sink.noise(text),
        refuse: (reason) => sink.text(`${BLOCK_MARKER} ${reason}\n`),
        onSession: (id) => session?.onSession(id),
        askDeveloper: async (toolName, input) => (await this.approvals.requestApproval(task.request.id, { toolName, input }, approvals, true)).allow
      }, exited)
    } finally {
      // One process per turn: the session lives on in the agent's own storage.
      turn.abort()
      child.stdin?.end()
      if (child.exitCode === null && child.pid) killPidTree(child.pid)
      await exited
      this.setProcess(task, undefined, null)
    }
  }

  /**
   * What to spawn for an ACP turn. In Build, under Farol's confinement: writes only in the chat's folder, never in
   * .git, .farol or another checkout of the repository. A refusal is why it must not start (empty when the task stopped).
   */
  private async acpStart(task: Task, launch: { bin: string; args: string[]; acp: AcpLaunch }): Promise<{ bin: string; args: string[] } | { refusal: string }> {
    if (launch.acp.mode !== 'build') return { bin: launch.bin, args: launch.args }
    const cwd = task.request.cwd
    const own = await realPath(cwd)
    if (!own) return { refusal: 'Cannot resolve this Chat folder, so the agent was not started.' }
    try {
      // The checkout holding the chat's folder is no other checkout: its root may be an ancestor of `own`.
      const protect = (await protectedFolders(cwd, task.abort.signal)).filter((dir) => !isInside(dir, own))
      return confined(launch.bin, launch.args, seatbeltProfile(protect, own))
    } catch (error) {
      if (task.abort.signal.aborted) return { refusal: '' }
      return { refusal: `Cannot find this repository's checkouts to confine the agent, so it was not started: ${errorMessage(error)}` }
    }
  }

  async runAgent(
    task: Task,
    prompt: string,
    sink: AgentSink,
    opts?: AgentRunOptions
  ): Promise<number> {
    // What the launch holds beyond its process (its MCP config file), let go however the run ends.
    const held: (() => void)[] = []
    try {
      return await this.launchAgentProcess(task, prompt, sink, opts, held)
    } finally {
      for (const release of held) release()
    }
  }

  private async launchAgentProcess(
    task: Task,
    prompt: string,
    sink: AgentSink,
    opts: AgentRunOptions | undefined,
    held: (() => void)[]
  ): Promise<number> {
    if (task.cancelled) return 1
    const subagent = opts?.child
    const provider = subagent?.provider ?? task.request.provider
    const model = subagent ? subagent.model : task.request.model
    // Codex reads its config from the environment it starts with (agentCommand's), so the check reads the same.
    const refusal =
      this.launchRefusal(task, provider, subagent) ??
      (!subagent && provider === 'codex' && task.request.mode !== 'plan'
        ? await codexProfileRefusal(task.request.cwd, aiEnv(provider, openRouterAgent()))
        : undefined)
    if (refusal) {
      sink.text(`${BLOCK_MARKER} ${refusal}\n`)
      return 1
    }
    if (task.cancelled) return 1
    const { spec, env } = this.agentCommand(task, prompt, opts, { provider, model }, held)
    const bin = resolveBinFrom(spec.bins)
    if (!bin) {
      sink.text(`farol: ${spec.hint}\n`)
      return 127
    }
    if (spec.acp) return this.runAcpAgent(task, { bin, args: spec.args, acp: spec.acp }, env, sink, opts?.session)

    // A streaming provider keeps its diagnostics out of the transcript, so
    // hold on to the tail and show it if the run turns out to have failed.
    const parser = spec.stream === 'ndjson' ? new AgentStreamParser() : null
    let diagnostics = ''
    // Chunks split wherever the pipe fills, including mid-character.
    const stdoutText = new StringDecoder('utf8')
    const stderrText = new StringDecoder('utf8')

    const consume = streamConsumer(parser, sink, opts?.session?.onUsage)

    return new Promise((resolve) => {
      let settled = false
      const done = (exit: number): void => {
        if (settled) return
        settled = true
        this.setProcess(task, subagent?.delegateId, null)
        let code = exit
        if (parser) {
          consume(parser.flush())
          if (code === 0 && parser.failed) code = 1
          if (parser.sessionId) opts?.session?.onSession(parser.sessionId)
          const tail = diagnostics.trim()
          if (code !== 0 && tail) sink.text(`${tail.slice(-SCAN_WINDOW)}\n`)
        }
        resolve(code)
      }
      let child: ChildProcess
      try {
        const launch = subagent?.sandbox ? confined(bin, spec.args, subagent.sandbox) : { bin, args: spec.args }
        child = spawn(launch.bin, launch.args, {
          cwd: subagent?.cwd ?? task.request.cwd,
          env,
          windowsHide: true,
          // Its own process group, so Stop and Kill leftovers reach every child.
          detached: process.platform !== 'win32',
          stdio: ['ignore', 'pipe', 'pipe']
        })
      } catch (error) {
        sink.text(`farol: ${errorMessage(error)}\n`)
        done(127)
        return
      }
      this.setProcess(task, subagent?.delegateId, child)
      child.stdout?.on('data', (chunk: Buffer) => {
        // JSON carries its own escaping, and plainText's per-line trimming
        // would eat a space that straddles two chunks. Parse the bytes as-is.
        const text = stdoutText.write(chunk)
        if (parser) {
          consume(parser.push(text))
        } else {
          sink.text(plainText(text))
        }
      })
      child.stderr?.on('data', (chunk: Buffer) => {
        const text = plainText(stderrText.write(chunk))
        if (!parser) {
          sink.text(text)
          return
        }
        diagnostics = (diagnostics + text).slice(-SCAN_WINDOW)
        sink.noise(text)
      })
      child.on('error', (error) => {
        sink.text(`farol: ${error.message}\n`)
        done(127)
      })
      child.on('close', (code) => {
        const exit = code ?? 127
        done(exit)
      })
    })
  }

}
