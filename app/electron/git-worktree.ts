import fs from 'fs'
import path from 'path'
import { execCli } from './exec-cli'
import type { WorktreeRequest } from '../shared/worktree'
import {
  parseAlreadyOpenPath,
  parseWorktreeList,
  primaryRepoFolderName,
  worktreeFolderName,
  type WorktreeEntry
} from '../shared/worktree'
import { cliLastLine, git, refExists, resolveBase } from './git-cli'

export type WorktreeResult = {
  ok: boolean
  path?: string
  branch?: string
  reused?: boolean
  message: string
}

export async function resolveWorktreeRoot(
  cwd: string
): Promise<{ toplevel: string; bare: boolean; trees: WorktreeEntry[] } | { message: string }> {
  const [top, bareRes] = await Promise.all([
    git(cwd, ['rev-parse', '--show-toplevel']),
    git(cwd, ['rev-parse', '--is-bare-repository'])
  ])
  const bare = bareRes.code === 0 && bareRes.out.trim() === 'true'
  // Bare hubs have no work-tree toplevel; sibling worktrees still live next to `cwd`.
  const toplevel = top.code === 0 ? top.out.trim() : bare ? path.resolve(cwd) : ''
  if (!toplevel) {
    return { message: (top.err || top.out).trim() || 'not a git repository' }
  }
  const listed = await git(cwd, ['worktree', 'list', '--porcelain'])
  if (listed.code !== 0) return { message: 'Could not list worktrees.' }
  return { toplevel, bare, trees: parseWorktreeList(listed.out) }
}

/** The repository `dir` belongs to, by its shared Git folder; undefined when it is not in one. */
export async function repositoryOf(dir: string): Promise<string | undefined> {
  const res = await git(dir, ['rev-parse', '--git-common-dir'])
  return res.code === 0 && res.out.trim() ? realPath(path.resolve(dir, res.out.trim())) : undefined
}

/**
 * Whether the folder at `dir` is a worktree of `cwd`'s repository: Git lists it, and what is there now belongs
 * to that repository. A branch name proves neither, and another repository can sit where a listed worktree was.
 */
async function isOwnWorktree(cwd: string, dir: string, trees: WorktreeEntry[]): Promise<boolean> {
  if (!fs.existsSync(dir) || !trees.some((t) => realPath(t.path) === realPath(dir))) return false
  const [own, other] = await Promise.all([repositoryOf(cwd), repositoryOf(dir)])
  return own !== undefined && own === other
}

/**
 * The worktrees of `cwd`'s repository that may be trusted as its own. Git still lists one whose folder was removed,
 * and another repository can sit there now, so each folder must belong to this repository today.
 */
export async function ownWorktreePaths(cwd: string): Promise<string[]> {
  const listed = await git(cwd, ['worktree', 'list', '--porcelain'])
  if (listed.code !== 0) return []
  const trees = parseWorktreeList(listed.out).filter((t) => fs.existsSync(t.path))
  const [own, ...repositories] = await Promise.all([cwd, ...trees.map((t) => t.path)].map(repositoryOf))
  return own === undefined ? [] : trees.filter((_, i) => repositories[i] === own).map((t) => t.path)
}

async function reuseExistingWorktree(
  cwd: string,
  name: string,
  toplevel: string,
  bare: boolean,
  trees: WorktreeEntry[]
): Promise<WorktreeResult | null> {
  const existing = trees.find((t) => t.branch === name)
  if (existing && (await isOwnWorktree(cwd, existing.path, trees))) {
    return { ok: true, path: existing.path, branch: name, reused: true, message: '' }
  }

  const head = await git(cwd, ['rev-parse', '--abbrev-ref', 'HEAD'])
  // Never hand the bare hub back as a checkout — it cannot be used as a project cwd.
  if (!bare && head.out.trim() === name) {
    return { ok: true, path: toplevel, branch: name, reused: true, message: '' }
  }
  return null
}

