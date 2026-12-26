/**
 * Farol's own GitHub client for pull requests and the board's issues: the API, as the
 * signed-in user (`githubFetch`), instead of the `gh` CLI. Answers come back in the shapes the CLI
 * printed, so `github.ts` reads either source the same way. Only github.com is spoken
 * to; any other remote is left to the CLI.
 */

import type { GitHubIssue, IssueFilter, IssueRepo } from '../shared/board-issues'
import { isSafeBranchName } from '../shared/git-status'
import type { IssueDetail, PrComment, PrConversation, PrReview, PrThread, RepoItem, RepoList } from '../shared/pull-request'
import { GitHubSignInRequired } from '../shared/remote'
import type { MergeStrategy, RepositoryAccess } from '../shared/types'
import { execCli } from './exec-cli'
import { githubFetch } from './remote'

const GIT_TIMEOUT = 10_000

/** GitHub cannot be asked from here: no github.com remote, or the network failed. The gh CLI may still be able to. */
export class GitHubUnavailable extends Error {}

/** GitHub's own answer, or a refusal Farol worded itself: safe to show. Any other error stays in the main process. */
export class GitHubReply extends Error {}

/** GitHub refused this sign-in (401, 403, 404, no such repository): the gh CLI, with its own token, may still be allowed. */
export class GitHubAccessDenied extends GitHubReply {}

/** One check run or commit status in a pull request's rollup. */
export interface CheckRollup {
  __typename?: string
  name?: string
  context?: string
  status?: string
  conclusion?: string | null
  state?: string
  detailsUrl?: string
  targetUrl?: string
  /** A check run's id: the job id when it is a GitHub Actions job. */
  databaseId?: number
  checkSuite?: { app?: { slug?: string } | null } | null
}

/** A pull request as `gh pr view --json` prints it: GitHub's own GraphQL names and enums. */
export interface PullRequestView {
  number: number
  title?: string
  body?: string
  state?: string
  mergeable?: string
  baseRefName?: string
  headRefName?: string
  headRefOid?: string
  reviewDecision?: string | null
  url?: string
  isDraft?: boolean
  statusCheckRollup?: CheckRollup[] | null
  author?: { login?: string } | null
  authorAssociation?: string
}

/** The repository a branch belongs to, and where its pull requests live. */
export interface RepoRef {
  /** The repository that receives pull requests: the `upstream` remote when there is one, else `origin`. */
  owner: string
  repo: string
  /** Who owns the remote the branch is pushed to: a pull request's head. */
  headOwner: string
  /** The checked-out branch; empty on a detached HEAD. */
  branch: string
}

