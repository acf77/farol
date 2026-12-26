/**
 * Git actions an agent asks Farol to perform instead of running git or gh itself: status,
 * commit, push, the branch's pull request (open, read, edit, comment, read its CI logs), and
 * reading the repository's other pull requests and its issues.
 * Farol does them inside the app, so a Git hook pipeline can gate them and the Git panel
 * shows them. Managed Chat asks with a `FAROL_GIT:` line; any other agent uses the matching
 * MCP tool.
 */

import { GIT_MARKER, allControlLines } from './control-line'
import { isSafeBranchName } from './git-status'
import type { GitActionEvent, GitHookRun, GitStatus } from './types'

export type GitAction =
  | { action: 'status' }
  | { action: 'diff' }
  | { action: 'log' }
  | { action: 'show'; ref: string }
  /** `files`: the paths to commit. Managed Chat ignores it and commits the files the turn changed. */
  | { action: 'commit'; message: string; files?: string[] }
  | { action: 'push' }
  | { action: 'create_pr'; base?: string; title?: string; body?: string }
  /** The repository's open pull requests. */
  | { action: 'pr_list' }
  /**
   * A pull request's title, description, state, review decision, and its checks with their job ids. The three
   * pull request reads take the branch's open pull request, or any other of the repository by its `number`.
   */
  | { action: 'pr_view'; number?: number }
  /** The pull request's conversation, reviews and unresolved review threads. */
  | { action: 'pr_comments'; number?: number }
  /** The log of one GitHub Actions job of the pull request's latest commit, named by the job id `pr_view` lists. */
  | { action: 'ci_log'; job: number; number?: number }
  /** The repository's open issues. */
  | { action: 'issue_list' }
  /** One issue with its comments. */
  | { action: 'issue_view'; number: number }
  /** Change the open pull request's title, description or base. */
  | { action: 'edit_pr'; title?: string; body?: string; base?: string }
  /** Comment on the open pull request, or reply in the review thread of comment `replyTo`. */
  | { action: 'comment_pr'; body: string; replyTo?: number }

const READ_ACTIONS: readonly GitAction['action'][] = ['status', 'diff', 'log', 'show', 'pr_list', 'pr_view', 'pr_comments', 'ci_log', 'issue_list', 'issue_view']
const GITHUB_ACTIONS: readonly GitAction['action'][] = ['create_pr', 'pr_list', 'pr_view', 'pr_comments', 'ci_log', 'edit_pr', 'comment_pr', 'issue_list', 'issue_view']
/** These act on the branch's open pull request and have nothing to act on without one. */
const NEEDS_OPEN_PR: readonly GitAction['action'][] = ['pr_comments', 'ci_log', 'edit_pr', 'comment_pr']

/** These actions can run in Plan and return their output to the agent. */
export function isGitReadAction(request: GitAction): boolean {
  return READ_ACTIONS.includes(request.action)
}

/** These talk to GitHub rather than git: the gh CLI is their fallback when Farol has no GitHub sign-in. */
export function isGitHubAction(request: GitAction): boolean {
  return GITHUB_ACTIONS.includes(request.action)
}

/** The pull request an action is about: the checked-out branch's open one, or the one a read names by number. */
export interface PrTarget {
  number: number
  /** Ids of the GitHub Actions jobs among its latest commit's checks: the logs `ci_log` may read. */
  jobs: number[]
}

/**
 * Why a pull request action is refused once Farol knows its pull request (`pr`, undefined when the
 * branch has none open), or undefined when it may run. A write only ever touches the pull request
 * whose head is the checked-out branch: none takes a number, and a second one is never opened. A read
 * may name another by number, and a CI log is read only for a job of its pull request's latest commit.
 */
export function prTargetRefusal(request: GitAction, pr: PrTarget | undefined): GitActionResult | undefined {
  if (request.action === 'create_pr' && pr) {
    return { ok: false, refused: true, message: `Pull request #${pr.number} is already open for this branch. Use edit_pr or comment_pr.` }
  }
  if (NEEDS_OPEN_PR.includes(request.action) && !pr) {
    return { ok: false, refused: true, message: 'No pull request is open for this branch. Open one with create_pr.' }
  }
  if (request.action === 'ci_log' && pr && !pr.jobs.includes(request.job)) {
    return {
      ok: false,
      refused: true,
      message: `Job ${request.job} is not a GitHub Actions job of pull request #${pr.number}'s latest commit. pr_view lists the job ids.`
    }
  }
  return undefined
}

