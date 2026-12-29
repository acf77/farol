import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { userData, handlers } = vi.hoisted(() => ({
  userData: { dir: '' },
  handlers: new Map<string, (...args: unknown[]) => unknown>()
}))
vi.mock('electron', () => ({
  app: { getPath: () => userData.dir },
  safeStorage: {},
  ipcMain: { handle: (name: string, fn: (...args: unknown[]) => unknown) => handlers.set(name, fn) }
}))
vi.mock('./media', () => ({}))

import { confineTo } from './confine'
import { registerProjectIpc, type ProjectIpcHost } from './ipc-project'
import { ProjectAccess } from './project-access'
import { ownWorktreePaths } from './git'
import { scopedRuntimeId } from '../shared/runtime'
import { loadOpenProjects, loadProjectRoots, PipelineWatcher, queuePipelineSave } from './store'

let base: string
let project: string
let worktree: string
let other: string
const worktreesOf = async (p: string) => (p === project ? [worktree] : [])
const openPaths = async () => (await loadOpenProjects()).paths

beforeEach(() => {
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bf-access-')))
  const dirs = ['data', 'project', 'worktree', 'other'].map((name) => path.join(base, name))
  for (const dir of dirs) fs.mkdirSync(dir)
  ;[userData.dir, project, worktree, other] = dirs as [string, string, string, string]
})
afterEach(() => fs.rmSync(base, { recursive: true, force: true }))

describe('ProjectAccess', () => {
  it('does not let the window add a folder nobody chose', async () => {
    const access = new ProjectAccess(worktreesOf)
    expect(await access.open(other)).toBeUndefined()
    expect(await access.save([other], other)).toEqual({ previous: [], current: [] })
    expect(await openPaths()).toEqual([])
  })

  it('opens and saves a chosen project and its linked worktrees, and nothing a link leads to', async () => {
    const access = new ProjectAccess(worktreesOf)
    await access.choose(project)
    fs.symlinkSync(other, path.join(project, 'link'))
    expect(await access.open(worktree)).toMatchObject({ path: worktree })
    expect(await access.open(path.join(project, 'link'))).toBeUndefined()
    for (const bad of [undefined, 1, '', path.join(project, 'gone')]) expect(await access.open(bad)).toBeUndefined()
    await access.save([project, worktree, other, 7], other)
    expect(await loadOpenProjects()).toEqual({ paths: [project, worktree], activePath: project })
  })

  it('restores saved projects after a restart, and lets a closed one back only when it is chosen again', async () => {
    const before = new ProjectAccess(worktreesOf)
    await before.choose(project)
    await before.save([project], project)
    const access = new ProjectAccess(worktreesOf)
    expect(await access.open(project)).toMatchObject({ path: project })
    await access.save([], null)
    expect(await openPaths()).toEqual([])
    expect(await access.open(project)).toBeUndefined()
    await access.save([project], project)
    expect(await openPaths()).toEqual([])
    await access.choose(project)
    await access.save([project], project)
    expect(await openPaths()).toEqual([project])
  })
})

describe('a project that closes during a check', () => {
  const opened = async (of = worktreesOf): Promise<ProjectAccess> => {
    const access = new ProjectAccess(of)
    await access.choose(project)
    await access.open(worktree)
    await access.save([project, worktree], project)
    return access
  }

  it('keeps what it is held to in the answer already under way', async () => {
    const access = await opened()
    const stat = fs.promises.stat.bind(fs.promises)
    let closing: Promise<unknown> | undefined
    const spy = vi.spyOn(fs.promises, 'stat').mockImplementation((async (p: string) => {
      // Only the first check waits: closing checks folders too.
      if (!closing) await (closing = access.save([project], project))
      return stat(p)
    }) as unknown as typeof fs.promises.stat)
    const roots = await loadProjectRoots().finally(() => spy.mockRestore())
    expect(closing).toBeDefined()
    expect(roots.get(worktree)).toMatchObject({ path: worktree, dir: worktree })
    expect([...(await loadProjectRoots()).keys()]).toEqual([project])
  })

  it('is not opened again by a request that began before', async () => {
    let asked = (): void => undefined
    let answer = (): void => undefined
    const reached = new Promise<void>((resolve) => (asked = resolve))
    const held = new Promise<void>((resolve) => (answer = resolve))
    let hold = false
    const access = await opened(async (p) => {
      if (hold) {
        asked()
        await held
      }
      return worktreesOf(p)
    })
    await access.save([project], project)
    hold = true
    const opening = access.open(worktree)
    await reached
    await access.save([], null)
    answer()
    expect(await opening).toBeUndefined()
    await access.save([worktree], worktree)
    expect(await openPaths()).toEqual([])
  })
})

it('finds the open project a slot id belongs to', async () => {
  const access = new ProjectAccess(worktreesOf)
  await access.choose(project)
  await access.save([project], project)
  expect(await access.pipelineHome(scopedRuntimeId(project, 'pipeline:lint'))).toBe(project)
  for (const id of [scopedRuntimeId(other, 'pipeline:lint'), 'lint']) expect(await access.pipelineHome(id)).toBeUndefined()
})