const GITHUB_REMOTE =
  /^(?:https:\/\/(?:[^@/\s]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/

/** The owner and repository a github.com remote URL names, or null for any other remote. */
export function parseGitHubRemote(url: string): { owner: string; repo: string } | null {
  const [, owner, repo] = GITHUB_REMOTE.exec(url.trim()) ?? []
  // `.` and `..` match GitHub's alphabet but name no account, and would reshape an API path.
  return owner && repo && !/^\.+$/.test(owner) && !/^\.+$/.test(repo) ? { owner, repo } : null
}

/** The checked-out branch and the GitHub repository its pull requests belong to. */
export async function repoRef(cwd: string, signal?: AbortSignal): Promise<RepoRef> {
  const [head, remotes] = await Promise.all([
    execCli('git', cwd, ['rev-parse', '--abbrev-ref', 'HEAD'], GIT_TIMEOUT, undefined, signal),
    execCli('git', cwd, ['remote', '-v'], GIT_TIMEOUT, undefined, signal)
  ])
  const urls = new Map<string, string>()
  for (const line of remotes.out.split('\n')) {
    const [, name, url] = /^(\S+)\s+(\S+)\s+\(fetch\)$/.exec(line.trim()) ?? []
    if (name && url) urls.set(name, url)
  }
  const origin = parseGitHubRemote(urls.get('origin') ?? [...urls.values()][0] ?? '')
  const upstream = urls.get('upstream')
  const target = upstream === undefined ? origin : parseGitHubRemote(upstream)
  if (!origin || !target) throw new GitHubUnavailable('This repository has no github.com remote.')
  const local = head.code === 0 && head.out.trim() !== 'HEAD' ? head.out.trim() : ''
  const published = await trackedBranch(cwd, local, urls, signal)
  return {
    owner: target.owner,
    repo: target.repo,
    headOwner: published?.owner ?? origin.owner,
    branch: published?.branch ?? local
  }
}

/** Where a push of `local` goes: the owner of its tracked remote and the branch name there. */
async function trackedBranch(
  cwd: string,
  local: string,
  urls: Map<string, string>,
  signal?: AbortSignal
): Promise<{ owner: string; branch: string } | null> {
  if (!local) return null
  const read = async (key: string): Promise<string> =>
    (await execCli('git', cwd, ['config', '--get', `branch.${local}.${key}`], GIT_TIMEOUT, undefined, signal)).out.trim()
  const [remote, ref] = await Promise.all([read('remote'), read('merge')])
  const owner = ref.startsWith('refs/heads/') ? parseGitHubRemote(urls.get(remote) ?? '')?.owner : undefined
  return owner ? { owner, branch: ref.slice('refs/heads/'.length) } : null
}

interface ApiBody {
  message?: string
  errors?: { message?: string }[]
}

const REQUEST_TIMEOUT = 30_000

/** GitHub's response. A network failure means GitHub could not be asked. */
async function send(path: string, init?: RequestInit): Promise<Response> {
  try {
    // A caller's own signal stops the request sooner; the time limit holds beside it.
    const signal = init?.signal && AbortSignal.any([init.signal, AbortSignal.timeout(REQUEST_TIMEOUT)])
    return await githubFetch(path, signal ? { ...init, signal } : init)
  } catch (err) {
    if (err instanceof GitHubSignInRequired) throw err
    throw new GitHubUnavailable('Could not reach GitHub.')
  }
}

/** GitHub's answer as it came, with the clock it answered at. */
async function request(path: string, init?: RequestInit): Promise<{ res: Response; body: ApiBody & Obj; date?: number }> {
  const res = await send(path, init)
  const body = (await res.json().catch(() => ({}))) as ApiBody & Obj
  const date = Date.parse(res.headers.get('date') ?? '')
  return { res, body, ...(Number.isFinite(date) ? { date } : {}) }
}

/** GitHub's refusal, worded to be shown. */
function refusal(res: Response, body: ApiBody): GitHubReply {
  if (res.status === 404) return new GitHubAccessDenied('GitHub could not find this repository, or this sign-in has no access to it.')
  const detail = body.errors?.find((error) => error.message)?.message
  const Reply = res.status === 401 || res.status === 403 ? GitHubAccessDenied : GitHubReply
  return new Reply([body.message ?? `GitHub replied HTTP ${res.status}`, detail].filter(Boolean).join(': '))
}

/**
 * One API call. A network failure means GitHub could not be asked, so the CLI may take
 * over; an HTTP error is GitHub's own answer and is reported as it is.
 */
async function call(path: string, init?: RequestInit): Promise<unknown> {
  const { res, body } = await request(path, init)
  if (res.ok) return body
  throw refusal(res, body)
}

const JSON_HEADERS = { 'Content-Type': 'application/json' }

type Obj = Record<string, unknown>
const isObj = (value: unknown): value is Obj => typeof value === 'object' && value !== null && !Array.isArray(value)

/** What a reply that is not shaped as asked says; the reply itself is never shown. */
const badReply = (): GitHubReply => new GitHubReply('GitHub sent a reply Farol could not read.')

/** The `data` of a GraphQL reply, as an object whose fields the caller checks one by one. */
export async function graphql(query: string, variables: Record<string, unknown>, signal?: AbortSignal): Promise<Obj> {
  const body = await call('/graphql', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ query, variables }),
    ...(signal ? { signal } : {})
  })
  const errors: unknown[] = isObj(body) && Array.isArray(body.errors) ? body.errors : []
  const text = (error: unknown): string | undefined => (isObj(error) && typeof error.message === 'string' ? error.message : undefined)
  // GraphQL refuses with HTTP 200: fields this sign-in may not read (SAML, app permissions, scopes) come back null.
  const denied = errors.find((error) => isObj(error) && (error.type === 'FORBIDDEN' || error.type === 'INSUFFICIENT_SCOPES'))
  if (denied) throw new GitHubAccessDenied(text(denied) ?? 'GitHub refused this sign-in.')
  if (isObj(body) && isObj(body.data)) return body.data
  throw new GitHubReply(text(errors[0]) ?? 'GitHub returned no data.')
}

