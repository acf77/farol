import { useEffect, useRef, useState, type CSSProperties, type FormEvent } from 'react'
import {
  BOARD_COLUMNS,
  BOARD_COLUMN_LABEL,
  MAX_TICKET_DESCRIPTION,
  MAX_TICKET_TITLE,
  TICKET_PRIORITIES,
  TICKET_PRIORITY_LABEL,
  type BoardColumn,
  type BoardOp,
  type BoardResult,
  type Ticket
} from '@shared/board'
import type { IssueAction, IssueResult } from '@shared/board-issues'
import { branchNameError } from '@shared/worktree'
import { BARE_BUTTON, C, ELLIPSIS, EYEBROW, MONO } from '../theme'
import { ticketBranchName, ticketOrigin, type TicketPlace } from '../board-view'
import { BranchGlyph, IssueGlyph } from './BoardPane'
import { PIPELINE_PANEL_WIDTH, sidePanelShellStyle } from './side-panel'

/** Starting a ticket in its own worktree, from this checkout. */
export interface TicketWorktree {
  /** Where the ticket's branch is checked out, seen from here. */
  place: TicketPlace
  /** The branch a new worktree starts from: this checkout's. */
  base: string
  /** Create (or reuse) the worktree and hand the ticket to its chat; resolves to git's refusal, or null. */
  onStart: (ticket: Ticket, branch: string) => Promise<string | null>
  /** Go to the worktree that has the ticket's branch out. */
  onOpen: (ticket: Ticket) => void
}

interface Props {
  ticket: Ticket
  onApply: (ops: BoardOp[]) => Promise<BoardResult>
  onIssue?: (action: IssueAction) => Promise<IssueResult>
  onClose: () => void
  onWorkInChat: (ticket: Ticket) => void
  /** Absent when this checkout is not a repository: the ticket can only be worked on here. */
  worktree?: TicketWorktree
}

/**
 * One ticket, in the right column while it is selected on the board. Edits save as they are made
 * (a field on leaving it); delete asks once, in place. A ticket whose branch another worktree has
 * out is opened there rather than worked on here, so two chats never take the same ticket. A ticket
 * linked to a GitHub issue shows the issue's title and text as they are on GitHub, not as fields.
 */
