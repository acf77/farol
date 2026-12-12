import { useRef, useState, type CSSProperties, type DragEvent } from 'react'
import {
  BOARD_COLUMNS,
  BOARD_COLUMN_LABEL,
  MAX_TICKET_TITLE,
  TICKET_PRIORITY_LABEL,
  columnTickets,
  type Board,
  type BoardColumn,
  type BoardOp,
  type BoardResult,
  type Ticket
} from '@shared/board'
import { BARE_BUTTON, C, ELLIPSIS, EYEBROW, MONO } from '../theme'
import { dropBefore, moveFor, sharedBy, ticketCount, ticketNote, visibleBoard, type BoardFilter, type TicketNote } from '../board-view'

interface Props {
  /** The repository's name, over the columns. */
  repoName: string
  board: Board
  loaded: boolean
  /** The saved board could not be read. */
  error: string | null
  /** Checkouts of the repository, which all share this board. */
  checkouts: number
  /** This checkout's branch; null when HEAD is detached, and the board cannot narrow to it. */
  branch?: string | null
  filter?: BoardFilter
  /** Without it the board shows every ticket and offers no toggle. */
  onFilter?: (filter: BoardFilter) => void
  selectedId: string | null
  /** Chats whose agent is at work right now. */
  liveChats: ReadonlySet<string>
  onSelect: (id: string | null) => void
  onApply: (ops: BoardOp[]) => Promise<BoardResult>
  onWorkInChat: (ticket: Ticket) => void
  /** Opens the import panel in the right column; absent when this checkout is not a repository. */
  onImportIssues?: () => void
  /** The import panel is open. */
  importing?: boolean
  issueStatus?: React.ReactNode
}

type DropTarget = { column: BoardColumn; before?: string }

/**
 * The repository's tickets in four fixed columns. Cards drag between and within columns; a click
 * opens the ticket in the right column. The agent changes the same board from Chat.
 */
