import { createContext, useContext, type ReactNode } from 'react'
import { C } from './theme'

/** Opens a project image or video beside the chat. Null where there is no pane for it, so its name stays text. */
export const OpenMediaContext = createContext<((path: string) => void) | null>(null)

export function MediaLink({ path, children }: { path: string; children: ReactNode }) {
  const open = useContext(OpenMediaContext)
  if (!open) return <>{children}</>
  return (
    <button
      type="button"
      className="bf-focus"
      title={`Open ${path}`}
      onClick={() => open(path)}
      style={{
        display: 'inline',
        padding: 0,
        border: 'none',
        background: 'transparent',
        color: C.accent,
        font: 'inherit',
        textAlign: 'left',
        textDecoration: 'underline',
        textUnderlineOffset: 3,
        overflowWrap: 'anywhere',
        cursor: 'pointer'
      }}
    >
      {children}
    </button>
  )
}
