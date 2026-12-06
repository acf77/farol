/**
 * The repository's board: tickets in four fixed columns, shared by every checkout of the repo.
 * The developer edits it in the Board surface; a managed agent edits it with `FAROL_BOARD:` lines.
 * Both send the same operations, applied all or nothing to the newest saved board, so an agent's
 * change never overwrites one the developer made meanwhile.
 */

import { ago } from './ago'
import { BOARD_MARKER } from './control-line'

export { BOARD_MARKER }

export const BOARD_COLUMNS = ['backlog', 'todo', 'in_progress', 'done'] as const
export type BoardColumn = (typeof BOARD_COLUMNS)[number]

export const BOARD_COLUMN_LABEL: Record<BoardColumn, string> = {
  backlog: 'Backlog',
  todo: 'To do',
  in_progress: 'In progress',
  done: 'Done'
}

export const TICKET_PRIORITIES = ['high', 'medium', 'low'] as const
export type TicketPriority = (typeof TICKET_PRIORITIES)[number]

export const TICKET_PRIORITY_LABEL: Record<TicketPriority, string> = {
  high: 'High',
  medium: 'Medium',
  low: 'Low'
}

export const MAX_TICKET_TITLE = 200
export const MAX_TICKET_DESCRIPTION = 4000
export const MAX_TICKETS = 500
/** Operations one `FAROL_BOARD:` line or one edit may carry. */
export const MAX_BOARD_OPS = 50

/** A chat, as a ticket remembers it. */
export interface TicketChat {
  chatId: string
  title: string
}

/** The agent that took a ticket into In progress, and the branch it worked on. */
export interface TicketClaim extends TicketChat {
  branch?: string
}

export interface Ticket {
  /** `T-` and a number that is never reused on this board. */
  id: string
  title: string
  description: string
  column: BoardColumn
  priority: TicketPriority
  /** The chat that added the ticket; absent when the developer added it. */
  source?: TicketChat
  /** Set while an agent holds the ticket in In progress; cleared when it leaves the column. */
  claim?: TicketClaim
  /**
   * The branch the ticket is worked on: set when it is started in a worktree, added while the board
   * shows one worktree, or taken by an agent on a branch. It stays after the ticket is done.
   */
  branch?: string
  createdAt: number
  changedAt: number
}

/** Tickets in display order: a column shows its tickets in the order they appear here. */
export interface Board {
  /** The number the next ticket gets. */
  next: number
  tickets: Ticket[]
}

export const emptyBoard = (): Board => ({ next: 1, tickets: [] })

export type BoardOp =
  | { op: 'add'; title: string; description?: string; column?: BoardColumn; priority?: TicketPriority; branch?: string }
  | { op: 'update'; id: string; title?: string; description?: string; priority?: TicketPriority; branch?: string }
  /** `before` places the ticket in front of another ticket in the same column; without it, last. */
  | { op: 'move'; id: string; column: BoardColumn; before?: string }
  | { op: 'remove'; id: string }

/** Who is changing the board: the developer in the Board surface, or a chat's agent. */
export type BoardActor = { kind: 'developer' } | { kind: 'agent'; chat: TicketChat; branch?: string }

export type BoardChange =
  | { kind: 'add'; id: string; column: BoardColumn }
  | { kind: 'update'; id: string }
  | { kind: 'move'; id: string; column: BoardColumn }
  /** Moved within its column. */
  | { kind: 'reorder'; id: string }
  | { kind: 'remove'; id: string }

export type BoardResult = { ok: true; board: Board; changes: BoardChange[] } | { ok: false; error: string }

