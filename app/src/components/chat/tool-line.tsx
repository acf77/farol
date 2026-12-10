/**
 * The one shape every tool line in Chat takes (Paper: "Chat · Tool calls", "Chat · Git, todo and
 * board lines"): a 28px line of a 16px icon, a title, an optional count, a mono preview and a
 * chevron, then a time or a text action on the right. No box; it opens to rows or an output.
 */

import { useEffect, useState } from 'react'
import { C, MONO, ELLIPSIS, BARE_BUTTON } from '../../theme'

/** Re-render every second while `active`, for a duration that counts up. */
export function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [active])
  return now
}

export const toolMono: React.CSSProperties = { fontFamily: MONO, fontSize: 12, lineHeight: '16px' }

/** A text action at the end of a line or under an output: sans 13, muted, brighter on hover. */
export const lineActionStyle: React.CSSProperties = {
  ...BARE_BUTTON,
  flex: 'none',
  fontSize: 13,
  lineHeight: '20px',
  color: C.textMuted,
  fontFamily: 'inherit',
  cursor: 'pointer'
}

/** The live mark of a tool line: a faint ring with a violet arc turning, in a 16px slot. */
export function ToolSpinner() {
  return (
    <span aria-hidden style={{ width: 16, height: 16, flex: 'none', display: 'grid', placeItems: 'center' }}>
      <svg width="14" height="14" viewBox="0 0 14 14" style={{ display: 'block', animation: 'bfspin 0.9s linear infinite' }}>
        <circle cx="7" cy="7" r="5.5" fill="none" stroke={C.hair} strokeWidth="1.5" />
        <path d="M7 1.5a5.5 5.5 0 0 1 5.5 5.5" fill="none" stroke={C.accent} strokeWidth="1.5" strokeLinecap="round" />
      </svg>
    </span>
  )
}

/** A 16px icon slot holding a 16px line drawing in the muted text colour. */
export function LineIcon({ children }: { children: React.ReactNode }) {
  return (
    <span aria-hidden style={{ width: 16, height: 16, flex: 'none', display: 'grid', placeItems: 'center' }}>
      <svg width="16" height="16" viewBox="0 0 16 16" style={{ display: 'block' }} fill="none" stroke={C.textMuted} strokeWidth="1.1" strokeLinecap="round" strokeLinejoin="round">
        {children}
      </svg>
    </span>
  )
}

/** The chevron that says a line opens; it turns down while open. */
export function LineChevron({ open }: { open: boolean }) {
  return (
    <span aria-hidden className="bf-tool-more" style={{ width: 16, height: 16, flex: 'none', display: 'grid', placeItems: 'center', color: C.faint }}>
      <svg width="14" height="14" viewBox="0 0 14 14" style={{ display: 'block', transition: 'transform 150ms', transform: open ? 'rotate(90deg)' : undefined }}>
        <path d="M5.5 3.5L9 7l-3.5 3.5" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </span>
  )
}

/** How many calls a group holds; violet while one of them runs. */
export function CountChip({ count, live }: { count: number; live: boolean }) {
  return (
    <span
      aria-label={`${count} calls`}
      style={{
        ...toolMono,
        fontSize: 11,
        flex: 'none',
        height: 18,
        padding: '1px 6px',
        boxSizing: 'border-box',
        borderRadius: 9,
        background: live ? `color-mix(in oklch, ${C.accent} 14%, transparent)` : C.sidebar,
        color: live ? C.accent : C.textMuted
      }}
    >
      {count}
    </span>
  )
}

export const AutoMark = () => (
  <span title="Ran without asking, because auto-approve is on" style={{ flex: 'none', fontSize: 11, lineHeight: '16px', color: C.faint }}>
    auto
  </span>
)

/** The time at the end of a line: faint, right-aligned in at least 48px. */
export function LineTime({ text, grow = false }: { text: string; grow?: boolean }) {
  return (
    <span style={{ flex: grow ? 1 : 'none', minWidth: 48, textAlign: 'right', fontSize: 12, lineHeight: '16px', color: C.faint }}>{text}</span>
  )
}

export interface LineAction {
  label: string
  onClick: () => void
  title?: string
}

export interface ToolLineProps {
  icon: React.ReactNode
  title: string
  /** The title in red: the thing did not happen. */
  failed?: boolean
  /** A count chip after the title, for a group. */
  chip?: { count: number; live: boolean }
  /** Red words after the title or chip: `1 failed`. */
  note?: string
  /** A small graphic after the title, before the preview: the todo line's progress. */
  bar?: React.ReactNode
  preview?: React.ReactNode
  previewTitle?: string
  /** Set when the line opens; `open` says whether it is. */
  onToggle?: () => void
  open?: boolean
  auto?: boolean
  /** The duration at the end, unless the line ends with an action. */
  time?: string
  action?: LineAction
  /** Another tool line sits just above: stack 2px under it rather than the chat's 32px. */
  tight?: boolean
  /** What the line opens to. */
  children?: React.ReactNode
}