export default function TicketPanel({ ticket, onIssue, onApply, onClose, onWorkInChat, worktree }: Props) {
  const [failure, setFailure] = useState<string | null>(null)
  const [confirming, setConfirming] = useState(false)
  /** The new worktree form, in place of the footer, while it is open. */
  const [starting, setStarting] = useState(false)
  const place = worktree?.place ?? 'none'
  const canStart = !!worktree && (place === 'none' || place === 'gone')
  const issue = ticket.issue
  const [number, setNumber] = useState('')
  const [working, setWorking] = useState(false)
  async function act(action: IssueAction) {
    if (working || !onIssue) return
    setWorking(true)
    const result = await onIssue(action).catch(() => null)
    setFailure(result?.ok ? null : result?.message ?? 'Could not update the issue.')
    setWorking(false)
  }

  const apply = async (ops: BoardOp[]): Promise<void> => {
    const result = await onApply(ops)
    setFailure(result.ok ? null : result.error)
  }

  const title = useDraft(ticket.title, (next) => {
    const clean = next.replace(/\s+/g, ' ').trim()
    if (clean && clean !== ticket.title) void apply([{ op: 'update', id: ticket.id, title: clean }])
    return clean || ticket.title
  })
  const description = useDraft(ticket.description, (next) => {
    const clean = next.trim()
    if (clean !== ticket.description) void apply([{ op: 'update', id: ticket.id, description: clean }])
    return clean
  })

  return (
    <aside aria-label={`Ticket ${ticket.id}`} style={{ ...sidePanelShellStyle(false, { panelWidth: PIPELINE_PANEL_WIDTH, edge: 'left' }), gap: 32, padding: '20px 24px 24px' }}>
      <div style={{ flex: 'none', height: 36, display: 'flex', alignItems: 'center', justifyContent: 'space-between', borderBottom: `1px solid ${C.hair}` }}>
        <span style={{ fontFamily: MONO, fontSize: 11, lineHeight: '16px', color: C.faint }}>{ticket.id}</span>
        <button
          type="button"
          className="bf-focus bf-chat-text-btn"
          onClick={onClose}
          title="Close ticket"
          aria-label="Close ticket"
          style={{ ...BARE_BUTTON, width: 20, height: 20, display: 'grid', placeItems: 'center', color: C.textMuted, cursor: 'pointer' }}
        >
          <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden>
            <path d="M3.5 3.5l7 7M10.5 3.5l-7 7" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
          </svg>
        </button>
      </div>

      <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 20, paddingTop: 20 }}>
        {issue ? (
          <h2 style={{ margin: 0, fontSize: 16, lineHeight: '24px', fontWeight: 400, color: C.text, overflowWrap: 'anywhere', userSelect: 'text' }}>{ticket.title}</h2>
        ) : (
        <textarea
          aria-label="Title"
          rows={1}
          maxLength={MAX_TICKET_TITLE}
          {...title.field}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault()
              e.currentTarget.blur()
            } else if (e.key === 'Escape') {
              e.preventDefault()
              title.cancel(e.currentTarget)
            }
          }}
          style={{ ...plainField, fontSize: 16, lineHeight: '24px', color: C.text }}
        />
        )}

        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <Field label="Column">
            <div style={{ position: 'relative', flex: 1, minWidth: 0, display: 'flex' }}>
              <select
                aria-label="Column"
                className="bf-focus"
                value={ticket.column}
                onChange={(e) => void apply([{ op: 'move', id: ticket.id, column: e.target.value as BoardColumn }])}
                style={{
                  flex: 1,
                  minWidth: 0,
                  height: 24,
                  padding: '0 24px 0 8px',
                  border: 0,
                  borderRadius: 6,
                  appearance: 'none',
                  background: '#F0F0EC0D',
                  color: C.text,
                  fontFamily: 'inherit',
                  fontSize: 13,
                  cursor: 'pointer'
                }}
              >
                {BOARD_COLUMNS.map((column) => (
                  <option key={column} value={column} style={{ background: C.panel, color: C.text }}>
                    {BOARD_COLUMN_LABEL[column]}
                  </option>
                ))}
              </select>
              <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden style={{ position: 'absolute', right: 8, top: 7, pointerEvents: 'none' }}>
                <path d="M2.5 4l2.5 2.5L7.5 4" fill="none" stroke={C.faint} strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </div>
          </Field>
          <Field label="Priority">
            <div role="radiogroup" aria-label="Priority" style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
              {TICKET_PRIORITIES.map((priority) => {
                const on = ticket.priority === priority
                return (
                  <button
                    key={priority}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    className="bf-focus bf-chat-text-btn"
                    onClick={() => {
                      if (!on) void apply([{ op: 'update', id: ticket.id, priority }])
                    }}
                    style={{
                      ...BARE_BUTTON,
                      fontSize: 13,
                      lineHeight: '20px',
                      paddingBottom: 1,
                      borderBottom: `1px solid ${on ? C.accent : 'transparent'}`,
                      color: on ? C.text : C.faint,
                      cursor: on ? 'default' : 'pointer'
                    }}
                  >
                    {TICKET_PRIORITY_LABEL[priority]}
                  </button>
                )
              })}
            </div>
          </Field>
          {issue && (
            <Field label="Issue">
              <div style={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <span style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                  <IssueGlyph color={issue.state === 'open' ? C.green : C.faint} />
                  <span style={{ fontFamily: MONO, fontSize: 12, lineHeight: '16px', color: C.text }}>#{issue.number}</span>
                  <span style={{ fontSize: 12, lineHeight: '16px', fontWeight: 300, color: C.textMuted }}>{issue.state}</span>
                </span>
                <button
                  type="button"
                  className="bf-focus bf-chat-text-btn"
                  title={`Open #${issue.number} on GitHub`}
                  aria-label={`Open #${issue.number} on GitHub`}
                  onClick={() => window.open(issue.url, '_blank', 'noopener,noreferrer')}
                  style={{ ...BARE_BUTTON, display: 'flex', alignItems: 'center', gap: 4, fontSize: 12, lineHeight: '16px', color: C.textMuted, cursor: 'pointer' }}
                >
                  GitHub
                  <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden>
                    <path d="M3.5 2.5h4v4M7.3 2.7L2.5 7.5" fill="none" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </button>
              </div>
            </Field>
          )}
          {onIssue && !issue && (
            <Field label="GitHub">
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'start', gap: 8 }}>
                <button type="button" className="bf-focus bf-chat-text-btn" disabled={working} style={textButton} onClick={() => void act({ kind: 'create' })}>
                  Create issue on GitHub…
                </button>
                <div style={{ display: 'flex', gap: 8 }}>
                  <input aria-label="GitHub issue number" placeholder="Issue #" inputMode="numeric" value={number}
                    onChange={(e) => setNumber(e.target.value)} style={{ width: 80, color: C.text, background: 'transparent', border: `1px solid ${C.hair}`, borderRadius: 6, padding: 5 }} />
                  <button type="button" className="bf-focus bf-chat-text-btn" style={textButton} disabled={working || !/^[1-9]\d{0,8}$/.test(number)}
                    onClick={() => void act({ kind: 'link', number: Number(number) })}>Link issue…</button>
                </div>
              </div>
            </Field>
          )}
          {onIssue && issue?.state === 'open' && ticket.column === 'done' && (
            <button type="button" className="bf-focus bf-chat-text-btn" disabled={working} style={textButton}
              onClick={() => void act({ kind: 'close', number: issue.number })}>Close #{issue.number} on GitHub…</button>
          )}
          {!issue && ticket.lostIssue && (
            <Field label="Issue">
              <span style={{ fontSize: 12, lineHeight: '16px', fontWeight: 300, color: C.faint }}>
                <span style={{ fontFamily: MONO, fontSize: 11 }}>#{ticket.lostIssue}</span> is no longer on GitHub
              </span>
            </Field>
          )}
          {ticket.branch && (
            <Field label="Branch">
              <div title={ticket.branch} style={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: 6 }}>
                <BranchGlyph color={C.textMuted} />
                <span style={{ ...ELLIPSIS, fontFamily: MONO, fontSize: 11, lineHeight: '16px', color: C.text }}>{ticket.branch}</span>
              </div>
            </Field>
          )}
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <span style={EYEBROW}>
            Description
            {issue && <span style={{ fontWeight: 300, letterSpacing: 0, textTransform: 'none' }}> · from the issue</span>}
          </span>
          {issue ? (
            <div
              aria-label="Description"
              style={{ fontSize: 13, lineHeight: '20px', fontWeight: 300, color: ticket.description ? C.text : C.faint, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', userSelect: 'text' }}
            >
              {ticket.description || 'No text on GitHub.'}
            </div>
          ) : (
          <textarea
            aria-label="Description"
            placeholder="What needs doing, and how to tell it is done"
            maxLength={MAX_TICKET_DESCRIPTION}
            {...description.field}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault()
                description.cancel(e.currentTarget)
              }
            }}
            style={{
              ...plainField,
              minHeight: 112,
              maxHeight: 360,
              padding: '8px 10px',
              borderRadius: 8,
              background: '#F0F0EC0D',
              fontSize: 13,
              lineHeight: '20px',
              fontWeight: 300,
              color: C.textMuted
            }}
          />
          )}
        </div>

        <div style={{ flex: 1 }} />

        {starting && worktree ? (
          <StartWorktree
            ticket={ticket}
            base={worktree.base}
            initial={place === 'gone' && ticket.branch ? ticket.branch : ticketBranchName(ticket)}
            onStart={(branch) => worktree.onStart(ticket, branch)}
            onCancel={() => setStarting(false)}
          />
        ) : (
        <div style={{ flex: 'none', display: 'flex', flexDirection: 'column', gap: 12 }}>
          {failure && (
            <span role="alert" style={{ fontSize: 12, lineHeight: '16px', color: C.red }}>
              Not changed: {failure}
            </span>
          )}
          <span style={{ fontSize: 12, lineHeight: '16px', fontWeight: 300, color: C.faint }}>{ticketOrigin(ticket)}</span>
          {confirming ? (
            <div role="group" aria-label={`Delete ${ticket.id}`} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <span style={{ fontSize: 13, lineHeight: '20px', color: C.text }}>
                Delete <span style={{ fontFamily: MONO, fontSize: 12 }}>{ticket.id}</span>?{' '}
                {issue ? (
                  <>
                    <span style={{ fontFamily: MONO, fontSize: 12 }}>#{issue.number}</span> stays {issue.state} on GitHub, and Import issues can bring it back.
                  </>
                ) : (
                  'The agent will no longer see it.'
                )}
              </span>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 16 }}>
                <button autoFocus type="button" className="bf-focus bf-chat-text-btn" onClick={() => setConfirming(false)} style={{ ...textButton, color: C.textMuted }}>
                  Keep
                </button>
                <button
                  type="button"
                  className="bf-focus bf-brighten"
                  onClick={() => void apply([{ op: 'remove', id: ticket.id }])}
                  style={{ ...textButton, color: C.red }}
                >
                  Delete ticket
                </button>
              </div>
            </div>
          ) : (
            <>
              {place === 'elsewhere' && worktree ? (
                <button type="button" className="bf-focus bf-btn-primary" onClick={() => worktree.onOpen(ticket)} style={primaryButton}>
                  Open worktree
                </button>
              ) : (
                <button type="button" className="bf-focus bf-btn-primary" onClick={() => onWorkInChat(ticket)} style={primaryButton}>
                  Work on this in Chat
                </button>
              )}
              {canStart && (
                <button
                  type="button"
                  className="bf-focus bf-hover-fill"
                  onClick={() => {
                    setFailure(null)
                    setStarting(true)
                  }}
                  style={{
                    ...BARE_BUTTON,
                    height: 32,
                    boxSizing: 'border-box',
                    borderRadius: 16,
                    border: '1px solid #F0F0EC24',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 8,
                    color: C.text,
                    fontSize: 13,
                    lineHeight: '20px',
                    cursor: 'pointer'
                  }}
                >
                  <BranchGlyph size={13} color={C.textMuted} />
                  Start in a new worktree
                </button>
              )}
              <button type="button" className="bf-focus bf-brighten" onClick={() => setConfirming(true)} style={{ ...textButton, alignSelf: 'center', color: C.red }}>
                Delete ticket
              </button>
            </>
          )}
        </div>
        )}
      </div>
    </aside>
  )
}

