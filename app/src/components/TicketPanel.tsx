import { useEffect, useRef, useState, type CSSProperties } from 'react'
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
import { BARE_BUTTON, C, EYEBROW, MONO } from '../theme'
import { ticketOrigin } from '../board-view'
import { PIPELINE_PANEL_WIDTH, sidePanelShellStyle } from './side-panel'

interface Props {
  ticket: Ticket
  onApply: (ops: BoardOp[]) => Promise<BoardResult>
  onClose: () => void
  onWorkInChat: (ticket: Ticket) => void
}

/**
 * One ticket, in the right column while it is selected on the board. Edits save as they are made
 * (a field on leaving it); delete asks once, in place.
 */
export default function TicketPanel({ ticket, onApply, onClose, onWorkInChat }: Props) {
  const [failure, setFailure] = useState<string | null>(null)
  const [confirming, setConfirming] = useState(false)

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
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <span style={EYEBROW}>Description</span>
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
        </div>

        <div style={{ flex: 1 }} />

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
                Delete <span style={{ fontFamily: MONO, fontSize: 12 }}>{ticket.id}</span>? The agent will no longer see it.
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
              <button
                type="button"
                className="bf-focus bf-btn-primary"
                onClick={() => onWorkInChat(ticket)}
                style={{ ...BARE_BUTTON, height: 32, borderRadius: 16, background: C.accent, color: C.accentInk, fontSize: 13, fontWeight: 500, cursor: 'pointer' }}
              >
                Work on this in Chat
              </button>
              <button type="button" className="bf-focus bf-brighten" onClick={() => setConfirming(true)} style={{ ...textButton, alignSelf: 'center', color: C.red }}>
                Delete ticket
              </button>
            </>
          )}
        </div>
      </div>
    </aside>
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

const textButton: CSSProperties = {
  ...BARE_BUTTON,
  fontSize: 13,
  lineHeight: '20px',
  cursor: 'pointer'
}
