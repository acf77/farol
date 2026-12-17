/**
 * Farol babysitting a branch's pull request: each polled snapshot either wakes the chat agent with
 * new failed checks and comments, keeps watching, or stops; mergeReady says when a watch allowed to
 * merge should. babysitStep, mergeReady, seedBabysit, stopBabysit, extendBabysit and the `held`
 * stop are modelled by shared/verified/FarolPr.dfy.
 */

import type { PrCheckState } from './types'

export type PrLifecycle = 'open' | 'merged' | 'closed' | 'missing'

export interface PrSnapshot {
  state: PrLifecycle
  headSha: string
  checks: { name: string; state: PrCheckState }[]
  /** `trusted`: the author has write access. `own`: Farol posted it through comment_pr. */
  comments: { id: number; trusted: boolean; own: boolean }[]
}

export interface BabysitState {
  status: 'watching' | 'stopped'
  /** `held`: a woken turn's push was held or refused. */
  reason?: Exclude<PrLifecycle, 'open'> | 'exhausted' | 'developer' | 'held'
  wakes: number
  budget: number
  /** Delivered events: `check:<sha>:<name>` and `comment:<id>`. */
  seen: string[]
}

/** What to wake the agent with: the names of newly failed checks and the ids of new comments. */
export interface BabysitWake {
  failed: string[]
  comments: number[]
}

export const startBabysit = (budget: number): BabysitState => ({ status: 'watching', wakes: 0, budget, seen: [] })

export const stopBabysit = (state: BabysitState): BabysitState => ({ ...state, status: 'stopped', reason: 'developer' })

const checkKey = (sha: string, name: string): string => `check:${sha}:${name}`
const commentKey = (id: number): string => `comment:${id}`

/** The events of `snapshot` not delivered yet: failures once no check is pending, and comments from trusted authors other than Farol. */
function freshEvents(seen: Set<string>, snapshot: PrSnapshot): BabysitWake {
  const settled = snapshot.checks.every((check) => check.state !== 'pending')
  const failed = settled ? snapshot.checks.filter((check) => check.state === 'failed').map((check) => check.name) : []
  const comments = snapshot.comments.filter((comment) => comment.trusted && !comment.own).map((comment) => comment.id)
  return {
    failed: [...new Set(failed)].filter((name) => !seen.has(checkKey(snapshot.headSha, name))),
    comments: [...new Set(comments)].filter((id) => !seen.has(commentKey(id)))
  }
}

/**
 * One poll. Events wait while a turn runs, failures wait until no check is pending, and once the
 * budget of wakes is spent Farol stops instead of waking the agent again.
 */
export function babysitStep(
  state: BabysitState,
  snapshot: PrSnapshot,
  turnRunning: boolean
): { state: BabysitState; wake?: BabysitWake } {
  if (state.status === 'stopped') return { state }
  if (snapshot.state !== 'open') return { state: { ...state, status: 'stopped', reason: snapshot.state } }
  if (turnRunning) return { state }
  const wake = freshEvents(new Set(state.seen), snapshot)
  if (!wake.failed.length && !wake.comments.length) return { state }
  if (state.wakes >= state.budget) return { state: { ...state, status: 'stopped', reason: 'exhausted' } }
  const fresh = [...wake.failed.map((name) => checkKey(snapshot.headSha, name)), ...wake.comments.map(commentKey)]
  return { state: { ...state, wakes: state.wakes + 1, seen: [...state.seen, ...fresh] }, wake }
}

const GREEN = new Set<PrCheckState>(['passed', 'skipped', 'neutral'])

/**
 * Whether a watch that may merge should merge now: it watches an open pull request, no turn runs,
 * there is at least one check and every one passed, was skipped or was neutral, and nothing new
 * waits for the agent. When it holds, babysitStep neither wakes nor stops (MergeNeverWithWake).
 */
export function mergeReady(state: BabysitState, snapshot: PrSnapshot, turnRunning: boolean): boolean {
  if (state.status !== 'watching' || snapshot.state !== 'open' || turnRunning) return false
  if (!snapshot.checks.length || !snapshot.checks.every((check) => GREEN.has(check.state))) return false
  const fresh = freshEvents(new Set(state.seen), snapshot)
  return !fresh.failed.length && !fresh.comments.length
}

/* ---------------------------------------------------------------- around the loop */

/** Opens a turn Farol woke: what the agent was given, without the logs. */
export interface BabysitCard {
  pr: number
  /** Checks that failed, each with the job whose log went to the agent. */
  checks: { name: string; jobId?: number; url?: string }[]
  /** New comments from people with write access. */
  comments: { id: number; author: string; excerpt?: string; path?: string; line?: number; url?: string }[]
}

/** A chat watching its branch's pull request. Saved with the chat, so a restart resumes watching. */
export interface BabysitWatch {
  /** Repository watches have a dedicated chat even before their first worktree. */
  repo?: string
  headRepo?: string
  merge?: boolean
  paused?: boolean
  worktree?: string
  branch: string
  /** The checkout the chat works in: where Farol reads the pull request and its Git actions run. */
  checkout: string
  pr: number
  url?: string
  state: BabysitState
  /** The agent may push its fixes. */
  push: boolean
  /** The agent may answer reviewers with comment_pr. */
  reply: boolean
  /** Comments Farol posted, which never wake it. */
  own: number[]
  checkedAt?: number
  /** When it last woke the agent, and with how many items. */
  woke?: { at: number; checks: number; comments: number }
  /** A woken turn is running. */
  waking?: boolean
  /** Why a push of a woken turn was held or refused; set, the watch has stopped for it. */
  held?: string
  /** How many messages the chat had when the watch stopped: the pill stays one more turn, then leaves. */
  stoppedAt?: number
  /** Why GitHub last refused Farol's merge; said in the chat once, and the merge is tried again later. */
  mergeRefused?: string
}

