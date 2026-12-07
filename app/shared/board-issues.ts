/**
 * GitHub issues on the board. GitHub owns an issue's title, text and open or closed; the board
 * owns its column, order, priority, claim and branch. Importing and syncing are changes like any
 * other: one batch against the newest saved board, so a chat's ops and a sync never interleave.
 */

import {
  MAX_TICKETS,
  MAX_TICKET_DESCRIPTION,
  MAX_TICKET_TITLE,
  type Board,
  type BoardChange,
  type BoardGitHub,
  type BoardResult,
  type Ticket
} from './board'

/** An issue as Farol reads it from GitHub. Pull requests are never issues here. */
export interface GitHubIssue {
  number: number
  title: string
  body: string
  url: string
  state: 'open' | 'closed'
  labels: string[]
  createdAt: number
  updatedAt: number
  closedAt?: number
}

/** The repository a checkout's issues live in. */
export interface IssueRepo {
  owner: string
  repo: string
}

/** Which open issues the import panel lists. */
export interface IssueFilter {
  scope: 'mine' | 'all'
  /** One label name, or none for any label. */
  label?: string
}

/** Why GitHub could not be asked, worded to be shown. */
export type IssueFailure = { ok: false; reason: 'signedOut' | 'noRemote' | 'error'; message: string }

/** What the import panel shows: the open issues, or why it cannot list them. */
export type IssueList = { ok: true; repo: IssueRepo; issues: GitHubIssue[]; labels: string[]; syncedAt?: number } | IssueFailure

/** What an import, sync or refresh changed on the board, or why it could not. */
export type IssueResult = { ok: true; changes: BoardChange[] } | IssueFailure

const sameRepo = (a: IssueRepo, b: IssueRepo): boolean =>
  a.owner.toLowerCase() === b.owner.toLowerCase() && a.repo.toLowerCase() === b.repo.toLowerCase()

/** "lighthouse/farol" */
export const repoName = (repo: IssueRepo): string => `${repo.owner}/${repo.repo}`

/** Why a board cannot take issues from `repo`, or null when it can. */
export function repoMismatch(board: Board, repo: IssueRepo): string | null {
  if (!board.github || sameRepo(board.github, repo)) return null
  return `This board's issues come from ${repoName(board.github)}, but this checkout's GitHub remote is ${repoName(repo)}.`
}

/** The ticket an issue is on the board as, if it is. */
export function ticketForIssue(board: Board, number: number): Ticket | undefined {
  return board.tickets.find((ticket) => ticket.issue?.number === number)
}

const titleOf = (issue: GitHubIssue): string => {
  const title = issue.title.replace(/\s+/g, ' ').trim()
  return (title.length > MAX_TICKET_TITLE ? title.slice(0, MAX_TICKET_TITLE) : title) || `Issue #${issue.number}`
}
const textOf = (issue: GitHubIssue): string => {
  const text = issue.body.replace(/\r\n?/g, '\n').trim()
  return text.length > MAX_TICKET_DESCRIPTION ? text.slice(0, MAX_TICKET_DESCRIPTION) : text
}

/** Put `ticket` first in its column; tickets of earlier columns stay before it. */
function placeFirst(tickets: Ticket[], ticket: Ticket): Ticket[] {
  const rest = tickets.filter((t) => t.id !== ticket.id)
  const first = rest.findIndex((t) => t.column === ticket.column)
  if (first >= 0) return [...rest.slice(0, first), ticket, ...rest.slice(first)]
  const order = ['backlog', 'todo', 'in_progress', 'done']
  const after = rest.findIndex((t) => order.indexOf(t.column) > order.indexOf(ticket.column))
  return after < 0 ? [...rest, ticket] : [...rest.slice(0, after), ticket, ...rest.slice(after)]
}

/**
 * Put issues at the top of Backlog, in the order given. An issue already on the board is skipped,
 * so importing twice changes nothing. The first import records the repository and GitHub's clock,
 * which later syncs start from.
 */