/** How a query reaches GitHub: `graphql` with Farol's sign-in, or the gh CLI with its own. */
export type AskGitHub = (query: string, variables: Record<string, unknown>) => Promise<Obj>

const noRepository = (ref: RepoRef): GitHubReply =>
  new GitHubAccessDenied(`GitHub could not find ${ref.owner}/${ref.repo}, or this sign-in has no access to it.`)

const FIND_PULL_REQUEST = `query($owner:String!,$repo:String!,$head:String!){repository(owner:$owner,name:$repo){pullRequests(headRefName:$head,states:OPEN,first:10,orderBy:{field:CREATED_AT,direction:DESC}){nodes{number headRepositoryOwner{login}}}}}`

/** The open pull request whose head is this branch, on the branch owner's remote. */
export async function findPullRequestNumber(ref: RepoRef, ask: AskGitHub = graphql): Promise<number | undefined> {
  const { repository } = await ask(FIND_PULL_REQUEST, { owner: ref.owner, repo: ref.repo, head: ref.branch })
  if (repository === null) throw noRepository(ref)
  const nodes = isObj(repository) && isObj(repository.pullRequests) ? repository.pullRequests.nodes : undefined
  if (!Array.isArray(nodes)) throw badReply()
  const head = ref.headOwner.toLowerCase()
  for (const pr of nodes) {
    if (!isObj(pr) || typeof pr.number !== 'number') throw badReply()
    const login = isObj(pr.headRepositoryOwner) ? pr.headRepositoryOwner.login : undefined
    if (typeof login === 'string' && login.toLowerCase() === head) return pr.number
  }
  return undefined
}

export function checkRollupFields(required = false) {
  const flag = required ? ' isRequired(pullRequestNumber:$number)' : ''
  return `commits(last:1){nodes{commit{statusCheckRollup{contexts(first:100){totalCount nodes{
    __typename ... on CheckRun{name status conclusion detailsUrl databaseId checkSuite{app{slug}}${flag}}
    ... on StatusContext{context state targetUrl${flag}}
  }}}}}}`
}

const VIEW_PULL_REQUEST = `query($owner:String!,$repo:String!,$number:Int!){repository(owner:$owner,name:$repo){pullRequest(number:$number){number title body state mergeable baseRefName headRefName headRefOid reviewDecision url isDraft author{login} authorAssociation ${checkRollupFields(true)}}}}`

type CheckNode = CheckRollup & { isRequired?: boolean }

/** The checks of the latest commit; a missing rollup means none ran. */
export function latestChecks(commits: unknown): CheckNode[] {
  const nodes = isObj(commits) ? commits.nodes : undefined
  if (!Array.isArray(nodes)) throw badReply()
  const commit = isObj(nodes[0]) ? nodes[0].commit : undefined
  const rollup = isObj(commit) ? commit.statusCheckRollup : undefined
  if (rollup === undefined || rollup === null) return []
  const contexts = isObj(rollup) && isObj(rollup.contexts) ? rollup.contexts.nodes : undefined
  if (!Array.isArray(contexts) || !contexts.every(isObj)) throw badReply()
  return contexts as CheckNode[]
}

/** The `repository` a query on `ref` returns. */
async function repositoryNode(query: string, ref: RepoRef, ask: AskGitHub, variables: Record<string, unknown> = {}): Promise<Obj> {
  const { repository } = await ask(query, { owner: ref.owner, repo: ref.repo, ...variables })
  if (repository === null) throw noRepository(ref)
  if (!isObj(repository)) throw badReply()
  return repository
}

/** The `pullRequest` a query on pull request `number` returns. */
async function pullRequestNode(query: string, ref: RepoRef, number: number, ask: AskGitHub = graphql): Promise<Obj> {
  const { pullRequest: node } = await repositoryNode(query, ref, ask, { number })
  if (node === null) throw new GitHubReply(`Pull request #${number} was not found.`)
  if (!isObj(node)) throw badReply()
  return node
}

const PULL_REQUEST_STATE = `query($owner:String!,$repo:String!,$number:Int!){repository(owner:$owner,name:$repo){pullRequest(number:$number){state headRefName}}}`

