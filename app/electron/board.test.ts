import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'fs/promises'
import os from 'os'
import path from 'path'
import { createBoardStore } from './board'

let dir: string
/** Linked worktrees resolve to the primary checkout, like `pipelineStoreRootFor`. */
const rootFor = async (checkout: string): Promise<string> => checkout.replace(/-feature$/, '')

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'farol-board-'))
})

afterEach(async () => {
  vi.restoreAllMocks()
  await fs.rm(dir, { recursive: true, force: true })
})

describe('createBoardStore', () => {
  it('shares one board between a repo and its worktrees, across store instances', async () => {
    const main = path.join(dir, 'repo')
    const worktree = path.join(dir, 'repo-feature')
    const store = createBoardStore(() => dir, rootFor)
    const added = await store.apply(worktree, [{ op: 'add', title: 'Ship it' }], { kind: 'developer' })
    expect(added).toMatchObject({ ok: true, key: main })
    const loaded = await createBoardStore(() => dir, rootFor).load(main)
    expect(loaded.key).toBe(main)
    expect(loaded.board.tickets.map((t) => t.title)).toEqual(['Ship it'])
  })

  it('keeps repositories apart', async () => {
    const store = createBoardStore(() => dir, rootFor)
    await store.apply(path.join(dir, 'a'), [{ op: 'add', title: 'A' }], { kind: 'developer' })
    expect((await store.load(path.join(dir, 'b'))).board.tickets).toEqual([])
  })

  it('applies concurrent changes in order against the newest board', async () => {
    const store = createBoardStore(() => dir, rootFor)
    const repo = path.join(dir, 'repo')
    await Promise.all([
      store.apply(repo, [{ op: 'add', title: 'One' }], { kind: 'developer' }),
      store.apply(repo, [{ op: 'add', title: 'Two' }], { kind: 'agent', chat: { chatId: 'c', title: 'Chat' } })
    ])
    const { board } = await store.load(repo)
    expect(board.tickets.map((t) => [t.id, t.title])).toEqual([
      ['T-1', 'One'],
      ['T-2', 'Two']
    ])
  })

  it('saves nothing and tells no one when a change is refused', async () => {
    const notify = vi.fn()
    const store = createBoardStore(() => dir, rootFor, notify)
    const result = await store.apply(path.join(dir, 'repo'), [{ op: 'remove', id: 'T-1' }], { kind: 'developer' })
    expect(result).toEqual({ ok: false, error: 'No ticket T-1.', key: path.join(dir, 'repo') })
    expect(notify).not.toHaveBeenCalled()
    await expect(fs.access(path.join(dir, 'boards.json'))).rejects.toThrow()
  })

  it('tells listeners the new board after a saved change', async () => {
    const notify = vi.fn()
    const store = createBoardStore(() => dir, rootFor, notify)
    await store.apply(path.join(dir, 'repo'), [{ op: 'add', title: 'A' }], { kind: 'developer' })
    expect(notify).toHaveBeenCalledWith({
      key: path.join(dir, 'repo'),
      board: expect.objectContaining({ next: 2, tickets: [expect.objectContaining({ id: 'T-1', title: 'A' })] })
    })
  })

  it('falls back to the checkout itself when the repo root cannot be read', async () => {
    const store = createBoardStore(() => dir, async () => {
      throw new Error('not a repo')
    })
    const folder = path.join(dir, 'plain')
    expect(await store.apply(folder, [{ op: 'add', title: 'A' }], { kind: 'developer' })).toMatchObject({ ok: true, key: folder })
  })

  it('refuses to read a corrupt file rather than overwriting it', async () => {
    await fs.writeFile(path.join(dir, 'boards.json'), '{nope', 'utf8')
    const store = createBoardStore(() => dir, rootFor)
    await expect(store.apply(path.join(dir, 'repo'), [{ op: 'add', title: 'A' }], { kind: 'developer' })).rejects.toThrow(
      'Could not read the board'
    )
    expect(await fs.readFile(path.join(dir, 'boards.json'), 'utf8')).toBe('{nope')
  })
})
