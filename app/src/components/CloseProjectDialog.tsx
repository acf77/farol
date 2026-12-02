import { useEffect, useRef, useState } from 'react'
import { C, MONO } from '../theme'
import { Button } from './controls'

export interface RemoveResult {
  ok: boolean
  message: string
  /** Git refused because the folder has uncommitted changes. */
  dirty?: boolean
}

/** `/Users/me/work/x` reads as `~/work/x`; paths outside a home folder are left alone. */
export function tildify(path: string): string {
  return path.replace(/^(?:\/(?:Users|home)\/[^/]+|[A-Za-z]:[\\/]Users[\\/][^\\/]+)(?=[\\/]|$)/, '~')
}

/** Asks what to do when a chat row on the left is closed: keep the folder or delete it. */
export default function CloseProjectDialog({
  branch,
  path,
  canDelete,
  busy,
  onCancel,
  onClose,
  onDelete
}: {
  branch: string
  path: string
  /** False for the main checkout, which has no worktree folder to delete. */
  canDelete: boolean
  /** An agent is still working in this checkout. */
  busy: boolean
  onCancel: () => void
  onClose: () => void
  onDelete: (force: boolean) => Promise<RemoveResult>
}) {
  const cardRef = useRef<HTMLDivElement>(null)
  const [pending, setPending] = useState(false)
  const [failure, setFailure] = useState<RemoveResult | null>(null)

  useEffect(() => {
    const previousFocus = document.activeElement
    cardRef.current?.querySelector<HTMLButtonElement>('[data-autofocus]')?.focus({ preventScroll: true })
    return () => {
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) {
        previousFocus.focus({ preventScroll: true })
      }
    }
  }, [])

  const remove = async (force: boolean): Promise<void> => {
    setPending(true)
    const res = await onDelete(force).catch(
      (e: unknown): RemoveResult => ({ ok: false, message: e instanceof Error ? e.message : String(e) })
    )
    if (!res.ok) {
      setFailure(res)
      setPending(false)
    }
  }

  const keepFocusInside = (e: React.KeyboardEvent): void => {
    if (e.key === 'Escape') {
      e.preventDefault()
      if (!pending) onCancel()
      return
    }
    if (e.key !== 'Tab') return
    const buttons = cardRef.current?.querySelectorAll<HTMLElement>('button:not(:disabled)')
    if (!buttons?.length) return
    const first = buttons[0]!
    const last = buttons[buttons.length - 1]!
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault()
      last.focus()
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault()
      first.focus()
    }
  }

  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="close-project-title"
      aria-describedby="close-project-desc"
      onKeyDown={keepFocusInside}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !pending) onCancel()
      }}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 80,
        display: 'grid',
        placeItems: 'center',
        padding: 20,
        boxSizing: 'border-box',
        background: 'rgba(12, 12, 10, 0.55)',
        animation: 'bfOverlayIn 120ms ease-out'
      }}
    >
      <div
        ref={cardRef}
        style={{
          width: '100%',
          maxWidth: 380,
          boxSizing: 'border-box',
          padding: 24,
          display: 'flex',
          flexDirection: 'column',
          gap: 20,
          borderRadius: 14,
          background: C.panel,
          boxShadow: '0 12px 32px #00000080',
          animation: 'bfOverlayCardIn 140ms ease-out'
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div id="close-project-title" style={{ fontSize: 16, fontWeight: 500, lineHeight: '24px', color: C.text, overflowWrap: 'anywhere' }}>
            {`Close ${branch}?`}
          </div>
          <div id="close-project-desc" style={{ fontSize: 13, fontWeight: 300, lineHeight: '20px', color: C.textMuted }}>
            {canDelete ? (
              <>
                Closing keeps the worktree folder and its chat. Deleting removes the folder at{' '}
                <span style={{ fontFamily: MONO, fontSize: 12, color: C.text, overflowWrap: 'anywhere' }}>{tildify(path)}</span>. The
                branch stays.
              </>
            ) : (
              'Closing keeps the folder and its chat.'
            )}
            {busy && ' An agent is working here. Both choices stop it.'}
          </div>
        </div>
        {failure && (
          <div role="alert" style={{ fontSize: 13, fontWeight: 300, lineHeight: '20px', color: C.red, marginTop: -4 }}>
            {failure.dirty
              ? 'The folder has uncommitted changes. Force delete discards them.'
              : failure.message}
          </div>
        )}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: canDelete ? 'space-between' : 'flex-end', width: '100%' }}>
          {canDelete && (
            <Button
              variant="danger"
              disabled={pending}
              onClick={() => void remove(!!failure?.dirty)}
              style={{ padding: '0 8px', marginLeft: -8 }}
            >
              {failure?.dirty ? 'Force delete' : 'Delete worktree'}
            </Button>
          )}
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <Button variant="ghost" disabled={pending} onClick={onCancel} data-autofocus style={{ padding: '0 8px', color: C.textMuted }}>
              Cancel
            </Button>
            <Button variant="primary" size="md" disabled={pending} onClick={onClose}>
              Close
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}
