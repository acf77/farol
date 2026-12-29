import path from 'path'
import { canAskApproval, FAROL_FILES_REFUSAL, managedToolRefusal } from '../shared/ai'
import { approvalAnswer, approvalChoiceRefusal, autoApproves, mcpApprovalDetail } from '../shared/approval'
import { isShellToolName } from '../shared/catalog-shell'
import { isWriteToolName } from '../shared/mandatory'
import { developerMcpServerOf, mcpServerOutline } from '../shared/mcp-config'
import type { AgentTaskEvent, AgentTaskRequest, AiProvider, ApprovalDecision } from '../shared/types'
import { mcpPrint, type McpStartAsk, type McpStartConfirm } from './agent-models'
import type { PendingApproval } from './agent-records'
import type { ManagedTools, Task } from './agent-task'
import { isInside, realPath } from './confine'
import { execCli } from './exec-cli'

/** The request as Chat shows it. `subagent` is the asking subagent's provider; `server` the developer's MCP server of the tool. */
function approvalEvent(
  requestId: string,
  request: AgentTaskRequest,
  ask: { toolName: string; input: unknown; delegateId?: string },
  subagent: AiProvider | undefined,
  server: string | undefined
): PendingApproval['event'] {
  const detail = server ? mcpApprovalDetail(ask.input) : approvalDetail(ask.input)
  return {
    kind: 'approval',
    taskId: request.id,
    requestId,
    provider: subagent ?? request.provider,
    ...(subagent ? { delegateId: ask.delegateId } : {}),
    toolName: ask.toolName,
    ...(server ? { server } : {}),
    ...(detail ? { detail } : {})
  }
}

/** What a tool's grant for the chat is kept under: its name, and for a developer MCP tool its server's `mcpPrint`. */
const grantKey = (toolName: string, print: string): string => (print ? `${toolName}\n${print}` : toolName)

/** The part of a tool call's input the developer needs to see to decide. */
function approvalDetail(input: unknown): string | undefined {
  if (!input || typeof input !== 'object') return undefined
  const fields = input as Record<string, unknown>
  for (const key of ['command', 'file_path', 'path', 'url', 'pattern']) {
    const value = fields[key]
    if (typeof value === 'string' && value.trim()) return value.trim().slice(0, 500)
  }
  const json = JSON.stringify(input)
  return json === '{}' ? undefined : json.slice(0, 500)
}

/** A write or shell call, the kind auto-approve lets through without asking. */
export function needsApproval(name: string): boolean {
  return isWriteToolName(name) || isShellToolName(name)
}

/** The real path of a target that may not exist yet: its nearest existing parent, resolved, plus the rest. */
export async function resolveThroughParents(target: string): Promise<string | undefined> {
  for (let ancestor = target; ; ancestor = path.dirname(ancestor)) {
    const real = await realPath(ancestor)
    if (real) return path.resolve(real, path.relative(ancestor, target))
    if (path.dirname(ancestor) === ancestor) return undefined
  }
}

/** Tool approvals of the chats: what a run may do without asking, the requests waiting on the developer, and their answers. */
export class AgentApprovals {
  constructor(
    private tasks: ReadonlyMap<string, Task>,
    private emit: (event: AgentTaskEvent) => void,
    private managed: ManagedTools | undefined
  ) {}

  /**
   * Whether a run on `provider` approves tools without asking: always, unless
   * the chat turned auto-approve off and the CLI can ask (and is in Build,
   * where there is something to approve, with the managed server to ask through).
   */
  autoApproves(task: Task, provider: AiProvider): boolean {
    return autoApproves({
      canAsk: canAskApproval(provider),
      managed: this.managed !== undefined,
      autoApprove: task.request.autoApprove,
      plan: task.request.mode === 'plan'
    })
  }