export async function resolveWorktreeDest(
  toplevel: string,
  name: string,
  folder: string | undefined,
  trees: WorktreeEntry[]
): Promise<{ dest: string } | WorktreeResult> {
  const destBase = path.join(
    path.dirname(toplevel),
    worktreeFolderName(primaryRepoFolderName(toplevel, trees), name, folder)
  )
  if (fs.existsSync(destBase)) {
    const at = await git(destBase, ['rev-parse', '--abbrev-ref', 'HEAD'])
    if (at.code === 0 && at.out.trim() === name && (await isOwnWorktree(toplevel, destBase, trees))) {
      return { ok: true, path: destBase, branch: name, reused: true, message: '' }
    }
    // A folder the user named explicitly is not something to silently sidestep.
    if (folder?.trim()) {
      return { ok: false, message: `${path.basename(destBase)} already exists` }
    }
  }

  let dest = destBase
  for (let n = 2; fs.existsSync(dest); n++) dest = `${destBase}-${n}`
  return { dest }
}

async function buildWorktreeArgs(
  cwd: string,
  name: string,
  dest: string,
  base: string | undefined
): Promise<{ args: string[] } | { message: string }> {
  if (await refExists(cwd, `refs/heads/${name}`)) {
    return { args: ['worktree', 'add', dest, name] }
  }
  if (base?.trim()) {
    const from = await resolveBase(cwd, base)
    if (!from) return { message: `unknown branch ${base.trim()}` }
    // The base is where the branch starts, not where it is published: tracking origin/<base> would send its pushes there.
    return { args: ['worktree', 'add', '--no-track', '-b', name, dest, from.ref] }
  }
  if (await refExists(cwd, `refs/remotes/origin/${name}`)) {
    return { args: ['worktree', 'add', '--track', '-b', name, dest, `origin/${name}`] }
  }
  return { args: ['worktree', 'add', '-b', name, dest] }
}

/**
 * Open `branch` in a separate working copy so the project's current checkout
 * is left alone. Reuses an existing worktree for that branch when there is
 * one; otherwise creates a sibling folder (`repo-branch-name`, or `folder`).
 *
 * `base` only applies when the branch is being created — an existing branch is
 * checked out as it stands rather than being silently reset onto something else.
 */
export async function addWorktree(cwd: string, req: WorktreeRequest): Promise<WorktreeResult> {
  const name = req.branch.trim()
  if (!name) return { ok: false, message: 'Enter a branch name' }

  const root = await resolveWorktreeRoot(cwd)
  if ('message' in root) return { ok: false, message: root.message }

  const { trees } = root

  const reused = await reuseExistingWorktree(cwd, name, root.toplevel, root.bare, trees)
  if (reused) return reused

  const destOrReuse = await resolveWorktreeDest(root.toplevel, name, req.folder, trees)
  if ('ok' in destOrReuse) return destOrReuse

  const built = await buildWorktreeArgs(cwd, name, destOrReuse.dest, req.base)
  if ('message' in built) return { ok: false, message: built.message }

  const res = await git(cwd, built.args, 120_000)
  if (res.code !== 0) {
    const message = cliLastLine(res) || 'could not create worktree'
    const open = parseAlreadyOpenPath(message)
    if (open && (await isOwnWorktree(cwd, open, trees))) {
      return { ok: true, path: open, branch: name, reused: true, message: '' }
    }
    return { ok: false, message }
  }
  return { ok: true, path: destOrReuse.dest, branch: name, message: '' }
}

export function realPath(p: string): string {
  try {
    return fs.realpathSync(p)
  } catch {
    return path.resolve(p)
  }
}

/**
 * Delete the linked worktree folder at `cwd`. The branch stays. The primary
 * checkout is never removed. Without `force`, git refuses a folder with
 * uncommitted changes and `dirty` is set so the UI can offer a forced delete.
 */
export async function removeWorktree(
  cwd: string,
  force = false
): Promise<{ ok: boolean; message: string; dirty?: boolean }> {
  const listed = await execCli('git', cwd, ['worktree', 'list', '--porcelain'], 10_000)
  const trees = parseWorktreeList(listed.out)
  const primary = trees[0]?.path
  if (listed.code !== 0 || !primary) return { ok: false, message: 'Not a git worktree' }
  const target = realPath(cwd)
  if (realPath(primary) === target) {
    return { ok: false, message: 'The main checkout cannot be deleted' }
  }
  const entry = trees.find((t) => realPath(t.path) === target)
  if (!entry) return { ok: false, message: 'Not a linked worktree of this repository' }

  const res = await execCli('git', primary, ['worktree', 'remove', ...(force ? ['--force'] : []), entry.path], 120_000)
  if (res.code === 0) return { ok: true, message: '' }
  const message = cliLastLine(res) || 'could not remove worktree'
  return { ok: false, message, dirty: !force && /--force/.test(message) }
}
