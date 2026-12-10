import type { BabysitTone } from '../babysit'
import { C } from '../theme'
import { StatusGlyph } from './icons'

/** The 16px mark of a babysit line: the violet dot while it watches, then why it stopped. */
export function BabysitGlyph({ tone }: { tone: BabysitTone }) {
  if (tone === 'pass') return <StatusGlyph status="pass" />
  if (tone === 'quiet') return <StatusGlyph status="cancelled" />
  if (tone === 'amber') {
    return (
      <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden style={{ display: 'block', flex: 'none' }}>
        <circle cx="8" cy="8" r="5" fill="none" stroke={C.yellow} strokeWidth="1.25" />
      </svg>
    )
  }
  return (
    <span aria-hidden style={{ width: 16, height: 16, flex: 'none', display: 'grid', placeItems: 'center' }}>
      <span style={{ width: 6, height: 6, borderRadius: 3, background: C.accent }} />
    </span>
  )
}

/** The eye of babysitting: violet once it is on. */
export function BabysitEye({ on = false }: { on?: boolean }) {
  const stroke = on ? C.accent : C.textMuted
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden style={{ display: 'block', flex: 'none' }}>
      <path d="M1.75 8s2.4-4.25 6.25-4.25S14.25 8 14.25 8 11.85 12.25 8 12.25 1.75 8 1.75 8z" fill="none" stroke={stroke} strokeWidth="1.1" strokeLinejoin="round" />
      <circle cx="8" cy="8" r="2" fill="none" stroke={stroke} strokeWidth="1.1" />
    </svg>
  )
}
