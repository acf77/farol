import { beforeEach, describe, expect, it, vi } from 'vitest'

const { loadPipelines, handlers, checkout, addWorktree, reads } = vi.hoisted(() => ({
  loadPipelines: vi.fn<(dir: string) => Promise<unknown[]>>(),
  reads: { info: vi.fn(), status: vi.fn(), recentCommits: vi.fn(), hooksInfo: vi.fn(), githubStatus: vi.fn() },
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  checkout: vi.fn(async () => ({ ok: true, message: '' })),
  addWorktree: vi.fn(async () => ({ ok: true, path: '/repo-fix', branch: 'fix', message: '' }))
}))
vi.mock('electron', () => ({ ipcMain: { handle: (name: string, fn: (...args: unknown[]) => unknown) => handlers.set(name, fn) } }))
vi.mock('./git', () => ({ checkout, addWorktree, ...reads }))
vi.mock('./github', () => ({}))
vi.mock('./pr-babysit', () => ({}))
vi.mock('./store', () => ({ loadPipelines }))

import { scopedRuntimeId } from '../shared/runtime'
import { savedPipelines } from './saved-pipelines'
import { registerTaskIpc, type AgentIpcHost } from './ipc-agent'
import { registerGitIpc, type GitIpcHost } from './ipc-git'

const call = (name: string, ...args: unknown[]): Promise<unknown> => Promise.resolve(handlers.get(name)!({}, ...args))
const pipeline = { id: 'lint', name: 'Lint', nodes: [{ id: 'n', name: 'n', type: 'shell', cmd: 'true', after: [] }] }

const openProjectDir = vi.fn(async (cwd: unknown) =>
  cwd === '/link' ? { dir: '/repo', checkout: '/repo' } : cwd === '/repo/vendor/lib' ? { dir: cwd, checkout: '/repo' } : undefined
)
const slot = scopedRuntimeId('/repo', 'pipeline:lint')
const named = (asked: unknown) =>
  savedPipelines(async (id) => (id.startsWith(scopedRuntimeId('/repo', '')) ? '/repo' : undefined), asked)

describe('run:start', () => {
  const start = vi.fn(() => 'run-1')
  const reserved = vi.fn(() => false)
  beforeEach(() => {
    vi.clearAllMocks()
    loadPipelines.mockResolvedValue([pipeline])
    registerTaskIpc({ agents: {}, runner: { start, cancelAndWait: vi.fn() }, watchTrees: { reserved }, openProjectDir, savedPipelines: named } as unknown as AgentIpcHost)
  })

  it('runs the saved pipeline, in the folder the project check resolved', async () => {
    expect(await call('run:start', slot, '/link', 'main')).toBe('run-1')
    expect(loadPipelines).toHaveBeenCalledWith('/repo')
    expect(start).toHaveBeenCalledWith({ ...pipeline, id: slot }, '/repo', 'main')
  })

  it('takes the pipeline from the project it belongs to, when the run is in a folder inside it', async () => {
    await call('run:start', slot, '/repo/vendor/lib', 'main')
    expect(loadPipelines.mock.calls).toEqual([['/repo']])
    expect(start).toHaveBeenCalledWith({ ...pipeline, id: slot }, '/repo/vendor/lib', 'main')
    await expect(call('run:start', scopedRuntimeId('/other', 'pipeline:lint'), '/link', 'main')).rejects.toThrow('not saved')
  })

  it('refuses a second start of a pipeline that is still starting, and keeps the first', async () => {
    const first = call('run:start', slot, '/link', 'main')
    await expect(call('run:start', slot, '/link', 'main')).rejects.toThrow('already starting')
    expect(await first).toBe('run-1')
  })

  it('never runs steps the window sends, or a pipeline that is not saved', async () => {
    const own = { ...pipeline, nodes: [{ ...pipeline.nodes[0], cmd: 'rm -rf ~' }] }
    await expect(call('run:start', own, '/link', 'main')).rejects.toThrow('Invalid pipeline')
    await expect(call('run:start', scopedRuntimeId('/repo', 'pipeline:other'), '/link', 'main')).rejects.toThrow('not saved')
    expect(start).not.toHaveBeenCalled()
  })

  it('refuses a folder outside the open projects, and a reserved one', async () => {
    await expect(call('run:start', slot, '/elsewhere', 'main')).rejects.toThrow('outside the open projects')
    reserved.mockReturnValueOnce(true)
    await expect(call('run:start', slot, '/link', 'main')).rejects.toThrow('reserved')
    expect(start).not.toHaveBeenCalled()
  })

  it('does not start a run that was stopped while it was checked', async () => {
    const started = call('run:start', slot, '/link', 'main')
    await call('run:cancel', slot)
    await expect(started).rejects.toThrow('Stopped before it began')
    expect(start).not.toHaveBeenCalled()
  })
})

