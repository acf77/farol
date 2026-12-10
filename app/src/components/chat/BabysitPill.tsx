import { useEffect, useRef, useState } from 'react'
import type { BabysitWatch } from '@shared/pr-babysit'
import type { BabysitRead } from '@shared/pr-babysit-read'
import type { PrCheckState } from '@shared/types'
import { ago, babysitLine, fixesLabel, wokeOn, type BabysitLine } from '../../babysit'
import { BARE_BUTTON, C, ELLIPSIS, EYEBROW, MONO } from '../../theme'
import { BabysitGlyph } from '../BabysitParts'
import { ChevronDown, StatusGlyph } from '../icons'

export interface BabysitPillProps {
  watch: BabysitWatch
  read?: BabysitRead | undefined
  /** Why the last poll failed; it tries again on its own. */
  error?: string | undefined
  turnRunning: boolean
  onStop: () => void
  onKeepGoing: () => void
  onOpenChanges: () => void
}

const CHECK_WORD: Record<PrCheckState, string> = {
  pending: 'Running',
  passed: 'Passed',
  failed: 'Failed',
  skipped: 'Skipped',
  neutral: 'Neutral'
}

const checkGlyph = (state: PrCheckState) =>
  state === 'pending' ? 'running' : state === 'passed' ? 'pass' : state === 'failed' ? 'fail' : 'cancelled'

const textButton: React.CSSProperties = { ...BARE_BUTTON, flex: 'none', fontSize: 13, lineHeight: '20px', cursor: 'pointer' }

/** Failed first, then running, then the rest: what needs reading comes first. */
const ORDER: Record<PrCheckState, number> = { failed: 0, pending: 1, passed: 2, neutral: 3, skipped: 4 }

/**
 * The babysit pill: floats just above the chat input while the chat watches its pull request, and
 * one more turn after it stops. Open, a card above it shows the checks and what was held back.
 */