describe('a worktree replaced by another repository', () => {
  const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@e', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' })
  const call = (name: string, ...args: unknown[]): Promise<unknown> => Promise.resolve(handlers.get(name)!({}, ...args))
  const repo = (dir: string): void => {
    git(dir, 'init')
    git(dir, 'commit', '--allow-empty', '-m', 'init')
  }
  let linked: string
  beforeEach(() => {
    linked = path.join(base, 'linked')
    repo(project)
    git(project, 'worktree', 'add', '-b', 'fix', linked)
  })
  const replace = (): void => {
    fs.rmSync(linked, { recursive: true })
    fs.mkdirSync(linked)
    repo(linked)
    fs.writeFileSync(path.join(linked, 'a.txt'), 'theirs')
    expect(git(project, 'worktree', 'list')).toContain(linked)
  }

  it('is not one of the repository\'s own worktrees', async () => {
    expect(await ownWorktreePaths(project)).toEqual([project, linked])
    replace()
    expect(await ownWorktreePaths(project)).toEqual([project])
  })

  it('loses its access while it is still open, and stays without it after a restart', async () => {
    const access = new ProjectAccess(ownWorktreePaths)
    await access.choose(project)
    await access.open(linked)
    await access.save([project, linked], linked)
    expect(await access.openPaths()).toEqual([project, linked])
    expect(await access.confine(linked)).toMatchObject({ dir: linked })

    replace()
    for (const now of [access, new ProjectAccess(ownWorktreePaths)]) {
      expect(await now.confine(path.join(linked, 'a.txt'))).toBeUndefined()
      expect(await now.confine(linked, linked)).toBeUndefined()
      expect(await now.openPaths()).toEqual([project])
      expect(await now.open(linked)).toBeUndefined()
      expect(await now.confine(project)).toMatchObject({ dir: project })
    }
  })

  it('is refused too when the worktree itself was the folder a person chose, until they choose it again', async () => {
    const access = new ProjectAccess(ownWorktreePaths)
    await access.choose(linked)
    await access.save([linked], linked)
    replace()
    expect(await access.confine(linked)).toBeUndefined()
    await access.choose(linked)
    await access.save([linked], linked)
    expect(await access.confine(linked)).toMatchObject({ dir: linked })
  })

  it('cannot be opened, saved, read or written through the project requests', async () => {
    const access = new ProjectAccess(ownWorktreePaths)
    await access.choose(project)
    await access.save([project], project)
    registerProjectIpc({
      openProject: async (dir: unknown) => (await access.open(dir)) ?? null,
      openProjectDir: async (cwd: unknown) => access.confine(cwd)
    } as unknown as ProjectIpcHost)
    expect(await call('project:openPath', linked)).toMatchObject({ path: linked })
    await access.save([project, linked], linked)
    await access.save([project], project)

    replace()
    expect(await call('project:openPath', linked)).toBeNull()
    await access.save([project, linked], linked)
    expect(await openPaths()).toEqual([project])
    expect(await call('project:readFile', linked, 'a.txt')).toMatchObject({ ok: false })
    expect(await call('project:writeFile', linked, 'a.txt', 'x')).toMatchObject({ ok: false })
    expect(await call('pipelines:load', linked)).toEqual([])
  })
})

