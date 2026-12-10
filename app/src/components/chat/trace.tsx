import { C, MONO, ELLIPSIS } from '../../theme'

/**
 * Trace, ported from shadcn/ui to inline styles: one step of agent work as a
 * quiet line, optionally expandable to show what the step touched.
 */
export function TraceLine({
  icon,
  title,
  description,
  status
}: {
  icon: React.ReactNode
  title: string
  description?: string
  status?: 'running' | 'error' | 'pending'
}) {
  return (
    <span
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 9,
        minWidth: 0,
        color: status === 'error' ? C.red : undefined,
        opacity: status === 'pending' ? 0.6 : undefined
      }}
    >
      <span aria-hidden style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', width: 10, flex: 'none' }}>
        {icon}
      </span>
      <span className={status === 'running' ? 'bf-shimmer' : undefined} style={{ flex: 'none', fontFamily: MONO, fontSize: 11.5 }}>
        {title}
      </span>
      {description && (
        <span style={{ flex: 1, minWidth: 0, fontFamily: MONO, fontSize: 11, color: C.faint, ...ELLIPSIS }}>{description}</span>
      )}
    </span>
  )
}