export interface GitActionResult {
  ok: boolean
  /** What the agent is told. */
  message: string
  /** The hooks that blocked a commit or push, with their output: the agent can repair what they report. */
  hookRun?: GitHookRun
  /** Farol did not try, and asking again cannot help: the Git actions switch is off, the folder is in no project the app has open, or another chat worked in the checkout. */
  refused?: true
  /** The id of the comment a comment_pr posted, when GitHub said it. */
  commentId?: number
}

/** What the agent is told when another chat shared its checkout: the turn's files are in doubt. */
const SHARED_CHECKOUT: GitActionResult = {
  ok: false,
  refused: true,
  message:
    "Another chat worked in this checkout during this turn, so Farol cannot tell which files are this turn's. Commit them from the Git panel, or give each chat its own worktree."
}

/**
 * Why a managed Chat's Git action is refused before it is tried, or undefined when it may run:
 * every action while Git actions are off or no turn runs, a write in Plan, and a commit when
 * another chat shared the checkout. Modelled in shared/verified/FarolApproval.dfy.
 */
export function gitActionRefusal(
  request: GitAction,
  turn: { enabled: boolean; running: boolean; plan: boolean; shared: boolean }
): GitActionResult | undefined {
  if (!turn.enabled) return { ok: false, refused: true, message: 'Git actions are turned off. Do not use another route.' }
  if (!turn.running) return { ok: false, refused: true, message: 'No Git turn is active.' }
  if (turn.plan && !isGitReadAction(request)) return { ok: false, refused: true, message: 'Plan permits only Git read actions.' }
  if (request.action === 'commit' && turn.shared) return SHARED_CHECKOUT
  return undefined
}

/** What an action says when it did not go on, because the checkout left the branch its turn began on. */
export const branchMoved = (from: string | undefined, to: string | undefined): string =>
  `The checkout moved from ${from ?? 'no branch'} to ${to ?? 'no branch'}, so Farol did not go on.`

/** What a commit says when files are no longer as validation saw them: it commits only what was checked. */
export const staleFilesMessage = (files: string[]): string =>
  `These files changed after validation, so Farol did not commit: ${files.slice(0, 5).join(', ')}${files.length > 5 ? `, and ${files.length - 5} more` : ''}.`

const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined

/** A GitHub id: a positive whole number. */
const id = (value: unknown): boolean => Number.isSafeInteger(value) && (value as number) > 0

const optional = <K extends string>(key: K, value: string | undefined): Partial<Record<K, string>> =>
  value ? ({ [key]: value } as Record<K, string>) : {}

/** A request from a `FAROL_GIT` line or the bridge, checked; anything else is an error the agent can read. */
export function parseGitAction(value: unknown): GitAction | { error: string } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { error: 'A Git action is one JSON object, for example { "action": "commit", "message": "…" }.' }
  }
  const raw = value as Record<string, unknown>
  switch (raw.action) {
    case 'status':
    case 'diff':
    case 'log':
      return { action: raw.action }
    case 'show': {
      const ref = raw.ref === undefined ? 'HEAD' : text(raw.ref)
      if (!ref || !/^(?:HEAD(?:~[0-9]{1,3})?|[0-9a-fA-F]{7,64})$/.test(ref)) {
        return { error: 'Git show needs HEAD, HEAD~<number>, or a commit hash.' }
      }
      return { action: 'show', ref }
    }
    case 'push':
      return { action: 'push' }
    case 'commit': {
      const message = text(raw.message)
      if (!message) return { error: 'A commit needs a non-empty "message".' }
      const files = Array.isArray(raw.files) ? raw.files.filter((file): file is string => typeof file === 'string') : []
      return { action: 'commit', message, ...(files.length ? { files } : {}) }
    }
    default:
      return parsePullRequestAction(raw)
  }
}

/** A pull request action. A reply's target is `reply_to` as an agent writes it, or `replyTo` from an action already parsed. */
function parsePullRequestAction(raw: Record<string, unknown>): GitAction | { error: string } {
  const pr = { ...optional('title', text(raw.title)), ...optional('body', text(raw.body)), ...optional('base', text(raw.base)) }
  switch (raw.action) {
    case 'create_pr':
      return { action: 'create_pr', ...pr }
    case 'pr_list':
    case 'issue_list':
      return { action: raw.action }
    case 'pr_view':
    case 'pr_comments':
    case 'ci_log':
    case 'issue_view':
      return parseNumberedRead(raw.action, raw)
    case 'edit_pr':
      if (!Object.keys(pr).length) return { error: 'edit_pr needs a "title", "body" or "base" to change.' }
      if (pr.base && !isSafeBranchName(pr.base)) return { error: `"${pr.base}" is not a valid base branch name.` }
      return { action: 'edit_pr', ...pr }
    case 'comment_pr': {
      const replyTo = raw.reply_to ?? raw.replyTo
      if (!pr.body) return { error: 'comment_pr needs a non-empty "body".' }
      if (replyTo !== undefined && !id(replyTo)) return { error: '"reply_to" is the id of a review comment that pr_comments lists.' }
      return { action: 'comment_pr', body: pr.body, ...(replyTo !== undefined ? { replyTo: replyTo as number } : {}) }
    }
    default:
      return {
        error: `Unknown Git action ${JSON.stringify(raw.action)}; use status, diff, log, show, commit, push, create_pr, pr_list, pr_view, pr_comments, ci_log, edit_pr, comment_pr, issue_list or issue_view.`
      }
  }
}

