import { createHash } from 'node:crypto'
import { validRepository, type PrTarget } from '../shared/pr-target'
import { branchNameError } from '../shared/worktree'
import { execCli } from './exec-cli'
import { CHECKOUT_LOCKED, checkoutLocked, trackWork } from './checkout-lock'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { runAiOnce } from './ai-oneshot'
import { inTurn } from './repo-queue'
import {
  activeHooks,
  commitBlockReason,
  conflictMergeBase,
  conflictResolvePrompt,
  isSafeBranchName,
  isSecretPath,
  parseAheadBehind,
  parseGitStatus,
  parseNumstat,
  parseMergeTreeConflictPaths,
  pickPushRemote,
  pushBlockReason,
  committableFiles
} from '../shared/git-status'
import { GIT_HOOK_EVENTS } from '../shared/types'
import { branchMoved, staleFilesMessage } from '../shared/git-action'
import { quoteShellArg } from '../shared/graph'
import type {
  AiProvider,
  GitCommit,
  GitHookEvent,
  GitHookInfo,
  GitHookRun,
  GitHubInfo,
  GitInfo,
  GitStatus,
  GitStatusFile,
  Pipeline
} from '../shared/types'
import { githubGitEnv, githubInfo } from './github'
import { CREDENTIAL_NONCE_ENV, releaseCredential } from './git-credential-broker'
import { shieldHooks } from './git-hook-shield'
import type { WorktreeRequest } from '../shared/worktree'
import {
  parseAlreadyOpenPath,
  parseWorktreeList,
  pipelineStoreRoot,
  primaryRepoFolderName,
  worktreeFolderName,
  type WorktreeEntry
} from '../shared/worktree'

/**
 * Real git, read through the CLI. Plain `execFile` rather than a PTY: this is
 * data for the UI, not something the user watches scroll by.
 */

/** Run git. Refused while the checkout is being deleted. Tracked so a delete can wait for it. */
function git(
  cwd: string,
  args: string[],
  timeout = 10_000
): Promise<{ code: number; out: string; err: string }> {
  if (checkoutLocked(cwd)) return Promise.resolve({ code: 1, out: '', err: CHECKOUT_LOCKED })
  return trackWork(cwd, execCli('git', cwd, args, timeout))
}

/** What git prints when a remote refuses the credentials it was given. */
const AUTH_FAILURE =
  /authentication failed|invalid (username|credentials)|could not read (username|password)|permission to .+ denied|returned error: 40[13]/i

/** The remote a push or fetch uses when the caller names none: the upstream of the current branch. */
async function upstreamRemote(cwd: string): Promise<string | undefined> {
  const head = await git(cwd, ['symbolic-ref', '-q', 'HEAD'])
  if (head.code !== 0) return undefined
  const res = await git(cwd, ['for-each-ref', '--format=%(upstream:remotename)', head.out.trim()])
  return res.out.trim() || undefined
}