export default function BoardPane({
  repoName,
  board,
  loaded,
  error,
  checkouts,
  branch = null,
  filter = 'all',
  onFilter,
  selectedId,
  liveChats,
  onSelect,
  onApply,
  onWorkInChat,
  onImportIssues,
  issueStatus,
  importing = false
}: Props) {
  const [adding, setAdding] = useState<BoardColumn | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const [dragging, setDragging] = useState<string | null>(null)
  const [target, setTarget] = useState<DropTarget | null>(null)
  const dragId = useRef<string | null>(null)
  const cards = useRef(new Map<string, HTMLElement>())
  const narrowed = filter === 'worktree' && !!branch && !!onFilter
  const shown = visibleBoard(board, narrowed ? 'worktree' : 'all', branch)

  const apply = async (ops: BoardOp[]): Promise<BoardResult> => {
    const result = await onApply(ops)
    setFailure(result.ok ? null : result.error)
    return result
  }

  const endDrag = (): void => {
    dragId.current = null
    setDragging(null)
    setTarget(null)
  }

  const dropHandlers = (column: BoardColumn) => ({
    onDragOver: (e: DragEvent<HTMLElement>) => {
      const id = dragId.current
      if (!id) return
      e.preventDefault()
      e.dataTransfer.dropEffect = 'move'
      const others = columnTickets(shown, column).flatMap((t) => {
        const el = t.id === id ? undefined : cards.current.get(t.id)
        if (!el) return []
        const box = el.getBoundingClientRect()
        return [{ id: t.id, middle: box.top + box.height / 2 }]
      })
      const before = dropBefore(others, e.clientY)
      if (target?.column !== column || target.before !== before) setTarget({ column, ...(before ? { before } : {}) })
    },
    onDragLeave: (e: DragEvent<HTMLElement>) => {
      if (e.currentTarget.contains(e.relatedTarget as Node | null)) return
      setTarget((cur) => (cur?.column === column ? null : cur))
    },
    onDrop: (e: DragEvent<HTMLElement>) => {
      e.preventDefault()
      const id = dragId.current
      const before = target?.column === column ? target.before : undefined
      endDrag()
      const op = id ? moveFor(shown, id, column, before) : null
      if (op) void apply([op])
    }
  })

  const ready = loaded && !error
  const empty = ready && !board.tickets.length && !adding
  const header = (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, height: 28, flex: 'none' }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 12, minWidth: 0 }}>
        <span style={{ ...EYEBROW, flex: 'none' }}>{repoName}</span>
        {ready && !empty && (
          <span style={{ fontSize: 13, lineHeight: '20px', fontWeight: 300, color: C.textMuted, ...ELLIPSIS }}>
            {narrowed ? `${shown.tickets.length} of ${ticketCount(board.tickets.length)}` : `${ticketCount(board.tickets.length)}${sharedBy(checkouts)}`}
          </span>
        )}
      </div>
      {ready && !empty && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 24, flex: 'none' }}>
          {branch && onFilter && <FilterToggle filter={filter} branch={branch} onFilter={onFilter} />}
          {onImportIssues && (
            <button
              type="button"
              aria-pressed={importing}
              className="bf-focus bf-chat-text-btn"
              onClick={onImportIssues}
              style={{ ...textButton, color: importing ? C.text : C.textMuted }}
            >
              <IssueGlyph size={14} color="currentColor" />
              Import issues
            </button>
          )}
          <button type="button" className="bf-focus bf-chat-text-btn" onClick={() => setAdding('todo')} style={{ ...textButton, color: C.textMuted }}>
            <PlusGlyph color="currentColor" />
            New ticket
          </button>
        </div>
      )}
    </div>
  )

  return (
    <section
      aria-label="Board"
      style={{ flex: 1, minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 24, padding: '28px 32px 0', background: C.app, overflow: 'hidden' }}
    >
      {header}
      {issueStatus}
      {error && <Message tone="error">Could not read the board: {error}</Message>}
      {failure && (
        <Message tone="error">
          Board not changed: {failure}
          <button type="button" className="bf-focus bf-chat-text-btn" onClick={() => setFailure(null)} style={{ ...textButton, marginLeft: 12, color: C.textMuted }}>
            Dismiss
          </button>
        </Message>
      )}
      {ready && !empty && narrowed && !shown.tickets.length && !adding && (
        <span style={{ flex: 'none', marginTop: -12, fontSize: 13, lineHeight: '20px', fontWeight: 300, color: C.textMuted }}>
          No tickets on <span style={{ fontFamily: MONO, fontSize: 12 }}>{branch}</span> yet. Add one here, or start a ticket in a worktree from All.
        </span>
      )}
      {empty ? (
        <EmptyBoard onNew={() => setAdding('todo')} onImport={onImportIssues} />
      ) : ready ? (
        <div style={{ flex: 1, minHeight: 0, display: 'flex', gap: 16, overflowX: 'auto' }}>
          {BOARD_COLUMNS.map((column) => {
            const tickets = columnTickets(shown, column)
            const slotAt = target?.column === column ? (target.before ?? null) : undefined
            return (
              <div
                key={column}
                role="group"
                aria-label={BOARD_COLUMN_LABEL[column]}
                {...dropHandlers(column)}
                style={{ flex: '1 1 0', minWidth: 168, display: 'flex', flexDirection: 'column', gap: 8, minHeight: 0 }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', height: 28, flex: 'none' }}>
                  <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span style={EYEBROW}>{BOARD_COLUMN_LABEL[column]}</span>
                    <span style={{ fontFamily: MONO, fontSize: 11, lineHeight: '16px', color: C.faint }}>{tickets.length}</span>
                  </span>
                  <button
                    type="button"
                    className="bf-focus bf-chat-text-btn"
                    onClick={() => setAdding(column)}
                    title={`Add a ticket to ${BOARD_COLUMN_LABEL[column]}`}
                    aria-label={`Add a ticket to ${BOARD_COLUMN_LABEL[column]}`}
                    style={{ ...textButton, width: 20, height: 20, justifyContent: 'center', color: C.faint }}
                  >
                    <PlusGlyph color="currentColor" />
                  </button>
                </div>
                <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 8, paddingBottom: 28 }}>
                  {tickets.map((ticket) => (
                    <div key={ticket.id} style={{ display: 'contents' }}>
                      {slotAt === ticket.id && <DropSlot />}
                      <TicketCard
                        ticket={ticket}
                        note={ticketNote(ticket, liveChats)}
                        selected={ticket.id === selectedId}
                        dragging={ticket.id === dragging}
                        cardRef={(el) => {
                          if (el) cards.current.set(ticket.id, el)
                          else cards.current.delete(ticket.id)
                        }}
                        onSelect={() => onSelect(ticket.id === selectedId ? null : ticket.id)}
                        onOpen={() => onSelect(ticket.id)}
                        onWork={() => onWorkInChat(ticket)}
                        onDragStart={(e) => {
                          e.dataTransfer.setData('text/plain', ticket.id)
                          e.dataTransfer.effectAllowed = 'move'
                          dragId.current = ticket.id
                          // Fade the card after the browser has taken its picture for the drag image.
                          setTimeout(() => setDragging(dragId.current), 0)
                        }}
                        onDragEnd={endDrag}
                      />
                    </div>
                  ))}
                  {slotAt === null && <DropSlot />}
                  {adding === column && (
                    <AddTicket
                      onAdd={(title) => apply([{ op: 'add', title, column, ...(narrowed && branch ? { branch } : {}) }])}
                      onClose={() => setAdding((cur) => (cur === column ? null : cur))}
                    />
                  )}
                </div>
              </div>
            )
          })}
        </div>
      ) : null}
    </section>
  )
}