export interface BoardStore {
  /** The board of the repository `checkout` belongs to, and the key events for it carry. */
  load(checkout: string): Promise<{ key: string; board: Board }>
  apply(checkout: string, ops: BoardOp[], actor: BoardActor): Promise<BoardResult & { key: string }>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

const isColumn = (value: unknown): value is BoardColumn => BOARD_COLUMNS.includes(value as BoardColumn)
const isPriority = (value: unknown): value is TicketPriority => TICKET_PRIORITIES.includes(value as TicketPriority)

/** Agents write columns several ways; "In progress", "in-progress" and "doing" all mean the same column. */
export function columnFrom(value: unknown): BoardColumn | undefined {
  if (typeof value !== 'string') return undefined
  const key = value.trim().toLowerCase().replace(/[\s-]+/g, '_')
  if (isColumn(key)) return key
  const aliases: Record<string, BoardColumn> = { to_do: 'todo', doing: 'in_progress', inprogress: 'in_progress', progress: 'in_progress', completed: 'done', finished: 'done' }
  return aliases[key]
}

/** `T-12`, `t-12`, `12` and `12` as a number all name ticket `T-12`. */
export function ticketIdFrom(value: unknown): string | undefined {
  const text = typeof value === 'number' ? String(value) : typeof value === 'string' ? value.trim() : ''
  const match = /^(?:t-?)?(\d{1,6})$/i.exec(text)
  return match ? `T-${Number(match[1])}` : undefined
}

const ticketNumber = (id: string): number => Number(id.slice(2)) || 0

function clipText(value: string, max: number): string {
  return value.length > max ? value.slice(0, max) : value
}

const titleFrom = (value: string): string => clipText(value.replace(/\s+/g, ' ').trim(), MAX_TICKET_TITLE)

/** A branch name as a ticket keeps it: one token, no spaces or control characters. */
const MAX_BRANCH = 200
const branchFrom = (value: unknown): string | undefined =>
  typeof value === 'string' && value.length <= MAX_BRANCH && /^[^\s\x00-\x1f\x7f]+$/.test(value.trim()) ? value.trim() : undefined
const descriptionFrom = (value: string): string => clipText(value.trim(), MAX_TICKET_DESCRIPTION)

function chatFrom(value: unknown): TicketChat | undefined {
  return isRecord(value) && typeof value.chatId === 'string' && typeof value.title === 'string'
    ? { chatId: value.chatId, title: value.title }
    : undefined
}

function ticketFrom(value: unknown, now: number): Ticket | null {
  if (!isRecord(value)) return null
  const id = ticketIdFrom(value.id)
  const title = typeof value.title === 'string' ? titleFrom(value.title) : ''
  const column = columnFrom(value.column)
  if (!id || !title || !column) return null
  const source = chatFrom(value.source)
  const claimChat = column === 'in_progress' ? chatFrom(value.claim) : undefined
  const claimBranch = isRecord(value.claim) ? branchFrom(value.claim.branch) : undefined
  const branch = branchFrom(value.branch)
  const time = (raw: unknown): number => (typeof raw === 'number' && Number.isFinite(raw) ? raw : now)
  return {
    id,
    title,
    description: typeof value.description === 'string' ? descriptionFrom(value.description) : '',
    column,
    priority: isPriority(value.priority) ? value.priority : 'medium',
    ...(source ? { source } : {}),
    ...(claimChat ? { claim: { ...claimChat, ...(claimBranch ? { branch: claimBranch } : {}) } } : {}),
    ...(branch ? { branch } : {}),
    createdAt: time(value.createdAt),
    changedAt: time(value.changedAt)
  }
}

/** A board read from disk or IPC: malformed tickets and repeated ids are dropped, never the board. */
export function sanitizeBoard(raw: unknown, now = Date.now()): Board {
  if (!isRecord(raw) || !Array.isArray(raw.tickets)) return emptyBoard()
  const seen = new Set<string>()
  const tickets: Ticket[] = []
  for (const entry of raw.tickets.slice(0, MAX_TICKETS)) {
    const ticket = ticketFrom(entry, now)
    if (!ticket || seen.has(ticket.id)) continue
    seen.add(ticket.id)
    tickets.push(ticket)
  }
  const highest = tickets.reduce((max, ticket) => Math.max(max, ticketNumber(ticket.id)), 0)
  const next = typeof raw.next === 'number' && Number.isInteger(raw.next) ? raw.next : 1
  return { next: Math.max(next, highest + 1), tickets }
}

/** One operation, checked; a string says what is wrong with it. */
function opFrom(value: unknown): BoardOp | string {
  if (!isRecord(value)) return 'Each board change must be a JSON object.'
  const op = typeof value.op === 'string' ? value.op.trim().toLowerCase() : ''
  const text = (key: string): string | undefined => (typeof value[key] === 'string' ? (value[key] as string) : undefined)
  const priority = value.priority === undefined ? undefined : isPriority(value.priority) ? value.priority : null
  if (priority === null) return `Unknown priority ${JSON.stringify(value.priority)}. Use high, medium or low.`
  const column = value.column === undefined ? undefined : columnFrom(value.column) ?? null
  if (column === null) return `Unknown column ${JSON.stringify(value.column)}. Use backlog, todo, in_progress or done.`
  const branch = value.branch === undefined ? undefined : branchFrom(value.branch) ?? null
  if (branch === null) return `${JSON.stringify(value.branch)} is not a branch name.`

  if (op === 'add' || op === 'create') {
    const title = titleFrom(text('title') ?? '')
    if (!title) return 'A new ticket needs a title.'
    const description = text('description')
    return {
      op: 'add',
      title,
      ...(description !== undefined ? { description: descriptionFrom(description) } : {}),
      ...(column ? { column } : {}),
      ...(priority ? { priority } : {}),
      ...(branch ? { branch } : {})
    }
  }

  const id = ticketIdFrom(value.id)
  if (!id) return `${op ? `"${op}"` : 'A change'} needs a ticket id such as "T-3".`
  if (op === 'update' || op === 'edit') {
    const title = text('title')
    const description = text('description')
    if (title !== undefined && !titleFrom(title)) return `${id} needs a title.`
    if (title === undefined && description === undefined && !priority && !column && !branch) return `Nothing to update on ${id}.`
    // A column here is applied as a move after the update; see boardOpsFrom.
    return {
      op: 'update',
      id,
      ...(title !== undefined ? { title: titleFrom(title) } : {}),
      ...(description !== undefined ? { description: descriptionFrom(description) } : {}),
      ...(priority ? { priority } : {}),
      ...(branch ? { branch } : {})
    }
  }
  if (op === 'move') {
    if (!column) return `Moving ${id} needs a column.`
    const before = value.before === undefined || value.before === null ? undefined : ticketIdFrom(value.before)
    if (value.before !== undefined && value.before !== null && !before) return `"before" must name a ticket such as "T-3".`
    return { op: 'move', id, column, ...(before ? { before } : {}) }
  }
  if (op === 'remove' || op === 'delete') return { op: 'remove', id }
  return `Unknown board change ${JSON.stringify(value.op)}. Use add, update, move or remove.`
}

/**
 * The changes in one `FAROL_BOARD:` value: a JSON array of operations, or one operation. An update
 * that also names a column is read as the update followed by a move. Any bad entry rejects the line.
 */
export function parseBoardOps(raw: string): { ops: BoardOp[] } | { error: string } {
  let value: unknown
  try {
    value = JSON.parse(raw) as unknown
  } catch {
    return { error: `The value after ${BOARD_MARKER} must be JSON: an array of changes.` }
  }
  return boardOpsFrom(value)
}

/** Checks operations from any source (an agent line, the renderer) before they reach the board. */
export function boardOpsFrom(value: unknown): { ops: BoardOp[] } | { error: string } {
  const entries = Array.isArray(value) ? value : [value]
  if (entries.length > MAX_BOARD_OPS) return { error: `At most ${MAX_BOARD_OPS} board changes at once.` }
  const ops: BoardOp[] = []
  for (const entry of entries) {
    const op = opFrom(entry)
    if (typeof op === 'string') return { error: op }
    ops.push(op)
    if (op.op === 'update' && isRecord(entry)) {
      const column = columnFrom(entry.column)
      if (column) ops.push({ op: 'move', id: op.id, column })
    }
  }
  return { ops }
}

/** The claim an actor leaves on a ticket it puts in `column`. */
function claimFor(actor: BoardActor, column: BoardColumn): TicketClaim | undefined {
  if (actor.kind !== 'agent' || column !== 'in_progress') return undefined
  return { ...actor.chat, ...(actor.branch ? { branch: actor.branch } : {}) }
}

/** Put `ticket` in its column, in front of `before` when that ticket is in the same column, else last. */
function place(tickets: Ticket[], ticket: Ticket, before?: string): Ticket[] {
  const rest = tickets.filter((t) => t.id !== ticket.id)
  const anchor = before ? rest.findIndex((t) => t.id === before && t.column === ticket.column) : -1
  if (anchor >= 0) return [...rest.slice(0, anchor), ticket, ...rest.slice(anchor)]
  let last = -1
  rest.forEach((t, i) => {
    if (t.column === ticket.column) last = i
  })
  // An empty column: keep the board's column order so a later column's tickets stay after it.
  if (last < 0) {
    const rank = BOARD_COLUMNS.indexOf(ticket.column)
    const after = rest.findIndex((t) => BOARD_COLUMNS.indexOf(t.column) > rank)
    return after < 0 ? [...rest, ticket] : [...rest.slice(0, after), ticket, ...rest.slice(after)]
  }
  return [...rest.slice(0, last + 1), ticket, ...rest.slice(last + 1)]
}

/** Apply every operation in order, or none: the first that cannot apply rejects them all. */
export function applyBoardOps(board: Board, ops: BoardOp[], actor: BoardActor, now: number): BoardResult {
  let tickets = board.tickets
  let next = board.next
  const changes: BoardChange[] = []
  const find = (id: string): Ticket | undefined => tickets.find((t) => t.id === id)

  for (const op of ops) {
    if (op.op === 'add') {
      if (tickets.length >= MAX_TICKETS) return { ok: false, error: `The board holds at most ${MAX_TICKETS} tickets.` }
      const column = op.column ?? 'todo'
      const claim = claimFor(actor, column)
      const branch = op.branch ?? claim?.branch
      const ticket: Ticket = {
        id: `T-${next}`,
        title: op.title,
        description: op.description ?? '',
        column,
        priority: op.priority ?? 'medium',
        ...(actor.kind === 'agent' ? { source: actor.chat } : {}),
        ...(claim ? { claim } : {}),
        ...(branch ? { branch } : {}),
        createdAt: now,
        changedAt: now
      }
      next += 1
      tickets = place(tickets, ticket)
      changes.push({ kind: 'add', id: ticket.id, column })
      continue
    }

    const current = find(op.id)
    if (!current) return { ok: false, error: `No ticket ${op.id}.` }

    if (op.op === 'remove') {
      tickets = tickets.filter((t) => t.id !== op.id)
      changes.push({ kind: 'remove', id: op.id })
    } else if (op.op === 'update') {
      const updated: Ticket = {
        ...current,
        ...(op.title !== undefined ? { title: op.title } : {}),
        ...(op.description !== undefined ? { description: op.description } : {}),
        ...(op.priority ? { priority: op.priority } : {}),
        ...(op.branch ? { branch: op.branch } : {})
      }
      const same =
        updated.title === current.title &&
        updated.description === current.description &&
        updated.priority === current.priority &&
        updated.branch === current.branch
      if (!same) {
        tickets = tickets.map((t) => (t.id === op.id ? { ...updated, changedAt: now } : t))
        changes.push({ kind: 'update', id: op.id })
      }
    } else {
      if (op.before === op.id) return { ok: false, error: `${op.id} cannot be placed before itself.` }
      if (op.before && !find(op.before)) return { ok: false, error: `No ticket ${op.before}.` }
      const columnChanged = current.column !== op.column
      // An agent keeps its claim on a ticket it reorders within In progress; anyone else moving it in takes it over.
      const keepClaim = !columnChanged && current.claim
      const claim = keepClaim ? current.claim : claimFor(actor, op.column)
      const moved: Ticket = { ...current, column: op.column, changedAt: columnChanged ? now : current.changedAt }
      if (claim) moved.claim = claim
      else delete moved.claim
      // Taken on a branch, the ticket now belongs to that branch's worktree.
      if (!keepClaim && claim?.branch) moved.branch = claim.branch
      const order = tickets.map((t) => t.id).join()
      tickets = place(tickets, moved, op.before)
      if (columnChanged) changes.push({ kind: 'move', id: op.id, column: op.column })
      else if (tickets.map((t) => t.id).join() !== order) changes.push({ kind: 'reorder', id: op.id })
    }
  }
  return { ok: true, board: { next, tickets }, changes }
}

/** Tickets of one column, in board order. */
export const columnTickets = (board: Board, column: BoardColumn): Ticket[] =>
  board.tickets.filter((ticket) => ticket.column === column)

/** The chat card's line: "added T-8, T-9 · moved T-9 to In progress". Repeats of one kind collapse into one list. */
export function boardSummary(changes: BoardChange[]): string {
  if (!changes.length) return 'No changes'
  const parts: string[] = []
  const ids = (kind: BoardChange['kind']): string[] => [...new Set(changes.filter((c) => c.kind === kind).map((c) => c.id))]
  const added = ids('add')
  if (added.length) parts.push(`added ${added.join(', ')}`)
  const byColumn = new Map<BoardColumn, string[]>()
  for (const change of changes) {
    if (change.kind !== 'move') continue
    const list = byColumn.get(change.column) ?? []
    if (!list.includes(change.id)) list.push(change.id)
    byColumn.set(change.column, list)
  }
  for (const [column, list] of byColumn) parts.push(`moved ${list.join(', ')} to ${BOARD_COLUMN_LABEL[column]}`)
  const updated = ids('update').filter((id) => !added.includes(id))
  if (updated.length) parts.push(`updated ${updated.join(', ')}`)
  const removed = ids('remove')
  if (removed.length) parts.push(`removed ${removed.join(', ')}`)
  const reordered = ids('reorder').filter((id) => !removed.includes(id))
  if (reordered.length && !parts.length) parts.push(`reordered ${reordered.join(', ')}`)
  return parts.join(' · ')
}

/** Done tickets the prompt lists; older ones are counted, not shown. */
const PROMPT_DONE = 10
const PROMPT_DESCRIPTION = 300

function promptNote(ticket: Ticket, chatId: string, now: number): string {
  const parts: string[] = []
  if (ticket.claim) parts.push(ticket.claim.chatId === chatId ? 'taken by this chat' : `taken by chat "${ticket.claim.title}"`)
  else if (ticket.source) parts.push(ticket.source.chatId === chatId ? 'added by this chat' : `added by chat "${ticket.source.title}"`)
  if (ticket.branch) parts.push(`branch ${ticket.branch}`)
  parts.push(`changed ${ago(ticket.changedAt, now)}`)
  return ` ⟨${parts.join(' · ')}⟩`
}

/** The board as the agent reads it: every column, newest Done tickets only, descriptions cut short. */
export function formatBoard(board: Board, viewer: { chatId: string; now: number }): string {
  if (!board.tickets.length) return 'The board has no tickets.'
  return BOARD_COLUMNS.map((column) => {
    let tickets = columnTickets(board, column)
    let hidden = 0
    if (column === 'done' && tickets.length > PROMPT_DONE) {
      hidden = tickets.length - PROMPT_DONE
      tickets = [...tickets].sort((a, b) => b.changedAt - a.changedAt).slice(0, PROMPT_DONE)
    }
    const lines = tickets.map((ticket) => {
      const head = `- ${ticket.id} (${ticket.priority}) ${ticket.title}${promptNote(ticket, viewer.chatId, viewer.now)}`
      const text = ticket.description.replace(/\s+/g, ' ').trim()
      if (!text) return head
      const cut = text.length > PROMPT_DESCRIPTION ? `${text.slice(0, PROMPT_DESCRIPTION - 1)}…` : text
      return `${head}\n  ${cut}`
    })
    if (hidden) lines.push(`- (${hidden} older done tickets not shown)`)
    return [`${BOARD_COLUMN_LABEL[column]} (${columnTickets(board, column).length}):`, ...(lines.length ? lines : ['- none'])].join('\n')
  }).join('\n')
}

/** What Work on this in Chat sends: the ticket, as a task the agent can recognise and move. */
export function ticketTask(ticket: Ticket): string {
  const lines = [`Work on ${ticket.id}: ${ticket.title}`]
  if (ticket.description.trim()) lines.push('', ticket.description.trim())
  return lines.join('\n')
}
