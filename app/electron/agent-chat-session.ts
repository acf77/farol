import {
  FRESH_START_KEEP_FOLLOW_UPS,
  HANDOFF_MARKER,
  historyText,
  knownContextWindow,
  MAX_HANDOFF_CHARS,
  parseHandoffMarker,
  resumableSession,
  type ContextUsage
} from '../shared/agent-context'
import { claudeCatalogWindow } from '../shared/agent-models'
import { cliFor } from '../shared/ai'
import type { AgentTaskEvent, AiProvider } from '../shared/types'
import type { AgentLauncher } from './agent-launch'
import type { AgentLifecycle } from './agent-lifecycle'
import {
  SCAN_WINDOW,
  type AgentExecutor,
  type AgentSessionIo,
  type AgentSink,
  type CycleScan,
  type Task
} from './agent-task'
import { openRouterAgent } from './openrouter-agent'

/** What the session keeping of a chat needs from the rest of the controller. */
export interface AgentSessionDeps {
  tasks: ReadonlyMap<string, Task>
  emit(event: AgentTaskEvent): void
  /** Stands in for the CLI launch in tests. */
  executor?: AgentExecutor
  launcher: Pick<AgentLauncher, 'runAgent'>
  life: Pick<AgentLifecycle, 'status' | 'settleCancel' | 'finishOrContinue'>
}

/** The CLI session that holds a chat: its id, its context reading, the handoff note, and a fresh start. */
export class AgentSessions {
  constructor(private deps: AgentSessionDeps) {}

  /**
   * Start the chat over in a new CLI session without clearing it. While the
   * old session is still resumable, the agent first writes a handoff note
   * from everything it holds (read-only, Plan mode); the next message then
   * starts a new session from the task, the latest requests and that note.
   * Failures leave the session as it was; those after the note turn started
   * are reported as a status and return no message.
   */
  async freshStart(taskId: string): Promise<{ ok: boolean; message?: string; missing?: boolean }> {
    const task = this.deps.tasks.get(taskId)
    if (!task) return { ok: false, missing: true, message: 'This agent task is no longer available.' }
    if (task.running || task.pendingQuestions) {
      return { ok: false, message: 'Wait for the agent to finish, or stop it, before a fresh start.' }
    }
    task.running = true
    task.cancelled = false
    task.abort = new AbortController()
    const resume = resumableSession(task.context, cliFor(task.request.provider, openRouterAgent()), task.request.cwd)
    let handoff = task.context.handoff
    if (resume) {
      this.deps.life.status(task, 'working', 0, 'Writing a handoff note for a fresh start')
      const note = await this.writeHandoff(task, resume)
      if (task.cancelled || task.disposeWhenIdle) {
        this.deps.life.settleCancel(task)
        return { ok: false }
      }
      if (!note) {
        this.deps.life.finishOrContinue(
          task,
          0,
          'needs-attention',
          'Fresh start stopped: the agent did not write a handoff note. The current session is unchanged.'
        )
        return { ok: false }
      }
      handoff = note
      this.deps.emit({ kind: 'assistant', taskId, text: `Handoff note for the fresh start:\n\n${note}` })
    }
    task.context = {
      ...task.context,
      // The note covers what came before; the latest requests stay verbatim.
      followUps: handoff ? task.context.followUps.slice(-FRESH_START_KEEP_FOLLOW_UPS) : task.context.followUps,
      ...(handoff ? { handoff } : {})
    }
    task.request.prompt = historyText(task.context)
    if (task.context.session) this.forgetSession(task)
    else this.emitContext(task)
    this.deps.life.finishOrContinue(
      task,
      0,
      'completed',
      'Fresh start: the next message starts a new session from the task, the latest requests and the handoff note.'
    )
    return { ok: true }
  }