const lineStyle: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 10, height: 28, minWidth: 0, boxSizing: 'border-box' }

/** One tool line. Without an action the whole width toggles it; with one, the action sits apart. */
export function ToolLine({ icon, title, failed, chip, note, bar, preview, previewTitle, onToggle, open = false, auto, time, action, tight, children }: ToolLineProps) {
  const lead = (
    <>
      {icon}
      <span style={{ flex: 'none', fontSize: 14, lineHeight: '20px', color: failed ? C.red : C.text }}>{title}</span>
      {chip && chip.count > 1 && <CountChip count={chip.count} live={chip.live} />}
      {note && <span style={{ flex: 'none', fontSize: 13, lineHeight: '20px', color: C.red }}>{note}</span>}
      {bar}
      {preview !== undefined && preview !== '' && (
        <span title={previewTitle} style={{ ...toolMono, ...ELLIPSIS, flex: '0 1 auto', minWidth: 0, color: C.textMuted }}>
          {preview}
        </span>
      )}
      {onToggle && <LineChevron open={open} />}
    </>
  )
  const tail = action ? null : (
    <>
      <span style={{ flex: 1, minWidth: 8 }} />
      {auto && <AutoMark />}
      <LineTime text={time ?? ''} />
    </>
  )
  const toggle = onToggle && (
    <button
      type="button"
      className="bf-focus bf-tool-line"
      aria-expanded={open}
      onClick={onToggle}
      style={{ ...BARE_BUTTON, ...lineStyle, flex: action ? '0 1 auto' : 1, textAlign: 'left', cursor: 'pointer', color: 'inherit', borderRadius: 6 }}
    >
      {lead}
      {tail}
    </button>
  )
  return (
    <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0, marginTop: tight ? -30 : 0 }}>
      <div style={{ ...lineStyle, width: '100%' }}>
        {toggle || (
          <>
            {lead}
            {tail}
          </>
        )}
        {action && (
          <>
            <span style={{ flex: 1, minWidth: 16 }} />
            <button type="button" className="bf-focus bf-chat-text-btn" title={action.title} onClick={action.onClick} style={lineActionStyle}>
              {action.label}
            </button>
          </>
        )}
      </div>
      {children}
    </div>
  )
}

/** One 30px row of an opened group: `row` is the row; `children` is what opens under it. */
export function CallRow({
  row,
  open,
  onToggle,
  label,
  children
}: {
  row: React.ReactNode
  open: boolean
  /** Set when the row opens. */
  onToggle?: (() => void) | undefined
  label: string
  children?: React.ReactNode
}) {
  const style: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 10, height: 30, minWidth: 0, width: '100%', boxSizing: 'border-box' }
  return (
    <div role="listitem" style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
      {onToggle ? (
        <button
          type="button"
          className="bf-focus bf-tool-line"
          aria-expanded={open}
          aria-label={label}
          onClick={onToggle}
          style={{ ...BARE_BUTTON, ...style, textAlign: 'left', cursor: 'pointer', color: 'inherit' }}
        >
          {row}
        </button>
      ) : (
        <div style={style}>{row}</div>
      )}
      {children}
    </div>
  )
}

/**
 * What a call printed, on the one raised surface a tool line has: mono 12, then a note on how much
 * shows, any actions, and Copy.
 */
export function OutputBox({ text, note, copy, actions = [] }: { text: string; note?: string | undefined; copy?: string | undefined; actions?: LineAction[] }) {
  const [copied, setCopied] = useState(false)
  const doCopy = () => {
    void navigator.clipboard?.writeText(copy ?? text).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    })
  }
  const small: React.CSSProperties = { ...lineActionStyle, fontSize: 12, lineHeight: '16px' }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '10px 12px', margin: '2px 0 6px 26px', borderRadius: 10, background: C.sidebar, minWidth: 0 }}>
      <pre style={{ ...toolMono, lineHeight: '18px', margin: 0, color: C.textMuted, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', userSelect: 'text' }}>{text}</pre>
      <div style={{ display: 'flex', alignItems: 'center', gap: 16, fontSize: 12, lineHeight: '16px', color: C.faint }}>
        {note && <span>{note}</span>}
        {actions.map((a) => (
          <button key={a.label} type="button" className="bf-focus bf-chat-text-btn" title={a.title} onClick={a.onClick} style={small}>
            {a.label}
          </button>
        ))}
        <button type="button" className="bf-focus bf-chat-text-btn" onClick={doCopy} style={small}>
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
    </div>
  )
}
