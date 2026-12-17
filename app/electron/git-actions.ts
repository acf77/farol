import type { WatchBinding } from './pr-babysit'
import path from 'path'
import { formatGitStatus, parseGitAction, prTargetRefusal, type GitAction, type GitActionResult } from '../shared/git-action'
import { isSecretPath } from '../shared/git-status'
import { gitArgs, gitNamesArgs } from '../shared/git-step'
import { cutJobLog, cutToLimit, formatPrComments, formatPrView } from '../shared/pull-request'
import { execCli } from './exec-cli'
import { isInside, realPath } from './confine'
import { watchHead, pushWatch, alone, commitAll, currentBranch, info as gitInfo, push, refusal, repoRoot, status, type GitScope } from './git'
import { selectedPr, commentOnPullRequest, createPullRequest, editPullRequest, jobLog, openPullRequest, pullRequestComments, type Answer } from './github'

/**
 * Perform one Git action for an agent, the way the Git panel would. Commit and push go
 * through git, so a Git hook pipeline gates them like it gates the panel's own; pull
 * requests go through GitHub. Callers decide whether Git actions are switched on.
 *
 * An agent may work in a subfolder of its checkout, but git names changed files from the
 * top of the repository and reads the paths it is given from the folder it runs in. So every
 * action starts at the top of the repository.
 */

/**
 * Whether the repository whose top folder is `root` belongs to `checkout`: it is the checkout's
 * own repository (which sits above the checkout when that is a subfolder), or one nested inside.
 * A caller that confined its folder to the checkout by where the folder really is gets the same
 * answer from git; this checks git's answer too, so an action never reaches another repository.
 * Returns the checkout's real path when the repository belongs to it.
 */
async function ownedHome(checkout: string, root: string): Promise<string | undefined> {
  const home = await realPath(checkout)
  if (!home) return undefined
  const own = await repoRoot(home)
  const top = path.resolve(root)
  return isInside(home, top) || (own !== undefined && path.resolve(own) === top) ? home : undefined
}

/** What an action may touch: the whole repository, or only the checkout when it is a subfolder of it. */
type Within = { home: string; root: string; spec: string[] }

function within(home: string, root: string): Within {
  const rel = path.relative(root, home)
  const sub = rel !== '' && isInside(root, home)
  return { home, root, spec: sub ? [`:(top,literal)${rel.split(path.sep).join('/')}`] : [] }
}

async function commit(at: Within, message: string, files: string[], scope?: GitScope): Promise<GitActionResult> {
  const { root } = at
  if (!files.length) return { ok: false, message: 'There are no files to commit: this turn changed none.' }
  if (files.some((file) => !isInside(at.home, path.resolve(root, file)))) {
    return { ok: false, message: 'A file to commit is outside the open project folder.' }
  }
  const done = await commitAll(root, message, files, scope)
  if (!done.ok) {
    return { ok: false, message: done.error || 'Commit failed', ...(done.hookRun ? { hookRun: done.hookRun } : {}) }
  }
  const count = `${files.length} file${files.length === 1 ? '' : 's'}`
  // The short id names the commit in Chat and lets the agent refer to it.
  const head = await readGit(root, ['rev-parse', '--short', 'HEAD'])
  const id = head.code === 0 ? head.out.trim() : ''
  return { ok: true, message: `Committed ${count}${id ? ` as ${id}` : ''}: ${(done.message ?? message).split('\n')[0]}` }
}

