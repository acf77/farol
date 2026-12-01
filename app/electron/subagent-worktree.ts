/**
 * Private working copies for subagents that run at the same time, so they cannot overwrite each
 * other. Each is a detached linked worktree outside every checkout, holding the working copy as it
 * was when the call began, uncommitted edits included. It shares the repository's objects, but the
 * checkout's branch, index and stash list are never touched. Farol applies what the subagents
 * changed to the checkout once they have all ended.
 */

import fs from 'fs'
import os from 'os'
import path from 'path'
import { SUBAGENT_WORKTREE_DIR } from '../shared/worktree'
import { git } from './delegate-snapshot'
import { stillRunning } from './kill'

/** One folder per app launch, so a second Farol never sweeps away the copies of a live one. */
const PARENT = path.join(os.tmpdir(), SUBAGENT_WORKTREE_DIR)
const ROOT = path.join(PARENT, String(process.pid))

export interface SubagentWorktree {
  /** The copy of the repository, which `removeSubagentWorktree` deletes. */
  root: string
  /** The folder in the copy that matches the chat's folder, where the subagent works. */
  cwd: string
  gitFile: { dev: number; ino: number; contents: string }
}

async function worktreeGitFile(root: string): Promise<SubagentWorktree['gitFile']> {
  const file = path.join(root, '.git')
  const stat = await fs.promises.lstat(file)
  if (!stat.isFile()) throw new Error('The private copy Git file is not a regular file.')
  return { dev: stat.dev, ino: stat.ino, contents: await fs.promises.readFile(file, 'utf8') }
}

export async function intactWorktree(copy: SubagentWorktree): Promise<boolean> {
  try {
    const now = await worktreeGitFile(copy.root)
    return now.dev === copy.gitFile.dev && now.ino === copy.gitFile.ino && now.contents === copy.gitFile.contents
  } catch {
    return false
  }
}

/** A private copy of `cwd`'s repository holding exactly `tree`, a snapshot of its working copy. */
export async function addSubagentWorktree(cwd: string, tree: string, name: string, signal?: AbortSignal): Promise<SubagentWorktree> {
  const top = (await git(cwd, ['rev-parse', '--show-toplevel'], undefined, signal)).trim()
  const root = path.join(ROOT, name.replace(/[^A-Za-z0-9._-]/g, '-'))
  await fs.promises.mkdir(ROOT, { recursive: true })
  // Entries of copies that a crash left behind, whose folders are gone, would otherwise pile up.
  await git(cwd, ['worktree', 'prune'], undefined, signal)
  signal?.throwIfAborted()
  await fs.promises.mkdir(root)
  try {
    signal?.throwIfAborted()
    await git(cwd, ['worktree', 'add', '--detach', '--no-checkout', root], undefined, signal)
    await git(root, ['read-tree', '--reset', '-u', tree], undefined, signal)
    signal?.throwIfAborted()
    return { root, cwd: path.join(root, path.relative(top, await fs.promises.realpath(cwd))), gitFile: await worktreeGitFile(root) }
  } catch (error) {
    await removeSubagentWorktree(cwd, root)
    throw error
  }
}

/** Cleanup has its own deadline so it still runs after the turn was stopped. */
export async function removeSubagentWorktree(cwd: string, root: string): Promise<void> {
  if (path.dirname(root) !== ROOT) return
  await fs.promises.rm(root, { recursive: true, force: true }).catch(() => undefined)
  if (!fs.existsSync(root)) await git(cwd, ['worktree', 'prune'], undefined, AbortSignal.timeout(10_000)).catch(() => undefined)
}

/** Delete the copies of Farol launches that are gone: the app quit or crashed while subagents ran. */
export async function sweepSubagentWorktrees(): Promise<void> {
  for (const entry of await fs.promises.readdir(PARENT).catch(() => [])) {
    const pid = Number(entry)
    if (Number.isInteger(pid) && pid !== process.pid && !stillRunning([pid]).length) {
      await fs.promises.rm(path.join(PARENT, entry), { recursive: true, force: true }).catch(() => undefined)
    }
  }
}