describe('project requests', () => {
  const call = (name: string, ...args: unknown[]): Promise<unknown> => Promise.resolve(handlers.get(name)!({}, ...args))
  const watch = vi.fn(async () => undefined)
  const syncProjectGitHooks = vi.fn(async () => undefined)
  beforeEach(async () => {
    vi.clearAllMocks()
    const access = new ProjectAccess(worktreesOf)
    await access.choose(project)
    await access.save([project], project)
    for (const dir of [project, worktree, other]) fs.writeFileSync(path.join(dir, 'a.txt'), 'old')
    registerProjectIpc({
      openProjectDir: async (cwd: unknown) => access.confine(cwd),
      pipelineFiles: { watch },
      syncProjectGitHooks
    } as unknown as ProjectIpcHost)
  })

  it('read and write files of an open project and its worktrees', async () => {
    for (const dir of [project, worktree]) {
      expect(await call('project:listFiles', dir)).toEqual(['a.txt'])
      expect(await call('project:readFile', dir, 'a.txt')).toMatchObject({ ok: true, content: 'old' })
      expect(await call('project:writeFile', dir, 'a.txt', 'new')).toMatchObject({ ok: true })
      expect(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8')).toBe('new')
    }
  })

  it('load, watch and save pipelines where the check led, though the link was redirected right after it', async () => {
    const link = path.join(base, 'link')
    const redirecting = async () => {
      fs.rmSync(link, { force: true })
      fs.symlinkSync(project, link)
      const at = await confineTo([project], link)
      fs.rmSync(link)
      fs.symlinkSync(other, link)
      return at
    }
    registerProjectIpc({ openProjectDir: redirecting, pipelineFiles: { watch }, syncProjectGitHooks } as unknown as ProjectIpcHost)
    await call('pipelines:save', link, [])
    expect(await call('pipelines:load', link)).toEqual([])
    expect(fs.existsSync(path.join(project, '.farol', 'pipelines.json'))).toBe(true)
    expect(watch).toHaveBeenCalledWith(project, link)
    expect(syncProjectGitHooks).toHaveBeenCalledWith(project, link, [])
    expect(fs.readdirSync(other)).toEqual(['a.txt'])
  })

  it('reports a pipeline change from the folder that was checked, under the name the window knows', async () => {
    const link = path.join(base, 'link')
    fs.symlinkSync(other, link)
    const changed = vi.fn()
    const close = vi.fn()
    const watchDir = vi.spyOn(fs, 'watch').mockReturnValue({ close } as unknown as fs.FSWatcher)
    const watcher = new PipelineWatcher(changed)
    await watcher.watch(project, link)
    await watcher.watch(project, link)
    expect(watchDir.mock.calls.map(([dir]) => dir)).toEqual([path.join(project, '.farol')])
    fs.writeFileSync(path.join(project, '.farol', 'pipelines.json'), '[]')
    const onEvent = watchDir.mock.calls[0]![1] as unknown as (event: string, filename: string) => void
    onEvent('change', 'pipelines.json')
    await vi.waitFor(() => expect(changed).toHaveBeenCalledWith(project, link, []))

    await watcher.watch(worktree, link)
    expect(close).toHaveBeenCalledTimes(1)
    expect(watchDir.mock.calls[1]![0]).toBe(path.join(worktree, '.farol'))
    watcher.stop()
    watchDir.mockRestore()
    expect(fs.existsSync(path.join(other, '.farol'))).toBe(false)
  })

  it('gives a named project access only while it is open', async () => {
    const access = new ProjectAccess(worktreesOf)
    expect(await access.confine(worktree, project)).toMatchObject({ dir: worktree })
    expect(await access.confine(other, project)).toBeUndefined()
    await access.save([project], project)
    await access.save([], null)
    expect(await access.confine(project, project)).toBeUndefined()
  })

  it('never write pipelines or attachments through a link', async () => {
    const config = path.join(project, '.farol')
    fs.symlinkSync(other, config)
    await expect(call('pipelines:save', project, [])).rejects.toThrow('not a link')
    expect(await call('project:saveAttachment', project, 'x.txt', new ArrayBuffer(1))).toBeNull()
    fs.rmSync(config)
    fs.mkdirSync(config)
    fs.symlinkSync(path.join(other, 'a.txt'), path.join(config, 'pipelines.json'))
    await expect(call('pipelines:save', project, [])).rejects.toThrow('not a link')
    expect(fs.readdirSync(other)).toEqual(['a.txt'])
    expect(fs.readFileSync(path.join(other, 'a.txt'), 'utf8')).toBe('old')
    expect(fs.readdirSync(config)).toEqual(['pipelines.json'])
  })

  it('load pipelines only after a save asked for earlier, and leave no other file behind', async () => {
    const mine = { id: 'mine', name: 'Mine', nodes: [] }
    const saved = call('pipelines:save', project, [mine])
    expect(await call('pipelines:load', project)).toEqual([mine])
    await saved
    expect(fs.readdirSync(path.join(project, '.farol'))).toEqual(['pipelines.json'])
  })

  it('reports no change for a project that closed while its pipelines were loading', async () => {
    const changed = vi.fn()
    const close = vi.fn()
    const watchDir = vi.spyOn(fs, 'watch').mockReturnValue({ close } as unknown as fs.FSWatcher)
    const watcher = new PipelineWatcher(changed)
    await watcher.watch(project, project)
    let release = (): void => undefined
    const held = queuePipelineSave(() => new Promise<void>((resolve) => (release = resolve)))
    const onEvent = watchDir.mock.calls[0]![1] as unknown as (event: string, filename: string) => void
    onEvent('change', 'pipelines.json')
    await new Promise((resolve) => setTimeout(resolve, 200))
    watcher.unwatch(project)
    release()
    await held
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(close).toHaveBeenCalledTimes(1)
    expect(changed).not.toHaveBeenCalled()
    watchDir.mockRestore()
  })

  it('touch nothing outside the open projects', async () => {
    expect(await call('project:listFiles', other)).toEqual([])
    for (const name of ['listDir', 'readFile', 'writeFile']) expect(await call(`project:${name}`, other, 'a.txt', 'new')).toMatchObject({ ok: false })
    expect(await call('project:saveAttachment', other, 'x.txt', new ArrayBuffer(1))).toBeNull()
    expect(await call('pipelines:load', other)).toEqual([])
    await expect(call('pipelines:save', other, [])).rejects.toThrow('not in an open project')
    expect(watch).not.toHaveBeenCalled()
    expect(syncProjectGitHooks).not.toHaveBeenCalled()
    expect(fs.readdirSync(other)).toEqual(['a.txt'])
    expect(fs.readFileSync(path.join(other, 'a.txt'), 'utf8')).toBe('old')
  })
})
