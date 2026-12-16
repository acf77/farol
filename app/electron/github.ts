import { validRepository, allowedTarget, type RepositoryPr, type PrTarget } from '../shared/pr-target'
import { app } from 'electron'
import path from 'path'
import { mergePullRequestBlockReason, summarizePrChecks } from '../shared/git-status'
import type { PrComment, PrConversation, PrReview, PullRequestDetail } from '../shared/pull-request'
import { GitHubSignInRequired } from '../shared/remote'
import type {
  GitHubInfo,
  MergeStrategy,
  PrCheck,
  PrCheckState,
  PrCheckSummary,
  PullRequest
} from '../shared/types'
import { MERGE_STRATEGIES } from '../shared/types'
import { execCli } from './exec-cli'
import { CREDENTIAL_NONCE_ENV, CREDENTIAL_SOCKET_ENV, grantCredential } from './git-credential-broker'
import { githubToken } from './remote'
import {
  commentPullRequestApi,
  createPullRequestApi,
  editPullRequestApi,
  findPullRequestNumber,
  graphql,
  latestChecks,
  GitHubReply,
  GitHubUnavailable,
  jobLogApi,
  mergePullRequestApi,
  PR_COMMENT_BOUND,
  pullRequestCommentsApi,
  pullRequestStateApi,
  pullRequestView,
  repoRef,
  type CheckRollup,
  type PullRequestView,
  type RepoRef
} from './github-api'

/**
 * Pull requests and their checks. The GitHub API, as the signed-in user, answers first
 * (`github-api.ts`). The `gh` CLI is the fallback for when the API cannot be asked: no
 * sign-in, a remote that is not github.com, or no network. An HTTP error from GitHub is its
 * own answer and is reported as it is.
 */

const GH_TIMEOUT = 30_000
const PR_CREATE_TIMEOUT = 120_000
const PR_MERGE_TIMEOUT = 120_000
const JOB_LOG_TIMEOUT = 60_000
const PR_FIELDS = 'number,title,state,mergeable,baseRefName,url,isDraft,statusCheckRollup'
const PR_DETAIL_FIELDS = `${PR_FIELDS},body,headRefName,headRefOid,reviewDecision`

const PENDING_STATUSES = new Set(['QUEUED', 'IN_PROGRESS', 'PENDING', 'WAITING', 'REQUESTED'])
const PENDING_STATES = new Set(['PENDING', 'EXPECTED'])
const PASSED_OUTCOMES = new Set(['SUCCESS', 'PASS', 'PASSED'])
const FAILED_OUTCOMES = new Set([
  'FAILURE',
  'FAILED',
  'ERROR',
  'TIMED_OUT',
  'ACTION_REQUIRED',
  'CANCELLED',
  'CANCELED',
  'STARTUP_FAILURE'
])

/** Map a GitHub check-run / status-context row into a UI state. */
export function normalizeCheckState(raw: {
  status?: string | null
  conclusion?: string | null
  state?: string | null
}): PrCheckState {
  const status = (raw.status ?? '').toUpperCase()
  const conclusion = (raw.conclusion ?? '').toUpperCase()
  const state = (raw.state ?? '').toUpperCase()

  if (PENDING_STATUSES.has(status) || PENDING_STATES.has(state)) return 'pending'

  const outcome = conclusion || state
  if (PASSED_OUTCOMES.has(outcome)) return 'passed'
  if (FAILED_OUTCOMES.has(outcome)) return 'failed'
  if (outcome === 'SKIPPED') return 'skipped'
  if (outcome === 'NEUTRAL') return 'neutral'
  if (!outcome && (!status || status === 'COMPLETED')) return 'neutral'
  return 'pending'
}

