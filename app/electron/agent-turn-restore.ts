import { errorMessage } from '../shared/jev'
import type { AgentTaskEvent, RevertOutcome, TurnInfo } from '../shared/types'
import type { Task } from './agent-task'
import { CHECKOUT_LOCKED, checkoutLocked, repositoryOf, trackWork } from './checkout-lock'
import { listTurns, previewRevert, revertToTurn, undoTurn } from './checkpoints'
import { alone } from './git'

/** A chat's checkpoints, and putting its files back: a revert or an undo has the repository to itself while it runs. */
export class AgentRestores {
  /** Chats whose files a revert is restoring; the agent must not start meanwhile. */
  /** Checkout folders where a revert or undo runs: nothing else starts in them until it ends. */
  private restoring = new Set<string>()

  constructor(
    private tasks: ReadonlyMap<string, Task>,
    private emit: (event: AgentTaskEvent) => void
  ) {}

  /** Where a chat's checkpoints live: its checkout, or `cwd` once a restart has dropped the task. */
  private checkpointCwd(taskId: string, cwd?: string): string | undefined {
    return this.tasks.get(taskId)?.request.cwd ?? cwd
  }

  turns(taskId: string, cwd?: string): Promise<TurnInfo[]> {
    const dir = this.checkpointCwd(taskId, cwd)
    return dir ? listTurns(dir, taskId).catch(() => []) : Promise.resolve([])
  }

  revertPreview(taskId: string, turn: number, cwd?: string): ReturnType<typeof previewRevert> {
    const dir = this.checkpointCwd(taskId, cwd)
    return dir ? previewRevert(dir, taskId, turn).catch((error) => ({ message: errorMessage(error) })) : Promise.resolve({ message: 'This chat has no checkout.' })
  }

  /** True while a revert or undo runs in the repository that holds `cwd`, from whichever of its folders it was asked. */
  restoringIn(cwd: string): boolean {
    const repository = repositoryOf(cwd)
    return [...this.restoring].some((dir) => repositoryOf(dir) === repository)
  }

  /**
   * What a revert and an undo need first: a checkout that is not being deleted, no agent working in
   * it (any chat's, not only this one), and no other restore. Taking it keeps new work out until
   * `restoring` is cleared.
   */
  claimRestore(taskId: string, cwd: string | undefined, verb: string): { dir: string } | { refused: { ok: false; message: string } } {
    const refuse = (message: string) => ({ refused: { ok: false as const, message } })
    const dir = this.checkpointCwd(taskId, cwd)
    if (!dir) return refuse('This chat has no checkout.')
    if (checkoutLocked(dir)) return refuse(CHECKOUT_LOCKED)
    // The restore rewrites the whole repository, so a chat in a sibling folder of it is in the way too.
    const repository = repositoryOf(dir)
    const working = [...this.tasks.values()].some((task) => task.running && repositoryOf(task.request.cwd) === repository)
    if (working) return refuse(`Stop the agent, or wait for it to finish, before ${verb}.`)
    if (this.restoringIn(dir)) return refuse('A revert is already running.')
    this.restoring.add(dir)
    return { dir }
  }

  /** A finished turn snapshots its files in the background. A restore waits for those, in any chat of the repository, so it is not recorded as the agent's change. */
  async settleTurnEnds(dir: string): Promise<void> {
    const repository = repositoryOf(dir)
    const ending = [...this.tasks.values()].filter((task) => task.turnEnded && repositoryOf(task.request.cwd) === repository)
    await Promise.all(ending.map((task) => task.turnEnded))
  }

  /**
   * Put the files back to before a turn. Files only: the agent's own memory
   * still holds the later turns, so its next turn is told what changed.
   * Refused while any agent works in the checkout, since it would write over the restored files.
   */
  async revertTurn(taskId: string, turn: number, cwd?: string): Promise<RevertOutcome> {
    return this.runTurnRestore(taskId, turn, cwd, true)
  }

  /**
   * Undo one turn: reverse exactly its file changes, keeping every later edit.
   * Refused, with nothing changed, when later edits overlap or any agent works in the checkout.
   * It waits behind Git actions in the same checkout, so none runs in the middle of it.
   */
  async undoTurn(taskId: string, turn: number, cwd?: string): Promise<RevertOutcome> {
    return this.runTurnRestore(taskId, turn, cwd, false)
  }

  private async runTurnRestore(taskId: string, turn: number, cwd: string | undefined, restore: boolean): Promise<RevertOutcome> {
    const claim = this.claimRestore(taskId, cwd, restore ? 'reverting' : 'undoing')
    if ('refused' in claim) return claim.refused
    const { dir } = claim
    const task = this.tasks.get(taskId)
    try {
      const work = restore ? revertToTurn : undoTurn
      await this.settleTurnEnds(dir)
      const outcome = await alone(dir, () => trackWork(dir, work(dir, taskId, turn, task?.request.checkpointLimit)))
      if (outcome.ok) {
        const note = restore
          ? `the developer reverted the files to how they were before turn ${turn}. ${outcome.fileCount} file(s) changed back. Your memory of the later turns is still there, but their file changes are gone`
          : `the developer undid the file changes of turn ${turn}. ${outcome.fileCount} file(s) changed back. Your memory of that turn is still there, but its file changes are gone`
        task?.notes.push(`Note from Farol: ${note}: read files again before you edit them.`)
      }
      this.emit({ kind: 'turns', taskId, ...(outcome.ok ? { undone: { turn, ...(restore ? { later: true } : {}) } } : {}) })
      return outcome
    } catch (error) {
      return { ok: false, message: errorMessage(error) }
    } finally {
      this.restoring.delete(dir)
    }
  }

  /** The restore that `claimRestore` let in has ended. */
  release(dir: string): void {
    this.restoring.delete(dir)
  }
}