  /**
   * Ask the developer whether a tool call may run, for Claude's permission
   * prompt. Resolves when they answer, or with a deny when nobody can any
   * more: the turn was stopped or the asking agent went away (`signal`).
   */
  async requestApproval(
    taskId: string,
    ask: { toolName: string; input: unknown; delegateId?: string },
    signal?: AbortSignal,
    /** An ACP agent's own tool kind: Farol's confinement, not Claude's tool list, holds what it may touch. */
    native = false
  ): Promise<{ allow: boolean; message?: string }> {
    const task = this.tasks.get(taskId)
    if (!task?.running || task.cancelled) return { allow: false, message: 'This Chat turn is no longer running.' }
    const subagent = ask.delegateId ? task.subagents.get(ask.delegateId) : undefined
    const refusal = native ? undefined : await this.claudeToolRefusal(task, ask, subagent?.cwd ?? task.request.cwd)
    if (refusal) return { allow: false, message: refusal }
    if (!task.running || task.cancelled || signal?.aborted) return { allow: false, message: 'This tool call is no longer active.' }
    const standing = this.standingApproval(task, ask, native)
    if (standing.answer) return standing.answer
    const event = approvalEvent(this.nextApprovalId(task), task.request, ask, subagent?.provider, standing.server)
    return approvalAnswer(await this.waitForApproval(task, event, standing.print, signal))
  }

  private nextApprovalId(task: Task): string {
    task.approvalSeq += 1
    return `${task.request.id}:a${task.approvalSeq}`
  }

  /** Show the request in Chat and wait for its answer: `expired` once `signal` aborts or the turn ends. */
  private waitForApproval(
    task: Task,
    event: PendingApproval['event'],
    grant: string,
    signal?: AbortSignal,
    confirm?: PendingApproval['confirm']
  ): Promise<ApprovalDecision> {
    return new Promise((resolve) => {
      const onAbort = (): void => this.settleApproval(task, event.requestId, 'expired')
      const settle = (decision: ApprovalDecision): void => {
        signal?.removeEventListener('abort', onAbort)
        resolve(decision)
      }
      task.approvals.set(event.requestId, { event, grant, confirm, resolve: settle })
      signal?.addEventListener('abort', onAbort)
      this.emit(event)
    })
  }

  /**
   * Ask in the chat that is starting whether Farol may start one of the developer's MCP servers, whose program
   * runs as soon as the agent launches. One Farol never starts (`refused`) is only named, with the reason.
   * Undefined when nobody answered: no turn runs, or it was stopped. An answer from the app's window is never
   * enough to start one, and the window never gets the configuration, which can hold a key: `native` then shows
   * it whole in a dialog of the main process, and only a yes there counts.
   */
  async confirmMcpStart(ask: McpStartAsk, native: McpStartConfirm): Promise<boolean | undefined> {
    const { name, entry, cwd, taskId, refused, signal } = ask
    const task = taskId === undefined ? undefined : this.tasks.get(taskId)
    if (!task?.running || task.cancelled || signal?.aborted) return undefined
    const event: PendingApproval['event'] = {
      kind: 'approval',
      taskId: task.request.id,
      requestId: this.nextApprovalId(task),
      provider: task.request.provider,
      toolName: name,
      mcpStart: { folder: cwd, ...(refused ? { refused } : {}) }
    }
    if (refused) {
      this.emit({ ...event, decision: 'deny' })
      return false
    }
    const decision = await this.waitForApproval(task, { ...event, detail: mcpServerOutline(entry) }, '', signal, () => native(ask))
    return decision === 'expired' ? undefined : decision === 'start'
  }

  /**
   * What is already settled for a call before anyone is asked: `answer` when the tool, or the developer's
   * MCP server it belongs to (`server`), was allowed for the chat, or when this run asks about nothing else.
   */
  private standingApproval(
    task: Task,
    ask: { toolName: string; delegateId?: string },
    native: boolean
  ): { server?: string; print: string; answer?: { allow: boolean; message?: string } } {
    // Only the chat agent's own launch loads the developer's MCP servers.
    const loaded = native ? undefined : this.developerMcpOf(task, ask)
    const server = loaded && developerMcpServerOf(ask.toolName, Object.keys(loaded))
    // A grant holds for the server as it was configured then: the same name with another command asks again.
    // Under its own name too: another name that Claude writes the same way is another server.
    const print = server ? `${server}\n${mcpPrint(loaded?.[server])}` : ''
    // Without Ask first only those servers' tools ask; anything else that would prompt is refused, as before,
    // whatever was allowed for the chat while Ask first was on.
    if (loaded && task.runAutoApproves && !server) {
      return { print, answer: { allow: false, message: 'This tool call needs an approval this chat does not ask for.' } }
    }
    const granted = task.allowedTools.has(grantKey(ask.toolName, print)) || (!!server && task.allowedServers.get(server) === print)
    if (granted) return { print, answer: { allow: true } }
    return { server, print }
  }

