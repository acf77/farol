import { ago } from '@shared/ago'
import { columnTickets, type Board, type BoardColumn, type BoardOp, type Ticket } from '@shared/board'

/** "2h", "20m" or "just now": an age short enough for a card's last line. */
export const shortAge = (at: number, now = Date.now()): string => ago(at, now).replace(/ ago$/, '')

/** What a card's last line says, if anything. */
export type TicketNote =
  | { kind: 'working'; branch?: string }
  | { kind: 'claimed'; text: string }
  | { kind: 'done'; text: string }
  | { kind: 'source'; text: string }

/**
 * "Agent working" only while the chat that took the ticket has its agent at work; a claim whose chat
 * has stopped is said plainly, so the board never claims work nobody is doing.
 */
export function ticketNote(ticket: Ticket, liveChats: ReadonlySet<string>, now = Date.now()): TicketNote | null {
  if (ticket.column === 'done') return { kind: 'done', text: `Done ${ago(ticket.changedAt, now)}` }
  if (ticket.column === 'in_progress' && ticket.claim) {
    const { chatId, title, branch } = ticket.claim
    if (liveChats.has(chatId)) return { kind: 'working', ...(branch ? { branch } : {}) }
    return { kind: 'claimed', text: `Picked up by chat “${title}”` }
  }
  if (ticket.source) return { kind: 'source', text: `From chat “${ticket.source.title}” · ${shortAge(ticket.createdAt, now)}` }
  return null
}

/** The ticket panel's footer line: where the ticket came from and when it last changed. */
export function ticketOrigin(ticket: Ticket, now = Date.now()): string {
  const changed = `changed ${ago(ticket.changedAt, now)}`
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