/** The current branch, and the remote and full ref it tracks, read from its config; undefined when either is missing. */
async function upstreamTarget(cwd: string): Promise<{ branch: string; remote: string; ref: string } | undefined> {
  const head = await git(cwd, ['symbolic-ref', '-q', 'HEAD'])
  const branch = head.out.trim().replace(/^refs\/heads\//, '')
  if (head.code !== 0 || !branch) return undefined
  const [remote, ref] = await Promise.all(
    ['remote', 'merge'].map(async (key) => (await git(cwd, ['config', '--get', `branch.${branch}.${key}`])).out.trim())
  )
  return remote && !remote.startsWith('-') && ref.startsWith('refs/heads/') ? { branch, remote, ref } : undefined
}

/** Only an https://github.com remote spends the one-use token grant; a hook can redeem a grant git never asked for. */
async function isGithubHttps(cwd: string, remote: string, push: boolean): Promise<boolean> {
  const res = await git(cwd, ['remote', 'get-url', ...(push ? ['--push'] : []), '--', remote])
  return res.code === 0 && /^https:\/\/([^@/]*@)?github\.com\//i.test(res.out.trim())
}

/**
 * Remote git with Farol's GitHub token, only for an https://github.com remote. On auth refuse (128) retry
 * once with machine creds. A push keeps its hooks, run without the grant; a fetch runs with hooks off.
 */
async function gitRemote(
  cwd: string,
  args: string[],
  timeout: number,
  remote?: string
): Promise<{ code: number; out: string; err: string }> {
  const push = args[0] === 'push'
  const named = remote ?? (await upstreamRemote(cwd))
  const direct = named?.startsWith('https://github.com/') && args.includes(named)
  const env = named && (direct || await isGithubHttps(cwd, named, push)) ? await githubGitEnv() : undefined
  if (!env) return git(cwd, push ? args : ['-c', `core.hooksPath=${os.devNull}`, ...args], timeout)
  // A fetch runs no hook. A push runs its hooks through shims that drop the grant, which git may never spend.
  const shield = push ? shieldHooks(await hooksInfo(cwd)) : undefined
  const run = shield ? [...shield.args, ...args] : ['-c', `core.hooksPath=${os.devNull}`, ...args]
  try {
    // Tracked like `git()`: a delete must wait for a push or fetch that is still running here.
    const res = checkoutLocked(cwd)
      ? { code: 1, out: '', err: CHECKOUT_LOCKED }
      : await trackWork(cwd, execCli('git', cwd, run, timeout, env))
    if (res.code !== 128 || !AUTH_FAILURE.test(res.err)) return res
    return git(cwd, push ? args : run, timeout)
  } finally {
    shield?.cleanup()
    releaseCredential(env[CREDENTIAL_NONCE_ENV])
  }
}

function cliFirstLine(res: { out: string; err: string }): string {
  return (res.err || res.out).trim().split('\n').filter(Boolean)[0] ?? ''
}

function cliLastLine(res: { out: string; err: string }): string {
  const lines = (res.err || res.out).trim().split('\n').filter(Boolean)
  return lines.length ? lines[lines.length - 1]! : ''
}

async function refExists(cwd: string, ref: string): Promise<boolean> {
  const res = await git(cwd, ['show-ref', '--verify', '--quiet', ref])
  return res.code === 0
}

/** The top folder of the checkout `cwd` is in, or undefined outside a repository. Git names changed files from there. */
export async function repoRoot(cwd: string): Promise<string | undefined> {
  const res = await git(cwd, ['rev-parse', '--show-toplevel'])
  return res.code === 0 ? res.out.trim() || undefined : undefined
}

/**
 * Run `task` alone on the checkout `cwd` is in. Git locks one command at a time, but a commit is
 * several (read the status, stage, commit, undo the staging if it failed), a push reads the status
 * and then pushes HEAD, and a pull, a merge or a branch switch rewrites what those read: two of them
 * interleaved can commit each other's files, commit onto a branch that was switched under them, or
 * push another branch than the one they checked. The queue
 * is per checkout, named by the top folder git reports, so a subfolder and the top share it, and
 * a linked worktree, which has its own index, does not.
 */
export async function alone<T>(cwd: string, task: () => Promise<T>): Promise<T> {
  return inTurn((await repoRoot(cwd)) ?? path.resolve(cwd), task)
}

/**
 * What the Git actions of one agent turn hold fixed. `branch` is the branch the checkout was on
 * when the first began; undefined means HEAD was detached, or could not be read, and an action
 * then goes on only while HEAD is still not on a branch. So a branch switch queued between a
 * commit and a push cannot make the push or the pull request name another branch. `signal` ends
 * with the turn: an action still waiting for its turn on the checkout does not begin. `tree` is the
 * working copy as the turn's last attempt left it, which is what validation saw: a commit goes on
 * only with files still as they were then, and with none known (undefined) no file can be checked,
 * so none is committed. A caller with no scope (the Git panel, an MCP tool) holds nothing fixed.
 */
export interface GitScope {
  taskId?: string
  onValidated?: (sha:string) => void
  branch: string | undefined
  tree: string | undefined
  /** No validated snapshot exists to check a commit against (a request over the bridge). */
  anyTree?: boolean
  signal?: AbortSignal
}

/** The branch HEAD is on, or undefined when it is detached or `cwd` is not in a repository. */
export async function currentBranch(cwd: string): Promise<string | undefined> {
  const res = await git(cwd, ['symbolic-ref', '--short', '-q', 'HEAD'])
  return res.code === 0 ? res.out.trim() || undefined : undefined
}

/**
 * Why an agent's action must not go on, asked when its turn on the checkout comes: the turn was
 * stopped while the action waited, or a branch switch ahead of it moved the checkout off the
 * branch the turn began on. An action already running is never asked: it finishes. A commit and a
 * push ask inside their own turn; a pull request, which has no git function of its own, asks in
 * the turn it takes through `alone`.
 */
export async function refusal(cwd: string, scope?: GitScope): Promise<string | undefined> {
  if (!scope) return undefined
  if (scope.signal?.aborted) return 'Stopped before it began.'
  const now = await currentBranch(cwd)
  return now === scope.branch ? undefined : branchMoved(scope.branch, now)
}

export async function info(cwd: string): Promise<GitInfo> {
  const [inside, bareRes] = await Promise.all([
    git(cwd, ['rev-parse', '--is-inside-work-tree']),
    git(cwd, ['rev-parse', '--is-bare-repository'])
  ])
  const bare = bareRes.code === 0 && bareRes.out.trim() === 'true'
  const inWorkTree = inside.code === 0 && inside.out.trim() === 'true'
  if (!inWorkTree && !bare) {
    return { isRepo: false, branch: '', branches: [] }
  }

  const [head, list, remoteList, trees] = await Promise.all([
    git(cwd, ['rev-parse', '--abbrev-ref', 'HEAD']),
    git(cwd, ['branch', '--format=%(refname:short)', '--sort=-committerdate']),
    git(cwd, ['branch', '-r', '--format=%(refname:short)', '--sort=-committerdate']),
    git(cwd, ['worktree', 'list', '--porcelain'])
  ])

  // Keep detached worktrees too: they are still checkouts a project can open into,
  // so todo sharing must resolve them to their root.
  const worktrees = parseWorktreeList(trees.out)

  const branch = head.out.trim()
  const branches = list.out
    .split('\n')
    .map((b) => b.trim())
    .filter(Boolean)
  const local = new Set(branches)
  // `origin/HEAD` is a symref alias — and `%(refname:short)` renders it as the
  // bare remote name, so require a `remote/branch` shape. A remote branch that
  // already exists locally adds nothing to a "start from…" list either.
  const remotes = remoteList.out
    .split('\n')
    .map((b) => b.trim())
    .filter((b) => b.includes('/') && !b.endsWith('/HEAD') && !local.has(b.replace(/^[^/]+\//, '')))

  // Detached HEAD reports "HEAD"; show the short sha instead.
  if (branch === 'HEAD') {
    const sha = await git(cwd, ['rev-parse', '--short', 'HEAD'])
    return {
      isRepo: true,
      branch: sha.out.trim() || 'detached',
      branches,
      remotes,
      detached: true,
      bare,
      worktrees
    }
  }

  return {
    isRepo: true,
    branch,
    branches: branches.includes(branch) ? branches : [branch, ...branches],
    remotes,
    bare,
    worktrees
  }
}

export function checkout(cwd: string, branch: string): Promise<{ ok: boolean; message: string }> {
  return alone(cwd, () => checkoutNow(cwd, branch))
}

async function checkoutNow(cwd: string, branch: string): Promise<{ ok: boolean; message: string }> {
  // Git would read a leading dash as an option, and refuses to create such a branch, so there is none to switch to.
  if (typeof branch !== 'string' || !branch.trim() || branch.startsWith('-')) {
    return { ok: false, message: `"${branch}" is not a branch name.` }
  }
  const bare = await git(cwd, ['rev-parse', '--is-bare-repository'])
  if (bare.code === 0 && bare.out.trim() === 'true') {
    return {
      ok: false,
      message: 'Bare repository — open a branch worktree as a project instead of checking out here'
    }
  }
  const res = await git(cwd, ['checkout', branch])
  // git writes "Switched to branch 'x'" to stderr, so use it for both outcomes.
  const message = cliFirstLine(res)
  return { ok: res.code === 0, message }
}

/**
 * Resolve a user-supplied base into a ref git can start a branch from, and say
 * whether it is remote-tracking (which earns `--track`). `staging` matches a
 * local branch first, then `origin/staging`.
 */
async function resolveBase(
  cwd: string,
  base: string
): Promise<{ ref: string; remote: boolean } | null> {
  const b = base.trim()
  if (!b) return null
  if (await refExists(cwd, `refs/heads/${b}`)) return { ref: b, remote: false }
  if (await refExists(cwd, `refs/remotes/${b}`)) return { ref: b, remote: true }
  if (await refExists(cwd, `refs/remotes/origin/${b}`)) return { ref: `origin/${b}`, remote: true }
  return null
}

/**
 * Ref to merge when reproducing a PR/base conflict. Prefer `origin/<base>` so a
 * stale local branch of the same name cannot hide the conflicts GitHub reported.
 */
async function resolveConflictSource(cwd: string, base: string): Promise<string | null> {
  const b = base.trim()
  if (!b) return null
  if (await refExists(cwd, `refs/remotes/origin/${b}`)) return `origin/${b}`
  const from = await resolveBase(cwd, b)
  return from?.ref ?? null
}

type WorktreeResult = {
  ok: boolean
  path?: string
  branch?: string
  reused?: boolean
  message: string
}

async function resolveWorktreeRoot(
  cwd: string
): Promise<{ toplevel: string; bare: boolean } | { message: string }> {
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
  return { toplevel, bare }
}

async function reuseExistingWorktree(
  cwd: string,
  name: string,
  toplevel: string,
  bare: boolean,
  trees: WorktreeEntry[]
): Promise<WorktreeResult | null> {
  const existing = trees.find((t) => t.branch === name)
  if (existing && fs.existsSync(existing.path)) {
    return { ok: true, path: existing.path, branch: name, reused: true, message: '' }
  }

  const head = await git(cwd, ['rev-parse', '--abbrev-ref', 'HEAD'])
  // Never hand the bare hub back as a checkout — it cannot be used as a project cwd.
  if (!bare && head.out.trim() === name) {
    return { ok: true, path: toplevel, branch: name, reused: true, message: '' }
  }
  return null
}

async function resolveWorktreeDest(
  toplevel: string,
  name: string,
  folder: string | undefined,
  repoFolder: string
): Promise<{ dest: string } | WorktreeResult> {
  const destBase = path.join(
    path.dirname(toplevel),
    worktreeFolderName(repoFolder, name, folder)
  )
  if (fs.existsSync(destBase)) {
    const at = await git(destBase, ['rev-parse', '--abbrev-ref', 'HEAD'])
    if (at.code === 0 && at.out.trim() === name) {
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

  const listed = await git(cwd, ['worktree', 'list', '--porcelain'])
  const trees = parseWorktreeList(listed.out)
  const repoFolder = primaryRepoFolderName(root.toplevel, trees)

  const reused = await reuseExistingWorktree(cwd, name, root.toplevel, root.bare, trees)
  if (reused) return reused

  const destOrReuse = await resolveWorktreeDest(root.toplevel, name, req.folder, repoFolder)
  if ('ok' in destOrReuse) return destOrReuse

  const built = await buildWorktreeArgs(cwd, name, destOrReuse.dest, req.base)
  if ('message' in built) return { ok: false, message: built.message }

  const res = await git(cwd, built.args, 120_000)
  if (res.code !== 0) {
    const message = cliLastLine(res) || 'could not create worktree'
    const open = parseAlreadyOpenPath(message)
    if (open && fs.existsSync(open)) {
      return { ok: true, path: open, branch: name, reused: true, message: '' }
    }
    return { ok: false, message }
  }
  return { ok: true, path: destOrReuse.dest, branch: name, message: '' }
}

function realPath(p: string): string {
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

async function mergeTree(
  cwd: string,
  ref: string
): Promise<{ code: number; out: string }> {
  const tree = await git(cwd, ['merge-tree', '--write-tree', ref, 'HEAD'])
  return { code: tree.code, out: `${tree.out}\n${tree.err}` }
}

/** Paths that would conflict if `base` were merged into HEAD. */
async function mergeConflictPaths(cwd: string, base: string): Promise<string[]> {
  const ref = await resolveConflictSource(cwd, base)
  if (!ref) return []
  const tree = await mergeTree(cwd, ref)
  if (tree.code !== 1) return []
  return parseMergeTreeConflictPaths(tree.out)
}

/** Whether merging HEAD into `base` would conflict. Skipped when that ref is missing. */
export async function mergeBaseConflicts(
  cwd: string,
  base = 'staging'
): Promise<{ base: string; conflicts: boolean } | undefined> {
  const head = await git(cwd, ['rev-parse', '--abbrev-ref', 'HEAD'])
  const branch = head.out.trim()
  if (!branch || branch === 'HEAD' || branch === base) return undefined

  const from = await resolveBase(cwd, base)
  if (!from) return undefined
  const tree = await mergeTree(cwd, from.ref)
  if (tree.code === 0) return { base, conflicts: false }
  if (tree.code === 1) return { base, conflicts: true }
  return undefined
}

/** GitHub PR plus conflicted paths from a local merge-tree against the PR base. */
export async function githubStatus(cwd: string): Promise<GitHubInfo> {
  const info = await githubInfo(cwd)
  const pr = info.prs[0]
  if (!pr?.hasConflicts || !pr.base) return info
  const files = await mergeConflictPaths(cwd, pr.base)
  return files.length ? { ...info, conflictFiles: files } : info
}

const CONFLICTS_IN_TREE = 'Conflicts are already in the working tree.'

/** Merge `base` into HEAD so conflict markers exist for the agent to edit. */
export function mergeForConflicts(
  cwd: string,
  base?: string
): Promise<{ ok: boolean; message: string; files: string[] }> {
  return alone(cwd, () => mergeForConflictsNow(cwd, base))
}

async function mergeForConflictsNow(
  cwd: string,
  base?: string
): Promise<{ ok: boolean; message: string; files: string[] }> {
  const st = await status(cwd)
  if (st.conflicts.length) {
    return {
      ok: true,
      message: CONFLICTS_IN_TREE,
      files: st.conflicts.map((file) => file.path)
    }
  }
  if (!st.clean) {
    return {
      ok: false,
      message: 'Commit or stash local changes before merging the pull request base.',
      files: []
    }
  }
  if (!base) {
    return { ok: false, message: 'Could not determine the branch to merge.', files: [] }
  }
  // `base` comes from the renderer or from GitHub: git must not read it as an option or a refspec.
  if (!isSafeBranchName(base)) {
    return { ok: false, message: `"${base}" is not a valid branch name.`, files: [] }
  }
  await gitRemote(cwd, ['fetch', 'origin', base], 120_000, 'origin')
  const from = await resolveConflictSource(cwd, base)
  if (!from) {
    return { ok: false, message: `Could not find ${base} to merge.`, files: [] }
  }
  const res = await git(cwd, ['merge', '--no-commit', '--no-ff', from], 120_000)
  const next = await status(cwd)
  if (next.conflicts.length) {
    return {
      ok: true,
      message: `Merged ${base} with conflicts.`,
      files: next.conflicts.map((file) => file.path)
    }
  }
  await git(cwd, ['merge', '--abort'])
  if (res.code === 0) {
    return { ok: false, message: `Merge of ${base} completed without conflicts.`, files: [] }
  }
  return { ok: false, message: cliFirstLine(res) || `Could not merge ${base}.`, files: [] }
}

/** Materialize PR/base conflicts and return the prompt to send to Chat. */
export async function bringPrConflicts(
  cwd: string,
  selectedBase?: string
): Promise<{ ok: boolean; message: string; prompt?: string }> {
  const gh = await githubInfo(cwd)
  const pr = gh.prs[0]
  // An open pull request's base is authoritative over the UI selection, which may be stale.
  const st = await status(cwd, pr?.base || selectedBase)
  const base = pr?.base || selectedBase || conflictMergeBase(st, gh)
  if (!st.conflicts.length && !pr?.hasConflicts && !st.baseMerge?.conflicts) {
    return { ok: false, message: 'No pull request conflicts to resolve.' }
  }
  const merged = await mergeForConflicts(cwd, base)
  if (!merged.ok) return { ok: false, message: merged.message }
  return {
    ok: true,
    message: merged.message,
    prompt: conflictResolvePrompt({
      pr: pr?.number,
      base: base || 'the other branch',
      files: merged.files
    })
  }
}

/**
 * Resolves `cwd`'s hooks directory for *writing* Farol-managed scripts. Null
 * outside a repo, and also null when `core.hooksPath` points outside `.git`
 * (e.g. a Husky/lefthook `.husky` directory) — that location is tracked,
 * committable worktree state, and writing or deleting a Farol-managed script
 * there would land this machine's absolute paths in the repo, or delete a
 * file another tool owns.
 *
 * The safety check compares against `--git-common-dir`, not
 * `--absolute-git-dir`: in a linked worktree the git-dir is the
 * worktree-private `.git/worktrees/<name>`, but hooks always live in the
 * *shared* `.git/hooks` under the common dir (mirrors `pipelineStoreRootFor`,
 * which has the same worktree/common-dir distinction).
 */
async function hooksDirFor(cwd: string): Promise<string | null> {
  // `--path-format=absolute` matches how `--git-common-dir` resolves symlinks
  // (e.g. macOS's `/tmp` → `/private/tmp`) so it isn't fooled by a symlink in
  // `cwd`. The path actually used stays `cwd`-relative, matching every
  // caller's existing expectations.
  const [dir, absDir, commonDir] = await Promise.all([
    git(cwd, ['rev-parse', '--git-path', 'hooks']),
    git(cwd, ['rev-parse', '--path-format=absolute', '--git-path', 'hooks']),
    git(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
  ])
  if (dir.code !== 0 || absDir.code !== 0 || commonDir.code !== 0) return null
  const absHooks = absDir.out.trim()
  const commonDirAbs = commonDir.out.trim()
  if (absHooks !== commonDirAbs && !absHooks.startsWith(commonDirAbs + path.sep)) return null
  return path.resolve(cwd, dir.out.trim())
}

/**
 * Hooks git will actually run for `cwd`'s repo — respects `core.hooksPath`
 * (e.g. a Husky/lefthook `.husky` directory), skips `.sample` templates.
 * Used both to list hooks in the UI and to explain a failed commit/push, so
 * unlike `hooksDirFor` it does NOT restrict to the directory Farol may write
 * into — a repo using Husky still has real hooks git will run.
 */
export async function hooksInfo(cwd: string): Promise<GitHookInfo[]> {
  const dir = await git(cwd, ['rev-parse', '--git-path', 'hooks'])
  if (dir.code !== 0) return []
  const hooksPath = path.resolve(cwd, dir.out.trim())

  let entries: string[]
  try {
    entries = fs.readdirSync(hooksPath)
  } catch {
    return []
  }

  return entries
    .filter((name) => !name.startsWith('.') && !name.endsWith('.sample'))
    .map((name) => {
      const full = path.join(hooksPath, name)
      let enabled: boolean
      try {
        fs.accessSync(full, fs.constants.X_OK)
        enabled = fs.statSync(full).isFile()
      } catch {
        enabled = false
      }
      return { name, path: full, enabled }
    })
    .sort((a, b) => a.name.localeCompare(b.name))
}

/** Marks a hook script as ours, so a sync never clobbers a hook the user wrote by hand. */
const MANAGED_HOOK_MARKER = '# farol-managed-hook'

/** Where a hook script finds the app that can run its pipelines. */
interface ManagedHookRuntime {
  /** `process.execPath` — the Electron binary, run headless via `ELECTRON_RUN_AS_NODE`. */
  execPath: string
  /** Path to the built `git-hook.js` runtime, passed to `execPath` as its one argument. */
  scriptPath: string
  /** This project's bridge socket, so the hook can reach the running app without it. */
  socketPath: string
}

// No `[ -f scriptPath ]` check: in a packaged build scriptPath lives inside
// app.asar, which `test -f` cannot see even though Electron's Node can read it.
// `[ -x execPath ]` already confirms the app binary is installed.
function managedHookScript(event: GitHookEvent, runtime: ManagedHookRuntime): string {
  return [
    '#!/bin/sh',
    MANAGED_HOOK_MARKER,
    '# Generated by Farol from .farol/pipelines.json — do not edit by hand.',
    '# Skips silently when Farol is not open, so this hook is harmless without it.',
    `[ -S ${quoteShellArg(runtime.socketPath)} ] || exit 0`,
    `[ -x ${quoteShellArg(runtime.execPath)} ] || exit 0`,
    `ELECTRON_RUN_AS_NODE=1 FAROL_SOCKET=${quoteShellArg(runtime.socketPath)} ${quoteShellArg(runtime.execPath)} ${quoteShellArg(runtime.scriptPath)} ${event}`,
    'exit $?',
    ''
  ].join('\n')
}

function isManagedHookFile(file: string): boolean {
  try {
    return fs.readFileSync(file, 'utf8').includes(MANAGED_HOOK_MARKER)
  } catch {
    return false
  }
}

/**
 * Installs or removes Farol-managed hook scripts so `.git/hooks` matches which
 * events `pipelines` are configured for. Never touches a hook file that isn't
 * already Farol's — a hand-written hook always wins. `.git` isn't versioned,
 * so this has to re-run per clone; the pipeline config that drives it is
 * shared in `.farol/pipelines.json`.
 */
export async function syncManagedHooks(
  cwd: string,
  pipelines: Pipeline[],
  runtime: ManagedHookRuntime
): Promise<void> {
  const hooksPath = await hooksDirFor(cwd)
  if (!hooksPath) return
  fs.mkdirSync(hooksPath, { recursive: true })

  for (const event of GIT_HOOK_EVENTS) {
    const wanted = pipelines.some((p) => p.gitHooks?.includes(event))
    const file = path.join(hooksPath, event)
    const exists = fs.existsSync(file)

    if (!wanted) {
      if (exists && isManagedHookFile(file)) fs.rmSync(file, { force: true })
      continue
    }
    if (exists && !isManagedHookFile(file)) continue // a real hook the user wrote — leave it alone
    fs.writeFileSync(file, managedHookScript(event, runtime))
    fs.chmodSync(file, 0o755) // `mode` on writeFileSync only applies when the file is new
  }
}

/** Hooks that could have caused a failed commit/push, with the raw output they (or git) printed. */
async function hookRunFor(
  cwd: string,
  kind: 'commit' | 'push',
  output: string
): Promise<GitHookRun | undefined> {
  const hooks = activeHooks(await hooksInfo(cwd), kind)
  return hooks.length ? { hooks: hooks.map((hook) => hook.name), output } : undefined
}

const UNTRACKED_COUNT_LIMIT = 1_000_000

/** Line count of an untracked text file, or undefined for directories, binaries and huge files. */
async function untrackedLines(file: string): Promise<number | undefined> {
  try {
    const stat = await fs.promises.stat(file)
    if (!stat.isFile() || stat.size > UNTRACKED_COUNT_LIMIT) return undefined
    const text = await fs.promises.readFile(file)
    if (text.includes(0)) return undefined
    if (!text.length) return 0
    let lines = 0
    for (const byte of text) if (byte === 10) lines++
    return text[text.length - 1] === 10 ? lines : lines + 1
  } catch {
    return undefined
  }
}

/** Attach +/- line counts (against HEAD) to every changed file. */
async function withLineCounts<T extends Pick<GitStatus, 'staged' | 'unstaged' | 'untracked' | 'conflicts'>>(
  cwd: string,
  parsed: T
): Promise<T> {
  const diff = await git(cwd, ['diff', 'HEAD', '--numstat', '--no-renames'])
  const counts = diff.code === 0 ? parseNumstat(diff.out) : new Map()
  const fill = async (files: GitStatusFile[], untracked: boolean): Promise<GitStatusFile[]> =>
    Promise.all(
      files.map(async (file) => {
        const known = counts.get(file.path)
        if (known) return { ...file, ...known }
        if (!untracked) return file
        const added = await untrackedLines(path.join(cwd, file.path))
        return added === undefined ? file : { ...file, added, removed: 0 }
      })
    )
  const [staged, unstaged, untracked, conflicts] = await Promise.all([
    fill(parsed.staged, false),
    fill(parsed.unstaged, false),
    fill(parsed.untracked, true),
    fill(parsed.conflicts, false)
  ])
  return { ...parsed, staged, unstaged, untracked, conflicts }
}

/** Commit selection needs individual paths, including both sides of a rename. */
export async function status(cwd: string, base?: string, individualFiles = false): Promise<GitStatus> {
  const [porcelain, tracking, baseMerge, remotes, unpublished] = await Promise.all([
    git(cwd, ['status', '--porcelain=v1', '-z', ...(individualFiles ? ['--untracked-files=all', '--no-renames'] : [])]),
    git(cwd, ['rev-list', '--left-right', '--count', '@{upstream}...HEAD']),
    mergeBaseConflicts(cwd, base || undefined),
    git(cwd, ['remote']),
    git(cwd, ['rev-list', '--count', 'HEAD', '--not', '--remotes'])
  ])
  const parsed = await withLineCounts(cwd, parseGitStatus(porcelain.out))
  const remote = pickPushRemote(remotes.out)
  const upstream = tracking.code === 0
  const { ahead, behind } = upstream
    ? parseAheadBehind(tracking.out)
    : { ahead: unpublished.code === 0 ? Number(unpublished.out.trim()) || 0 : 0, behind: 0 }
  return {
    ...parsed,
    ahead,
    behind,
    upstream,
    ...(remote ? { remote } : {}),
    ...(baseMerge ? { baseMerge } : {})
  }
}

/** Parse `git log --format=%h\\t%s\\t%an\\t%cr` lines. */
export function parseCommitLog(out: string): GitCommit[] {
  return out
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .flatMap((line) => {
      const [hash, subject, author, when] = line.split('\t')
      if (!hash || !subject) return []
      return [{ hash, subject, author: author || '', when: when || '' }]
    })
}

/** Latest commits on the current branch, newest first. */
export async function recentCommits(cwd: string, limit = 5): Promise<GitCommit[]> {
  const res = await git(cwd, ['log', `-n${limit}`, '--format=%h\t%s\t%an\t%cr'])
  return res.code === 0 ? parseCommitLog(res.out) : []
}

async function stageFiles(cwd: string, files: string[]): Promise<{ ok: boolean; message: string }> {
  if (!files.length) return { ok: false, message: 'Nothing safe to commit' }
  const res = await git(cwd, ['--literal-pathspecs', 'add', '--', ...files])
  return { ok: res.code === 0, message: cliFirstLine(res) }
}

async function unstageFiles(cwd: string, files: string[]): Promise<{ ok: boolean; message: string }> {
  if (!files.length) return { ok: true, message: '' }
  // No revision argument: `reset` defaults to HEAD, and falls back to the empty
  // tree on an unborn HEAD (a repo with no commits).
  const res = await git(cwd, ['--literal-pathspecs', 'reset', '-q', '--', ...files])
  return { ok: res.code === 0, message: cliFirstLine(res) }
}

/** Restore the whole-file staged state after a failed selected-file commit. */
async function restoreStagedFiles(
  cwd: string,
  added: string[],
  removed: string[]
): Promise<{ ok: boolean; message: string }> {
  const unstaged = await unstageFiles(cwd, added)
  if (!unstaged.ok) return unstaged
  return removed.length ? stageFiles(cwd, removed) : unstaged
}

/** Put `files` back to their state in the saved index tree; every other index entry stays as it is. */
async function restoreSavedIndex(
  cwd: string,
  saved: string,
  files: string[]
): Promise<{ ok: boolean; message: string }> {
  if (!files.length) return { ok: true, message: '' }
  const res = await git(cwd, ['--literal-pathspecs', 'restore', '--staged', `--source=${saved}`, '--', ...files])
  return { ok: res.code === 0, message: cliFirstLine(res) }
}

/** Keep only `files` that `requested` names, or all of them when nothing is requested. */
function filterSelected(files: string[], requested?: string[]): string[] {
  if (!requested) return files
  const selected = new Set(requested)
  return files.filter((file) => selected.has(file))
}

function selectedCommittableFiles(st: GitStatus, requested?: string[]): string[] {
  return filterSelected(committableFiles(st).files, requested)
}

function indexChanges(st: GitStatus, selected: string[]): { added: string[]; removed: string[] } {
  const staged = new Set(st.staged.map((file) => file.path))
  const selectedSet = new Set(selected)
  return {
    added: selected.filter((file) => !staged.has(file)),
    removed: st.staged.map((file) => file.path).filter((file) => !selectedSet.has(file))
  }
}

async function failedCommit(
  cwd: string,
  added: string[],
  removed: string[],
  failure: string,
  fallback: string,
  hookRun?: GitHookRun,
  saved?: string,
  touched: string[] = []
): Promise<{ ok: false; error: string; hookRun?: GitHookRun }> {
  // An agent commit saved the whole index before staging: put its files back exactly, partial staging
  // included. Only the files Farol touched are restored, so staging another process added stays.
  const restored = saved
    ? await restoreSavedIndex(cwd, saved, touched)
    : await restoreStagedFiles(cwd, added, removed)
  const message = failure || fallback
  return {
    ok: false,
    error: restored.ok ? message : `${message}; ${restored.message || 'Could not restore staged files'}`,
    ...(hookRun ? { hookRun } : {})
  }
}

// A pre-commit/pre-push hook may be a Farol-managed one running a full pipeline
// (AI review steps included), so give the commit/push itself the same headroom
// as an agent-triggered pipeline run rather than the usual short CLI timeout.
const HOOK_RUN_TIMEOUT_MS = 15 * 60_000

/**
 * Always name the remote and ref: a bare `git push` follows push.default or remote.<name>.push and can publish
 * other branches. An upstream under another name (a branch started from origin/staging) is never pushed to: the
 * branch is published under its own name, on the default remote when the upstream is local, and tracks that.
 */
function pushPlan(
  target: { branch: string; remote: string; ref: string } | undefined,
  remote: string | undefined
): { args: string[]; remote?: string } | { error: string } {
  if (!target) return remote ? { args: ['push', '-u', remote, 'HEAD'], remote } : { args: ['push'] }
  if (target.ref === `refs/heads/${target.branch}`) return { args: ['push', '--', target.remote, `HEAD:${target.ref}`] }
  const to = target.remote === '.' ? remote : target.remote
  if (!to) return { error: 'No remote to publish this branch to.' }
  return { args: ['push', '-u', '--', to, `HEAD:refs/heads/${target.branch}`], remote: to }
}

export function push(
  cwd: string,
  scope?: GitScope
): Promise<{ ok: boolean; message: string; hookRun?: GitHookRun }> {
  return alone(cwd, () => pushNow(cwd, scope))
}

async function pushNow(
  cwd: string,
  scope?: GitScope
): Promise<{ ok: boolean; message: string; hookRun?: GitHookRun }> {
  const refused = await refusal(cwd, scope)
  if (refused) return { ok: false, message: refused }
  const st = await status(cwd)
  const blocked = pushBlockReason(st)
  if (blocked) return { ok: false, message: blocked }
  const target = st.upstream ? await upstreamTarget(cwd) : undefined
  if (st.upstream && !target) return { ok: false, message: 'Could not read the upstream branch to push to.' }
  // A remote name comes from repository config: one that looks like an option is never handed to git.
  if (st.remote?.startsWith('-')) return { ok: false, message: 'The remote name is not valid.' }
  const plan = pushPlan(target, st.remote)
  if ('error' in plan) return { ok: false, message: plan.error }
  const res = await gitRemote(cwd, plan.args, HOOK_RUN_TIMEOUT_MS, plan.remote)
  const line = cliFirstLine(res)
  if (res.code === 0) return { ok: true, message: line || 'Pushed' }
  const hookRun = await hookRunFor(cwd, 'push', (res.err || res.out).trim())
  return { ok: false, message: line || 'Push failed', ...(hookRun ? { hookRun } : {}) }
}

/** Bring a clean tracking branch forward without creating a merge commit. */
export function pull(cwd: string): Promise<{ ok: boolean; message: string }> {
  return alone(cwd, () => pullNow(cwd))
}

async function pullNow(cwd: string): Promise<{ ok: boolean; message: string }> {
  const st = await status(cwd)
  if (!st.upstream) return { ok: false, message: 'Set an upstream branch before pulling.' }
  if (!st.clean) return { ok: false, message: 'Commit or stash local changes before pulling.' }
  const fetched = await gitRemote(cwd, ['fetch'], 120_000)
  // Merge without credentials, so the hooks it runs (post-merge) never see the grant.
  const res = fetched.code === 0 ? await git(cwd, ['merge', '--ff-only', '@{upstream}'], 120_000) : fetched
  const line = cliFirstLine(res)
  return { ok: res.code === 0, message: line || (res.code === 0 ? 'Already up to date' : 'Pull failed') }
}

async function commit(
  cwd: string,
  message: string
): Promise<{ ok: boolean; message: string; hookRun?: GitHookRun; commitId?: string }> {
  const trimmed = message.trim()
  if (!trimmed) return { ok: false, message: 'Commit message is empty' }
  const res = await git(cwd, ['commit', '-m', trimmed], HOOK_RUN_TIMEOUT_MS)
  const line = cliFirstLine(res)
  if (res.code === 0) {
    const summary = [...res.out.matchAll(/^\[[^\]\n]+\s([0-9a-f]{4,64})\] /gm)].at(-1)
    return { ok: true, message: line || 'Committed', commitId: summary?.[1] }
  }
  const hookRun = await hookRunFor(cwd, 'commit', (res.err || res.out).trim())
  return { ok: false, message: line || 'Commit failed', ...(hookRun ? { hookRun } : {}) }
}

const COMMIT_MSG_LIMIT = 24_000

/** Drop a fenced code block wrapper (` ```lang … ``` `) if the reply is wrapped in one. */
function stripCodeFence(raw: string): string {
  const text = raw.trim()
  if (!text.startsWith('```')) return text
  return text.replace(/^```[^\n]*\n?/, '').replace(/\n?```$/, '').trim()
}

/** Strip markdown fences and cap AI commit output to a short message. */
export function sanitizeCommitMessage(raw: string): string {
  return stripCodeFence(raw)
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 12)
    .join('\n')
}

function commitMessagePrompt(diff: string, untracked: string[]): string {
  const extra = untracked.length
    ? `\nUntracked files that will be added:\n${untracked.map((f) => `- ${f}`).join('\n')}`
    : ''
  return [
    'Write a concise git commit message (1–2 sentences) for the changes below.',
    'Use conventional commit style when it fits. Output ONLY the commit message — no quotes, labels, or explanation.',
    '',
    '---',
    (diff + extra).slice(0, COMMIT_MSG_LIMIT)
  ].join('\n')
}

export type CommitDraft = {
  ok: boolean
  message?: string
  files?: string[]
  skipped?: string[]
  error?: string
}

async function commitDiff(cwd: string, tracked: string[], untracked: string[]): Promise<string> {
  const parts: string[] = []
  if (tracked.length) {
    const diffRes = await git(cwd, ['diff', 'HEAD', '--stat', '--patch', '--', ...tracked])
    if (diffRes.out.trim()) parts.push(diffRes.out.trim())
  }
  for (const file of untracked) {
    const extra = await git(cwd, ['diff', '--no-index', '--stat', '--patch', '--', '/dev/null', file])
    if (extra.out.trim()) parts.push(extra.out.trim())
  }
  return parts.join('\n')
}

/** Generate a message from the working tree. Does not touch the index. */
export async function draftCommit(
  cwd: string,
  provider: AiProvider,
  model?: string,
  selectedFiles?: string[]
): Promise<CommitDraft> {
  const st = await status(cwd)
  const blocked = commitBlockReason(st)
  if (blocked) return { ok: false, error: blocked }

  const { files: available, skipped } = committableFiles(st)
  const files = filterSelected(available, selectedFiles)
  if (!files.length) return { ok: false, error: 'Select at least one file to generate a commit message.' }
  const untracked = st.untracked.map((f) => f.path).filter((p) => files.includes(p))
  const tracked = files.filter((p) => !untracked.includes(p))
  const diff = await commitDiff(cwd, tracked, untracked)
  if (!diff && !untracked.length) {
    return { ok: false, error: 'Nothing to commit.' }
  }

  const ai = await runAiOnce(provider, commitMessagePrompt(diff, untracked), cwd, 120_000, model)
  if (!ai.ok) return { ok: false, error: ai.error || 'Could not generate commit message' }
  const message = sanitizeCommitMessage(ai.text)
  if (!message) return { ok: false, error: 'AI returned an empty commit message' }
  return { ok: true, message, files, skipped }
}

const PR_CONTEXT_LIMIT = 48_000
const PR_TITLE_LIMIT = 120
const PR_BODY_LIMIT = 8_000

/** Strip fences and labels from an AI PR title. */
export function sanitizePrTitle(raw: string): string {
  const title = stripCodeFence(raw)
    .replace(/^(?:title|pr title)\s*[:\-–]\s*/i, '')
    .trim()
  const line = title.split('\n').map((l) => l.trim()).find(Boolean) ?? ''
  return line.slice(0, PR_TITLE_LIMIT)
}

/** Strip fences and a leading DESCRIPTION label from an AI PR body. */
export function sanitizePrDescription(raw: string): string {
  return stripCodeFence(raw)
    .replace(/^(?:description|body|pr (?:description|body))\s*[:\-–]\s*/i, '')
    .trim()
    .slice(0, PR_BODY_LIMIT)
}

/** Parse a structured AI reply into title + description. */
export function parsePrDraftResponse(raw: string): { title: string; description: string } {
  const text = stripCodeFence(raw)

  const titleMatch = text.match(/^title\s*[:\-–]\s*(.+)$/im)
  const descMatch = text.match(/^description\s*[:\-–]\s*\n?([\s\S]*)$/im)
  if (titleMatch || descMatch) {
    const afterTitle = titleMatch
      ? text.slice(titleMatch.index! + titleMatch[0].length).replace(/^\n+/, '')
      : text
    const description = descMatch
      ? descMatch[1] ?? ''
      : afterTitle.replace(/^description\s*[:\-–]\s*/im, '')
    return {
      title: sanitizePrTitle(titleMatch?.[1] ?? ''),
      description: sanitizePrDescription(description)
    }
  }

  const [first, ...rest] = text.split(/\n\n+/)
  return {
    title: sanitizePrTitle(first ?? ''),
    description: sanitizePrDescription(rest.join('\n\n'))
  }
}

function prDraftPrompt(base: string, log: string, diff: string): string {
  return [
    `Write a GitHub pull request title and description for merging the current branch into ${base}.`,
    'Output exactly this shape (no markdown fences, no extra labels):',
    'TITLE: <one-line title>',
    'DESCRIPTION:',
    '<markdown body with a short summary and, when useful, a test plan>',
    '',
    '--- Commits ---',
    log || '(no commits listed)',
    '',
    '--- Diff ---',
    (diff || '(empty diff)').slice(0, PR_CONTEXT_LIMIT)
  ].join('\n')
}

async function prCompareContext(
  cwd: string,
  base: string
): Promise<{ ok: true; log: string; diff: string } | { ok: false; error: string }> {
  const from = await resolveBase(cwd, base)
  if (!from) return { ok: false, error: `Unknown base branch ${base.trim()}.` }
  const range = `${from.ref}...HEAD`
  const [logRes, namesRes] = await Promise.all([
    git(cwd, ['log', '--oneline', range, '--', '.'], 30_000),
    git(cwd, ['diff', '--name-only', range], 30_000)
  ])
  const paths = namesRes.out
    .split('\n')
    .map((p) => p.trim())
    .filter((p) => p && !isSecretPath(p))
  const diffRes = paths.length
    ? await git(cwd, ['diff', '--stat', '--patch', range, '--', ...paths], 60_000)
    : { code: 0, out: '', err: '' }
  return {
    ok: true,
    log: logRes.out.trim(),
    diff: diffRes.out.trim()
  }
}

export type PrContentDraft = {
  ok: boolean
  title?: string
  description?: string
  error?: string
}

/** Generate a PR title and description from commits + diff vs the chosen base. */
export async function draftPullRequest(
  cwd: string,
  provider: AiProvider,
  model?: string,
  base?: string
): Promise<PrContentDraft> {
  const baseName = base?.trim()
  if (!baseName) return { ok: false, error: 'Choose a base branch before generating a pull request.' }

  const context = await prCompareContext(cwd, baseName)
  if (!context.ok) return context
  if (!context.log && !context.diff) {
    return { ok: false, error: `No commits or changes against ${baseName}.` }
  }

  const ai = await runAiOnce(
    provider,
    prDraftPrompt(baseName, context.log, context.diff),
    cwd,
    120_000,
    model
  )
  if (!ai.ok) return { ok: false, error: ai.error || 'Could not generate pull request content' }
  const parsed = parsePrDraftResponse(ai.text)
  if (!parsed.title) return { ok: false, error: 'AI returned an empty pull request title' }
  return { ok: true, title: parsed.title, description: parsed.description }
}

/**
 * Check `paths` against the selection, then their content against the turn's validated snapshot.
 * `differs` and `against` make the git command that lists which of the paths differ from the snapshot tree.
 * NUL-separated paths and disabled rename detection preserve each exact filename.
 */
async function scopeError(
  cwd: string,
  scope: GitScope | undefined,
  selected: string[],
  paths: string[],
  differs: string[],
  against: string[] = []
): Promise<string | undefined> {
  const allowed = new Set(selected)
  if (paths.some((file) => !allowed.has(file))) return 'The staged files include paths outside the commit selection.'
  if (!scope || (scope.anyTree && !scope.tree)) return undefined
  const res = scope.tree ? await git(cwd, ['--literal-pathspecs', ...differs, '--name-only', '--no-renames', '-z', scope.tree, ...against, '--', ...paths]) : undefined
  const changed = res?.code === 0 ? res.out.split('\0').filter(Boolean) : paths
  return changed.length ? staleFilesMessage(changed) : undefined
}

async function stagedCommitError(cwd: string, scope: GitScope | undefined, selected: string[]): Promise<string | undefined> {
  const listed = await git(cwd, ['diff', '--cached', '--name-only', '--no-renames', '--no-ext-diff', '--no-textconv', '-z', '--'])
  if (listed.code !== 0) return 'Could not read the staged files.'
  return scopeError(cwd, scope, selected, listed.out.split('\0').filter(Boolean), ['diff-index', '--cached'])
}

/**
 * Commit, and for an agent check what git committed: a pre-commit hook may stage other files or change
 * the staged ones after `stagedCommitError` looked. Leave an invalid commit for the user to inspect.
 */
async function commitChecked(cwd: string, text: string, scope: GitScope | undefined, selected: string[]) {
  if (!scope) return commit(cwd, text)
  const done = await commit(cwd, text)
  if (!done.ok) return done
  // HEAD can change independently as soon as commit returns, so only a compare-and-swap may move it.
  const head = done.commitId ? (await git(cwd, ['rev-parse', '--verify', `${done.commitId}^{commit}`])).out.trim() : ''
  // Move the exact ref the turn began on, never the symbolic HEAD: a hook may have switched branches since.
  // A turn that began detached has no branch, so only a HEAD that is still detached may be moved.
  const branchRef = scope.branch ? `refs/heads/${scope.branch}` : (await git(cwd, ['symbolic-ref', '-q', 'HEAD'])).code === 0 ? '' : 'HEAD'
  if (!head) return { ok: false, message: 'Could not identify the commit; inspect the repository.', committed: true }
  const listed = await git(cwd, ['diff-tree', '--root', '--no-commit-id', '--name-only', '--no-renames', '-r', '-z', head])
  const bad = listed.code === 0
    ? await scopeError(cwd, scope, selected, listed.out.split('\0').filter(Boolean), ['diff-tree', '-r'], [head])
    : 'Could not read the committed files.'
  if (!bad) {
    scope.onValidated?.(head)
    return done
  }
  // Undo the commit only while HEAD is still it: the old-value check makes update-ref fail instead of
  // moving a branch another process advanced. The index keeps what the hook staged.
  const parent = (await git(cwd, ['rev-parse', '--verify', '-q', `${head}^`])).out.trim()
  const undone = parent && branchRef && (await git(cwd, ['update-ref', '-m', 'farol: undo out-of-scope commit', branchRef, parent, head])).code === 0
  return undone ? { ok: false, message: bad } : { ok: false, message: `${bad} Inspect the commit before continuing.`, committed: true }
}

/** The index as a tree, so a failed agent commit can put it back exactly, partial staging included. Undefined with no scope; null when git cannot write it. */
async function indexTree(cwd: string, scope: GitScope | undefined): Promise<string | undefined | null> {
  if (!scope) return undefined
  const res = await git(cwd, ['write-tree'])
  return res.code === 0 ? res.out.trim() : null
}

/** After an agent commit succeeded, give the files it left out their staging back, exactly as the saved index had it. */
async function keepStaged(cwd: string, saved: string | undefined, removed: string[]): Promise<void> {
  if (saved && removed.length) await git(cwd, ['--literal-pathspecs', 'restore', '--staged', `--source=${saved}`, '--', ...removed])
}

/** Make the index match `files`, commit, and restore its prior state on failure. */
export function commitAll(
  cwd: string,
  message: string,
  files?: string[],
  scope?: GitScope
): Promise<{ ok: boolean; message?: string; error?: string; hookRun?: GitHookRun }> {
  return alone(cwd, () => commitAllNow(cwd, message, files, scope))
}

type StageFailure = { message: string; fallback: string }

/** Make the index hold exactly `selected`; for an agent, also match the turn's validated snapshot. */
async function stageSelection(
  cwd: string,
  st: Awaited<ReturnType<typeof status>>,
  selected: string[],
  removed: string[],
  scope: GitScope | undefined
): Promise<StageFailure | undefined> {
  const unstaged = await unstageFiles(cwd, removed)
  if (!unstaged.ok) return { message: unstaged.message, fallback: 'Could not update staged files' }

  // A deletion already in the index has nothing left for `git add` to match.
  const needsAdd = new Set([...st.unstaged, ...st.untracked].map((file) => file.path))
  const indexed = new Set(st.staged.filter((file) => file.kind === 'deleted').map((file) => file.path))
  const toStage = selected.filter((file) => needsAdd.has(file) || !indexed.has(file))
  const staged = toStage.length ? await stageFiles(cwd, toStage) : undefined
  if (staged && !staged.ok) return { message: staged.message, fallback: 'Could not stage changes' }

  // An agent's commit holds only what validation checked: what is staged must match its snapshot.
  const invalid = await stagedCommitError(cwd, scope, selected)
  return invalid ? { message: invalid, fallback: 'Could not check the staged files' } : undefined
}

async function commitAllNow(
  cwd: string,
  message: string,
  files?: string[],
  scope?: GitScope
): Promise<{ ok: boolean; message?: string; error?: string; hookRun?: GitHookRun }> {
  const refused = await refusal(cwd, scope)
  if (refused) return { ok: false, error: refused }
  const st = await status(cwd, undefined, true)
  const blocked = commitBlockReason(st)
  if (blocked) return { ok: false, error: blocked }

  const selected = selectedCommittableFiles(st, files)
  if (!selected.length) return { ok: false, error: 'Select at least one file to commit.' }
  const text = sanitizeCommitMessage(message)
  if (!text) return { ok: false, error: 'Commit message is empty' }

  const saved = await indexTree(cwd, scope)
  if (saved === null) return { ok: false, error: 'Could not read the staged files' }
  const { added, removed } = indexChanges(st, selected)

  const stageFailure = await stageSelection(cwd, st, selected, removed, scope)
  if (stageFailure) return failedCommit(cwd, added, removed, stageFailure.message, stageFailure.fallback, undefined, saved, [...selected, ...removed])
  const done = await commitChecked(cwd, text, scope, selected)
  if (!done.ok) {
    if ('committed' in done && done.committed) return { ok: false, error: done.message }
    return failedCommit(cwd, added, removed, done.message, 'Commit failed', 'hookRun' in done ? done.hookRun : undefined, saved, [...selected, ...removed])
  }
  await keepStaged(cwd, saved, removed)
  return { ok: true, message: text }
}

/** Resolve the checkout that stores `.farol/pipelines.json` for this repo. */
export async function pipelineStoreRootFor(cwd: string): Promise<string> {
  const abs = path.resolve(cwd)
  const [inside, trees, common] = await Promise.all([
    git(abs, ['rev-parse', '--is-inside-work-tree']),
    git(abs, ['worktree', 'list', '--porcelain']),
    git(abs, ['rev-parse', '--git-common-dir'])
  ])
  if (inside.code !== 0 || inside.out.trim() !== 'true') return abs
  return pipelineStoreRoot(abs, parseWorktreeList(trees.out), common.out.trim() || null)
}

/**
 * Watch HEAD so the UI follows branch changes made anywhere else — in a shell
 * pane, in another terminal, or by a pipeline step.
 */
export class HeadWatcher {
  private watchers = new Map<string, fs.FSWatcher>()
  private timers = new Map<string, NodeJS.Timeout>()

  constructor(private onChange: (cwd: string) => void) {}

  async watch(cwd: string): Promise<void> {
    if (this.watchers.has(cwd)) return
    const dir = await git(cwd, ['rev-parse', '--absolute-git-dir'])
    const gitDir = dir.out.trim()
    if (dir.code !== 0 || !gitDir) return

    const head = path.join(gitDir, 'HEAD')
    try {
      const watcher = fs.watch(head, () => {
        // Checkouts touch HEAD more than once; collapse the burst.
        const timer = this.timers.get(cwd)
        if (timer) clearTimeout(timer)
        this.timers.set(
          cwd,
          setTimeout(() => {
            this.timers.delete(cwd)
            this.onChange(cwd)
          }, 120)
        )
      })
      this.watchers.set(cwd, watcher)
    } catch {
      /* not watchable (network FS, permissions) — the UI still refreshes on demand */
    }
  }

  unwatch(cwd: string): void {
    clearTimeout(this.timers.get(cwd))
    this.timers.delete(cwd)
    this.watchers.get(cwd)?.close()
    this.watchers.delete(cwd)
  }

  stop(): void {
    for (const timer of this.timers.values()) clearTimeout(timer)
    this.timers.clear()
    for (const watcher of this.watchers.values()) watcher.close()
    this.watchers.clear()
  }
}

function githubRemote(repo: string): string {
  if (!validRepository(repo)) throw new Error('Invalid repository')
  return 'https://github.com/' + repo + '.git'
}

export function watchBranch(number: number, task: string) {
  return 'farol/pr-' + number + '-' + createHash('sha256').update(task).digest('hex').slice(0, 16)
}

export async function watchTree(cwd: string, target: PrTarget, task: string, busy: (dir: string) => boolean): Promise<WorktreeResult> {
  const sha = target.headRefOid
  if (!/^[0-9a-f]{40}$/.test(sha) || branchNameError(target.headRefName)) return { ok: false, message: 'Invalid PR revision.' }
  const branch = watchBranch(target.number, task)
  const root = await resolveWorktreeRoot(cwd)
  if ('message' in root) return { ok: false, message: root.message }
  const listed = await git(cwd, ['worktree', 'list', '--porcelain'])
  if (listed.code !== 0) return { ok: false, message: 'Could not list worktrees.' }
  const trees = parseWorktreeList(listed.out)
  const existing = trees.find((t) => t.branch === branch)
  if (existing && (existing === trees[0] || realPath(existing.path) === realPath(root.toplevel) || busy(existing.path)))
    return { ok: false, message: 'PR worktree is in use.' }
  const remote = githubRemote(target.repo)
  const fetched = await gitRemote(
    cwd,
    ['fetch', '--no-tags', '--no-write-fetch-head', '--', remote, 'refs/pull/' + target.number + '/head'],
    120000,
    remote
  )
  if (fetched.code || (await git(cwd, ['cat-file', '-e', sha + '^{commit}'])).code)
    return { ok: false, message: 'Could not fetch the selected PR revision.' }
  return openWatchTree(cwd, root.toplevel, trees, existing?.path, branch, sha)
}

async function openWatchTree(
  cwd: string,
  top: string,
  trees: WorktreeEntry[],
  existing: string | undefined,
  branch: string,
  sha: string
): Promise<WorktreeResult> {
  let dir = existing
  if (!dir) {
    const dest = await resolveWorktreeDest(top, branch, undefined, primaryRepoFolderName(top, trees))
    if (!('dest' in dest)) return { ok: false, message: 'PR worktree folder is occupied.' }
    const args = (await refExists(cwd, 'refs/heads/' + branch)) ? [dest.dest, branch] : ['--no-track', '-b', branch, dest.dest, sha]
    const add = await git(cwd, ['-c', 'core.hooksPath=' + os.devNull, 'worktree', 'add', ...args], 120000)
    if (add.code) return { ok: false, message: 'Cannot create the PR worktree. Check for an existing local branch.' }
    dir = dest.dest
  }
  return checkWatchTree(realPath(dir), branch, sha)
}

async function checkWatchTree(dir: string, branch: string, sha: string): Promise<WorktreeResult> {
  const clean = await git(dir, ['status', '--porcelain'])
  if (clean.code || clean.out || (await currentBranch(dir)) !== branch)
    return { ok: false, message: 'PR worktree has local changes or moved. Inspect it before continuing.' }
  if ((await git(dir, ['rev-parse', 'HEAD'])).out.trim() !== sha) {
    const moved = await git(dir, ['-c', 'core.hooksPath=' + os.devNull, 'merge', '--ff-only', sha], 120000)
    if (moved.code || (await git(dir, ['rev-parse', 'HEAD'])).out.trim() !== sha)
      return { ok: false, message: 'PR worktree has diverged. Local commits were preserved.' }
  }
  return { ok: true, path: dir, branch, message: '' }
}

/** Called under the deletion lock. Normal tracked git commands cannot run there. */
export async function removeCleanWatchTree(dir: string, branch: string) {
  const run = (args: string[]) => execCli('git', dir, args, 10000)
  const head = await run(['symbolic-ref', '-q', 'HEAD'])
  const status = await run(['status', '--porcelain', '--ignored', '--untracked-files=all'])
  if (head.code || head.out.trim() !== 'refs/heads/' + branch || status.code || status.out)
    return { ok: false, message: 'The branch moved or the worktree has local or ignored files. Inspect it before removal.' }
  return removeWorktree(dir)
}

export async function watchHead(dir: string): Promise<string> {
  return (await git(dir, ['rev-parse', 'HEAD'])).out.trim()
}

export async function pushWatch(dir: string, target: PrTarget, commit: string, scope: GitScope) {
  const blocked = await refusal(dir, scope)
  if (
    blocked ||
    !/^[0-9a-f]{40}$/.test(commit) ||
    branchNameError(target.headRefName) ||
    (await watchHead(dir)) !== commit ||
    (await git(dir, ['rev-parse', commit + '^'])).out.trim() !== target.headRefOid
  ) {
    return { ok: false, refused: true as const, message: blocked || 'The validated PR commit changed.' }
  }
  const remote = githubRemote(target.headRepo)
  const result = await gitRemote(dir, ['push', '--', remote, commit + ':refs/heads/' + target.headRefName], 120000, remote)
  return { ok: result.code === 0, message: result.code ? 'GitHub refused the PR push.' : 'Pushed to ' + target.headRefName }
}
