import { ipcMain } from 'electron'
import type { AgentTaskRequest, GitHubInfo, GitInfo, MergeStrategy, Pipeline } from '../shared/types'
import { parseWorktreeRequest } from '../shared/worktree'
import { addWorktree, bringPrConflicts, checkout, commitAll, draftCommit, draftPullRequest, githubStatus, hooksInfo, info as gitInfo, pull as gitPull, push as gitPush, recentCommits, removeWorktree, status as gitStatus, type HeadWatcher } from './git'
import { isWatchTask, validWatchTarget } from '../shared/pr-target'
import { createPullRequest, mergePullRequest, repositoryPrs } from './github'
import { babysitWake, mergeWatch, readBabysit, type WatchWorktrees } from './pr-babysit'
import type { Confined } from './confine'
import { loadOpenProjects, loadSettings } from './store'
import { withIdleCheckout } from './checkout-lock'

/** What the Git panel's IPC needs from the app: its watchers, and its checks on which folder a request may touch. */
export interface GitIpcHost {
  head: HeadWatcher
  watchTrees: WatchWorktrees
  openProjectCwd: (projectPath: unknown) => Promise<{ path: string } | { ok: false; error: string }>
  openProjectDir: (cwd: unknown) => Promise<Confined | undefined>
  installMcpConfig: (dir: string, socketFor?: string) => void
  syncProjectGitHooks: (dir: string, socketFor?: string, pipelines?: Pipeline[]) => Promise<void>
  quiesce: (dir: string) => Promise<string | null>
}

/** Delete an open project's linked worktree. Everything working in it stops first, so nothing writes during removal. */
export function registerWorktreeIpc({ head, openProjectCwd, quiesce }: GitIpcHost): void {
  ipcMain.handle('git:removeWorktree', async (_e, projectPath: unknown, force: unknown) => {
    const cwd = await openProjectCwd(projectPath)
    if ('error' in cwd) return { ok: false, message: cwd.error }
    let restoreWatcher = false
    try {
      return await withIdleCheckout(cwd.path, quiesce, async () => {
        head.unwatch(cwd.path)
        restoreWatcher = true
        const res = await removeWorktree(cwd.path, force === true)
        restoreWatcher = !res.ok
        return res
      })
    } finally {
      // HEAD discovery runs Git, which cannot start until the deletion lock is released.
      if (restoreWatcher) await head.watch(cwd.path)
    }
  })
}

const NOT_OPEN = 'This folder is not in an open project.'

/** What the Git panel reads. The renderer names the folder, so it must be in an open project or a linked worktree of one. */
function registerGitReadIpc({ head, openProjectDir }: GitIpcHost): void {
  const readDir = async (projectPath: unknown): Promise<string> => {
    const at = await openProjectDir(projectPath)
    if (!at) throw new Error(NOT_OPEN)
    return at.dir
  }
  ipcMain.handle('git:info', async (_e, projectPath: unknown): Promise<GitInfo> => {
    const at = await openProjectDir(projectPath)
    if (!at) return { isRepo: false, branch: '', branches: [] }
    // Changes are reported under the path the project was opened by, which may lead here through a link.
    void head.watch(at.dir === at.root.dir ? at.checkout : at.dir)
    return gitInfo(at.dir)
  })
  ipcMain.handle('git:status', async (_e, projectPath: unknown, base?: unknown) =>
    gitStatus(await readDir(projectPath), typeof base === 'string' ? base : undefined)
  )
  ipcMain.handle('git:recentCommits', async (_e, projectPath: unknown) => recentCommits(await readDir(projectPath)))
  ipcMain.handle('git:hooks', async (_e, projectPath: unknown) => hooksInfo(await readDir(projectPath)))
  ipcMain.handle('git:github', async (_e, projectPath: unknown): Promise<GitHubInfo> => {
    const at = await openProjectDir(projectPath)
    return at ? githubStatus(at.dir) : { available: false, message: NOT_OPEN, prs: [] }
  })
}