/** An Actions job's details link ends in its job id: the gh CLI prints no other. */
const ACTIONS_JOB_URL = /^https:\/\/github\.com\/[^/]+\/[^/]+\/actions\/runs\/\d+\/job\/(\d+)(?:[?#]|$)/

/** The GitHub Actions job id of a check run, or undefined for any other check. */
function actionsJob(raw: CheckRollup): number | undefined {
  const fromUrl = raw.__typename === 'CheckRun' ? Number(ACTIONS_JOB_URL.exec(raw.detailsUrl ?? '')?.[1]) : NaN
  const job = raw.checkSuite?.app?.slug === 'github-actions' ? raw.databaseId : fromUrl
  return Number.isSafeInteger(job) && job! > 0 ? job : undefined
}

/** Turn a pull request's statusCheckRollup rows into named checks. */
export function parseStatusCheckRollup(
  rollup: CheckRollup[] | null | undefined,
  requiredNames?: Set<string>
): PrCheck[] {
  if (!Array.isArray(rollup)) return []
  const checks: PrCheck[] = []
  const seen = new Set<string>()
  for (const raw of rollup) {
    const name = (raw.name || raw.context || '').trim()
    if (!name || seen.has(name)) continue
    seen.add(name)
    const url = (raw.detailsUrl || raw.targetUrl || '').trim()
    const job = actionsJob(raw)
    const check: PrCheck = {
      name,
      state: normalizeCheckState(raw),
      ...(requiredNames?.has(name) ? { required: true } : {}),
      ...(url && /^https?:\/\//i.test(url) ? { url } : {}),
      ...(job ? { job } : {})
    }
    checks.push(check)
  }
  return checks
}

export function noPullRequestMessage(text: string): boolean {
  return /no pull requests found/i.test(text)
}

function parsePr(raw: PullRequestView, checks?: PrCheckSummary): PullRequest {
  const base = raw.baseRefName?.trim()
  const url = raw.url?.trim()
  const title = raw.title?.trim()
  return {
    number: raw.number,
    ...(title ? { title } : {}),
    hasConflicts: raw.mergeable === 'CONFLICTING',
    ...(raw.isDraft ? { isDraft: true } : {}),
    ...(base ? { base } : {}),
    ...(url && /^https?:\/\//i.test(url) ? { url } : {}),
    ...(checks ? { checks } : {})
  }
}

function checksFromView(raw: PullRequestView, required?: Set<string>): PrCheckSummary {
  if (!('statusCheckRollup' in raw) || raw.statusCheckRollup === undefined) {
    return { state: 'unavailable', pending: 0, passed: 0, failed: 0, skipped: 0, neutral: 0, checks: [] }
  }
  return summarizePrChecks(parseStatusCheckRollup(raw.statusCheckRollup, required), {
    requireAllWhenUnmarked: required === undefined
  })
}

/** Whether the gh CLI should take over from an API call that failed with `err`; any other error is GitHub's own answer. */
const ghMayHelp = (err: unknown): boolean => err instanceof GitHubUnavailable || err instanceof GitHubSignInRequired

const UNEXPECTED_MESSAGE = 'Could not complete the GitHub request.'

/** What a person may read about `err`: a message Farol or GitHub worded; any other failure is logged and not shown. */
function publicMessage(err: unknown): string {
  if (err instanceof GitHubUnavailable || err instanceof GitHubSignInRequired || err instanceof GitHubReply) return err.message
  console.error('Unexpected GitHub failure:', err)
  return UNEXPECTED_MESSAGE
}

/** What the Git panel is told when neither the API nor the CLI could answer. */
function unavailable(cause: unknown): GitHubInfo {
  return {
    available: false,
    message: publicMessage(cause),
    prs: [],
    ...(cause instanceof GitHubSignInRequired ? { signInRequired: true as const } : {})
  }
}

function shellQuote(p: string): string {
  return `'${p.replace(/'/g, `'\\''`)}'`
}

function gitCredentialHelper(): string {
  const script = path.join(app.getAppPath(), 'out', 'main', 'git-credential.js')
  return `!${shellQuote(process.execPath)} ${shellQuote(script)}`
}

/**
 * Extra environment for one git transport. Registers a Farol credential helper
 * for github.com so git asks for the password only when it talks to the remote,
 * after client-side hooks run, and the token is not in GIT_CONFIG_VALUE_*. An empty helper first
 * clears the chain, so no other configured helper is asked for a login or is handed the token to
 * store. The caller ends the command's one-use grant with `releaseCredential`.
 */
export async function githubGitEnv(): Promise<Record<string, string> | undefined> {
  if (!(await githubToken())) return undefined
  const { socket, nonce } = await grantCredential(githubToken)
  const next = Number(process.env.GIT_CONFIG_COUNT) || 0
  return {
    [CREDENTIAL_SOCKET_ENV]: socket,
    [CREDENTIAL_NONCE_ENV]: nonce,
    GIT_TERMINAL_PROMPT: '0',
    ELECTRON_RUN_AS_NODE: '1',
    GIT_CONFIG_COUNT: String(next + 2),
    [`GIT_CONFIG_KEY_${next}`]: 'credential.https://github.com.helper',
    [`GIT_CONFIG_VALUE_${next}`]: '',
    [`GIT_CONFIG_KEY_${next + 1}`]: 'credential.https://github.com.helper',
    [`GIT_CONFIG_VALUE_${next + 1}`]: gitCredentialHelper()
  }
}

const GH_READY_TTL_MS = 5 * 60_000
let ghReadyUntil = 0

/** Whether the gh CLI is installed and logged in. A healthy answer is remembered, so each poll skips two process spawns. */
async function ghReady(cwd: string): Promise<boolean> {
  if (Date.now() < ghReadyUntil) return true
  const [version, auth] = await Promise.all([
    execCli('gh', cwd, ['--version'], GH_TIMEOUT),
    execCli('gh', cwd, ['auth', 'status'], GH_TIMEOUT)
  ])
  if (version.code !== 0 || auth.code !== 0) return false
  ghReadyUntil = Date.now() + GH_READY_TTL_MS
  return true
}

/** Names of checks that branch protection requires for this PR, when gh can list them. */
async function requiredCheckNames(cwd: string): Promise<Set<string> | undefined> {
  const res = await execCli('gh', cwd, ['pr', 'checks', '--required'], GH_TIMEOUT)
  if (res.code !== 0) return undefined
  const names = new Set<string>()
  for (const line of res.out.split('\n')) {
    const name = line.split('\t')[0]?.trim()
    if (name && name.toLowerCase() !== 'name') names.add(name)
  }
  return names
}

/** An open pull request as the Git panel shows it; a finished one is no pull request. */
function openPullRequestInfo(pr: PullRequestView, required?: Set<string>): GitHubInfo {
  if (pr.state && pr.state.toUpperCase() !== 'OPEN') return { available: true, prs: [] }
  return { available: true, prs: [parsePr(pr, checksFromView(pr, required))] }
}

/** The pull request's open state and checks from the API; branch protection decides which checks are required. */
async function apiPullRequestInfo(ref: RepoRef, number: number): Promise<GitHubInfo> {
  const { pr, required } = await pullRequestView(ref, number)
  return openPullRequestInfo(pr, required.size ? required : undefined)
}

async function apiInfo(cwd: string): Promise<GitHubInfo> {
  const ref = await repoRef(cwd)
  const number = ref.branch ? await findPullRequestNumber(ref) : undefined
  return number === undefined ? { available: true, prs: [] } : apiPullRequestInfo(ref, number)
}

/** Load one open PR by URL right after create — skips a full branch scan. */
async function ghInfoFromCreatedUrl(cwd: string, url: string): Promise<GitHubInfo | undefined> {
  const view = await execCli('gh', cwd, ['pr', 'view', url, '--json', PR_FIELDS], GH_TIMEOUT)
  if (view.code !== 0) return undefined
  try {
    const raw = JSON.parse(view.out) as PullRequestView
    return openPullRequestInfo(raw, await requiredCheckNames(cwd))
  } catch {
    return undefined
  }
}

async function ghInfo(cwd: string, cause: unknown): Promise<GitHubInfo> {
  if (!(await ghReady(cwd))) return unavailable(cause)
  const view = await execCli('gh', cwd, ['pr', 'view', '--json', PR_FIELDS], GH_TIMEOUT)
  if (view.code !== 0) {
    const text = (view.err || view.out).trim()
    if (noPullRequestMessage(text)) return { available: true, prs: [] }
    const message = text.split('\n')[0] || 'could not read pull request'
    return { available: false, message, prs: [] }
  }

  try {
    // `gh pr view` falls back to merged/closed PRs for the branch; only an open one is actionable.
    return openPullRequestInfo(JSON.parse(view.out) as PullRequestView, await requiredCheckNames(cwd))
  } catch {
    return { available: false, message: 'Unexpected response from gh pr view', prs: [] }
  }
}

/** Open PR for the current branch, if any — including draft state and Actions checks. */
export async function githubInfo(cwd: string): Promise<GitHubInfo> {
  try {
    return await apiInfo(cwd)
  } catch (err) {
    return ghMayHelp(err) ? ghInfo(cwd, err) : unavailable(err)
  }
}

type Created = { ok: boolean; message: string; github?: GitHubInfo }

async function apiCreate(cwd: string, base?: string, title?: string, body?: string): Promise<Created> {
  const ref = await repoRef(cwd)
  if (!ref.branch) return { ok: false, message: 'Check out a branch to open a pull request.' }
  const created = await createPullRequestApi(cwd, ref, { base: base?.trim(), title: title?.trim(), body: body?.trim() })
  const github = await apiPullRequestInfo(ref, created.number).catch(() => undefined)
  return { ok: true, message: `Pull request created: ${created.url}`, ...(github?.prs.length ? { github } : {}) }
}

/**
 * `--fill` takes the title and body from the branch's commits. The caller may override the
 * target base, title, and description; without them gh still falls back to the repository's default.
 */
async function ghCreate(cwd: string, cause: unknown, base?: string, title?: string, body?: string): Promise<Created> {
  if (!(await ghReady(cwd))) return { ok: false, message: publicMessage(cause) }

  const args = ['pr', 'create', '--fill']
  const baseName = base?.trim()
  if (baseName) args.push('--base', baseName)
  const prTitle = title?.trim()
  if (prTitle) args.push('--title', prTitle)
  const prBody = body?.trim()
  if (prBody) args.push('--body', prBody)

  const res = await execCli('gh', cwd, args, PR_CREATE_TIMEOUT)
  // gh prints the new PR's URL on stdout and diagnostics on stderr.
  const lines = `${res.out}\n${res.err}`.split('\n').map((l) => l.trim()).filter(Boolean)
  if (res.code !== 0) {
    return { ok: false, message: lines[0] ?? 'Could not create the pull request' }
  }
  const url = lines.find((l) => /^https?:\/\//.test(l))
  const message = url ? `Pull request created: ${url}` : 'Pull request created'
  const github = url
    ? await ghInfoFromCreatedUrl(cwd, url).catch(() => undefined)
    : await githubInfo(cwd).catch(() => undefined)
  return { ok: true, message, ...(github?.prs.length ? { github } : {}) }
}

/** Open a pull request for the current branch. Blank base, title and description come from the repository and the branch's commits. */
export async function createPullRequest(
  cwd: string,
  base?: string,
  title?: string,
  body?: string
): Promise<Created> {
  try {
    return await apiCreate(cwd, base, title, body)
  } catch (err) {
    return ghMayHelp(err) ? ghCreate(cwd, err, base, title, body) : { ok: false, message: publicMessage(err) }
  }
}

const STRATEGY_FLAG: Record<MergeStrategy, string> = {
  merge: '--merge',
  squash: '--squash',
  rebase: '--rebase'
}

async function ghMerge(
  cwd: string,
  cause: unknown,
  number: number,
  strategy: MergeStrategy
): Promise<{ ok: boolean; message: string }> {
  if (!(await ghReady(cwd))) return { ok: false, message: publicMessage(cause) }
  const res = await execCli('gh', cwd, ['pr', 'merge', String(number), STRATEGY_FLAG[strategy]], PR_MERGE_TIMEOUT)
  const lines = `${res.out}\n${res.err}`.split('\n').map((l) => l.trim()).filter(Boolean)
  if (res.code !== 0) {
    return { ok: false, message: lines[0] ?? 'Could not merge the pull request' }
  }
  return { ok: true, message: lines[0] || `Pull request #${number} merged (${strategy}).` }
}

/**
 * Merge the current branch's open PR with an explicit strategy, after local guards. With `expect`,
 * only when that open PR is number `expect`: babysitting merges the pull request it watches, never another.
 */
export async function mergePullRequest(
  cwd: string,
  strategy: MergeStrategy,
  expect?: number
): Promise<{ ok: boolean; message: string }> {
  if (!(MERGE_STRATEGIES as readonly string[]).includes(strategy)) {
    return { ok: false, message: 'Choose a merge strategy.' }
  }

  const info = await githubInfo(cwd)
  if (!info.available) {
    return { ok: false, message: info.message || 'GitHub is unavailable.' }
  }
  const pr = info.prs[0]
  if (expect !== undefined && pr?.number !== expect) {
    return { ok: false, message: `Pull request #${expect} is no longer this branch's open pull request.` }
  }
  const reason = mergePullRequestBlockReason(pr, strategy)
  if (reason) return { ok: false, message: reason }

  try {
    return { ok: true, message: await mergePullRequestApi(await repoRef(cwd), pr!.number, strategy) }
  } catch (err) {
    return ghMayHelp(err) ? ghMerge(cwd, err, pr!.number, strategy) : { ok: false, message: publicMessage(err) }
  }
}

/* ------------------------------------------------------- the branch's pull request, for an agent */

/** A value, or what a person may read about why there is none. */
export type Answer<T> = { ok: true; value: T } | { ok: false; message: string }

/** The API's answer; the gh CLI's when the API could not be asked and gh is installed and logged in. */
async function apiOrGh<T>(cwd: string, api: (ref: RepoRef) => Promise<T>, gh: () => Promise<Answer<T>>): Promise<Answer<T>> {
  try {
    return { ok: true, value: await api(await repoRef(cwd)) }
  } catch (err) {
    if (!ghMayHelp(err) || !(await ghReady(cwd))) return { ok: false, message: publicMessage(err) }
    return gh()
  }
}

/** What gh printed on stdout, or the first line of its complaint. */
async function ghText(cwd: string, args: string[], timeout = GH_TIMEOUT): Promise<Answer<string>> {
  const res = await execCli('gh', cwd, args, timeout)
  if (res.code === 0) return { ok: true, value: res.out }
  return { ok: false, message: (res.err || res.out).trim().split('\n')[0] || `gh ${args.slice(0, 2).join(' ')} failed.` }
}

/** gh's JSON output, read by `read`. */
async function ghJson<T>(cwd: string, args: string[], read: (raw: unknown) => T): Promise<Answer<T>> {
  const out = await ghText(cwd, args)
  if (!out.ok) return out
  try {
    return { ok: true, value: read(JSON.parse(out.value)) }
  } catch {
    return { ok: false, message: `Unexpected response from gh ${args.slice(0, 2).join(' ')}.` }
  }
}

/** A pull request as an agent reads it; a closed or merged one is no open pull request. */
function detailFromView(view: PullRequestView, required?: Set<string>): PullRequestDetail | undefined {
  if (view.state && view.state.toUpperCase() !== 'OPEN') return undefined
  return {
    number: view.number,
    title: view.title ?? '',
    body: view.body ?? '',
    state: view.state ?? 'OPEN',
    url: view.url ?? '',
    baseRefName: view.baseRefName ?? '',
    headRefName: view.headRefName ?? '',
    headRefOid: view.headRefOid ?? '',
    isDraft: view.isDraft === true,
    mergeable: view.mergeable ?? '',
    reviewDecision: view.reviewDecision ?? '',
    checks: parseStatusCheckRollup(view.statusCheckRollup, required)
  }
}

async function apiOpenPullRequest(ref: RepoRef): Promise<PullRequestDetail | undefined> {
  const number = ref.branch ? await findPullRequestNumber(ref) : undefined
  if (number === undefined) return undefined
  const { pr, required } = await pullRequestView(ref, number)
  return detailFromView(pr, required)
}

async function ghOpenPullRequest(cwd: string): Promise<Answer<PullRequestDetail | undefined>> {
  const found = await ghJson(cwd, ['pr', 'view', '--json', PR_DETAIL_FIELDS], (raw) => detailFromView(raw as PullRequestView))
  return !found.ok && noPullRequestMessage(found.message) ? { ok: true, value: undefined } : found
}

/** The checked-out branch's open pull request in detail, with its latest commit's checks; undefined when none is open. */
export function openPullRequest(cwd: string): Promise<Answer<PullRequestDetail | undefined>> {
  return apiOrGh(cwd, apiOpenPullRequest, () => ghOpenPullRequest(cwd))
}

/** Whether pull request `number` is open, merged, closed or missing, and the branch it is from. */
export function pullRequestState(
  cwd: string,
  number: number
): Promise<Answer<{ state: 'open' | 'merged' | 'closed' | 'missing'; headRefName?: string }>> {
  return apiOrGh(
    cwd,
    (ref) => pullRequestStateApi(ref, number),
    async () => {
      const out = await ghJson(cwd, ['pr', 'view', String(number), '--json', 'state,headRefName'], (raw) => raw as { state?: string; headRefName?: string })
      if (!out.ok) return /no pull requests? found|could not resolve/i.test(out.message) ? { ok: true, value: { state: 'missing' as const } } : out
      const state = (out.value.state ?? '').toUpperCase()
      const lifecycle = state === 'OPEN' ? 'open' : state === 'MERGED' ? 'merged' : state === 'CLOSED' ? 'closed' : 'missing'
      return { ok: true, value: { state: lifecycle, ...(out.value.headRefName ? { headRefName: out.value.headRefName } : {}) } }
    }
  )
}

type GhAuthored = { author?: { login?: string } | null; authorAssociation?: string; body?: string; createdAt?: string; submittedAt?: string; url?: string; state?: string }

/** One comment or review as gh prints it; its id is only in its URL's anchor. */
function ghAuthored(raw: GhAuthored): PrComment {
  const id = Number(/#(?:issuecomment|pullrequestreview)-(\d+)$/.exec(raw.url ?? '')?.[1])
  return {
    ...(Number.isSafeInteger(id) && id > 0 ? { id } : {}),
    author: raw.author?.login ?? '',
    association: raw.authorAssociation ?? '',
    createdAt: raw.createdAt ?? raw.submittedAt ?? '',
    body: raw.body ?? ''
  }
}

/** gh lists every comment and review, and no review threads: the latest ones are kept, as the API reads them. */
function ghConversation(raw: unknown): PrConversation {
  const { comments, reviews } = raw as { comments?: GhAuthored[]; reviews?: GhAuthored[] }
  if (!Array.isArray(comments) || !Array.isArray(reviews)) throw new Error('unexpected shape')
  const omitted = (list: unknown[]): number => Math.max(0, list.length - PR_COMMENT_BOUND)
  return {
    comments: comments.slice(-PR_COMMENT_BOUND).map(ghAuthored),
    reviews: reviews.slice(-PR_COMMENT_BOUND).map((review): PrReview => ({ ...ghAuthored(review), state: review.state ?? '' })),
    omitted: { comments: omitted(comments), reviews: omitted(reviews), threads: 0 }
  }
}

/** Pull request `number`'s conversation, reviews and unresolved review threads. The gh CLI cannot list the threads. */
export function pullRequestComments(cwd: string, number: number, repo?: string): Promise<Answer<PrConversation>> {
  if (repo !== undefined && !validRepository(repo)) return Promise.resolve({ok:false,message:'Invalid GitHub repository.'})
  return apiOrGh(
    cwd,
    (ref) => pullRequestCommentsApi(pinnedRepo(ref, repo), number),
    () => ghJson(cwd, ['pr', 'view', String(number), '--json', 'comments,reviews', ...repoArgs(repo)], ghConversation)
  )
}

/** gh prints the failed steps' log, or nothing when no step failed: then the whole log. */
async function ghJobLog(cwd: string, job: number, repo?: string): Promise<Answer<string>> {
  const failed = await ghText(cwd, ['run', 'view', `--job=${job}`, '--log-failed', ...repoArgs(repo)], JOB_LOG_TIMEOUT)
  if (!failed.ok || failed.value.trim()) return failed
  return ghText(cwd, ['run', 'view', `--job=${job}`, '--log', ...repoArgs(repo)], JOB_LOG_TIMEOUT)
}

/** The plain-text log of GitHub Actions job `job`. */
export function jobLog(cwd: string, job: number, repo?: string): Promise<Answer<string>> {
  if (repo !== undefined && !validRepository(repo)) return Promise.resolve({ok:false,message:'Invalid GitHub repository.'})
  return apiOrGh(cwd, (ref) => jobLogApi(pinnedRepo(ref, repo), job), () => ghJobLog(cwd, job, repo))
}

/** Change pull request `number`'s title, description or base. Returns its URL. */
export function editPullRequest(
  cwd: string,
  number: number,
  edit: { title?: string; body?: string; base?: string }
): Promise<Answer<string>> {
  // Each value is part of its flag's argument, so a value starting with '-' is never read as an option.
  const flags = (['title', 'body', 'base'] as const).flatMap((key) => (edit[key] === undefined ? [] : [`--${key}=${edit[key]}`]))
  return apiOrGh(
    cwd,
    (ref) => editPullRequestApi(ref, number, edit),
    async () => {
      const out = await ghText(cwd, ['pr', 'edit', String(number), ...flags])
      return out.ok ? { ok: true, value: out.value.trim().split('\n').find((line) => /^https?:\/\//.test(line)) ?? '' } : out
    }
  )
}

/** The comment gh made: `gh pr comment` prints its URL, `gh api` the comment itself. */
function ghComment(out: string): { id?: number; url: string } {
  const text = out.trim()
  if (text.startsWith('{')) {
    const made = JSON.parse(text) as { id?: unknown; html_url?: unknown }
    return { ...(typeof made.id === 'number' ? { id: made.id } : {}), url: typeof made.html_url === 'string' ? made.html_url : '' }
  }
  const url = text.split('\n').find((line) => /^https?:\/\//.test(line)) ?? ''
  const id = Number(/#issuecomment-(\d+)$/.exec(url)?.[1])
  return { ...(Number.isSafeInteger(id) && id > 0 ? { id } : {}), url }
}

/** Comment on pull request `number`, or reply in the review thread of review comment `replyTo`. Returns the new comment's id and URL. */
export function commentOnPullRequest(
  cwd: string,
  number: number,
  body: string,
  replyTo?: number,
  repo?: string
): Promise<Answer<{ id?: number; url: string }>> {
  if (repo !== undefined && !validRepository(repo)) return Promise.resolve({ok:false,message:'Invalid GitHub repository.'})
  const args = replyTo
    ? ['api', '--method=POST', `repos/${repo ?? '{owner}/{repo}'}/pulls/${number}/comments/${replyTo}/replies`, `--raw-field=body=${body}`]
    : ['pr', 'comment', String(number), `--body=${body}`, ...repoArgs(repo)]
  return apiOrGh(
    cwd,
    (ref) => commentPullRequestApi(pinnedRepo(ref, repo), number, body, replyTo),
    async () => {
      const out = await ghText(cwd, args)
      if (!out.ok) return out
      try {
        return { ok: true, value: ghComment(out.value) }
      } catch {
        return { ok: true, value: { url: '' } }
      }
    }
  )
}

const repoArgs = (repo?: string) => (repo ? ['--repo', repo] : [])
function pinnedRepo(ref: RepoRef, repo?: string): RepoRef {
  if (repo && (ref.owner + '/' + ref.repo).toLowerCase() !== repo) throw new GitHubReply('The project repository changed.')
  return ref
}

const PR_ROW = `number title state url baseRefName headRefName headRefOid isDraft mergeable reviewDecision
  author{login} viewerCanUpdate viewerCanEditFiles locked headRepository{nameWithOwner}
  commits(last:1){nodes{commit{statusCheckRollup{contexts(first:100){totalCount nodes{
    __typename ... on CheckRun{name status conclusion detailsUrl databaseId checkSuite{app{slug}}}
    ... on StatusContext{context state targetUrl}
  }}}}}}`

type PrNode = PullRequestView & {
  author?: { login: string }
  viewerCanUpdate: boolean
  viewerCanEditFiles: boolean
  locked: boolean
  headRepository?: { nameWithOwner: string }
  commits: { nodes: { commit: { statusCheckRollup?: { contexts: { totalCount: number } } } }[] }
}
type PrPage = {
  viewer: { login: string }
  repository: {
    nameWithOwner: string
    viewerPermission: string
    pullRequest?: PrNode
    pullRequests: { nodes: PrNode[]; pageInfo: { hasNextPage: boolean; endCursor: string } }
  }
}
const writable = (role?: string) => role === 'ADMIN' || role === 'MAINTAIN' || role === 'WRITE'

function repositoryRow(node: PrNode, repository: PrPage['repository'], viewer: string): RepositoryPr {
  const checks = latestChecks(node.commits)
  const detail = detailFromView({ ...node, state: 'OPEN', statusCheckRollup: checks })
  if (!detail || !node.state || !Number.isSafeInteger(node.number)) throw new GitHubReply('Incomplete pull request.')
  const author = node.author?.login ?? ''
  const headRepo = validRepository(node.headRepository?.nameWithOwner) ? node.headRepository.nameWithOwner.toLowerCase() : ''
  const push = node.viewerCanEditFiles === true && !!headRepo
  const complete = (node.commits.nodes[0]?.commit.statusCheckRollup?.contexts.totalCount ?? 0) === detail.checks.length
  return {
    ...detail,
    state: node.state,
    repo: repository.nameWithOwner.toLowerCase(),
    author,
    viewer,
    headRepo,
    eligible: !!headRepo && (author === viewer || push || node.viewerCanUpdate === true || writable(repository.viewerPermission)),
    push,
    reply: node.locked === false || writable(repository.viewerPermission),
    merge: complete && writable(repository.viewerPermission)
  }
}

async function queryPage(query: string, vars: Record<string, string | number>, cli?: string): Promise<PrPage> {
  if (!cli) return (await graphql(query, vars)) as unknown as PrPage
  const fields = Object.entries(vars).flatMap(([k, v]) => [typeof v === 'number' ? '-F' : '-f', k + '=' + v])
  const result = await ghJson(cli, ['api', 'graphql', '-f', 'query=' + query, ...fields], (raw) => (raw as { data: PrPage }).data)
  if (!result.ok) throw new GitHubReply(result.message)
  return result.value
}

async function repositoryRows(ref: RepoRef, number?: number, cli?: string): Promise<RepositoryPr[]> {
  const query = number
    ? `query($owner:String!,$repo:String!,$number:Int!){viewer{login} repository(owner:$owner,name:$repo){nameWithOwner viewerPermission pullRequest(number:$number){body ${PR_ROW}}}}`
    : `query($owner:String!,$repo:String!,$after:String){viewer{login} repository(owner:$owner,name:$repo){nameWithOwner viewerPermission pullRequests(states:OPEN,first:30,after:$after,orderBy:{field:CREATED_AT,direction:DESC}){pageInfo{hasNextPage endCursor} nodes{${PR_ROW}}}}}`
  const seen = new Set<string>()
  const rows = new Map<number, RepositoryPr>()
  const vars: Record<string, string | number> = { owner: ref.owner, repo: ref.repo }
  if (number) vars.number = number
  for (;;) {
    const page = await queryPage(query, vars, cli)
    const { repository } = page
    for (const pr of parsePage(page, number)) rows.set(pr.number, pr)
    if (number || !repository.pullRequests.pageInfo.hasNextPage) break
    const cursor = repository.pullRequests.pageInfo.endCursor
    if (!cursor || seen.has(cursor)) throw new GitHubReply('Invalid pull request page.')
    if (seen.size >= 99) throw new GitHubReply('This repository exceeds the 3,000 open PR limit. Use /babysit #number.')
    seen.add(cursor)
    vars.after = cursor
  }
  return [...rows.values()]
}

export function repositoryPrs(cwd: string, number?: number): Promise<Answer<RepositoryPr[]>> {
  return apiOrGh(
    cwd,
    (ref) => repositoryRows(ref, number),
    async () => {
      try {
        return { ok: true, value: await repositoryRows(await repoRef(cwd), number, cwd) }
      } catch (err) {
        return { ok: false, message: publicMessage(err) }
      }
    }
  )
}

export async function selectedPr(
  cwd: string,
  target: PrTarget,
  action: 'watch' | 'push' | 'reply' | 'merge' = 'watch'
): Promise<Answer<RepositoryPr>> {
  const result = await repositoryPrs(cwd, target.number)
  if (!result.ok) return result
  const pr = result.value[0]
  return pr && allowedTarget(target, pr, action)
    ? { ok: true, value: pr }
    : { ok: false, message: 'PR target or permissions changed. Refresh the watch.' }
}

export async function mergeSelected(cwd: string, target: PrTarget, strategy: MergeStrategy) {
  if (!MERGE_STRATEGIES.includes(strategy)) return { ok: false, message: 'Invalid merge strategy.' }
  const found = await selectedPr(cwd, target, 'merge')
  if (!found.ok) return found
  const pr = found.value
  const reason = mergePullRequestBlockReason(parsePr(pr, summarizePrChecks(pr.checks, { requireAllWhenUnmarked: true })), strategy)
  if (reason || !pr.checks.length || ['REVIEW_REQUIRED', 'CHANGES_REQUESTED'].includes(pr.reviewDecision) || pr.mergeable !== 'MERGEABLE')
    return { ok: false, message: reason || 'PR is not ready to merge.' }
  const [owner, repo] = pr.repo.split('/')
  try {
    return {
      ok: true,
      message: await mergePullRequestApi({ owner, repo }, pr.number, strategy, pr.headRefOid)
    }
  } catch (err) {
    if (!ghMayHelp(err)) return { ok: false, message: publicMessage(err) }
    const done = await ghText(
      cwd,
      ['pr', 'merge', String(pr.number), '--repo', pr.repo, '--' + strategy, '--match-head-commit', pr.headRefOid],
      PR_MERGE_TIMEOUT
    )
    return done.ok ? { ok: true, message: done.value } : done
  }
}

function parsePage({ viewer, repository }: PrPage, number?: number): RepositoryPr[] {
  if (!viewer?.login || !validRepository(repository?.nameWithOwner)) throw new GitHubReply('GitHub repository unavailable.')
  const nodes = number ? [repository.pullRequest] : repository.pullRequests.nodes
  return nodes.map((node) => {
    if (!node || (number && node.number !== number)) throw new GitHubReply('Pull request unavailable.')
    return repositoryRow(node, repository, viewer.login)
  })
}