export function importIssues(board: Board, repo: IssueRepo, issues: GitHubIssue[], serverTime: number, now: number): BoardResult {
  const mismatch = repoMismatch(board, repo)
  if (mismatch) return { ok: false, error: mismatch }
  const fresh: GitHubIssue[] = []
  for (const issue of issues) {
    if (issue.state !== 'open' || ticketForIssue(board, issue.number) || fresh.some((f) => f.number === issue.number)) continue
    fresh.push(issue)
  }
  if (board.tickets.length + fresh.length > MAX_TICKETS) return { ok: false, error: `The board holds at most ${MAX_TICKETS} tickets.` }
  let tickets = board.tickets
  let next = board.next
  const changes: BoardChange[] = []
  // Last first, so the first issue ends up on top.
  const made: Ticket[] = fresh.map((issue) => {
    const ticket: Ticket = {
      id: `T-${next}`,
      title: titleOf(issue),
      description: textOf(issue),
      column: 'backlog',
      priority: 'medium',
      issue: { number: issue.number, url: issue.url, state: 'open', syncedAt: now },
      createdAt: now,
      changedAt: now
    }
    next += 1
    return ticket
  })
  for (const ticket of [...made].reverse()) tickets = placeFirst(tickets, ticket)
  for (const ticket of made) changes.push({ kind: 'add', id: ticket.id, column: 'backlog' })
  const github: BoardGitHub = board.github ?? { owner: repo.owner, repo: repo.repo, syncedAt: serverTime }
  return { ok: true, board: { ...board, next, tickets, github }, changes }
}

/**
 * Bring linked tickets in line with GitHub. Closed on GitHub moves an open ticket to Done and
 * drops its claim; reopened moves a Done ticket to the top of To do; new title or text replaces
 * the board's copy. `gone` lists issues GitHub no longer has here: their tickets stay, unlinked.
 * `serverTime` is GitHub's clock when it answered, kept for the next sync's `since`.
 */
export function syncIssues(
  board: Board,
  issues: GitHubIssue[],
  gone: number[],
  serverTime: number | undefined,
  now: number
): BoardResult & { save?: boolean } {
  if (!board.github) return { ok: true, board, changes: [] }
  const byNumber = new Map(issues.map((issue) => [issue.number, issue]))
  let tickets = board.tickets
  const changes: BoardChange[] = []
  let touched = false

  for (const current of board.tickets) {
    const link = current.issue
    if (!link) continue
    if (gone.includes(link.number)) {
      const local: Ticket = { ...current, lostIssue: link.number, changedAt: now }
      delete local.issue
      tickets = tickets.map((t) => (t.id === current.id ? local : t))
      changes.push({ kind: 'update', id: current.id })
      continue
    }
    const issue = byNumber.get(link.number)
    if (!issue) continue
    touched = true
    const title = titleOf(issue)
    const description = textOf(issue)
    const textChanged = title !== current.title || description !== current.description
    const closing = issue.state === 'closed' && link.state === 'open'
    const reopening = issue.state === 'open' && link.state === 'closed'
    const updated: Ticket = {
      ...current,
      title,
      description,
      issue: {
        number: link.number,
        url: issue.url || link.url,
        state: issue.state,
        ...(issue.state === 'closed' && issue.closedAt !== undefined ? { closedAt: issue.closedAt } : {}),
        syncedAt: now
      }
    }
    if (closing && current.column !== 'done') {
      updated.column = 'done'
      delete updated.claim
      updated.changedAt = now
      tickets = placeFirst(tickets, updated)
      changes.push({ kind: 'move', id: current.id, column: 'done' })
      if (textChanged) changes.push({ kind: 'update', id: current.id })
      continue
    }
    if (reopening && current.column === 'done') {
      updated.column = 'todo'
      updated.changedAt = now
      tickets = placeFirst(tickets, updated)
      changes.push({ kind: 'move', id: current.id, column: 'todo' })
      if (textChanged) changes.push({ kind: 'update', id: current.id })
      continue
    }
    if (textChanged || closing || reopening) {
      updated.changedAt = now
      changes.push({ kind: 'update', id: current.id })
    }
    tickets = tickets.map((t) => (t.id === current.id ? updated : t))
  }

  const github: BoardGitHub = { ...board.github, ...(serverTime !== undefined ? { syncedAt: serverTime } : {}) }
  const advanced = github.syncedAt !== board.github.syncedAt
  return {
    ok: true,
    board: { ...board, tickets, github },
    changes,
    // Nothing to show, but the clock moved on or a link was confirmed: keep it, quietly.
    save: advanced || touched
  }
}