/** Whether pull request `number` is open, merged or closed, and its head branch; 'missing' when GitHub has none by that number. */
export async function pullRequestStateApi(
  ref: RepoRef,
  number: number
): Promise<{ state: 'open' | 'merged' | 'closed' | 'missing'; headRefName?: string }> {
  let node: Obj
  try {
    node = await pullRequestNode(PULL_REQUEST_STATE, ref, number)
  } catch (err) {
    if (err instanceof GitHubReply && /not found|could not resolve/i.test(err.message)) return { state: 'missing' }
    throw err
  }
  const state = typeof node.state === 'string' ? node.state.toUpperCase() : ''
  const headRefName = typeof node.headRefName === 'string' ? node.headRefName : undefined
  const lifecycle = state === 'OPEN' ? 'open' : state === 'MERGED' ? 'merged' : state === 'CLOSED' ? 'closed' : undefined
  if (!lifecycle) throw badReply()
  return { state: lifecycle, ...(headRefName ? { headRefName } : {}) }
}

/** One pull request with the checks of its latest commit, and the names of the checks branch protection requires. */
export async function pullRequestView(
  ref: RepoRef,
  number: number,
  ask: AskGitHub = graphql
): Promise<{ pr: PullRequestView; required: Set<string> }> {
  const node = await pullRequestNode(VIEW_PULL_REQUEST, ref, number, ask)
  if (typeof node.number !== 'number') throw badReply()
  const { commits, ...pr } = node as Obj & Omit<PullRequestView, 'statusCheckRollup'>
  const contexts = latestChecks(commits)
  const required = contexts.filter((check) => check.isRequired).map((check) => check.name || check.context || '')
  return { pr: { ...pr, statusCheckRollup: contexts }, required: new Set(required.filter(Boolean)) }
}

const repoPath = (ref: Pick<RepoRef, 'owner' | 'repo'>): string => `/repos/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.repo)}`

async function defaultBranch(ref: RepoRef): Promise<string> {
  const repo = (await call(repoPath(ref))) as { default_branch?: string }
  if (!repo.default_branch) throw new GitHubReply('GitHub did not say which branch is the default.')
  return repo.default_branch
}

/** The title and body `gh pr create --fill` uses: the commit when there is one, else the branch name and the commit subjects. */
async function fillFromCommits(cwd: string, base: string, branch: string): Promise<{ title: string; body: string }> {
  const log = ['log', '--reverse', '--format=%s%x1f%b%x1e']
  let res = await execCli('git', cwd, [...log, `origin/${base}..HEAD`], GIT_TIMEOUT)
  if (res.code !== 0) res = await execCli('git', cwd, [...log, `${base}..HEAD`], GIT_TIMEOUT)
  const commits = (res.code === 0 ? res.out.split('\x1e') : [])
    .map((record) => record.trim())
    .filter(Boolean)
    .map((record) => {
      const [subject = '', body = ''] = record.split('\x1f')
      return { subject: subject.trim(), body: body.trim() }
    })
  if (commits.length === 1) return { title: commits[0]!.subject, body: commits[0]!.body }
  const name = branch.replace(/[-_]+/g, ' ').trim()
  return { title: name.charAt(0).toUpperCase() + name.slice(1), body: commits.map((commit) => `- ${commit.subject}`).join('\n') }
}

/** Open a pull request from the checked-out branch; blank fields come from its commits and the repository's default branch. */
export async function createPullRequestApi(
  cwd: string,
  ref: RepoRef,
  input: { base?: string; title?: string; body?: string }
): Promise<{ number: number; url: string }> {
  const base = input.base || (await defaultBranch(ref))
  if (!isSafeBranchName(base)) throw new GitHubReply(`"${base}" is not a valid base branch name.`)
  const filled = input.title && input.body ? undefined : await fillFromCommits(cwd, base, ref.branch)
  const sameRepo = ref.headOwner.toLowerCase() === ref.owner.toLowerCase()
  const created = (await call(`${repoPath(ref)}/pulls`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({
      title: input.title || filled?.title,
      body: input.body || filled?.body,
      base,
      head: sameRepo ? ref.branch : `${ref.headOwner}:${ref.branch}`
    })
  })) as { number?: number; html_url?: string }
  if (typeof created.number !== 'number' || !created.html_url) throw new GitHubReply('GitHub did not return the new pull request.')
  return { number: created.number, url: created.html_url }
}