/** `1 failed check`, `2 failed checks`. */
export const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`

export const BABYSIT_BUDGETS = [1, 3, 5] as const
export const DEFAULT_BABYSIT_BUDGET = 3
/** The most fixes a watch may make before it asks the developer, as Settings allows. */
export const MAX_BABYSIT_BUDGET = 20

/** A fix budget from settings or a form: a whole number from 1 to MAX_BABYSIT_BUDGET, else the default. */
export function babysitBudget(value: unknown): number {
  return Number.isSafeInteger(value) && (value as number) >= 1 && (value as number) <= MAX_BABYSIT_BUDGET
    ? (value as number)
    : DEFAULT_BABYSIT_BUDGET
}

/** The budgets the pull request view offers: the usual ones and the developer's default. */
export const budgetChoices = (preferred: number): number[] =>
  [...new Set([...BABYSIT_BUDGETS, preferred])].sort((a, b) => a - b)

/** The first watch: comments already on the pull request were read before; checks failing now still wake it. */
export function seedBabysit(budget: number, snapshot: Pick<PrSnapshot, 'comments'>): BabysitState {
  return { ...startBabysit(budget), seen: [...new Set(snapshot.comments.map((comment) => commentKey(comment.id)))] }
}

/** After the budget ran out: `more` wakes, watching again. Any other stop stays stopped. */
export const extendBabysit = (state: BabysitState, more = DEFAULT_BABYSIT_BUDGET): BabysitState => {
  if (state.status !== 'stopped' || state.reason !== 'exhausted') return state
  const { reason: _, ...rest } = state
  return { ...rest, status: 'watching', budget: Math.max(state.budget, state.wakes) + more }
}

const MINUTE = 60_000

/** Every minute while checks run, every 5 once they settle, doubling after each GitHub error up to 15. */
export function babysitDelay(checksPending: boolean, errors: number): number {
  const base = checksPending ? MINUTE : 5 * MINUTE
  return errors > 0 ? Math.min(15 * MINUTE, base * 2 ** errors) : base
}

const isObj = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const num = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined)
const count = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0
const str = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined)
/** A saved link the UI opens: http or https only, so a hand-edited session cannot open anything else. */
const link = (value: unknown): string | undefined => {
  const url = str(value)
  return url && /^https?:\/\//i.test(url) ? url : undefined
}
const defined = <T extends object>(value: T): T =>
  Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T

/** A saved card, or undefined when it is not one; rows keep only what the card shows. */
export function sanitizeBabysitCard(raw: unknown): BabysitCard | undefined {
  if (!isObj(raw) || num(raw.pr) === undefined) return undefined
  const list = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.filter(isObj) : [])
  return {
    pr: raw.pr as number,
    checks: list(raw.checks)
      .filter((check) => typeof check.name === 'string')
      .map((check) => defined({ name: check.name as string, jobId: num(check.jobId), url: link(check.url) })),
    comments: list(raw.comments)
      .filter((comment) => num(comment.id) !== undefined && typeof comment.author === 'string')
      .map((comment) =>
        defined({
          id: comment.id as number,
          author: comment.author as string,
          excerpt: str(comment.excerpt),
          path: str(comment.path),
          line: num(comment.line),
          url: link(comment.url)
        })
      )
  }
}

const REASONS = new Set(['merged', 'closed', 'missing', 'exhausted', 'developer', 'held'])

function sanitizeState(raw: unknown): BabysitState | undefined {
  if (!isObj(raw) || (raw.status !== 'watching' && raw.status !== 'stopped')) return undefined
  const { wakes, budget } = raw
  if (!count(wakes) || !count(budget)) return undefined
  return {
    status: raw.status,
    ...(typeof raw.reason === 'string' && REASONS.has(raw.reason) ? { reason: raw.reason as BabysitState['reason'] } : {}),
    wakes,
    // The wake bound FarolPr.dfy proves needs wakes <= budget.
    budget: Math.max(budget, wakes),
    seen: Array.isArray(raw.seen) ? raw.seen.filter((key): key is string => typeof key === 'string') : []
  }
}

/** A saved watch, or undefined. A turn running when Farol quit is not running now. */
export function sanitizeBabysitWatch(raw: unknown): BabysitWatch | undefined {
  if (!isObj(raw)) return undefined
  const state = sanitizeState(raw.state)
  const pr = num(raw.pr)
  const branch = str(raw.branch)
  const checkout = str(raw.checkout)
  const repo = str(raw.repo)
  const headRepo = str(raw.headRepo)
  if (!state || pr === undefined || !branch || !checkout) return undefined
  const woke = isObj(raw.woke) ? raw.woke : undefined
  return defined({
    ...(repo && headRepo ? {
      repo, headRepo, merge: raw.merge === true, paused: raw.paused === true, worktree: str(raw.worktree)
    } : {}),
    branch,
    checkout,
    pr,
    url: link(raw.url),
    state,
    push: raw.push !== false,
    reply: raw.reply === true,
    own: Array.isArray(raw.own) ? raw.own.filter((id): id is number => num(id) !== undefined) : [],
    checkedAt: num(raw.checkedAt),
    woke:
      woke && num(woke.at) !== undefined
        ? { at: woke.at as number, checks: num(woke.checks) ?? 0, comments: num(woke.comments) ?? 0 }
        : undefined,
    held: str(raw.held),
    stoppedAt: num(raw.stoppedAt),
    mergeRefused: str(raw.mergeRefused)
  })
}