export function registerGitIpc(host: GitIpcHost): void {
  const { openProjectCwd, installMcpConfig, syncProjectGitHooks } = host
  registerGitReadIpc(host)
  ipcMain.handle('git:checkout', async (_e, projectPath: unknown, branch: string) => {
    const cwd = await openProjectCwd(projectPath)
    if ('error' in cwd) return { ok: false, message: cwd.error }
    return checkout(cwd.path, branch)
  })
  ipcMain.handle('git:worktree', async (_e, projectPath: string, request: unknown) => {
    const cwd = await openProjectCwd(projectPath)
    if ('error' in cwd) return { ok: false, message: cwd.error }
    const req = parseWorktreeRequest(request)
    if ('error' in req) return { ok: false, message: req.error }
    const res = await addWorktree(cwd.path, req)
    if (res.ok && res.path && res.path !== cwd.path) {
      installMcpConfig(res.path, cwd.path)
      void syncProjectGitHooks(res.path, cwd.path)
    }
    return res
  })
  ipcMain.handle(
    'git:draftCommit',
    async (
      _e,
      projectPath: string,
      provider: AgentTaskRequest['provider'],
      model?: string,
      files?: string[]
    ) => {
      const cwd = await openProjectCwd(projectPath)
      if ('error' in cwd) return cwd
      return draftCommit(
        cwd.path,
        provider,
        typeof model === 'string' ? model : undefined,
        Array.isArray(files) ? files.filter((file) => typeof file === 'string') : undefined
      )
    }
  )
  ipcMain.handle(
    'git:commit',
    async (_e, projectPath: string, message: string, files?: string[]) => {
      const cwd = await openProjectCwd(projectPath)
      if ('error' in cwd) return cwd
      return commitAll(
        cwd.path,
        typeof message === 'string' ? message : '',
        Array.isArray(files) ? files.filter((f) => typeof f === 'string') : undefined
      )
    }
  )
  ipcMain.handle('git:push', async (_e, projectPath: string) => {
    const cwd = await openProjectCwd(projectPath)
    if ('error' in cwd) return { ok: false, message: cwd.error }
    return gitPush(cwd.path)
  })
  ipcMain.handle('git:pull', async (_e, projectPath: string) => {
    const cwd = await openProjectCwd(projectPath)
    if ('error' in cwd) return { ok: false, message: cwd.error }
    return gitPull(cwd.path)
  })
  ipcMain.handle(
    'git:createPr',
    async (_e, projectPath: string, base?: string, title?: string, body?: string) => {
      const cwd = await openProjectCwd(projectPath)
      if ('error' in cwd) return { ok: false, message: cwd.error }
      return createPullRequest(
        cwd.path,
        typeof base === 'string' ? base : undefined,
        typeof title === 'string' ? title : undefined,
        typeof body === 'string' ? body : undefined
      )
    }
  )
  ipcMain.handle(
    'git:draftPr',
    async (
      _e,
      projectPath: string,
      provider: AgentTaskRequest['provider'],
      model?: string,
      base?: string
    ) => {
      const cwd = await openProjectCwd(projectPath)
      if ('error' in cwd) return cwd
      return draftPullRequest(
        cwd.path,
        provider,
        typeof model === 'string' ? model : undefined,
        typeof base === 'string' ? base : undefined
      )
    }
  )
  ipcMain.handle('git:mergePr', async (_e, projectPath: string, strategy: MergeStrategy) => {
    const cwd = await openProjectCwd(projectPath)
    if ('error' in cwd) return { ok: false, message: cwd.error }
    return mergePullRequest(cwd.path, strategy)
  })
  ipcMain.handle('git:bringConflicts', async (_e, projectPath: string, base?: string) => {
    const cwd = await openProjectCwd(projectPath)
    if ('error' in cwd) return { ok: false, message: cwd.error }
    return bringPrConflicts(cwd.path, typeof base === 'string' ? base : undefined)
  })
}