function TicketCard({
  ticket,
  note,
  selected,
  dragging,
  cardRef,
  onSelect,
  onOpen,
  onWork,
  onDragStart,
  onDragEnd
}: {
  ticket: Ticket
  note: TicketNote | null
  selected: boolean
  dragging: boolean
  cardRef: (el: HTMLElement | null) => void
  onSelect: () => void
  onOpen: () => void
  onWork: () => void
  onDragStart: (e: DragEvent<HTMLElement>) => void
  onDragEnd: () => void
}) {
  const done = ticket.column === 'done'
  const bordered = selected || done
  return (
    <div
      ref={cardRef}
      role="button"
      tabIndex={0}
      aria-pressed={selected}
      aria-label={`${ticket.id}: ${ticket.title}`}
      className="bf-focus bf-ticket"
      draggable
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onClick={onSelect}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return
        e.preventDefault()
        onSelect()
      }}
      style={{
        flex: 'none',
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
        padding: bordered ? '11px 13px' : '12px 14px',
        borderRadius: 10,
        background: done && !selected ? 'transparent' : C.sidebar,
        border: selected ? `1px solid ${C.accent}` : done ? `1px solid ${C.hair}` : 'none',
        opacity: dragging ? 0.35 : 1,
        cursor: 'pointer'
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, height: 16 }}>
        <span style={{ fontFamily: MONO, fontSize: 11, lineHeight: '16px', color: C.faint }}>{ticket.id}</span>
        <span className="bf-ticket-priority" style={{ fontSize: 12, lineHeight: '16px', fontWeight: 300, color: ticket.priority === 'high' ? C.textMuted : C.faint }}>
          {TICKET_PRIORITY_LABEL[ticket.priority]}
        </span>
        <span className="bf-ticket-actions">
          <CardAction label={`Work on ${ticket.id} in Chat`} onClick={onWork}>
            <path d="M3 3.5h8a1 1 0 0 1 1 1V9a1 1 0 0 1-1 1H6.5L4 12v-2H3a1 1 0 0 1-1-1V4.5a1 1 0 0 1 1-1z" />
          </CardAction>
          <CardAction label={`Open ${ticket.id}`} onClick={onOpen}>
            <path d="M8.5 3.5l2 2M3 11l.5-2.5L9.5 2.5l2 2-6 6L3 11z" />
          </CardAction>
        </span>
      </div>
      <div
        style={{
          fontSize: 14,
          lineHeight: '20px',
          color: done ? C.textMuted : C.text,
          overflowWrap: 'anywhere',
          display: '-webkit-box',
          WebkitBoxOrient: 'vertical',
          WebkitLineClamp: 4,
          overflow: 'hidden'
        }}
      >
        {ticket.title}
      </div>
      {note && <NoteLine note={note} />}
    </div>
  )
}

