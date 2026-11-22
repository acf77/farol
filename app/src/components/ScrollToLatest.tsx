import { C } from '../theme'
import { ArrowDownIcon } from './icons'

export default function ScrollToLatest({ visible, onClick }: { visible: boolean; onClick: () => void }) {
  if (!visible) return null
  return (
    <button
      type="button"
      className="bf-focus"
      onClick={onClick}
      title="Jump to latest"
      aria-label="New messages"
      style={{
        position: 'absolute',
        left: '50%',
        bottom: 14,
        transform: 'translateX(-50%)',
        zIndex: 5,
        height: 32,
        padding: '0 14px 0 12px',
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        borderRadius: 16,
        border: 'none',
        background: C.panel,
        color: C.text,
        fontFamily: 'inherit',
        fontSize: 13,
        lineHeight: '20px',
        cursor: 'pointer'
      }}
    >
      <ArrowDownIcon size={16} />
      New messages
    </button>
  )
}
