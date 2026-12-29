import { BOARD_MARKER, boardSummary, parseBoardOps, type BoardStore } from '../shared/board'
import { allControlLines, flushControlLines } from '../shared/control-line'
import type { AgentTaskEvent } from '../shared/types'
import type { CycleScan, Task } from './agent-task'
import { turnPreview } from './checkpoints'

/** The repository's board as a chat's agent changes it: each line applied in order, shown as one card a run. */
export class AgentBoard {
  constructor(
    private emit: (event: AgentTaskEvent) => void,
    /** Without it, the board is not offered and `FAROL_BOARD` lines are ignored. */
    private boardStore: BoardStore | undefined
  ) {}

  async loadBoard(task: Task): Promise<void> {
    if (!this.boardStore) return
    task.board = await this.boardStore
      .load(task.request.checkout)
      .then(({ board }) => board)
      .catch(() => task.board)
  }

  /**
   * Apply each new board line the moment it is complete, in order, so the board follows the run. A
   * line still queued when the chat is stopped or cleared is dropped; the one already saving finishes.
   */
  noteBoardLines(task: Task, scan: CycleScan): void {
    if (!this.boardStore) return
    const lines = allControlLines(scan.control.slice(scan.boardSeen), BOARD_MARKER)
    scan.boardSeen = scan.control.length
    if (task.disposeWhenIdle) return
    for (const line of lines) scan.boardSaves = scan.boardSaves.then(() => this.saveBoardLine(task, scan, line))
  }

  private async saveBoardLine(task: Task, scan: CycleScan, line: string): Promise<void> {
    if (task.cancelled || task.disposeWhenIdle || !this.boardStore) return
    const parsed = parseBoardOps(line)
    if ('error' in parsed) {
      scan.boardErrors.push(parsed.error)
      return
    }
    const chat = { chatId: task.request.id, title: turnPreview(task.context.task) }
    const branch = task.turnBranch
    try {
      const result = await this.boardStore.apply(task.request.checkout, parsed.ops, {
        kind: 'agent',
        chat,
        ...(branch ? { branch } : {})
      })
      if (!result.ok) {
        scan.boardErrors.push(result.error)
        return
      }
      task.board = result.board
      scan.boardChanges.push(...result.changes)
    } catch (error) {
      scan.boardErrors.push(error instanceof Error ? error.message : 'Could not save the board')
    }
  }

  /** Read the last lines and wait for the run's board changes, so none is still writing when the turn settles. */
  async drainBoard(task: Task, scan: CycleScan): Promise<void> {
    flushControlLines(scan)
    this.noteBoardLines(task, scan)
    await scan.boardSaves
  }

  /** One card for the run's board lines: what changed, or why a line was refused. */
  endBoard(task: Task, scan: CycleScan): void {
    if (task.disposeWhenIdle) return
    const refused = scan.boardErrors.length ? `Board not changed: ${scan.boardErrors.join(' ')}` : undefined
    task.boardRefusal = refused
    if (!scan.boardChanges.length && !refused) return
    const summary = scan.boardChanges.length ? boardSummary(scan.boardChanges) : ''
    this.emit({
      kind: 'tool',
      taskId: task.request.id,
      toolId: `${task.request.id}:board:${++task.boardSeq}`,
      name: 'board',
      detail: [summary, refused].filter(Boolean).join(' · '),
      state: refused ? 'error' : 'done'
    })
  }

}
