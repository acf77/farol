import { addFollowUp, historyText } from '../shared/agent-context'
import type { AgentQuestion } from '../shared/questions'
import type { AgentTaskEvent, AgentTaskStatus } from '../shared/types'
import { continued, type Opening, type PipelineActivity, type Task } from './agent-task'

/** How a chat's turn ends or goes on: its status in Chat, a pause for questions, and the next message. */
export class AgentLifecycle {
  constructor(
    private tasks: Map<string, Task>,
    private emit: (event: AgentTaskEvent) => void,
    /** Starts the cycle of one user message; it settles on its own. */
    private startCycle: (task: Task, first: Opening) => Promise<void>
  ) {}

  releaseIfDisposed(task: Task): void {
    if (task.disposeWhenIdle && !task.running) this.tasks.delete(task.request.id)
  }

  status(task: Task, status: AgentTaskStatus, attempt: number, message: string): void {
    this.emit({ kind: 'status', taskId: task.request.id, status, attempt, message })
  }

  pipelineStatus(task: Task, activity: PipelineActivity): void {
    const turn = task.turnNumber
    this.emit({ kind: 'pipeline', taskId: task.request.id, ...activity, ...(turn === undefined ? {} : { turn }) })
  }

  /** Park the cycle until the user answers — no validation on this turn. */
  pauseForQuestions(
    task: Task,
    attempt: number,
    questions: AgentQuestion[],
    requestId?: string
  ): void {
    const id = requestId ?? `${task.request.id}:q${++task.questionSeq}`
    task.pendingQuestions = { requestId: id, questions }
    task.running = false
    this.emit({ kind: 'question', taskId: task.request.id, requestId: id, questions })
    this.status(task, 'asking', attempt, 'Waiting for your answers')
  }

  /** Append a user follow-up and start a new cycle that continues the chat. */
  followUp(task: Task, message: string): void {
    if (task.pendingRequest) {
      task.request = task.pendingRequest
      task.pendingRequest = undefined
    }
    task.fallbacks = [...(task.request.fallbacks ?? [])]
    task.sameModelAttempts = 0
    // Farol's own notes (an Undo) go first, and into the history like the message.
    const notes = task.notes.splice(0).join('\n')
    const userText = notes ? `${notes}\n\n${message}` : message
    task.askEpoch += 1
    task.context = addFollowUp(task.context, userText)
    task.request.prompt = historyText(task.context)
    this.resume(task, userText)
  }

  /**
   * End the current cycle. If the user already queued a follow-up (often with a
   * new provider after a usage limit), keep going instead of leaving it stranded.
   */
  finishOrContinue(
    task: Task,
    attempt: number,
    status: AgentTaskStatus,
    message: string
  ): void {
    task.running = false
    this.status(task, status, attempt, message)
    if (task.disposeWhenIdle) {
      this.releaseIfDisposed(task)
      return
    }
    if (!task.guidance.length) return
    const text = task.guidance.splice(0).join('\n')
    this.followUp(task, text)
  }

  /** Clear a user stop and start a new agent cycle for the same task. */
  resume(task: Task, userText: string): void {
    task.cancelled = false
    task.abort = new AbortController()
    task.running = true
    void this.startCycle(task, continued(`User request: ${userText}`))
  }

  /**
   * Exit a cancelled cycle. If the user already typed a follow-up while Stop
   * was landing, start that run instead of leaving the chat dead.
   */
  settleCancel(task: Task): void {
    task.running = false
    if (task.disposeWhenIdle) {
      this.releaseIfDisposed(task)
      return
    }
    if (!task.cancelled || !task.guidance.length) return
    const text = task.guidance.splice(0).join('\n')
    this.followUp(task, text)
  }

}
