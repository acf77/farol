import type { PendingMessage } from '../../types'
import { C } from '../../theme'

/** Messages typed while the agent works. They wait for the run to end, or "Send now" stops it. */
export function PendingMessages({
  pending,
  onSendNow,
  onRemove
}: {
  pending: PendingMessage[]
  onSendNow?: (id: string) => void
  onRemove?: (id: string) => void
}) {
  if (!pending.length) return null
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16, padding: '18px 20px 0' }}>
      {pending.map((item) => (
        <div
          key={item.id}
          style={{ display: 'flex', alignItems: 'center', gap: 16, paddingBottom: 16, borderBottom: `1px solid ${C.hair}` }}
        >
          <span style={{ flex: 'none', fontSize: 11, lineHeight: '16px', fontWeight: 500, letterSpacing: '0.06em', textTransform: 'uppercase', color: C.faint }}>Queued</span>
          <span
            title={item.text}
            style={{
              flex: 1,
              minWidth: 0,
              fontSize: 13,
              lineHeight: '20px',
              color: C.textMuted,
              overflow: 'hidden',
              display: '-webkit-box',
              WebkitLineClamp: 2,
              WebkitBoxOrient: 'vertical',
              overflowWrap: 'anywhere'
            }}
          >
            {item.text}
          </span>
          <button
            type="button"
            className="bf-focus"
            style={{ flex: 'none', padding: 0, border: 'none', background: 'transparent', color: C.text, fontFamily: 'inherit', fontSize: 13, lineHeight: '20px', cursor: 'pointer' }}
            onClick={() => onSendNow?.(item.id)}
          >
            Send now
          </button>
          <button
            type="button"
            className="bf-focus bf-chat-text-btn"
            style={{ flex: 'none', width: 20, height: 20, padding: 0, border: 'none', background: 'transparent', color: C.faint, cursor: 'pointer', display: 'grid', placeItems: 'center' }}
            aria-label="Remove pending message"
            title="Remove"
            onClick={() => onRemove?.(item.id)}
          >
            <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden>
              <path d="M3.5 3.5l7 7M10.5 3.5l-7 7" fill="none" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" />
            </svg>
          </button>
        </div>
      ))}
    </div>
  )
}
