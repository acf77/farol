import fs from 'fs/promises'
import path from 'path'
import { randomUUID } from 'crypto'
import { applyBoardOps, emptyBoard, sanitizeBoard, type Board, type BoardResult, type BoardStore } from '../shared/board'

/** A change worked out against the newest board; `save` keeps a board that changed nothing on screen. */
export type BoardChangeFn = (board: Board, now: number) => BoardResult & { save?: boolean }

export interface BoardFileStore extends BoardStore {
  /** Any change, run in the same queue as every other against the newest saved board. */
  change(checkout: string, fn: BoardChangeFn): Promise<BoardResult & { key: string }>
}

/**
 * Boards in userData, one per repository. `repoRootFor` maps any checkout to the key of its repo (the
 * primary checkout, so linked worktrees share one board), and `userDataDir` is a thunk so the store can
 * be built before Electron is ready. Every change runs in one queue against the newest saved board.
 */
export function createBoardStore(
  userDataDir: () => string,
  repoRootFor: (checkout: string) => Promise<string>,
  notify?: (event: { key: string; board: Board }) => void
): BoardFileStore {
  let queue: Promise<unknown> = Promise.resolve()
  const file = (): string => path.join(userDataDir(), 'boards.json')

  async function keyFor(checkout: string): Promise<string> {
    const root = await repoRootFor(checkout).catch(() => checkout)
    return path.resolve(root)
  }

  async function readAll(): Promise<Record<string, Board>> {
    let raw: string
    try {
      raw = await fs.readFile(file(), 'utf8')
    } catch (error) {
      if ((error as { code?: string }).code === 'ENOENT') return {}
      throw error
    }
    let value: unknown
    try {
      value = JSON.parse(raw) as unknown
    } catch (error) {
      throw new Error('Could not read the board', { cause: error })
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Board storage is invalid')
    const all: Record<string, Board> = {}
    for (const [key, board] of Object.entries(value as Record<string, unknown>)) all[key] = sanitizeBoard(board)
    return all
  }

  async function writeAll(all: Record<string, Board>): Promise<void> {
    const target = file()
    const temp = `${target}.${process.pid}.${randomUUID()}.tmp`
    try {
      await fs.mkdir(path.dirname(target), { recursive: true })
      await fs.writeFile(temp, JSON.stringify(all, null, 2) + '\n', 'utf8')
      await fs.rename(temp, target)
    } catch (error) {
      await fs.rm(temp, { force: true }).catch(() => {})
      throw error
    }
  }

  /** Serialize work, but let a failed operation settle so later ones still run. */
  function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const result = queue.then(task, task)
    queue = result.then(
      () => {},
      () => {}
    )
    return result
  }

  async function change(checkout: string, fn: BoardChangeFn): Promise<BoardResult & { key: string }> {
    const key = await keyFor(checkout)
    return enqueue(async () => {
      const all = await readAll()
      const { save, ...result } = fn(all[key] ?? emptyBoard(), Date.now())
      if (!result.ok || (!result.changes.length && !save)) return { ...result, key }
      all[key] = result.board
      await writeAll(all)
      try {
        notify?.({ key, board: result.board })
      } catch {
        // A closed window cannot be told; the board is saved either way.
      }
      return { ...result, key }
    })
  }

  return {
    async load(checkout) {
      const key = await keyFor(checkout)
      return enqueue(async () => ({ key, board: (await readAll())[key] ?? emptyBoard() }))
    },
    apply: (checkout, ops, actor) => change(checkout, (board, now) => applyBoardOps(board, ops, actor, now)),
    change
  }
}
