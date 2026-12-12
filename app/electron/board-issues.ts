import {
  importIssues,
  linkIssue,
  repoName,
  ticketForIssue,
  MAX_IMPORT,
  type IssueAction,
  repoMismatch,
  syncIssues,
  type GitHubIssue,
  type IssueFailure,
  type IssueFilter,
  type IssueList,
  type IssueRepo,
  type IssueResult
} from '../shared/board-issues'
import type { BoardResult, Ticket } from '../shared/board'
import { GitHubSignInRequired } from '../shared/remote'
import type { BoardFileStore } from './board'
import { GitHubReply, GitHubUnavailable } from './github-api'

/** GitHub as the board's issues need it; `repoOf` throws `NoGitHubRemote` when the checkout has none. */
export interface IssueApi {
  create(repo: IssueRepo, title: string, body: string): Promise<{ issue: GitHubIssue; serverTime?: number }>
  close(repo: IssueRepo, number: number): Promise<GitHubIssue>
  confirm(message: string, detail: string): Promise<boolean>
  repoOf(checkout: string): Promise<IssueRepo>
  listOpen(repo: IssueRepo, filter: IssueFilter): Promise<{ issues: GitHubIssue[]; serverTime?: number }>
  labels(repo: IssueRepo): Promise<string[]>
  changedSince(repo: IssueRepo, since: number): Promise<{ issues: GitHubIssue[]; serverTime?: number }>
  fetch(repo: IssueRepo, number: number): Promise<{ issue: GitHubIssue | 'gone'; serverTime?: number }>
}

export class NoGitHubRemote extends Error {}

/** Issues one import may bring in, and how many GitHub is asked for at once. */
const FETCH_AT_ONCE = 8