/** A read of one pull request or issue. Only an issue must be named: a pull request without a number is the branch's. */
function parseNumberedRead(
  action: 'pr_view' | 'pr_comments' | 'ci_log' | 'issue_view',
  raw: Record<string, unknown>
): GitAction | { error: string } {
  if (raw.number !== undefined && !id(raw.number)) return { error: `"number" in ${action} is a pull request or issue number.` }
  const number = raw.number as number | undefined
  if (action === 'issue_view') return number === undefined ? { error: 'issue_view needs "number": an issue number that issue_list lists.' } : { action, number }
  const named = number === undefined ? {} : { number }
  if (action !== 'ci_log') return { action, ...named }
  return id(raw.job) ? { action, job: raw.job as number, ...named } : { error: 'ci_log needs "job": a job id that pr_view lists.' }
}

/**
 * The Git actions a reply asks for, in order, and what was wrong with the lines that were not understood.
 * A line repeated word for word counts once: a chat can report the same text twice.
 */
export function gitActionsFrom(control: string): { actions: GitAction[]; errors: string[] } {
  const actions: GitAction[] = []
  const errors: string[] = []
  for (const raw of new Set(allControlLines(control, GIT_MARKER))) {
    let value: unknown
    try {
      value = JSON.parse(raw)
    } catch {
      errors.push(`The value after ${GIT_MARKER} must be one JSON object.`)
      continue
    }
    const parsed = parseGitAction(value)
    if ('error' in parsed) errors.push(parsed.error)
    else actions.push(parsed)
  }
  return { actions, errors }
}

const MAX_LISTED_FILES = 40

/** The branch, how it relates to its remote, and the files that changed, in a few lines an agent can read. */
export function formatGitStatus(branch: string, status: GitStatus): string {
  const unpushed = `${status.ahead} unpushed commit${status.ahead === 1 ? '' : 's'}`
  const remote = status.upstream
    ? `${status.ahead} ahead and ${status.behind} behind its remote branch`
    : status.remote
      ? `not published to ${status.remote} (${unpushed})`
      : 'no remote'
  const seen = new Set<string>()
  const files = [...status.conflicts, ...status.staged, ...status.unstaged, ...status.untracked].filter((file) => {
    if (seen.has(file.path)) return false
    seen.add(file.path)
    return true
  })
  const lines = files.slice(0, MAX_LISTED_FILES).map((file) => `  ${file.kind}: ${file.path}`)
  if (files.length > MAX_LISTED_FILES) lines.push(`  …and ${files.length - MAX_LISTED_FILES} more`)
  return [
    `Branch ${branch}: ${remote}.`,
    status.clean ? 'Working tree is clean.' : `${files.length} changed file${files.length === 1 ? '' : 's'}:`,
    ...lines
  ].join('\n')
}

export const GIT_ACTION_NAMES: Record<GitActionEvent['action'], string> = {
  status: 'status',
  diff: 'diff',
  log: 'log',
  show: 'show',
  commit: 'commit',
  push: 'push',
  create_pr: 'pull request',
  pr_list: 'pull request list',
  pr_view: 'pull request view',
  pr_comments: 'pull request comments',
  ci_log: 'CI log',
  edit_pr: 'pull request edit',
  comment_pr: 'pull request comment',
  issue_list: 'issue list',
  issue_view: 'issue view'
}

/** The Git log's name for an action. */
export const gitActionLabel = (action: GitActionEvent['action']): string => `Agent ${GIT_ACTION_NAMES[action]}`

/** What an agent is told about a finished action, with the output of any hook that blocked it. */
export function formatGitResult(action: GitAction['action'], result: GitActionResult): string {
  const outcome = result.ok ? 'done' : result.refused ? 'refused' : 'failed'
  const head = `Git ${GIT_ACTION_NAMES[action]} ${outcome}: ${result.message}`
  if (!result.hookRun) return head
  return `${head}\nBlocked by ${result.hookRun.hooks.join(', ')}. Its output:\n${result.hookRun.output}`
}
