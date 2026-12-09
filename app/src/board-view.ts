import { ago } from '@shared/ago'
import { columnTickets, type Board, type BoardColumn, type BoardOp, type Ticket } from '@shared/board'

/** "2h", "20m" or "just now": an age short enough for a card's last line. */
export const shortAge = (at: number, now = Date.now()): string => ago(at, now).replace(/ ago$/, '')

/** What a card's last line says, if anything. */
export type TicketNote =
  | { kind: 'working'; branch?: string }
  | { kind: 'claimed'; text: string }
  /** `issue` when GitHub closed it: "#139 closed on GitHub · 1h". */
  | { kind: 'done'; text: string; issue?: number }
  | { kind: 'issue'; number: number }
  | { kind: 'branch'; branch: string }
  | { kind: 'source'; text: string }

/**
 * "Agent working" only while the chat that took the ticket has its agent at work; a claim whose chat
 * has stopped is said plainly, so the board never claims work nobody is doing.
 */
export function ticketNote(ticket: Ticket, liveChats: ReadonlySet<string>, now = Date.now()): TicketNote | null {
  if (ticket.column === 'done' && ticket.issue?.state === 'closed') {
    return { kind: 'done', issue: ticket.issue.number, text: `closed on GitHub · ${shortAge(ticket.issue.closedAt ?? ticket.changedAt, now)}` }
  }
  if (ticket.column === 'done') return { kind: 'done', text: `Done ${ago(ticket.changedAt, now)}` }
  if (ticket.column === 'in_progress' && ticket.claim) {
    const { chatId, title, branch } = ticket.claim
    if (liveChats.has(chatId)) return { kind: 'working', ...(branch ? { branch } : {}) }
    return { kind: 'claimed', text: `Picked up by chat “${title}”` }
  }
  if (ticket.issue) return { kind: 'issue', number: ticket.issue.number }
  if (ticket.branch) return { kind: 'branch', branch: ticket.branch }
  if (ticket.source) return { kind: 'source', text: `From chat “${ticket.source.title}” · ${shortAge(ticket.createdAt, now)}` }
  return null
}

/** Which tickets the board shows: all of the repository's, or only this worktree's. */
export type BoardFilter = 'all' | 'worktree'

/** A ticket is this worktree's when it was added or started on its branch, or an agent took it there. */
export const onBranch = (ticket: Ticket, branch: string): boolean => ticket.branch === branch || ticket.claim?.branch === branch

/** The tickets a filter shows, in board order. */
export function visibleBoard(board: Board, filter: BoardFilter, branch: string | null): Board {
  if (filter === 'all' || !branch) return board
  return { ...board, tickets: board.tickets.filter((ticket) => onBranch(ticket, branch)) }
}

/** Where a ticket's branch is checked out, seen from one checkout. */
export type TicketPlace = 'none' | 'here' | 'elsewhere' | 'gone'

/**
 * "none" before the ticket has a branch; "here" when it is this checkout's; "elsewhere" when another
 * worktree has it out; "gone" when that worktree was removed, so it can be started again.
 */
export function ticketPlace(ticket: Ticket, branch: string | null, worktrees: readonly { branch: string | null }[]): TicketPlace {
  if (!ticket.branch) return 'none'
  if (ticket.branch === branch) return 'here'
  return worktrees.some((tree) => tree.branch === ticket.branch) ? 'elsewhere' : 'gone'
}

const MAX_TICKET_BRANCH = 24

/** Small words a cut name should not end on: "ask-before-moving", not "ask-before-moving-a". */
const DANGLING = new Set(['a', 'an', 'and', 'at', 'by', 'for', 'from', 'in', 'of', 'on', 'or', 'the', 'to', 'with'])

/** The branch a ticket starts in: "t-11-remember-the-filter", cut at a word so it stays readable. */
export function ticketBranchName(ticket: Ticket): string {
  const prefix = ticket.id.toLowerCase()
  const words = ticket.title
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
  const kept: string[] = []
  let length = prefix.length
  for (const word of words) {
    if (length + 1 + word.length > MAX_TICKET_BRANCH) break
    kept.push(word)
    length += 1 + word.length
  }
  while (kept.length > 1 && DANGLING.has(kept[kept.length - 1])) kept.pop()
  return [prefix, ...kept].join('-')
}

/** The ticket panel's footer line: where the ticket came from and when it last changed. */
export function ticketOrigin(ticket: Ticket, now = Date.now()): string {
  if (ticket.issue) return `Imported from GitHub · synced ${ago(ticket.issue.syncedAt, now)}`
  const changed = `changed ${ago(ticket.changedAt, now)}`
  if (ticket.lostIssue) return `#${ticket.lostIssue} is no longer on GitHub · ${changed}`
  return ticket.source ? `From chat “${ticket.source.title}” · ${changed}` : `Added here · ${changed}`
}

/**
 * Where a drop lands in a column: before the first card whose middle is below the pointer, or
 * last. `cards` are the column's other cards, top to bottom, with their vertical middles.
 */
export function dropBefore(cards: { id: string; middle: number }[], y: number): string | undefined {
  return cards.find((card) => y < card.middle)?.id
}

/** The move that puts `id` in `column` before `before`, or null when it would land where it is. */
export function moveFor(board: Board, id: string, column: BoardColumn, before: string | undefined): BoardOp | null {
  const ticket = board.tickets.find((t) => t.id === id)
  if (!ticket || before === id) return null
  if (ticket.column === column) {
    const ids = columnTickets(board, column).map((t) => t.id)
    const after = ids[ids.indexOf(id) + 1]
    if (after === before) return null
  }
  return { op: 'move', id, column, ...(before ? { before } : {}) }
}

/** How many checkouts share the board, for the header; nothing to say for one. */
export const sharedBy = (checkouts: number): string => (checkouts > 1 ? ` · shared by ${checkouts} checkouts` : '')

export const ticketCount = (n: number): string => `${n} ${n === 1 ? 'ticket' : 'tickets'}`
