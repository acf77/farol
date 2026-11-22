import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { formatBytes, type AttributedProc, type ProcSnapshot, type WorktreeUsage } from '@shared/proc'
import { C, MONO, UI, ELLIPSIS } from '../theme'

const api = window.farol

const POPOVER_WIDTH = 300
const POPOVER_ROWS = 4
/** How long the pointer may leave the figure or the popover before the popover closes. */
const LEAVE_DELAY_MS = 180

export function useProcSnapshot(): ProcSnapshot | null {
  const [snapshot, setSnapshot] = useState<ProcSnapshot | null>(null)
  useEffect(() => {
    let live = true
    void api.proc.snapshot().then((s) => live && setSnapshot(s))
    const off = api.proc.onSnapshot(setSnapshot)
    return () => {
      live = false
      off()
    }
  }, [])
  return snapshot
}

/** Which worktree's popover is open. It opens on hover and closes a moment after the pointer leaves. */
export function useMemoryHover() {
  const [view, setView] = useState<{ path: string; anchor: HTMLElement } | null>(null)
  const timer = useRef<number | undefined>(undefined)
  const cancel = useCallback(() => window.clearTimeout(timer.current), [])
  const open = useCallback(
    (path: string, anchor: HTMLElement) => {
      cancel()
      setView({ path, anchor })
    },
    [cancel]
  )
  const close = useCallback(() => {
    cancel()
    setView(null)
  }, [cancel])
  const leave = useCallback(() => {
    cancel()
    timer.current = window.setTimeout(() => setView(null), LEAVE_DELAY_MS)
  }, [cancel])
  useEffect(() => cancel, [cancel])
  return { view, open, close, leave, cancel }
}

/** "1.2 GB", with a leading ≈ when the number is RSS and not the physical footprint. */
export const memoryFigure = (bytes: number, snapshot: ProcSnapshot): string =>
  `${snapshot.approximate ? '≈' : ''}${formatBytes(bytes)}`

const figureStyle: React.CSSProperties = {
  border: 0,
  background: 'transparent',
  padding: 0,
  borderRadius: 4,
  fontFamily: MONO,
  fontSize: 11,
  lineHeight: '16px',
  cursor: 'default'
}

/** A row's memory figure. Hover it for details. */
export function MemoryChip({
  usage,
  snapshot,
  color,
  onOpen,
  onLeave
}: {
  usage: WorktreeUsage
  snapshot: ProcSnapshot
  color: string
  onOpen: (anchor: HTMLElement) => void
  onLeave: () => void
}) {
  const label = `Agent memory ${memoryFigure(usage.footprint, snapshot)}${usage.leftoverSummary ? `. ${usage.leftoverSummary}` : ''}`
  return (
    <button
      type="button"
      className="bf-focus bf-mem-chip"
      aria-label={label}
      style={{ ...figureStyle, color }}
      onMouseEnter={(e) => onOpen(e.currentTarget)}
      onMouseLeave={onLeave}
      onFocus={(e) => onOpen(e.currentTarget)}
      onBlur={onLeave}
      onClick={(e) => {
        e.stopPropagation()
        onOpen(e.currentTarget)
      }}
    >
      {memoryFigure(usage.footprint, snapshot)}
    </button>
  )
}

function outcome(results: Awaited<ReturnType<typeof api.proc.kill>>[]): string {
  const refused = results.find((r) => !r.ok)
  if (refused) return refused.message ?? 'Could not stop it.'
  const stopped = results.reduce((n, r) => n + r.terminated + r.killed, 0)
  return `Stopped ${stopped}.`
}

const textStyle: React.CSSProperties = { fontFamily: UI, fontSize: 13, lineHeight: '20px' }

function StopGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden style={{ display: 'block' }}>
      <path d="M4 4l6 6M10 4l-6 6" fill="none" stroke={C.textMuted} strokeWidth="1.1" strokeLinecap="round" />
    </svg>
  )
}