/** A push, said as what went where: `Pushed feat/x to origin (2 commits)`. */
async function pushBranch(root: string, scope?: GitScope): Promise<GitActionResult> {
  const [before, info, upstream] = await Promise.all([
    status(root),
    gitInfo(root),
    readGit(root, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'])
  ])
  const done = await push(root, scope)
  // `origin/feat/x` names the remote before its first slash; a branch with no upstream yet goes to `remote`.
  const remote = upstream.code === 0 ? upstream.out.trim().split('/')[0] : before.remote
  if (!done.ok || !info.branch || !remote) return done
  const commits = `${before.ahead} commit${before.ahead === 1 ? '' : 's'}`
  return { ...done, message: `Pushed ${info.branch} to ${remote}${before.upstream ? ` (${commits})` : ''}` }
}

const SHOW = ['show', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames']

const readGit = (root: string, args: string[]) =>
  execCli('git', root, ['--no-pager', ...args], 10_000, { GIT_OPTIONAL_LOCKS: '0' })

/** The files a diff or a show reads, or undefined for a log, which prints no file content. */
function readNames(action: GitAction['action'], commitId?: string): string[] | undefined {
  if (commitId) return [...SHOW, '--name-only', '--format=', '-z', commitId, '--']
  return action === 'diff' ? gitNamesArgs({ op: 'diff' }) : undefined
}

/** The commit a show reads. A blob or tree id is refused: its name listing would print file contents. */
async function showCommit(root: string, ref: string): Promise<string | undefined> {
  const found = await readGit(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])
  return found.code === 0 ? found.out.trim() : undefined
}

/**
 * A diff, log or show. A tracked .env or key must not reach the agent's prompt, so such files
 * are left out of the patch, as in a diff step.
 */
async function readAction({ root, spec }: Within, request: Extract<GitAction, { action: 'diff' | 'log' | 'show' }>): Promise<GitActionResult> {
  const commitId = request.action === 'show' ? await showCommit(root, request.ref) : undefined
  if (request.action === 'show' && !commitId) return { ok: false, message: 'Git show needs a commit.' }
  const names = readNames(request.action, commitId)?.concat(spec)
  const listed = names && (await readGit(root, names))
  if (listed && listed.code !== 0) return { ok: false, message: listed.err || 'No output.' }
  const hidden = (listed ? listed.out.split('\0') : []).filter(isSecretPath)
  const excluded = hidden.map((p) => `:(top,exclude,literal)${p}`)
  const result = await readGit(
    root,
    request.action === 'show' ? [...SHOW, commitId ?? '', '--', ...spec, ...excluded] : [...gitArgs({ op: request.action }, hidden), ...spec]
  )
  const output = result.code === 0 ? result.out : result.err
  return { ok: result.code === 0, message: cutToLimit(output) || 'No output.' }
}

type PrAction = Extract<GitAction, { action: 'pr_view' | 'pr_comments' | 'ci_log' | 'create_pr' | 'edit_pr' | 'comment_pr' }>

/** What the agent is told about `answer`: `say` words a value; a failure says why. */
const told = <T>(answer: Answer<T>, say: (value: T) => string): GitActionResult =>
  answer.ok ? { ok: true, message: say(answer.value) } : answer

/** `made`, said to the agent; its id rides along so babysitting never wakes on Farol's own comment. */
function commented(made: Answer<{ id?: number; url: string }>, number: number, replyTo?: number): GitActionResult {
  if (!made.ok) return made
  const { id, url } = made.value
  const what = replyTo ? `Replied to review comment ${replyTo} on pull request #${number}` : `Commented on pull request #${number}`
  return { ok: true, message: `${what}: comment ${id ?? '(id unknown)'}, ${url || '(URL unknown)'}`, ...(id !== undefined ? { commentId: id } : {}) }
}

/** Open the branch's pull request, said as `Opened pull request #64: title — url` when GitHub named it. */
async function openPullRequestFor(root: string, request: Extract<GitAction, { action: 'create_pr' }>): Promise<GitActionResult> {
  const created = await createPullRequest(root, request.base, request.title, request.body)
  const made = created.ok ? created.github?.prs[0] : undefined
  if (!made) return { ok: created.ok, message: created.message }
  const title = made.title ? `: ${made.title}` : ''
  const url = made.url ? ` — ${made.url}` : ''
  return { ok: true, message: `Opened pull request #${made.number}${title}${url}` }
}

/** Ordinary actions use the branch PR. A repository watch must revalidate its pinned revision. */
async function pullRequestAction(root: string, request: PrAction, binding?: WatchBinding): Promise<GitActionResult> {
  const repo: [string] | [] = binding ? [binding.target.repo] : []
  const found = binding
    ? await selectedPr(root, binding.target, request.action === 'comment_pr' ? 'reply' : 'watch')
    : await openPullRequest(root)
  if (!found.ok) return found
  const pr = found.value
  const refused = prTargetRefusal(request, pr && { number: pr.number, jobs: pr.checks.flatMap((check) => check.job ?? []) })
  if (refused) return refused
  if (request.action === 'create_pr') return openPullRequestFor(root, request)
  if (!pr) {
    // prTargetRefusal lets only create_pr and pr_view through without an open pull request.
    const branch = await currentBranch(root)
    return { ok: true, message: `No pull request is open for ${branch ? `branch ${branch}` : 'this checkout'}.` }
  }
  const { number } = pr
  switch (request.action) {
    case 'pr_view':
      return { ok: true, message: formatPrView(pr) }
    case 'pr_comments':
      return told(await pullRequestComments(root, number, ...repo), formatPrComments)
    case 'ci_log':
      return told(await jobLog(root, request.job, ...repo), (log) => `Log of job ${request.job}:\n${cutJobLog(log)}`)
    case 'edit_pr': {
      const { action: _, ...edit } = request
      return told(await editPullRequest(root, number, edit), (url) => `Pull request #${number} updated${url ? `: ${url}` : '.'}`)
    }
    case 'comment_pr':
      return commented(await commentOnPullRequest(root, number, request.body, request.replyTo, ...repo), number, request.replyTo)
  }
}

async function actionCheckout(
  cwd: string,
  checkout: string,
  action: GitAction['action'],
  binding?: WatchBinding,
  scope?: GitScope
): Promise<Within | GitActionResult> {
  const root = await repoRoot(cwd)
  if (!root) return { ok: false, message: 'This folder is not in a Git repository.' }
  const home = await ownedHome(checkout, root)
  if (!home) return { ok: false, message: 'This folder is in a repository that is not part of the open project.' }
  if (binding && (!scope || binding.dir !== root || scope.branch !== binding.branch)) return denied
  // Replies check inside the write queue. Watch reads also require a live turn on the bound branch.
  if (binding && action !== 'comment_pr' && (await refusal(root, scope))) return denied
  return within(home, root)
}

/**
 * `checkout` is the folder whose repository the action may touch; any other repository is refused, and so is an unknown checkout.
 * `scope` is what the actions of one turn hold fixed: a commit, a push or a pull request does not go on once the turn was
 * stopped, or the checkout is no longer on the branch the turn began on. Only ordinary reads ignore the scope.
 */
export async function performGitAction(
  cwd: string,
  request: GitAction,
  checkout: string,
  scope?: GitScope,
  binding?: WatchBinding
): Promise<GitActionResult> {
  const parsed = parseGitAction(request)
  if ('error' in parsed) return { ok: false, message: parsed.error }
  request = parsed
  const at = await actionCheckout(cwd, checkout, request.action, binding, scope)
  if ('ok' in at) return at
  const { root } = at
  switch (request.action) {
    case 'diff':
    case 'log':
    case 'show':
      return readAction(at, request)
    case 'status': {
      const [st, git] = await Promise.all([status(root), gitInfo(root)])
      return { ok: true, message: formatGitStatus(git.branch, st) }
    }
    case 'commit':
      if (binding) return watchAction(at, request, scope, binding)
      return commit(at, request.message, request.files ?? [], scope)
    case 'push':
      if (binding) return watchAction(at, request, scope, binding)
      return pushBranch(root, scope)
    case 'pr_view':
    case 'pr_comments':
    case 'ci_log':
      return pullRequestAction(root, request, binding)
    case 'create_pr':
    case 'edit_pr':
    case 'comment_pr':
      return alone(root, async () => {
        if (binding && (request.action !== 'comment_pr' || !binding.reply)) return denied
        const refused = await refusal(root, scope)
        return refused ? { ok: false, message: refused } : pullRequestAction(root, request, binding)
      })
  }
}

const denied: GitActionResult = { ok: false, refused: true, message: 'This action is outside the selected PR or its permissions.' }

async function watchAction(
  at: Within,
  request: Extract<GitAction, { action: 'commit' | 'push' }>,
  scope: GitScope | undefined,
  binding: WatchBinding
): Promise<GitActionResult> {
  const { root } = at
  if (!scope) return denied
  if (request.action === 'push') {
    const commit = binding.commit
    if (!binding.push || !commit) return denied
    return alone(root, async () => {
      const fresh = await selectedPr(root, binding.target, 'push')
      if (!fresh.ok) return denied
      const pushed = await pushWatch(root, binding.target, commit, scope)
      if (pushed.ok) binding.target = { ...binding.target, headRefOid: commit }
      return pushed
    })
  }
  const fresh = await selectedPr(root, binding.target)
  if (!fresh.ok || (await watchHead(root)) !== binding.target.headRefOid) return denied
  return commit(at, request.message, request.files ?? [], {
    ...scope,
    onValidated: (sha) => {
      binding.commit = sha
    }
  })
}