/** Merge a pull request with an explicit strategy; GitHub refuses one that is not mergeable. */
export async function mergePullRequestApi(ref: Pick<RepoRef, 'owner' | 'repo'>, number: number, strategy: MergeStrategy, sha?: string): Promise<string> {
  const done = (await call(`${repoPath(ref)}/pulls/${number}/merge`, {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify({ merge_method: strategy, sha })
  })) as { message?: string }
  return done.message ?? `Pull request #${number} merged (${strategy}).`
}

/** Most comments, reviews and thread comments one read of a pull request's conversation returns: the latest ones. */
export const PR_COMMENT_BOUND = 50
/** Most review threads read, the latest ones, before the resolved ones are left out. */
const PR_THREAD_BOUND = 100

const AUTHORED = 'databaseId author{login} authorAssociation createdAt body'
const PR_COMMENTS = `query($owner:String!,$repo:String!,$number:Int!){repository(owner:$owner,name:$repo){pullRequest(number:$number){comments(last:${PR_COMMENT_BOUND}){totalCount nodes{${AUTHORED}}} reviews(last:${PR_COMMENT_BOUND}){totalCount nodes{${AUTHORED} state}} reviewThreads(last:${PR_THREAD_BOUND}){totalCount nodes{isResolved isOutdated path line comments(first:${PR_COMMENT_BOUND}){totalCount nodes{${AUTHORED}}}}}}}}`

const str = (value: unknown): string => (typeof value === 'string' ? value : '')

/** A GraphQL connection's nodes, and how many it left out. */
function connection(value: unknown): { nodes: Obj[]; omitted: number } {
  if (!isObj(value) || !Array.isArray(value.nodes) || !value.nodes.every(isObj)) throw badReply()
  const total = typeof value.totalCount === 'number' ? value.totalCount : value.nodes.length
  return { nodes: value.nodes, omitted: Math.max(0, total - value.nodes.length) }
}

function authored(node: Obj): PrComment {
  return {
    ...(typeof node.databaseId === 'number' ? { id: node.databaseId } : {}),
    author: isObj(node.author) ? str(node.author.login) : '',
    association: str(node.authorAssociation),
    createdAt: str(node.createdAt),
    body: str(node.body)
  }
}

function unresolvedThread(node: Obj): PrThread[] {
  if (node.isResolved === true) return []
  const comments = connection(node.comments)
  return [
    {
      path: str(node.path),
      ...(typeof node.line === 'number' ? { line: node.line } : {}),
      isOutdated: node.isOutdated === true,
      comments: comments.nodes.map(authored),
      omitted: comments.omitted
    }
  ]
}

/** A pull request's latest conversation comments and reviews, and its unresolved review threads. */
export async function pullRequestCommentsApi(ref: RepoRef, number: number, ask?: AskGitHub): Promise<PrConversation> {
  const node = await pullRequestNode(PR_COMMENTS, ref, number, ask)
  const comments = connection(node.comments)
  const reviews = connection(node.reviews)
  const threads = connection(node.reviewThreads)
  return {
    comments: comments.nodes.map(authored),
    reviews: reviews.nodes.map((review): PrReview => ({ ...authored(review), state: str(review.state) })),
    threads: threads.nodes.flatMap(unresolvedThread),
    omitted: { comments: comments.omitted, reviews: reviews.omitted, threads: threads.omitted }
  }
}

/** Most open pull requests or issues one list returns: the latest active ones. */
const REPO_LIST_BOUND = 50
const repoListQuery = (field: 'pullRequests' | 'issues', fields: string): string =>
  `query($owner:String!,$repo:String!){repository(owner:$owner,name:$repo){${field}(states:OPEN,first:${REPO_LIST_BOUND},orderBy:{field:UPDATED_AT,direction:DESC}){totalCount nodes{number title updatedAt author{login} ${fields}}}}}`
const LABELS = 'labels(first:20){totalCount nodes{name}}'
const OPEN_PULL_REQUESTS = repoListQuery('pullRequests', 'isDraft baseRefName headRefName')
const OPEN_ISSUES = repoListQuery('issues', LABELS)
const VIEW_ISSUE = `query($owner:String!,$repo:String!,$number:Int!){repository(owner:$owner,name:$repo){issue(number:$number){number title state url ${AUTHORED} ${LABELS} comments(last:${PR_COMMENT_BOUND}){totalCount nodes{${AUTHORED}}}}}}`

