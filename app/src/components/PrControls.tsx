import type { PrCheck, PrCheckState } from '@shared/types'
import { budgetChoices } from '@shared/pr-babysit'
import { C, BARE_BUTTON, ELLIPSIS } from '../theme'
import { StatusGlyph as SharedStatusGlyph } from './icons'

export function StatusGlyph({ state }: { state: PrCheckState | 'conflict' }) {
  const status =
    state === 'pending' ? 'running' : state === 'passed' ? 'pass' : state === 'failed' || state === 'conflict' ? 'fail' : 'cancelled'
  return <SharedStatusGlyph status={status} speed="0.8s" />
}
const CHECK_TEXT: Record<PrCheckState, string> = {
  passed: 'Passed',
  failed: 'Failed',
  pending: 'Running',
  skipped: 'Skipped',
  neutral: 'Neutral'
}
export function ChecksList({ checks, compact = false }: { checks: PrCheck[]; compact?: boolean }) {
  return (
    <div>
      {checks.map((check, index) => (
        <div
          key={check.name}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: compact ? 10 : 12,
            height: compact ? 26 : 36,
            borderTop: !compact && index ? '1px solid ' + C.hair : undefined
          }}
        >
          <StatusGlyph state={check.state} />
          <span
            title={check.name}
            style={{ fontSize: compact ? 12 : 13, lineHeight: '20px', flex: 1, minWidth: 0, color: C.text, ...ELLIPSIS }}
          >
            {check.name}
            {!compact && check.required && <span style={{ color: C.faint }}> · required</span>}
          </span>
          <span style={{ fontSize: 12, lineHeight: '16px', color: compact && check.state === 'failed' ? C.red : C.textMuted }}>
            {compact && check.state === 'pending' ? 'Pending' : CHECK_TEXT[check.state]}
          </span>
        </div>
      ))}
    </div>
  )
}

export function FixBudget({
  preferred,
  budget,
  setBudget,
  label = 'Fixes before it asks you'
}: {
  preferred: number
  budget: number
  setBudget: (n: number) => void
  label?: string
}) {
  return (
    <div role="radiogroup" aria-label={label} style={{ display: 'flex', gap: 12 }}>
      {budgetChoices(preferred).map((n) => (
        <button
          key={n}
          type="button"
          role="radio"
          aria-checked={budget === n}
          className="bf-focus bf-link-btn"
          onClick={() => setBudget(n)}
          style={{
            ...BARE_BUTTON,
            fontSize: 13,
            lineHeight: '20px',
            cursor: 'pointer',
            color: budget === n ? C.text : C.faint,
            textDecoration: budget === n ? 'underline' : 'none',
            textDecorationColor: C.accent,
            textUnderlineOffset: 4
          }}
        >
          {n}
        </button>
      ))}
    </div>
  )
}

export function Check({
  on,
  label,
  onChange,
  disabled = false,
  hint
}: {
  on: boolean
  label: string
  onChange: (on: boolean) => void
  disabled?: boolean
  hint?: string
}) {
  return (
    <label
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        height: 20,
        cursor: disabled ? 'default' : 'pointer',
        fontSize: 13,
        lineHeight: '20px',
        color: disabled ? C.faint : on ? C.text : C.textMuted
      }}
    >
      <input
        type="checkbox"
        className="bf-focus"
        disabled={disabled}
        checked={!disabled && on}
        onChange={(e) => onChange(e.target.checked)}
        style={{ width: 14, height: 14, margin: 0, accentColor: C.accent, cursor: 'inherit' }}
      />
      <span style={{ flex: 1 }}>{label}</span>
      {hint && <span style={{ fontSize: 12, color: C.faint }}>{hint}</span>}
    </label>
  )
}