export function BabysitPill({ watch, read, error, turnRunning, onStop, onKeepGoing, onOpenChanges }: BabysitPillProps) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const line = babysitLine(watch, read, turnRunning)
  const watching = watch.state.status === 'watching'

  // Escape or a click elsewhere folds the card.
  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    const onDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false)
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('mousedown', onDown)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('mousedown', onDown)
    }
  }, [open])

  const checks = [...(read?.checks ?? [])].sort((a, b) => ORDER[a.state] - ORDER[b.state])
  const facts = [
    ...(watch.woke ? [`last woke ${ago(watch.woke.at)} ago on ${wokeOn(watch.woke)}`] : ['has not woken the agent yet']),
    ...(watch.checkedAt ? [`checked ${ago(watch.checkedAt)} ago`] : [])
  ]

  return (
    <div ref={rootRef} style={{ position: 'relative', alignSelf: 'flex-start', maxWidth: '100%', marginBottom: -4 }}>
      {open && (
        <div
          role="dialog"
          aria-label={`Babysitting #${watch.pr}`}
          style={{
            position: 'absolute',
            left: 0,
            bottom: 'calc(100% + 8px)',
            width: 440,
            maxWidth: 'calc(100vw - 64px)',
            boxSizing: 'border-box',
            padding: '14px 16px',
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
            background: C.sidebar,
            border: `1px solid ${C.hair}`,
            borderRadius: 14,
            boxShadow: '0 12px 32px rgb(0 0 0 / 0.4)'
          }}
        >
          <span style={EYEBROW}>
            {read ? `Checks · ${checks.filter((c) => c.state === 'passed').length} of ${checks.length} passed` : 'Checks'}
          </span>
          {checks.length > 0 ? (
            <div role="list" aria-label="Checks" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {checks.map((check) => (
                <div key={check.name} role="listitem" style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
                  <StatusGlyph status={checkGlyph(check.state)} />
                  <span title={check.name} style={{ ...ELLIPSIS, flex: 1, minWidth: 0, fontSize: 13, lineHeight: '20px', color: C.text }}>
                    {check.name}
                  </span>
                  <span style={{ flex: 'none', width: 64, textAlign: 'right', fontSize: 12, lineHeight: '16px', color: C.textMuted }}>{CHECK_WORD[check.state]}</span>
                </div>
              ))}
            </div>
          ) : (
            <span style={{ fontSize: 13, lineHeight: '20px', color: C.textMuted }}>{read ? 'No checks on its latest commit.' : 'Reading the pull request…'}</span>
          )}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingTop: 12, borderTop: `1px solid ${C.hair}`, fontSize: 12, fontWeight: 300, lineHeight: '16px' }}>
            <span style={{ color: C.textMuted }}>{`${fixesLabel(watch)} used · ${facts.join(' · ')}`}</span>
            {error && <span role="alert" style={{ color: C.textMuted }}>{`GitHub did not answer: ${error}. Trying again.`}</span>}
            {!!read?.untrusted && (
              <span style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
                <span style={{ flex: 1, color: C.faint }}>
                  {`${read.untrusted} comment${read.untrusted === 1 ? '' : 's'} from people without write access — not sent to the agent`}
                </span>
                {watch.url && (
                  <a href={watch.url} target="_blank" rel="noreferrer" className="bf-focus bf-chat-text-btn" style={{ flex: 'none', color: C.textMuted, textDecoration: 'none', fontWeight: 400 }}>
                    GitHub ↗
                  </a>
                )}
              </span>
            )}
            {watching && (
              <button type="button" className="bf-focus bf-chat-text-btn" onClick={onStop} style={{ ...textButton, alignSelf: 'flex-start', paddingTop: 6, color: C.red }}>
                Stop babysitting
              </button>
            )}
          </div>
        </div>
      )}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          height: 32,
          maxWidth: '100%',
          boxSizing: 'border-box',
          padding: '0 10px 0 8px',
          background: C.sidebar,
          border: `1px solid ${C.hair}`,
          borderRadius: 16,
          fontSize: 13,
          lineHeight: '20px'
        }}
      >
        <BabysitGlyph tone={line.tone} />
        <span role="status" style={{ ...ELLIPSIS, minWidth: 0 }}>
          <BabysitWords line={line} pr={watching || line.tone !== 'quiet' ? watch.pr : undefined} />
        </span>
        {line.action === 'keep-going' && (
          <button type="button" className="bf-focus bf-chat-text-btn" onClick={onKeepGoing} title="Watch again, with three more fixes" style={{ ...textButton, color: C.accent }}>
            Keep going
          </button>
        )}
        {line.action === 'open-changes' && (
          <button type="button" className="bf-focus bf-chat-text-btn" onClick={onOpenChanges} style={{ ...textButton, color: C.accent }}>
            Open Changes
          </button>
        )}
        {watching && <span style={{ flex: 'none', fontSize: 12, lineHeight: '16px', color: C.faint }}>{fixesLabel(watch)}</span>}
        <button
          type="button"
          className="bf-focus bf-icon-btn"
          aria-expanded={open}
          aria-label={open ? 'Hide babysitting details' : 'Show babysitting details'}
          onClick={() => setOpen((on) => !on)}
          style={{ ...BARE_BUTTON, flex: 'none', width: 20, height: 20, display: 'grid', placeItems: 'center', borderRadius: 6, cursor: 'pointer', color: C.textMuted }}
        >
          <ChevronDown size={14} style={{ transform: open ? undefined : 'rotate(180deg)' }} />
        </button>
      </div>
    </div>
  )
}

/** `#51  Checks running · 4 of 7`: the line's words, with the pull request number in mono when given. */
function BabysitWords({ line, pr }: { line: BabysitLine; pr?: number }) {
  return (
    <>
      {pr !== undefined && <span style={{ fontFamily: MONO, fontSize: 12, color: C.textMuted, marginRight: 10 }}>#{pr}</span>}
      <span style={{ color: C.text }}>{line.words}</span>
      {line.detail && <span style={{ color: C.textMuted, fontWeight: 300 }}>{` · ${line.detail}`}</span>}
    </>
  )
}
