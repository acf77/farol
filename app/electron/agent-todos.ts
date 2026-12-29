import { flushControlLines, lastControlLine } from '../shared/control-line'
import { PIPELINES_MARKER } from '../shared/questions'
import {
  mergeTodos,
  needsClosingTurn,
  parseTodosValue,
  TODOS_MARKER,
  todoSnapshot,
  todoSummary,
  type Todo,
  type TodoStore
} from '../shared/todos'
import type { AgentTaskEvent } from '../shared/types'
import { continued, type CycleAttemptResult, type CycleScan, type Task } from './agent-task'
import { turnPreview } from './checkpoints'

/** What the closing todo turn asks of the agent once the work and its validation are done. */
function todoClosingText(message: string): string {
  return `Farol finished this request (${message}). Check the todo list one last time: send one ${TODOS_MARKER} line with the true status of every item, so that none of your items stays in_progress. Do not change files, ask questions, or repeat your answer. End with ${PIPELINES_MARKER} [].`
}

/** The checkout's todo list as a chat's agent writes it: saved line by line, shown as one card a run, closed once a message. */
export class AgentTodos {
  constructor(
    private emit: (event: AgentTaskEvent) => void,
    private todoStore: TodoStore | undefined
  ) {}

  async loadTodos(task: Task): Promise<void> {
    if (!this.todoStore) return
    task.todos = await this.todoStore.load(task.request.checkout).catch(() => task.todos)
  }

  /** A user message starts a request: todo notes count "earlier request" from here, and the closing check is open again. */
  beginRequest(task: Task): void {
    task.requestStart = Date.now()
    task.todoClosing = undefined
  }

  /** Save the newest todo line the moment it is complete, so the dock follows the run. */
  noteTodoLine(task: Task, scan: CycleScan): void {
    const line = lastControlLine(scan.control.slice(scan.controlSeen), TODOS_MARKER)
    scan.controlSeen = scan.control.length
    if (line === undefined || task.disposeWhenIdle) return
    const todos = parseTodosValue(line)
    if (!todos) return
    const at = scan.workCalls
    scan.todoSaves = scan.todoSaves.then(() => this.saveTodos(task, scan, todos, at))
  }

  /**
   * The agent writes only text, status and priority; Farol stamps the chat and the time. A line still
   * queued when the chat is stopped or cleared is dropped; the one already saving finishes.
   */
  private async saveTodos(task: Task, scan: CycleScan, todos: Todo[], at: number): Promise<void> {
    if (task.cancelled || task.disposeWhenIdle) return
    const previous = task.todos
    try {
      const chat = { chatId: task.request.id, title: turnPreview(task.context.task) }
      const merged = mergeTodos(previous, todos, chat, Date.now())
      await this.todoStore?.save(task.request.checkout, merged, previous)
      task.todos = merged
      scan.todoAt = at
      scan.todoFailure = undefined
    } catch (error) {
      scan.todoAt = undefined
      scan.todoFailure = error instanceof Error ? error.message : 'Could not save the todo list'
    }
  }

  /** Read the last line and wait for the run's todo saves, so none is still writing when the turn settles. */
  async drainTodos(task: Task, scan: CycleScan): Promise<void> {
    flushControlLines(scan)
    this.noteTodoLine(task, scan)
    await scan.todoSaves
  }

  /** After a run's saves are done: note whether the list was current at its end, and show one card for them. */
  endTodos(task: Task, scan: CycleScan): void {
    if (task.disposeWhenIdle) return
    task.todoEndOk = scan.todoAt === scan.workCalls
    if (scan.todoAt === undefined && scan.todoFailure === undefined) return
    this.emit({
      kind: 'tool',
      taskId: task.request.id,
      toolId: `${task.request.id}:todos:${++task.todoSeq}`,
      name: 'todo',
      detail: scan.todoFailure ?? todoSummary(task.todos),
      state: scan.todoFailure === undefined ? 'done' : 'error',
      ...(scan.todoFailure === undefined ? { todos: todoSnapshot(task.todos) } : {})
    })
  }

  /**
   * One closing turn per message, once the work is done and the agent's list is stale: its last turn
   * did not end with a saved todo line, or one of its own items still reads in_progress.
   * The card goes first so a finished plan message stays closed and Execute plan stays.
   */
  checkTodos(task: Task, message: string): CycleAttemptResult | null {
    if (task.todoClosing !== undefined || task.cancelled || task.disposeWhenIdle) return null
    if (!needsClosingTurn(task.todos, task.request.id, task.todoEndOk)) return null
    task.todoClosing = message
    this.emit({
      kind: 'tool',
      taskId: task.request.id,
      toolId: `${task.request.id}:todos:${++task.todoSeq}`,
      name: 'todo',
      detail: 'Checking the list',
      state: 'done',
      todos: todoSnapshot(task.todos)
    })
    return { kind: 'retry', rewindAttempt: true, opening: continued(todoClosingText(message)) }
  }

}
