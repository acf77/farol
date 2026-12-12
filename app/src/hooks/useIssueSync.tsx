import { useEffect, useRef, useState } from 'react'
import type { Board } from '@shared/board'
import { BARE_BUTTON, C } from '../theme'

const button = { ...BARE_BUTTON, color: C.accent, fontSize: 12, cursor: 'pointer' }

export function useIssueSync(path: string, board: Board, visible: boolean, openId: string | null) {
  const linked = board.tickets.some((ticket) => ticket.issue)
  const [failure, setFailure] = useState('')
  const [refreshError, setRefreshError] = useState('')
  const [busy, setBusy] = useState(false)
  const [offers, setOffers] = useState<string[]>([])
  const previous = useRef(board)
  const [closing, setClosing] = useState(false)
  const [closeError, setCloseError] = useState('')
  const [retry, setRetry] = useState(0)

  useEffect(() => {
    const before = new Map(previous.current.tickets.map((ticket) => [ticket.id, ticket]))
    previous.current = board
    const eligible = new Set<string>()
    const newlyDone: string[] = []
    for (const ticket of board.tickets) {
      if (ticket.column !== 'done' || ticket.issue?.state !== 'open') continue
      eligible.add(ticket.id)
      const old = before.get(ticket.id)
      if (old?.issue?.number === ticket.issue.number && old.column !== 'done') newlyDone.push(ticket.id)
    }
    setOffers((ids) => {
      if (!newlyDone.length && ids.every((id) => eligible.has(id))) return ids
      return [...ids.filter((id) => eligible.has(id)), ...newlyDone]
    })
  }, [board])

  useEffect(() => {
    if (!visible || !linked) return
    let live = true
    let running = false
    async function sync() {
      if (running) return
      running = true
      setBusy(true)
      const result = await window.farol.board.syncIssues(path).catch(() => null)
      running = false
      if (!live) return
      setFailure(result?.ok ? '' : result?.message ?? 'Could not sync GitHub issues.')
      setBusy(false)
    }
    const run = () => void sync()
    run()
    const timer = window.setInterval(run, 120_000)
    window.addEventListener('focus', run)
    return () => {
      live = false
      window.clearInterval(timer)
      window.removeEventListener('focus', run)
    }
  }, [path, visible, linked, retry])

  useEffect(() => {
    setRefreshError('')
    if (!visible || !openId) return
    let live = true
    void window.farol.board.refreshIssue(path, openId).then((result) => {
      if (live && !result.ok) setRefreshError(result.message)
    }, () => {
      if (live) setRefreshError('Could not refresh the selected issue.')
    })
    return () => { live = false }
  }, [path, visible, openId, retry])

  const ticket = board.tickets.find((t) => t.id === offers[0])
  function dismiss(id: string) {
    setOffers((ids) => ids.filter((item) => item !== id))
    setCloseError('')
  }
  async function close() {
    if (!ticket?.issue || closing) return
    setClosing(true)
    const result = await window.farol.board.issueAction(path, ticket.id, { kind: 'close', number: ticket.issue.number }).catch(() => null)
    if (result?.ok) dismiss(ticket.id)
    else setCloseError(result?.message ?? 'Could not close the issue.')
    setClosing(false)
  }

  if (!linked) return null
  const at = board.github?.syncedAt
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12, fontSize: 12, color: C.textMuted, padding: '4px 0' }}>
      <span role="status">{at ? `GitHub synced ${new Date(at).toLocaleString()}` : 'GitHub issues'}</span>
      {(failure || refreshError) && <span role="alert" style={{ color: C.red }}>{failure || refreshError}</span>}
      <button type="button" style={button} disabled={busy} onClick={() => setRetry((n) => n + 1)}>{busy ? 'Syncing…' : failure || refreshError ? 'Retry' : 'Sync now'}</button>
      {ticket?.issue?.state === 'open' && ticket.column === 'done' && (
        <>
          <span>{ticket.id} is done. Close #{ticket.issue.number} on GitHub too?</span>
          <button type="button" style={button} disabled={closing} onClick={() => dismiss(ticket.id)}>Leave open</button>
          <button type="button" style={button} disabled={closing} onClick={() => void close()}>Close issue…</button>
          {closeError && <span role="alert" style={{ color: C.red }}>{closeError}</span>}
        </>
      )}
    </div>
  )
}
