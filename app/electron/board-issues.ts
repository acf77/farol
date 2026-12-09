import {
  importIssues,
  repoMismatch,
  syncIssues,
  type GitHubIssue,
  type IssueFailure,
  type IssueFilter,
  type IssueList,
  type IssueRepo,
  type IssueResult
} from '../shared/board-issues'
import type { BoardResult } from '../shared/board'
import { GitHubSignInRequired } from '../shared/remote'
import type { BoardFileStore } from './board'
import { GitHubReply, GitHubUnavailable } from './github-api'

/** GitHub as the board's issues need it; `repoOf` throws `NoGitHubRemote` when the checkout has none. */
export interface IssueApi {
  repoOf(checkout: string): Promise<IssueRepo>
  listOpen(repo: IssueRepo, filter: IssueFilter): Promise<{ issues: GitHubIssue[]; serverTime?: number }>
  labels(repo: IssueRepo): Promise<string[]>
  changedSince(repo: IssueRepo, since: number): Promise<{ issues: GitHubIssue[]; serverTime?: number }>
  fetch(repo: IssueRepo, number: number): Promise<{ issue: GitHubIssue | 'gone'; serverTime?: number }>
}

export class NoGitHubRemote extends Error {}

/** Issues one import may bring in, and how many GitHub is asked for at once. */
export const MAX_IMPORT = 100
const FETCH_AT_ONCE = 8

/** Why GitHub could not be asked, in words safe to show; anything unexpected stays here. */
export function issueFailure(error: unknown): IssueFailure {
  if (error instanceof GitHubSignInRequired) return { ok: false, reason: 'signedOut', message: 'Sign in with GitHub to import issues.' }
  if (error instanceof NoGitHubRemote) return { ok: false, reason: 'noRemote', message: 'This repository has no github.com remote.' }
  if (error instanceof GitHubReply || error instanceof GitHubUnavailable) return { ok: false, reason: 'error', message: error.message }
  return { ok: false, reason: 'error', message: 'Could not read issues from GitHub.' }
}

const outcome = (result: BoardResult): IssueResult => (result.ok ? { ok: true, changes: result.changes } : { ok: false, reason: 'error', message: result.error })

async function inBatches<T, R>(items: T[], size: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = []
  for (let i = 0; i < items.length; i += size) out.push(...(await Promise.all(items.slice(i, i + size).map(fn))))
  return out
}

/**
 * The board's side of GitHub issues: list what can be imported, import, and keep linked tickets in
 * line. Every board change goes through the store's queue, so it lands as one batch.
 */
export function createIssueService(store: BoardFileStore, api: IssueApi) {
  /** Issues of linked tickets fetched one by one, for a board that has no sync clock yet. */
  async function fetchLinked(repo: IssueRepo, numbers: number[]): Promise<{ issues: GitHubIssue[]; gone: number[] }> {
    const answers = await inBatches(numbers.slice(0, MAX_IMPORT), FETCH_AT_ONCE, (n) => api.fetch(repo, n))
    const issues: GitHubIssue[] = []
    const gone: number[] = []
    answers.forEach((answer, i) => (answer.issue === 'gone' ? gone.push(numbers[i]!) : issues.push(answer.issue)))
    return { issues, gone }
  }

  return {
    async list(checkout: string, filter: IssueFilter): Promise<IssueList> {
      try {
        const repo = await api.repoOf(checkout)
        const { board } = await store.load(checkout)
        const mismatch = repoMismatch(board, repo)
        if (mismatch) return { ok: false, reason: 'error', message: mismatch }
        const [open, labels] = await Promise.all([api.listOpen(repo, filter), api.labels(repo).catch(() => [])])
        return { ok: true, repo, issues: open.issues, labels, ...(board.github?.syncedAt !== undefined ? { syncedAt: board.github.syncedAt } : {}) }
      } catch (error) {
        return issueFailure(error)
      }
    },

    /** Bring the chosen issues in, read fresh from GitHub; closed or vanished ones are left out. */
    async import(checkout: string, numbers: number[]): Promise<IssueResult> {
      try {
        const repo = await api.repoOf(checkout)
        const answers = await inBatches([...new Set(numbers)].slice(0, MAX_IMPORT), FETCH_AT_ONCE, (n) => api.fetch(repo, n))
        const issues = answers.flatMap((answer) => (answer.issue === 'gone' ? [] : [answer.issue]))
        // The earliest clock, so the first sync still sees anything that changed while these were read.
        const times = answers.flatMap((answer) => (answer.serverTime !== undefined ? [answer.serverTime] : []))
        const serverTime = times.length ? Math.min(...times) : undefined
        return outcome(await store.change(checkout, (board, now) => importIssues(board, repo, issues, serverTime ?? now, now)))
      } catch (error) {
        return issueFailure(error)
      }
    },

    /** Everything that changed on GitHub since the last sync, as one batch. A board with no issues asks nothing. */
    async sync(checkout: string): Promise<IssueResult> {
      try {
        const { board } = await store.load(checkout)
        const linked = board.tickets.flatMap((ticket) => (ticket.issue ? [ticket.issue.number] : []))
        if (!board.github || !linked.length) return { ok: true, changes: [] }
        const repo = await api.repoOf(checkout)
        const mismatch = repoMismatch(board, repo)
        if (mismatch) return { ok: false, reason: 'error', message: mismatch }
        if (board.github.syncedAt === undefined) {
          const { issues, gone } = await fetchLinked(repo, linked)
          return outcome(await store.change(checkout, (current, now) => syncIssues(current, issues, gone, undefined, now)))
        }
        const { issues, serverTime } = await api.changedSince(repo, board.github.syncedAt)
        return outcome(await store.change(checkout, (current, now) => syncIssues(current, issues, [], serverTime, now)))
      } catch (error) {
        return issueFailure(error)
      }
    },

    /** One linked ticket, read again: the only way to learn its issue was deleted or moved away. */
    async refresh(checkout: string, ticketId: string): Promise<IssueResult> {
      try {
        const { board } = await store.load(checkout)
        const number = board.tickets.find((ticket) => ticket.id === ticketId)?.issue?.number
        if (!board.github || !number) return { ok: true, changes: [] }
        const repo = await api.repoOf(checkout)
        if (repoMismatch(board, repo)) return { ok: true, changes: [] }
        const { issues, gone } = await fetchLinked(repo, [number])
        return outcome(await store.change(checkout, (current, now) => syncIssues(current, issues, gone, undefined, now)))
      } catch (error) {
        return issueFailure(error)
      }
    }
  }
}

export type IssueService = ReturnType<typeof createIssueService>