function NoteLine({ note }: { note: TicketNote }) {
  const quiet: CSSProperties = { fontSize: 12, lineHeight: '16px', fontWeight: 300, color: C.faint }
  if (note.kind === 'working') {
    return (
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, paddingTop: 2, minWidth: 0 }}>
        <span aria-hidden style={{ width: 6, height: 6, borderRadius: 3, background: C.accent, flex: 'none' }} />
        <span style={{ ...quiet, color: C.textMuted, flex: 'none', whiteSpace: 'nowrap' }}>Agent working</span>
        {note.branch && <span style={{ fontFamily: MONO, fontSize: 11, lineHeight: '16px', color: C.faint, minWidth: 0, marginLeft: 'auto', ...ELLIPSIS }}>{note.branch}</span>}
      </div>
    )
  }
  if (note.kind === 'branch') {
    return (
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }} title={`Worked on in ${note.branch}`}>
        <BranchGlyph />
        <span style={{ fontFamily: MONO, fontSize: 11, lineHeight: '16px', color: C.faint, minWidth: 0, ...ELLIPSIS }}>{note.branch}</span>
      </div>
    )
  }
  if (note.kind === 'done') {
    return (
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden style={{ flex: 'none' }}>
          <path d="M3.5 8.5l3 3 6-7" fill="none" stroke={C.green} strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        <span style={quiet}>
          {note.issue !== undefined && <span style={{ fontFamily: MONO, fontSize: 11 }}>#{note.issue} </span>}
          {note.text}
        </span>
      </div>
    )
  }
  if (note.kind === 'issue') {
    return (
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }} title={`GitHub issue #${note.number}`}>
        <IssueGlyph />
        <span style={{ fontFamily: MONO, fontSize: 11, lineHeight: '16px', color: C.faint, minWidth: 0, ...ELLIPSIS }}>#{note.number}</span>
      </div>
    )
  }
  return <div style={{ ...quiet, ...ELLIPSIS }}>{note.text}</div>
}

function CardAction({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      className="bf-focus bf-chat-text-btn"
      title={label}
      aria-label={label}
      draggable={false}
      onClick={(e) => {
        e.stopPropagation()
        onClick()
      }}
      onKeyDown={(e) => e.stopPropagation()}
      style={{ ...BARE_BUTTON, width: 20, height: 16, display: 'grid', placeItems: 'center', color: C.textMuted, cursor: 'pointer' }}
    >
      <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.1" strokeLinejoin="round" strokeLinecap="round" aria-hidden>
        {children}
      </svg>
    </button>
  )
}

/** Where a dragged card will land. */
function DropSlot() {
  return <div aria-hidden style={{ flex: 'none', height: 64, borderRadius: 10, border: `1px dashed ${C.border}` }} />
}

/** A card-shaped title field at the foot of a column. Enter adds and stays open for the next one. */
function AddTicket({ onAdd, onClose }: { onAdd: (title: string) => Promise<BoardResult>; onClose: () => void }) {
  const [title, setTitle] = useState('')
  const [busy, setBusy] = useState(false)
  const clean = title.replace(/\s+/g, ' ').trim()
  const submit = async (): Promise<void> => {
    if (!clean) return onClose()
    setBusy(true)
    const result = await onAdd(clean)
    setBusy(false)
    if (result.ok) setTitle('')
  }
  return (
    <div style={{ flex: 'none', display: 'flex', flexDirection: 'column', gap: 8, padding: '11px 13px', borderRadius: 10, background: C.sidebar, border: `1px solid ${C.border}` }}>
      <textarea
        autoFocus
        aria-label="Ticket title"
        placeholder="Ticket title"
        rows={2}
        maxLength={MAX_TICKET_TITLE}
        value={title}
        disabled={busy}
        onChange={(e) => setTitle(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault()
            onClose()
          } else if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault()
            void submit()
          }
        }}
        onBlur={() => {
          if (!clean) onClose()
        }}
        style={{ resize: 'none', border: 0, outline: 'none', padding: 0, background: 'transparent', color: C.text, fontFamily: 'inherit', fontSize: 14, lineHeight: '20px', userSelect: 'text' }}
      />
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <span style={{ fontSize: 12, lineHeight: '16px', fontWeight: 300, color: C.faint, ...ELLIPSIS }}>Enter to add</span>
        <button
          type="button"
          className="bf-focus bf-chat-text-btn"
          disabled={!clean || busy}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => void submit()}
          style={{ ...textButton, color: clean ? C.text : C.faint, cursor: clean ? 'pointer' : 'default' }}
        >
          Add
        </button>
      </div>
    </div>
  )
}

