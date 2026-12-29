import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { C, MONO, ELLIPSIS, EYEBROW, BARE_BUTTON } from '../theme'
import { Stroke } from './icons'

/* ---------------------------------------------------------------- type and layout, from Paper */

export const col = (gap: number): CSSProperties => ({ display: 'flex', flexDirection: 'column', gap, width: '100%' })
export const between: CSSProperties = { display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%' }
export const caps = EYEBROW
export const lead: CSSProperties = { fontSize: 14, fontWeight: 300, lineHeight: '22px', color: C.text }
export const ui13: CSSProperties = { fontSize: 13, lineHeight: '20px' }
export const mono12: CSSProperties = { fontFamily: MONO, fontSize: 12, lineHeight: '20px' }
export const mono11: CSSProperties = { fontFamily: MONO, fontSize: 11, lineHeight: '16px' }
export const note12: CSSProperties = { fontSize: 12, fontWeight: 300, lineHeight: '16px' }
export const rule = (index: number): CSSProperties => (index ? { borderTop: `1px solid ${C.hair}` } : {})
export const bare = BARE_BUTTON

const AGO_UNIT: Record<string, string> = { second: 's', minute: 'm', hour: 'h', day: 'd', week: 'w', month: 'mo', year: 'y' }

/** "12 minutes ago" as "12m". */
export function shortAgo(when: string): string {
  const match = /^(\d+)\s+(second|minute|hour|day|week|month|year)s?\b/.exec(when.trim())
  return match ? `${match[1]}${AGO_UNIT[match[2] as string]}` : when
}

/* ---------------------------------------------------------------- glyphs */

export const svg = (size: number): CSSProperties & { width: number; height: number } => ({ width: size, height: size, display: 'block', flex: 'none' })

export function RefreshGlyph({ spinning }: { spinning: boolean }) {
  return (
    <svg viewBox="0 0 14 14" aria-hidden style={{ ...svg(14), animation: spinning ? 'bfspin 0.8s linear infinite' : 'none' }}>
      <Stroke d="M11.5 7a4.5 4.5 0 1 1-1.4-3.2" color={C.textMuted} />
      <Stroke d="M10.5 1.8v2.4H8.1" color={C.textMuted} join />
    </svg>
  )
}

/** 16 px status glyph used by checks and summaries. */


export function UpDownGlyph() {
  return (
    <svg viewBox="0 0 14 14" aria-hidden style={svg(14)}>
      <Stroke d="M4.5 5.5L7 3l2.5 2.5M4.5 8.5L7 11l2.5-2.5" color={C.faint} join />
    </svg>
  )
}

/* ---------------------------------------------------------------- controls */

/** A quiet text action: "Unstage all", "Draft with AI", "Open on GitHub". */
export function TextAction({ children, disabled, title, onClick }: { children: ReactNode; disabled?: boolean; title?: string; onClick: () => void }) {
  return (
    <button
      type="button"
      className="bf-focus bf-link-btn"
      disabled={disabled}
      title={title}
      onClick={onClick}
      style={{ ...bare, ...ui13, flex: 'none', color: C.textMuted, cursor: disabled ? 'default' : 'pointer', opacity: disabled ? 0.4 : 1 }}
    >
      {children}
    </button>
  )
}

/** The accent pill: 36 px and full width for the main action of a tab, 32 px for Commit. */
export function Pill({ children, size = 'lg', disabled, title, onClick }: { children: ReactNode; size?: 'lg' | 'md'; disabled?: boolean; title?: string; onClick: () => void }) {
  const lg = size === 'lg'
  return (
    <button
      type="button"
      className="bf-focus bf-btn-primary"
      disabled={disabled}
      title={title}
      onClick={onClick}
      style={{
        ...bare,
        ...ui13,
        flex: 'none',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        fontWeight: 500,
        whiteSpace: 'nowrap',
        height: lg ? 36 : 32,
        borderRadius: lg ? 18 : 16,
        padding: lg ? 0 : '0 16px',
        width: lg ? '100%' : undefined,
        background: disabled && lg ? C.hair : C.accent,
        color: disabled && lg ? C.textMuted : C.accentInk,
        opacity: disabled && !lg ? 0.4 : 1,
        cursor: disabled ? 'default' : 'pointer'
      }}
    >
      {children}
    </button>
  )
}

const HOLD_MS = 2500

/** Remote-reaching action: only fires after a 2.5 second press. */
export function HoldButton({
  label,
  holdingLabel,
  busyLabel,
  busy,
  disabled,
  title,
  variant = 'pill',
  onConfirm
}: {
  label: string
  holdingLabel: string
  busyLabel: string
  busy: boolean
  disabled: boolean
  title: string
  /** `pill`: the full-width accent button. `text`: a quiet label beside Commit. */
  variant?: 'pill' | 'text'
  onConfirm: () => void
}) {
  const [holding, setHolding] = useState(false)
  const timer = useRef<number | null>(null)
  const unbind = useRef<(() => void) | null>(null)

  const cancel = useCallback(() => {
    if (timer.current !== null) window.clearTimeout(timer.current)
    timer.current = null
    unbind.current?.()
    unbind.current = null
    setHolding(false)
  }, [])

  const prevDisabled = useRef(disabled)
  useEffect(() => {
    if (disabled && !prevDisabled.current) cancel()
    prevDisabled.current = disabled
  }, [cancel, disabled])

  useEffect(() => () => cancel(), [cancel])

  const begin = (): void => {
    if (disabled || busy || timer.current !== null) return
    setHolding(true)
    const stop = (): void => cancel()
    window.addEventListener('pointerup', stop)
    window.addEventListener('pointercancel', stop)
    unbind.current = () => {
      window.removeEventListener('pointerup', stop)
      window.removeEventListener('pointercancel', stop)
    }
    timer.current = window.setTimeout(() => {
      timer.current = null
      unbind.current?.()
      unbind.current = null
      setHolding(false)
      onConfirm()
    }, HOLD_MS)
  }

  const pill = variant === 'pill'
  const inactive = disabled || busy
  const text = holding ? C.text : pill ? (inactive ? C.textMuted : C.accentInk) : C.textMuted
  return (
    <button
      type="button"
      disabled={inactive}
      title={holding ? 'Keep holding to confirm' : title}
      aria-label={`${label}. Hold until the button fills to confirm`}
      className={`bf-focus bf-hold-btn${holding ? ' is-holding' : ''}`}
      onPointerDown={(event) => {
        if (event.button !== 0) return
        event.preventDefault()
        event.currentTarget.focus()
        begin()
      }}
      onKeyDown={(event) => {
        if ((event.key !== ' ' && event.key !== 'Enter') || event.repeat) return
        event.preventDefault()
        begin()
      }}
      onKeyUp={(event) => {
        if (event.key !== ' ' && event.key !== 'Enter') return
        event.preventDefault()
        cancel()
      }}
      onBlur={cancel}
      onContextMenu={(event) => event.preventDefault()}
      style={{
        ...bare,
        ...ui13,
        flex: 'none',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        fontWeight: pill ? 500 : 400,
        color: text,
        cursor: inactive ? 'default' : 'pointer',
        ['--bf-hold-ms' as string]: `${HOLD_MS}ms`,
        ...(pill
          ? { width: '100%', height: 36, borderRadius: 18, background: holding || inactive ? C.hair : C.accent }
          : { height: 20 })
      }}
    >
      {pill && <span className="bf-hold-fill" aria-hidden />}
      <span className="bf-hold-label">{busy ? busyLabel : holding ? holdingLabel : label}</span>
    </button>
  )
}

/** The raised surface behind title, description and message fields. */
export const raised: CSSProperties = { background: C.sidebar, boxSizing: 'border-box', width: '100%' }

export function SectionHead({ label, meta, action }: { label: string; meta?: string; action?: ReactNode }) {
  return (
    <div style={{ ...between, height: 20, flexShrink: 0 }}>
      <span style={caps}>{label}</span>
      {action ?? (meta && <span style={{ fontSize: 12, lineHeight: '16px', color: C.faint }}>{meta}</span>)}
    </div>
  )
}

/** "chat/" in faint, "Turn.tsx" in full. */
export function PathLabel({ path, color }: { path: string; color: string }) {
  const slash = path.lastIndexOf('/') + 1
  return (
    <span title={path} style={{ ...mono12, flex: 1, minWidth: 0, color, ...ELLIPSIS }}>
      <span style={{ color: C.faint }}>{path.slice(0, slash)}</span>
      {path.slice(slash)}
    </span>
  )
}