const labelNames = (value: unknown): string[] => connection(value).nodes.map((label) => str(label.name))

function repoItem(node: Obj): RepoItem {
  if (typeof node.number !== 'number') throw badReply()
  return { number: node.number, title: str(node.title), author: authored(node).author, updatedAt: str(node.updatedAt) }
}

/** The repository's open pull requests, latest activity first. */
export async function openPullRequestsApi(ref: RepoRef, ask: AskGitHub): Promise<RepoList> {
  const { nodes, omitted } = connection((await repositoryNode(OPEN_PULL_REQUESTS, ref, ask)).pullRequests)
  const items = nodes.map((node) => ({ ...repoItem(node), isDraft: node.isDraft === true, branches: `${str(node.baseRefName)} <- ${str(node.headRefName)}` }))
  return { items, omitted }
}

/** The repository's open issues, latest activity first. */
export async function openIssuesApi(ref: RepoRef, ask: AskGitHub): Promise<RepoList> {
  const { nodes, omitted } = connection((await repositoryNode(OPEN_ISSUES, ref, ask)).issues)
  return { items: nodes.map((node) => ({ ...repoItem(node), labels: labelNames(node.labels) })), omitted }
}

/** Issue `number` and its latest comments. */
export async function issueDetailApi(ref: RepoRef, number: number, ask: AskGitHub): Promise<IssueDetail> {
  const { issue } = await repositoryNode(VIEW_ISSUE, ref, ask, { number })
  if (issue === null) throw new GitHubReply(`Issue #${number} was not found. A pull request is read with pr_view.`)
  if (!isObj(issue) || typeof issue.number !== 'number') throw badReply()
  const comments = connection(issue.comments)
  return {
    ...authored(issue),
    number: issue.number,
    title: str(issue.title),
    state: str(issue.state),
    url: str(issue.url),
    labels: labelNames(issue.labels),
    comments: comments.nodes.map(authored),
    omitted: comments.omitted
  }
}

/**
 * The plain-text log of one GitHub Actions job. GitHub answers with a redirect to a short-lived
 * URL on another host; fetch follows it and, as the fetch standard requires, drops the
 * Authorization header once the redirect leaves api.github.com, so the token stays with GitHub's API.
 */
export async function jobLogApi(ref: RepoRef, job: number, signal?: AbortSignal): Promise<string> {
  const res = await send(`${repoPath(ref)}/actions/jobs/${job}/logs`, signal && { signal })
  if (res.ok) return res.text()
  if (res.status === 404 || res.status === 410) {
    throw new GitHubReply(`GitHub has no log for job ${job}: it has not run yet, its log expired, or this sign-in cannot see it.`)
  }
  throw refusal(res, (await res.json().catch(() => ({}))) as ApiBody)
}

/** Change a pull request's title, description or base; only the fields given are sent. Returns its URL. */
export async function editPullRequestApi(
  ref: RepoRef,
  number: number,
  edit: { title?: string; body?: string; base?: string }
): Promise<string> {
  if (edit.base !== undefined && !isSafeBranchName(edit.base)) throw new GitHubReply(`"${edit.base}" is not a valid base branch name.`)
  const fields = Object.fromEntries(Object.entries(edit).filter(([, value]) => value !== undefined))
  const pr = (await call(`${repoPath(ref)}/pulls/${number}`, { method: 'PATCH', headers: JSON_HEADERS, body: JSON.stringify(fields) })) as Obj
  return str(pr.html_url)
}

/** Comment on a pull request, or reply in the review thread of review comment `replyTo`. Returns the new comment's id and URL. */
export async function commentPullRequestApi(
  ref: RepoRef,
  number: number,
  body: string,
  replyTo?: number
): Promise<{ id: number; url: string }> {
  const path = replyTo ? `${repoPath(ref)}/pulls/${number}/comments/${replyTo}/replies` : `${repoPath(ref)}/issues/${number}/comments`
  const made = (await call(path, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ body }) })) as Obj
  if (typeof made.id !== 'number' || typeof made.html_url !== 'string') throw new GitHubReply('GitHub did not return the new comment.')
  return { id: made.id, url: made.html_url }
}

