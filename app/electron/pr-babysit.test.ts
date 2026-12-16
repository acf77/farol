import { beforeEach, expect, it, vi } from 'vitest'
import { checkoutLocked } from './checkout-lock'
import { mergeWatch, readBabysit, WatchWorktrees } from './pr-babysit'

const mocks = vi.hoisted(() => ({
  repositoryPrs: vi.fn(),
  mergeSelected: vi.fn(),
  selectedPr: vi.fn(),
  pullRequestComments: vi.fn(),
  watchTree: vi.fn(),
  removeCleanWatchTree: vi.fn()
}))
vi.mock('./github', () => mocks)
vi.mock('./git', () => ({
  watchTree: mocks.watchTree,
  watchBranch: () => 'managed',
  info: async () => ({ worktrees: [{ path: '/tree', branch: 'managed' }] }),
  removeCleanWatchTree: mocks.removeCleanWatchTree,
  alone: (_cwd: string, run: () => unknown) => run()
}))

const target = { repo: 'base/repo', headRepo: 'peer/repo', number: 52, headRefName: 'fix', headRefOid: 'a'.repeat(40) }
const pr = { ...target, state: 'OPEN', eligible: true, push: false, reply: true, checks: [{ name: 'lint', state: 'failed' }] }
const task = 'repo-x:agent:pr-watch:00000000-0000-4000-8000-000000000000:52'
const wake = { failed: ['lint'], comments: [] }
const allow = { push: true, reply: false }

beforeEach(() => {
  vi.clearAllMocks()
  mocks.repositoryPrs.mockResolvedValue({ ok: true, value: [pr] })
  mocks.selectedPr.mockResolvedValue({ ok: true, value: pr })
  mocks.pullRequestComments.mockResolvedValue({ ok: true, value: { comments: [], reviews: [], threads: [] } })
  mocks.watchTree.mockResolvedValue({ ok: true, path: '/tree', branch: 'farol/pr-52' })
})

it('monitors remotely, then binds just the trusted local checkout and intersects permissions', async () => {
  const manager = new WatchWorktrees(() => false)
  expect(await readBabysit('/root', 52, target.repo)).toMatchObject({ ok: true, value: { snapshot: { headSha: target.headRefOid } } })
  expect(mocks.watchTree).not.toHaveBeenCalled()
  expect(await manager.prepare('/root', task, target, wake, allow)).toMatchObject({ ok: true, value: { worktree: '/tree' } })
  expect(manager.binding(task)).toMatchObject({ target, push: false, reply: false })
  expect(manager.permits(task, '/tree', '/tree')).toBe(true)
  expect(manager.permits(task, '/root', '/root')).toBe(false)
  expect(manager.permits('other', '/tree', '/tree')).toBe(false)
  expect((await manager.prepare('/root', task + '1', target, wake, allow)).ok).toBe(false)
  manager.release(task)
  expect(manager.permits(task, '/tree', '/tree')).toBe(false)
})

it('rejects a changed revision after preparation and never binds a stopped task', async () => {
  const manager = new WatchWorktrees(() => false)
  mocks.selectedPr.mockResolvedValueOnce({ ok: true, value: pr }).mockResolvedValueOnce({ ok: false, message: 'moved' })
  expect(await manager.prepare('/root', task, target, wake, allow)).toMatchObject({ ok: false, message: 'moved' })
  const pending = manager.prepare('/root', task, target, wake, allow)
  manager.release(task)
  expect((await pending).ok).toBe(false)
  expect(manager.binding(task)).toBeUndefined()
})

it('stops on merge without preparing a checkout or reading comments', async () => {
  mocks.repositoryPrs.mockResolvedValue({ ok: true, value: [{ ...pr, state: 'MERGED' }] })
  expect(await readBabysit('/root', 52, target.repo)).toMatchObject({ ok: true, value: { snapshot: { state: 'merged' } } })
  expect(mocks.pullRequestComments).not.toHaveBeenCalled()
  expect(mocks.watchTree).not.toHaveBeenCalled()
})

it('guards both paths and releases abandoned launches without expiring claimed watches', async () => {
  vi.useFakeTimers()
  try {
    const manager = new WatchWorktrees(() => false)
    await manager.prepare('/root', task, target, wake, allow)
    expect(manager.permits('other', '/tree/sub', '/root')).toBe(false)
    expect(manager.permits('other', '/root', '/tree')).toBe(false)
    vi.advanceTimersByTime(31000)
    expect(manager.reserved('/tree')).toBe(false)
    await manager.prepare('/root', task, target, wake, allow)
    manager.claim(task)
    vi.advanceTimersByTime(31000)
    expect(manager.reserved('/tree')).toBe(true)
    const cancel = vi.fn()
    manager.disconnect(cancel)
    expect(cancel).toHaveBeenCalledWith(task)
    expect(manager.reserved('/tree')).toBe(false)
  } finally {
    vi.useRealTimers()
  }
})

it('locks cleanup through removal and preserves open, busy or unsettled worktrees', async () => {
  let busy = true
  const manager = new WatchWorktrees(() => busy)
  const cleanup = (paths: string[], error: string | null = null) =>
    manager.cleanup(
      '/root',
      52,
      task,
      async () => paths,
      async () => error
    )
  expect((await cleanup([])).ok).toBe(false)
  busy = false
  expect((await cleanup(['/tree/sub'])).ok).toBe(false)
  expect((await cleanup([], 'still running')).ok).toBe(false)
  expect(mocks.removeCleanWatchTree).not.toHaveBeenCalled()
  mocks.removeCleanWatchTree.mockImplementation(async (dir: string) => ({ ok: checkoutLocked(dir) }))
  expect((await cleanup([])).ok).toBe(true)
  expect(checkoutLocked('/tree')).toBe(false)
})

it('allows only the configured merge strategy with both automation switches enabled', async () => {
  const settings = { gitActions: true, babysitMerge: true, babysitMergeStrategy: 'squash' as const }
  await mergeWatch('/root', target, 'merge', settings)
  await mergeWatch('/root', target, 'squash', { ...settings, gitActions: false })
  await mergeWatch('/root', target, 'squash', { ...settings, babysitMerge: false })
  expect(mocks.mergeSelected).not.toHaveBeenCalled()
  await mergeWatch('/root', target, 'squash', settings)
  expect(mocks.mergeSelected).toHaveBeenCalledWith('/root', target, 'squash')
})