function EmptyBoard({ onNew, onImport }: { onNew: () => void; onImport?: () => void }) {
  return (
    <div style={{ flex: 1, display: 'grid', placeItems: 'center', paddingBottom: 80 }}>
      <div style={{ maxWidth: 260, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8, textAlign: 'center' }}>
        <span style={{ fontSize: 15, lineHeight: '24px', fontWeight: 500, color: C.text }}>No tickets yet</span>
        <span style={{ fontSize: 13, lineHeight: '20px', fontWeight: 300, color: C.textMuted }}>
          Add one, or ask the agent in Chat to break a task into tickets.
        </span>
        <button
          type="button"
          className="bf-focus bf-btn-primary"
          onClick={onNew}
          style={{ ...BARE_BUTTON, marginTop: 12, height: 32, padding: '0 16px', borderRadius: 16, background: C.accent, color: C.accentInk, fontSize: 13, fontWeight: 500, cursor: 'pointer' }}
        >
          New ticket
        </button>
        {onImport && (
          <button type="button" className="bf-focus bf-chat-text-btn" onClick={onImport} style={{ ...textButton, marginTop: 4, color: C.textMuted }}>
            Import issues from GitHub
          </button>
        )}
      </div>
    </div>
  )
}

function Message({ tone, children }: { tone: 'error'; children: React.ReactNode }) {
  return (
    <div role="alert" style={{ flex: 'none', display: 'flex', alignItems: 'center', marginTop: -12, fontSize: 12, lineHeight: '16px', color: tone === 'error' ? C.red : C.textMuted }}>
      {children}
    </div>
  )
}

/** All of the repository's tickets, or only those of this checkout's branch. */
function FilterToggle({ filter, branch, onFilter }: { filter: BoardFilter; branch: string; onFilter: (filter: BoardFilter) => void }) {
  const options: { value: BoardFilter; label: string; title: string }[] = [
    { value: 'all', label: 'All', title: 'Every ticket of the repository' },
    { value: 'worktree', label: 'This worktree', title: `Tickets on ${branch}` }
  ]
  return (
    <div role="radiogroup" aria-label="Show tickets" style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
      {options.map((option) => {
        const on = filter === option.value
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={on}
            title={option.title}
            className="bf-focus bf-chat-text-btn"
            onClick={() => onFilter(option.value)}
            style={{
              ...BARE_BUTTON,
              fontSize: 13,
              lineHeight: '20px',
              paddingBottom: 1,
              borderBottom: `1px solid ${on ? C.accent : 'transparent'}`,
              color: on ? C.text : C.faint,
              cursor: on ? 'default' : 'pointer',
              whiteSpace: 'nowrap'
            }}
          >
            {option.label}
          </button>
        )
      })}
    </div>
  )
}

/** GitHub's issue mark: a ring with a dot. */
export function IssueGlyph({ size = 12, color = C.faint }: { size?: number; color?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 14 14" aria-hidden style={{ flex: 'none' }}>
      <circle cx="7" cy="7" r="4.6" fill="none" stroke={color} strokeWidth="1.2" />
      <circle cx="7" cy="7" r="1.1" fill={color} />
    </svg>
  )
}

/** Git's branch mark, beside a branch name. */
export function BranchGlyph({ size = 12, color = C.faint }: { size?: number; color?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 14 14" fill="none" stroke={color} strokeWidth="1.2" strokeLinecap="round" aria-hidden style={{ flex: 'none' }}>
      <circle cx="4" cy="3" r="1.6" />
      <circle cx="4" cy="11" r="1.6" />
      <circle cx="10" cy="5.5" r="1.6" />
      <path d="M4 4.6v4.8M10 7.1c0 2-2.5 2-6 3" />
    </svg>
  )
}

function PlusGlyph({ color }: { color: string }) {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden style={{ flex: 'none' }}>
      <path d="M7 2.5v9M2.5 7h9" fill="none" stroke={color} strokeWidth="1.25" strokeLinecap="round" />
    </svg>
  )
}

const textButton: CSSProperties = {
  ...BARE_BUTTON,
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
  fontSize: 13,
  lineHeight: '20px',
  cursor: 'pointer'
}