/* ------------------------------------------------------------------ issues */

const time = (value: unknown): number | undefined => {
  const at = typeof value === 'string' ? Date.parse(value) : NaN
  return Number.isFinite(at) ? at : undefined
}

/** One issue from GitHub's JSON; pull requests and anything misshapen are dropped. */
export function issueFromApi(value: unknown, ref: IssueRepo): GitHubIssue | null {
  if (!isObj(value) || 'pull_request' in value) return null
  const { number, title, body, html_url: url, state } = value
  if (typeof number !== 'number' || !Number.isInteger(number) || number <= 0) return null
  if (typeof title !== 'string' || typeof url !== 'string' || (state !== 'open' && state !== 'closed')) return null
  // An issue moved to another repository answers from there: it is no longer this board's.
  const expected = `https://github.com/${ref.owner}/${ref.repo}/issues/${number}`.toLowerCase()
  if (url.toLowerCase() !== expected) return null
  const labels = Array.isArray(value.labels)
    ? value.labels.flatMap((label) => (isObj(label) && typeof label.name === 'string' ? [label.name] : typeof label === 'string' ? [label] : []))
    : []
  const closedAt = time(value.closed_at)
  return {
    number,
    title,
    body: typeof body === 'string' ? body : '',
    url,
    state,
    labels,
    createdAt: time(value.created_at) ?? 0,
    updatedAt: time(value.updated_at) ?? 0,
    ...(state === 'closed' && closedAt !== undefined ? { closedAt } : {})
  }
}

const issuesPath = (ref: IssueRepo): string => `/repos/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.repo)}/issues`

/** Why an issue listing failed; a 404 means a missing repository or one this sign-in cannot see. */
function listingError(ref: IssueRepo, res: Response, body: ApiBody): GitHubReply {
  return res.status === 404 ? new GitHubReply(`GitHub could not find ${ref.owner}/${ref.repo}, or this sign-in has no access to it.`) : refusal(res, body)
}

/** Keep the original repository and filters. Return the clock only after the last page. */
async function pages(ref: IssueRepo, path: string, query: URLSearchParams, consume: (entry: unknown) => void): Promise<number | undefined> {
  query.set('per_page', '100')
  let firstDate: number | undefined
  for (let page = 1; ; page++) {
    query.set('page', String(page))
    const { res, body, date } = await request(`${path}?${query}`)
    if (!res.ok) throw listingError(ref, res, body)
    if (!Array.isArray(body)) throw badReply()
    if (page === 1) firstDate = date
    body.forEach(consume)
    const link = res.headers.get('link')
    if (link ? !link.includes('rel="next"') : body.length < 100) return firstDate
  }
}

async function issuePages(ref: IssueRepo, query: URLSearchParams): Promise<{ issues: GitHubIssue[]; serverTime?: number }> {
  const issues = new Map<number, GitHubIssue>()
  const serverTime = await pages(ref, issuesPath(ref), query, (entry) => {
    if (isObj(entry) && 'pull_request' in entry) return
    const issue = issueFromApi(entry, ref)
    if (!issue) throw badReply()
    issues.set(issue.number, issue)
  })
  return { issues: [...issues.values()], serverTime }
}

// GitHub reports installations separately from user authorization. Only expose the
// selected checkout's result to the renderer, even when the user has many installations.
async function findAccessEntry(path: string, field: 'installations' | 'repositories', matches: (entry: Obj) => boolean) {
  for (let page = 1; ; page++) {
    const data = await call(`${path}?per_page=100&page=${page}`)
    if (!isObj(data) || !Array.isArray(data[field])) throw badReply()
    const entries: unknown[] = data[field]
    const match = entries.find((entry): entry is Obj => isObj(entry) && matches(entry))
    if (match || entries.length < 100) return match
  }
}