/** The biggest processes of this worktree's agents, and a way to stop what a finished session left. Short on purpose. */
export function MemoryPopover({
  title,
  usage,
  snapshot,
  anchor,
  onClose,
  onEnter,
  onLeave
}: {
  title: string
  usage: WorktreeUsage
  snapshot: ProcSnapshot
  anchor: HTMLElement
  onClose: () => void
  onEnter: () => void
  onLeave: () => void
}) {
  const ports = useSessionPorts(usage)
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)

  const procs = useMemo(() => usage.sessions.flatMap((s) => s.procs).filter((p) => p.isRoot).sort((a, b) => b.footprint - a.footprint), [usage])
  const leftovers = usage.sessions.flatMap((s) => s.leftovers.filter((p) => p.owned))
  const working = new Set(usage.sessions.filter((s) => s.state === 'working').map((s) => s.sessionId))
  const shown = procs.slice(0, POPOVER_ROWS)

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  const rect = anchor.getBoundingClientRect()
  const left = Math.max(8, Math.min(rect.right + 8, window.innerWidth - POPOVER_WIDTH - 8))
  const top = Math.max(8, Math.min(rect.top - 6, window.innerHeight - 260))

  const stop = async (jobs: Promise<Awaited<ReturnType<typeof api.proc.kill>>>[]): Promise<void> => {
    setBusy(true)
    setConfirm(false)
    setNote(outcome(await Promise.all(jobs)))
    setBusy(false)
  }
  const killLeftovers = (): Promise<void> =>
    stop(usage.sessions.filter((s) => s.leftovers.some((p) => p.owned)).map((s) => api.proc.kill(s.sessionId)))
  const killOne = (p: AttributedProc): Promise<void> => stop([api.proc.kill(p.sessionId, p.pid)])
  const names = [...new Set(leftovers.map((p) => p.label))]
  const plain = (color: string): React.CSSProperties => ({ ...textStyle, color, border: 0, background: 'transparent', padding: 0, cursor: 'pointer' })

  return createPortal(
    <div
      role="dialog"
      aria-label="Agent memory"
      className="bf-mem-pop"
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
      style={{
        position: 'fixed',
        left,
        top,
        width: POPOVER_WIDTH,
        zIndex: 200,
        boxSizing: 'border-box',
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
        padding: 16,
        background: C.panel,
        borderRadius: 12,
        boxShadow: '0 12px 32px #00000080',
        color: C.text,
        fontFamily: UI
      }}
    >
      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 12 }}>
        <span title={usage.worktree} style={{ ...textStyle, fontWeight: 500, color: C.text, minWidth: 0, ...ELLIPSIS }}>{title}</span>
        <span style={{ fontFamily: MONO, fontSize: 12, lineHeight: '16px', color: C.textMuted, flex: 'none' }}>{memoryFigure(usage.footprint, snapshot)}</span>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column' }}>
        {shown.map((p, index) => {
          const protectedRoot = p.isRoot && working.has(p.sessionId)
          const label = p.isRoot ? 'agent' : p.label
          return (
            <div key={p.pid} style={{ display: 'flex', alignItems: 'center', gap: 12, height: 32, borderTop: index ? `1px solid ${C.hair}` : 'none' }}>
              <span title={label} style={{ ...textStyle, flex: 1, minWidth: 0, color: p.isRoot ? C.text : C.textMuted, ...ELLIPSIS }}>
                {label}
                {(ports[p.pid] ?? []).map((n) => (
                  <span key={n} style={{ color: C.faint, fontFamily: MONO, fontSize: 11 }}>{` :${n}`}</span>
                ))}
                {p.via === 'cwd' && !p.owned && <span style={{ color: C.faint }}> folder</span>}
              </span>
              <span style={{ fontFamily: MONO, fontSize: 11, lineHeight: '16px', color: C.textMuted }}>{formatBytes(p.footprint)}</span>
              <button
                type="button"
                className="bf-focus bf-icon-btn"
                disabled={busy || protectedRoot}
                title={protectedRoot ? 'The agent is working' : `Stop ${label}`}
                aria-label={`Stop ${label} ${p.pid}`}
                onClick={() => void killOne(p)}
                style={{ width: 20, height: 20, flex: 'none', display: 'grid', placeItems: 'center', border: 0, borderRadius: 5, background: 'transparent', padding: 0, cursor: 'pointer', opacity: protectedRoot ? 0.3 : 1 }}
              >
                <StopGlyph />
              </button>
            </div>
          )
        })}
        {procs.length > shown.length && <div style={{ fontSize: 12, lineHeight: '16px', color: C.faint, paddingTop: 4 }}>+{procs.length - shown.length} more</div>}
      </div>

      {(!!leftovers.length || note || busy) && (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, paddingTop: 12, borderTop: `1px solid ${C.hair}` }}>
          {busy || note ? (
            <span style={{ ...textStyle, color: C.textMuted }}>{busy ? 'Stopping…' : note}</span>
          ) : confirm ? (
            <>
              <span style={{ ...textStyle, flex: 1, minWidth: 0, color: C.text, ...ELLIPSIS }} title={names.join(', ')}>
                Stop {names.slice(0, 2).join(', ')}
                {names.length > 2 ? '…' : ''}?
              </span>
              <button type="button" className="bf-focus" onClick={() => setConfirm(false)} style={plain(C.textMuted)}>No</button>
              <button type="button" className="bf-focus" onClick={() => void killLeftovers()} style={{ ...plain(C.text), fontWeight: 500 }}>Stop</button>
            </>
          ) : (
            <>
              <span style={{ ...textStyle, fontWeight: 300, color: C.yellow }}>{leftovers.length} left running from an earlier run</span>
              <button type="button" className="bf-focus" onClick={() => setConfirm(true)} style={{ ...plain(C.text), fontWeight: 500 }}>Stop</button>
            </>
          )}
        </div>
      )}
    </div>,
    document.body
  )
}

/** Listening ports by pid, read when the popover opens and when its set of processes changes. */
function useSessionPorts(usage: WorktreeUsage): Record<number, number[]> {
  const [ports, setPorts] = useState<Record<number, number[]>>({})
  const sessionKey = usage.sessions.map((s) => s.sessionId).join()
  const pidKey = usage.sessions.flatMap((s) => s.procs.map((p) => p.pid)).join()
  useEffect(() => {
    let live = true
    const ids = sessionKey.split(',').filter(Boolean)
    void Promise.all(ids.map((id) => api.proc.ports(id))).then((all) => {
      if (live && pidKey) setPorts(Object.assign({}, ...all) as Record<number, number[]>)
    })
    return () => {
      live = false
    }
  }, [sessionKey, pidKey])
  return ports
}