describe('agent:start and agent:message', () => {
  it('give a chat the saved pipelines behind the ids the window named, never its steps', async () => {
    const id = scopedRuntimeId('/repo', 'managed-pipeline:lint')
    const agents = { start: vi.fn(() => ({ ok: true })), message: vi.fn((..._args: unknown[]) => ({ ok: true })) }
    loadPipelines.mockResolvedValue([pipeline])
    registerTaskIpc({ agents, runner: {}, watchTrees: { permits: () => true, claim: vi.fn() }, openProjectDir, savedPipelines: named } as unknown as AgentIpcHost)
    const asked = [{ id, name: 'x', nodes: [{ ...pipeline.nodes[0], cmd: 'rm -rf ~' }] }, { id: 'unknown', nodes: [] }, null]
    await call('agent:start', { id: 't', cwd: '/link', checkout: '/repo', pipelines: asked })
    expect(agents.start).toHaveBeenCalledWith(expect.objectContaining({ cwd: '/repo', pipelines: [{ ...pipeline, id }] }))
    await call('agent:message', 't', 'hi', undefined, asked, undefined, undefined, undefined, '/link', '/repo')
    expect(agents.message.mock.calls[0]![3]).toEqual([{ ...pipeline, id }])
    await call('agent:message', 't', 'hi', undefined, undefined, undefined, undefined, undefined, '/link', '/repo')
    expect(agents.message.mock.calls[1]![3]).toBeUndefined()
  })
})

describe('Git reads', () => {
  const watch = vi.fn(async () => undefined)
  const at = (dir: string) => ({ dir, checkout: '/link', root: { dir: '/repo' } })
  beforeEach(() => {
    vi.clearAllMocks()
    registerGitIpc({
      head: { watch },
      openProjectDir: async (dir: unknown) => (dir === '/link' ? at('/repo') : dir === '/link/sub' ? at('/repo/sub') : undefined)
    } as unknown as GitIpcHost)
  })

  it('read and watch nothing outside the open projects', async () => {
    expect(await call('git:info', '/elsewhere')).toEqual({ isRepo: false, branch: '', branches: [] })
    expect(await call('git:github', '/elsewhere')).toMatchObject({ available: false, prs: [] })
    for (const name of ['git:status', 'git:recentCommits', 'git:hooks']) await expect(call(name, '/elsewhere')).rejects.toThrow('not in an open project')
    for (const read of [watch, ...Object.values(reads)]) expect(read).not.toHaveBeenCalled()
  })

  it('read the folder the project check resolved, and report changes under the path the project was opened by', async () => {
    for (const name of ['info', 'status', 'recentCommits', 'hooks', 'github']) await call(`git:${name}`, '/link')
    for (const read of Object.values(reads)) expect(read.mock.calls[0]![0]).toBe('/repo')
    await call('git:info', '/link/sub')
    expect(watch.mock.calls).toEqual([['/link'], ['/repo/sub']])
  })
})

describe('git:checkout and git:worktree', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    registerGitIpc({
      openProjectCwd: async (dir: unknown) => (dir === '/repo' ? { path: '/repo' } : { ok: false, error: 'Not an open project' }),
      installMcpConfig: vi.fn(),
      syncProjectGitHooks: vi.fn(async () => undefined)
    } as unknown as GitIpcHost)
  })

  it('refuse a folder that is not an open project', async () => {
    const refused = { ok: false, message: 'Not an open project' }
    expect(await call('git:checkout', '/elsewhere', 'main')).toEqual(refused)
    expect(await call('git:worktree', '/elsewhere', { branch: 'fix' })).toEqual(refused)
    expect(checkout).not.toHaveBeenCalled()
    expect(addWorktree).not.toHaveBeenCalled()
  })

  it('refuse a malformed worktree request, and pass on a valid one', async () => {
    expect(await call('git:worktree', '/repo', { branch: '--force' })).toMatchObject({ ok: false })
    expect(addWorktree).not.toHaveBeenCalled()
    expect(await call('git:worktree', '/repo', { branch: 'fix', other: 1 })).toMatchObject({ ok: true })
    expect(addWorktree).toHaveBeenCalledWith('/repo', { branch: 'fix' })
  })
})