  /** One read-only turn on the old session that only writes the handoff note. */
  private async writeHandoff(task: Task, resume: string): Promise<string | undefined> {
    const prompt = [
      `Farol is about to move this chat to a new session because its context is large. Write the handoff note the new session will start from.`,
      `It sees only the original task, the latest one or two user requests, and this note — make it specific and self-contained: the goal, what is done, decisions and why, dead ends to avoid, the files involved, and the next step.`,
      `Do not change files or run commands. Reply with only one line: ${HANDOFF_MARKER} "<JSON string>", at most ${MAX_HANDOFF_CHARS} characters.`
    ].join('\n\n')
    let said = ''
    const sink: AgentSink = {
      text: (chunk) => {
        said = (said + chunk).slice(-SCAN_WINDOW)
      },
      turn: (text) => {
        said = `${said}\n${text}`.slice(-SCAN_WINDOW)
      },
      tool: () => {},
      question: () => {},
      noise: () => {}
    }
    const session: AgentSessionIo = { resume, onSession: () => {} }
    const mode = task.request.mode
    task.request.mode = 'plan'
    let code: number
    try {
      code = this.deps.executor
        ? await this.deps.executor(task.request, prompt, sink.text, undefined, session)
        : await this.deps.launcher.runAgent(task, prompt, sink, { session })
    } catch {
      code = 1
    } finally {
      task.request.mode = mode
    }
    return code === 0 ? parseHandoffMarker(said) : undefined
  }

  /** Keep the CLI's session id so the next turn on this CLI and directory resumes it. */
  recordSession(task: Task, provider: AiProvider, id: string): void {
    if (task.disposeWhenIdle) return
    const current = task.context.session
    const cli = cliFor(provider, openRouterAgent())
    if (current?.cli === cli && current.id === id && current.cwd === task.request.cwd) return
    task.context = { ...task.context, session: { cli, id, cwd: task.request.cwd } }
    this.emitContext(task)
  }

  /**
   * A resumed run that failed before the agent said anything usually means the
   * CLI would not continue its session (expired, deleted, an older build), and
   * one that ran out of context cannot continue it. Drop the session and
   * retry once on a new one with the rebuilt history — not a provider
   * failure, so no retry budget is spent. Once per cycle, so a CLI that fails
   * every run still reaches the normal retry and fallback path.
   */
  abandonResume(task: Task, scan: CycleScan, code: number): boolean {
    if (!scan.resumed || task.resumeAbandoned) return false
    const contextFull = scan.blockedByProvider && /context length/i.test(scan.blocked ?? '')
    const missing = code !== 0 && /session not found/i.test(scan.output)
    const refused = code !== 0 && !scan.blocked && (missing || !scan.assistant.trim())
    if (!contextFull && !refused) return false
    task.resumeAbandoned = true
    this.forgetSession(task)
    return true
  }

  private forgetSession(task: Task): void {
    if (!task.context.session) return
    task.context = { ...task.context, session: undefined }
    this.emitContext(task)
    // The reading described that session; the next run measures its own.
    task.usage = undefined
    this.deps.emit({ kind: 'usage', taskId: task.request.id, usage: null })
  }

  recordUsage(task: Task, provider: AiProvider, model: string | undefined, reading: ContextUsage): void {
    if (task.disposeWhenIdle || !(reading.tokens > 0)) return
    const cli = cliFor(provider, openRouterAgent())
    const window =
      reading.window ?? (cli === 'claude' ? claudeCatalogWindow(model) : undefined) ?? knownContextWindow(cli, model)
    const usage: ContextUsage = { tokens: reading.tokens, ...(window ? { window } : {}) }
    if (task.usage?.tokens === usage.tokens && task.usage.window === usage.window) return
    // A smaller reading than the last means the CLI compacted its session, which can summarize away the
    // standing rules an earlier turn sent: send them in full on the next turn.
    if (task.usage && usage.tokens < task.usage.tokens) task.rulesSent = undefined
    task.usage = usage
    this.deps.emit({ kind: 'usage', taskId: task.request.id, usage })
  }

  applyHandoff(task: Task, control: string): void {
    if (task.disposeWhenIdle) return
    const handoff = parseHandoffMarker(control)
    if (!handoff || handoff === task.context.handoff) return
    task.context = { ...task.context, handoff }
    this.emitContext(task)
  }

  /** Hand the renderer what it must save to continue this chat after a restart. */
  private emitContext(task: Task): void {
    const { handoff, session } = task.context
    this.deps.emit({
      kind: 'context',
      taskId: task.request.id,
      context: { ...(handoff ? { handoff } : {}), ...(session ? { session } : {}) }
    })
  }

}