export async function repositoryAccess(checkout: string): Promise<RepositoryAccess> {
  try {
    const { owner, repo } = await repoRef(checkout)
    const name = `${owner}/${repo}`
    const installation = await findAccessEntry('/user/installations', 'installations', (item) =>
      isObj(item.account) && typeof item.account.login === 'string' && item.account.login.toLowerCase() === owner.toLowerCase()
    )
    if (!installation) return { state: 'uninstalled', owner, repo }
    if (installation.suspended_at) return { state: 'suspended', owner, repo }
    const id = installation.id
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0) throw badReply()
    const available = await findAccessEntry(`/user/installations/${id}/repositories`, 'repositories', (item) =>
      typeof item.full_name === 'string' && item.full_name.toLowerCase() === name.toLowerCase()
    )
    return { state: available ? 'connected' : 'excluded', owner, repo }
  } catch (error) {
    return { state: error instanceof GitHubSignInRequired ? 'signedOut' : 'error' }
  }
}

/** Resolve the current login on each listing so switching accounts also switches the filter. */
async function githubLogin(): Promise<string> {
  const user = await call('/user')
  if (!isObj(user) || typeof user.login !== 'string' || !user.login) throw badReply()
  return user.login
}

/** Open issues for the import panel: assigned to the signed-in account, or all, with one label or any. */
export async function listOpenIssues(ref: IssueRepo, filter: IssueFilter): Promise<{ issues: GitHubIssue[]; serverTime?: number }> {
  const query = new URLSearchParams({ state: 'open', sort: 'updated', direction: 'desc' })
  if (filter.scope === 'mine') query.set('assignee', await githubLogin())
  if (filter.label) query.set('labels', filter.label)
  return issuePages(ref, query)
}

/** Every issue changed since `since` (GitHub's clock), open or closed: one listing covers a whole sync. */
export async function issuesChangedSince(ref: IssueRepo, since: number): Promise<{ issues: GitHubIssue[]; serverTime?: number }> {
  const query = new URLSearchParams({ state: 'all', sort: 'updated', direction: 'asc', since: new Date(since).toISOString() })
  return issuePages(ref, query)
}

/** The repository's label names, for the import panel's menu. */
export async function listIssueLabels(ref: IssueRepo): Promise<string[]> {
  const labels: string[] = []
  await pages(ref, `/repos/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.repo)}/labels`, new URLSearchParams(), (entry) => {
    if (isObj(entry) && typeof entry.name === 'string') labels.push(entry.name)
  })
  return labels
}

export async function createIssue(ref: IssueRepo, title: string, body: string) {
  const { res, body: data, date } = await request(issuesPath(ref), {
    method: 'POST', headers: JSON_HEADERS, redirect: 'error', body: JSON.stringify({ title, body })
  })
  if (!res.ok) throw refusal(res, data)
  const issue = issueFromApi(data, ref)
  if (!issue) throw badReply()
  return { issue, serverTime: date }
}

export async function closeIssue(ref: IssueRepo, number: number): Promise<GitHubIssue> {
  const data = await call(`${issuesPath(ref)}/${number}`, {
    method: 'PATCH', headers: JSON_HEADERS, redirect: 'error',
    body: JSON.stringify({ state: 'closed', state_reason: 'completed' })
  })
  const issue = issueFromApi(data, ref)
  if (issue?.number !== number || issue.state !== 'closed') throw badReply()
  return issue
}

/** One issue as GitHub has it now, or "gone" when it was deleted or moved to another repository. */
export async function fetchIssue(ref: IssueRepo, number: number): Promise<{ issue: GitHubIssue | 'gone'; serverTime?: number }> {
  const { res, body, date } = await request(`${issuesPath(ref)}/${number}`)
  const at = date !== undefined ? { serverTime: date } : {}
  if (res.status === 410) return { issue: 'gone', ...at }
  if (res.status === 404) {
    // A missing repository is not a missing issue: only an issue GitHub cannot find here is gone.
    const repo = await request(`/repos/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.repo)}`)
    if (!repo.res.ok) throw new GitHubReply(`GitHub could not find ${ref.owner}/${ref.repo}, or this sign-in has no access to it.`)
    return { issue: 'gone', ...at }
  }
  if (!res.ok) throw refusal(res, body)
  if (isObj(body) && 'pull_request' in body) return { issue: 'gone', ...at }
  const issue = issueFromApi(body, ref)
  if (issue?.number === number) return { issue, ...at }
  if (isObj(body) && typeof body.html_url === 'string' && body.html_url.toLowerCase() !== `https://github.com/${ref.owner}/${ref.repo}/issues/${number}`.toLowerCase())
    return { issue: 'gone', ...at }
  throw badReply()
}