/**
 * The footer's place while a ticket is being started in a worktree: the branch to make, what it
 * starts from, and git's answer when it says no. Escape or Cancel puts the footer back.
 */
function StartWorktree({
  ticket,
  base,
  initial,
  onStart,
  onCancel
}: {
  ticket: Ticket
  base: string
  initial: string
  onStart: (branch: string) => Promise<string | null>
  onCancel: () => void
}) {
  const [name, setName] = useState(initial)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const live = useRef(true)
  useEffect(() => {
    live.current = true
    return () => {
      live.current = false
    }
  }, [])

  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault()
    if (busy) return
    const branch = name.trim()
    const invalid = branchNameError(branch)
    if (invalid) {
      setError(invalid)
      return
    }
    setBusy(true)
    const refused = await onStart(branch)
    if (!live.current) return
    setBusy(false)
    if (refused) setError(refused)
    else onCancel()
  }

  return (
    <form
      aria-label="New worktree"
      onSubmit={(e) => void submit(e)}
      style={{ flex: 'none', display: 'flex', flexDirection: 'column', gap: 10, paddingTop: 4, borderTop: `1px solid ${C.hair}` }}
    >
      <span style={{ ...EYEBROW, paddingTop: 12 }}>New worktree</span>
      <input
        aria-label="Branch name"
        aria-invalid={!!error}
        autoFocus
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        value={name}
        disabled={busy}
        onChange={(e) => {
          setName(e.target.value)
          setError(null)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && !busy) {
            e.preventDefault()
            e.stopPropagation()
            onCancel()
          }
        }}
        style={{
          height: 32,
          boxSizing: 'border-box',
          margin: 0,
          padding: '0 10px',
          borderRadius: 8,
          border: `1px solid ${error ? `${C.red}B3` : `${C.accent}99`}`,
          outline: 'none',
          background: '#F0F0EC0D',
          color: C.text,
          fontFamily: MONO,
          fontSize: 12,
          lineHeight: '16px'
        }}
      />
      {error ? (
        <span role="alert" style={{ fontSize: 12, lineHeight: '16px', fontWeight: 300, color: C.red }}>
          {error}
        </span>
      ) : (
        <span style={{ fontSize: 12, lineHeight: '16px', fontWeight: 300, color: C.textMuted }}>
          From <span style={{ fontFamily: MONO, fontSize: 11, color: C.text }}>{base}</span>. Its chat gets {ticket.id}.
        </span>
      )}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 16, paddingTop: 6 }}>
        <button type="button" disabled={busy} className="bf-focus bf-chat-text-btn" onClick={onCancel} style={{ ...textButton, color: C.textMuted, cursor: busy ? 'default' : 'pointer' }}>
          Cancel
        </button>
        <button
          type="submit"
          disabled={busy}
          className="bf-focus bf-btn-primary"
          style={{ ...BARE_BUTTON, height: 28, padding: '0 14px', borderRadius: 14, background: C.accent, color: C.accentInk, fontSize: 13, fontWeight: 500, lineHeight: '20px', cursor: busy ? 'default' : 'pointer' }}
        >
          {busy ? 'Starting…' : 'Start worktree'}
        </button>
      </div>
    </form>
  )
}