/** Where babysitting reads pull request `number`: an open project or one of its worktrees, and a real number. */
async function babysitTarget(
  openProjectDir: GitIpcHost['openProjectDir'],
  cwd: unknown,
  number: unknown
): Promise<{ dir: string; number: number } | { ok: false; message: string }> {
  const at = await openProjectDir(cwd)
  if (!at) return { ok: false, message: 'Not an open project.' }
  if (typeof number !== 'number' || !Number.isSafeInteger(number) || number < 1) return { ok: false, message: 'Not a pull request number.' }
  return { dir: at.dir, number }
}

/** Babysitting a pull request; the folder must be an open project or one of its worktrees. */
export function registerBabysitIpc({ watchTrees, openProjectDir, quiesce }: GitIpcHost): void {
  ipcMain.handle('git:cleanupWatch', async (_e, cwd: unknown, number: unknown, task: unknown) => {
    const target = await babysitTarget(openProjectDir, cwd, number)
    if (!('dir' in target)) return target
    if (!isWatchTask(task)) return {ok:false,message:'Invalid watch.'}
    return watchTrees.cleanup(target.dir,target.number,task,async ()=>(await loadOpenProjects()).paths,quiesce)
  })
  ipcMain.handle('git:repositoryPrs', async (_e, cwd: unknown, number?: unknown) => {
    if (number === undefined) {
      const at = await openProjectDir(cwd)
      return at ? repositoryPrs(at.dir) : {ok:false,message:'Not an open project.'}
    }
    const target = await babysitTarget(openProjectDir, cwd,number)
    return 'dir' in target ? repositoryPrs(target.dir,target.number) : target
  })
  ipcMain.handle('git:babysitRead', async (_e, cwd: unknown, number: unknown, repo?: unknown) => {
    const target = await babysitTarget(openProjectDir, cwd, number)
    return 'dir' in target ? readBabysit(target.dir, target.number, typeof repo === 'string' ? repo : undefined) : target
  })
  ipcMain.handle(
    'git:babysitWake',
    async (_e, cwd: unknown, number: unknown, wake: unknown, allow: unknown, selected?: { task?: unknown; target?: unknown }) => {
      const target = await babysitTarget(openProjectDir, cwd, number)
      if (!('dir' in target)) return target
      const raw = (wake ?? {}) as { failed?: unknown; comments?: unknown }
      const failed = Array.isArray(raw.failed) ? raw.failed.filter((name): name is string => typeof name === 'string') : []
      const comments = Array.isArray(raw.comments) ? raw.comments.filter((id): id is number => typeof id === 'number') : []
      const perms = (allow ?? {}) as { push?: unknown; reply?: unknown }
      if (selected) {
        const { task, target: pr } = selected
        if (!isWatchTask(task) || !validWatchTarget(pr, target.number))
          return { ok: false, message: 'Invalid watch.' }
        const enabled = (await loadSettings()).gitActions
        return watchTrees.prepare(
          target.dir,
          task,
          pr,
          { failed, comments },
          { push: enabled && perms.push === true, reply: enabled && perms.reply === true }
        )
      }
      return babysitWake(target.dir, target.number, { failed, comments }, { push: perms.push === true, reply: perms.reply === true })
    }
  )
  // mergePullRequest checks the strategy, and merges only while `number` is the branch's open pull request.
  ipcMain.handle('git:babysitMerge', async (_e, cwd: unknown, number: unknown, strategy: unknown, pr?: unknown) => {
    const target = await babysitTarget(openProjectDir, cwd, number)
    if ('dir' in target && pr !== undefined) {
      if (!validWatchTarget(pr, target.number)) return { ok: false, message: 'Invalid watch.' }
      return mergeWatch(target.dir, pr, strategy, await loadSettings())
    }
    return 'dir' in target ? mergePullRequest(target.dir, strategy as MergeStrategy, target.number) : target
  })
}