  /** The developer's MCP servers the asking agent has: the chat's own agent only, never a subagent. */
  private developerMcpOf(task: Task, ask: { delegateId?: string }): Record<string, unknown> | undefined {
    return ask.delegateId ? undefined : task.developerMcp
  }

  /** Why a Claude tool call may not run whatever the developer says: beyond the mode's tools, or a write outside `cwd`. */
  private async claudeToolRefusal(task: Task, ask: { toolName: string; input: unknown; delegateId?: string }, cwd: string): Promise<string | undefined> {
    const refusal = managedToolRefusal(ask.toolName, ask.input, task.request.mode, Object.keys(this.developerMcpOf(task, ask) ?? {}))
    if (refusal || !isWriteToolName(ask.toolName)) return refusal
    return this.writeApprovalRefusal(task, ask.input, cwd)
  }

  /** A write may only land inside the folder `cwd` the agent works in, and never in Git metadata or the files Farol runs. */
  private async writeApprovalRefusal(task: Task, input: unknown, cwd: string): Promise<string | undefined> {
    const fields = input as Record<string, string>
    const file = await resolveThroughParents(path.resolve(cwd, fields.file_path ?? fields.notebook_path))
    if (!file) return 'Cannot verify the file path.'
    const root = await realPath(cwd)
    if (!root || !isInside(root, file)) return 'The file path is outside this Chat folder.'
    const metadata = await execCli('git', root, ['rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir'], 10_000)
    if (metadata.code !== 0) return 'Cannot verify the Git metadata paths.'
    const dirs = await Promise.all(metadata.out.trim().split('\n').map((dir) => realPath(dir)))
    if (dirs.length !== 2 || dirs.some((dir) => !dir || isInside(dir, file))) {
      return 'Direct Git metadata writes are disabled. Use Farol Git actions.'
    }
    const farol = [root, (await realPath(task.request.checkout)) ?? root].map((dir) => path.join(dir, '.farol'))
    return farol.some((dir) => isInside(dir, file)) ? FAROL_FILES_REFUSAL : undefined
  }

  /** The developer's answer to an approval request. */
  respondApproval(taskId: string, requestId: string, decision: Exclude<ApprovalDecision, 'expired'>): { ok: boolean; message?: string } {
    const task = this.tasks.get(taskId)
    const pending = task?.approvals.get(requestId)
    if (!task || !pending) return { ok: false, message: 'This request is no longer waiting.' }
    const refusal = approvalChoiceRefusal(pending.event, decision)
    if (refusal) return { ok: false, message: refusal }
    if (pending.confirming) return { ok: false, message: 'Answer the system dialog that is open.' }
    if (decision === 'start') void this.settleByDialog(task, requestId, pending)
    else this.settleApproval(task, requestId, decision)
    return { ok: true }
  }

  /**
   * The request waits on while its dialog is open, so stopping the chat settles it at once and the dialog's
   * later answer finds nothing to settle. A dialog that fails is no answer.
   */
  private async settleByDialog(task: Task, requestId: string, pending: PendingApproval): Promise<void> {
    pending.confirming = true
    const yes = await pending.confirm?.().catch(() => undefined)
    this.settleApproval(task, requestId, yes === undefined ? 'expired' : yes ? 'start' : 'deny')
  }

  private settleApproval(task: Task, requestId: string, decision: ApprovalDecision): void {
    const pending = task.approvals.get(requestId)
    if (!pending) return
    task.approvals.delete(requestId)
    const { toolName, server } = pending.event
    if (decision === 'chat') task.allowedTools.add(grantKey(toolName, pending.grant))
    if (decision === 'server' && server) task.allowedServers.set(server, pending.grant)
    this.emit({ ...pending.event, decision })
    pending.resolve(decision)
  }

  expireApprovals(task: Task): void {
    for (const requestId of task.approvals.keys()) this.settleApproval(task, requestId, 'expired')
  }

}