/**
 * A field that saves when it loses focus. While it has focus the stored value can change under it
 * (the agent edits the same ticket) without wiping what is being typed; Escape puts the stored value back.
 */
function useDraft(stored: string, commit: (draft: string) => string) {
  const [draft, setDraft] = useState(stored)
  const editing = useRef(false)
  const cancelled = useRef(false)
  useEffect(() => {
    if (!editing.current) setDraft(stored)
  }, [stored])
  return {
    field: {
      value: draft,
      onChange: (e: React.ChangeEvent<HTMLTextAreaElement>) => setDraft(e.target.value),
      onFocus: () => {
        editing.current = true
      },
      onBlur: () => {
        editing.current = false
        if (cancelled.current) {
          cancelled.current = false
          setDraft(stored)
          return
        }
        setDraft(commit(draft))
      }
    },
    cancel: (el: HTMLTextAreaElement) => {
      cancelled.current = true
      el.blur()
    }
  }
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', height: 24 }}>
      <span style={{ width: 72, flex: 'none', fontSize: 12, lineHeight: '16px', color: C.faint }}>{label}</span>
      {children}
    </div>
  )
}

const plainField = {
  display: 'block',
  width: '100%',
  boxSizing: 'border-box',
  margin: 0,
  padding: 0,
  border: 0,
  outline: 'none',
  resize: 'none',
  background: 'transparent',
  fontFamily: 'inherit',
  overflowWrap: 'anywhere',
  userSelect: 'text',
  fieldSizing: 'content'
} as CSSProperties

const primaryButton: CSSProperties = {
  ...BARE_BUTTON,
  height: 32,
  borderRadius: 16,
  background: C.accent,
  color: C.accentInk,
  fontSize: 13,
  fontWeight: 500,
  cursor: 'pointer'
}

const textButton: CSSProperties = {
  ...BARE_BUTTON,
  color: C.textMuted,
  fontSize: 13,
  lineHeight: '20px',
  cursor: 'pointer'
}