/** Why GitHub could not be asked, in words safe to show; anything unexpected stays here. */
export function issueFailure(error: unknown): IssueFailure {
  if (error instanceof GitHubSignInRequired) return { ok: false, reason: 'signedOut', message: 'Sign in with GitHub to access issues.' }
  if (error instanceof NoGitHubRemote) return { ok: false, reason: 'noRemote', message: 'This repository has no github.com remote.' }
  if (error instanceof GitHubReply || error instanceof GitHubUnavailable) return { ok: false, reason: 'error', message: error.message }
  return { ok: false, reason: 'error', message: 'Could not complete the GitHub issue operation.' }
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
    const answers = await inBatches(numbers, FETCH_AT_ONCE, (n) => api.fetch(repo, n))
    const issues: GitHubIssue[] = []
    const gone: number[] = []
    answers.forEach((answer, i) => (answer.issue === 'gone' ? gone.push(numbers[i]!) : issues.push(answer.issue)))
    return { issues, gone }
  }

  // Serialize remote reads and writes across worktrees, without blocking ordinary board edits.
  const pending = new Map<string, Promise<IssueResult>>()
  async function enqueue(checkout: string, run: () => Promise<IssueResult>): Promise<IssueResult> {
    try {
      const { key } = await store.load(checkout)
      const previous = pending.get(key)
      const task = (previous ? previous.then(run) : run()).catch(issueFailure)
      pending.set(key, task)
      const result = await task
      if (pending.get(key) === task) pending.delete(key)
      return result
    } catch (error) {
      return issueFailure(error)
    }
  }

  const cancelled: IssueResult = { ok: true, changes: [] }

  async function close(checkout: string, repo: IssueRepo, ticket: Ticket, number: number): Promise<IssueResult> {
    if (ticket.issue?.number !== number || ticket.issue.state !== 'open' || ticket.column !== 'done')
      throw new GitHubReply('Only a completed ticket with an open issue can be closed.')
    if (!await api.confirm(`Close ${repoName(repo)}#${number} as completed?`, ticket.title)) return cancelled
    const current = (await store.load(checkout)).board.tickets.find((t) => t.id === ticket.id)
    if (current?.column !== 'done' || current.issue?.number !== number) throw new GitHubReply('Ticket changed. Check the board.')
    const closed = await api.close(repo, number)
    return outcome(await store.change(checkout, (latest, now) => syncIssues(latest, [closed], [], undefined, now)))
  }

  async function publish(checkout: string, repo: IssueRepo, ticket: Ticket): Promise<IssueResult> {
    const target = repoName(repo)
    const id = ticket.id
    if (!await api.confirm(`Publish ${id} as a new issue in ${target}?`, `${ticket.title}\n\n${ticket.description}`)) return cancelled
    const current = (await store.load(checkout)).board.tickets.find((t) => t.id === id)
    if (!current || current.title !== ticket.title || current.description !== ticket.description) throw new GitHubReply('Ticket changed. Review before publishing.')
    const { issue, serverTime } = await api.create(repo, ticket.title, ticket.description).catch((error: unknown) => {
      if (error instanceof GitHubReply || error instanceof GitHubSignInRequired) throw error
      throw new GitHubReply(`Creation could not be confirmed. Check ${target} for the issue before retrying.`)
    })
    return store.change(checkout, (latest, now) => linkIssue(latest, repo, ticket, issue, serverTime, now)).then(outcome).catch(() => {
      throw new GitHubReply(`Created ${target}#${issue.number}. Link that issue instead of creating another.`)
    })
  }

  const operations = {
    async act(checkout: string, id: string, action: IssueAction): Promise<IssueResult> {
      const repo = await api.repoOf(checkout)
      const { board } = await store.load(checkout)
      const mismatch = repoMismatch(board, repo)
      if (mismatch) throw new GitHubReply(mismatch)
      const ticket = board.tickets.find((t) => t.id === id)
      if (!ticket) throw new GitHubReply('Ticket no longer exists.')
      if (action.kind === 'close') return close(checkout, repo, ticket, action.number)
      if (ticket.issue) throw new GitHubReply('This ticket already has an issue.')
      if (action.kind === 'create') return publish(checkout, repo, ticket)
      const existing = ticketForIssue(board, action.number)
      if (existing) throw new GitHubReply(`Already linked to ${existing.id}.`)
      const { issue, serverTime } = await api.fetch(repo, action.number)
      if (issue === 'gone' || issue.state !== 'open') throw new GitHubReply('Choose an open issue in this repository.')
      if (!await api.confirm(`Link ${id} to ${repoName(repo)}#${issue.number}?`, `This replaces the local title and description with GitHub’s copy.\n\n${issue.title}`)) return cancelled
      return outcome(await store.change(checkout, (latest, now) => linkIssue(latest, repo, ticket, issue, serverTime, now)))
    },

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
      const repo = await api.repoOf(checkout)
      const answers = await inBatches([...new Set(numbers)].slice(0, MAX_IMPORT), FETCH_AT_ONCE, (n) => api.fetch(repo, n))
      const issues = answers.flatMap((answer) => (answer.issue === 'gone' ? [] : [answer.issue]))
      // The earliest clock, so the first sync still sees anything that changed while these were read.
      const times = answers.flatMap((answer) => (answer.serverTime !== undefined ? [answer.serverTime] : []))
      const serverTime = times.length ? Math.min(...times) : undefined
      return outcome(await store.change(checkout, (board, now) => importIssues(board, repo, issues, serverTime, now)))
    },

    /** Everything that changed on GitHub since the last sync, as one batch. A board with no issues asks nothing. */
    async sync(checkout: string): Promise<IssueResult> {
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
      if (serverTime !== undefined && serverTime < board.github.syncedAt) throw new GitHubReply('GitHub returned an older sync time. Retry sync.')
      return outcome(await store.change(checkout, (current, now) => syncIssues(current, issues, [], serverTime, now)))
    },

    /** One linked ticket, read again: the only way to learn its issue was deleted or moved away. */
    async refresh(checkout: string, ticketId: string): Promise<IssueResult> {
      const { board } = await store.load(checkout)
      const number = board.tickets.find((ticket) => ticket.id === ticketId)?.issue?.number
      if (!board.github || !number) return { ok: true, changes: [] }
      const repo = await api.repoOf(checkout)
      if (repoMismatch(board, repo)) return { ok: true, changes: [] }
      const { issues, gone } = await fetchLinked(repo, [number])
      return outcome(await store.change(checkout, (current, now) => syncIssues(current, issues, gone, undefined, now)))
    }
  }
  return {
    list: operations.list,
    act: (path: string, id: string, action: IssueAction) => enqueue(path, () => operations.act(path, id, action)),
    import: (path: string, numbers: number[]) => enqueue(path, () => operations.import(path, numbers)),
    sync: (path: string) => enqueue(path, () => operations.sync(path)),
    refresh: (path: string, id: string) => enqueue(path, () => operations.refresh(path, id))
  }
}

export type IssueService = ReturnType<typeof createIssueService>
