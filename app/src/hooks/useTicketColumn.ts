import { useCallback, useEffect, useState } from 'react'
import type { Board, Ticket } from '@shared/board'

/** What the board opens in the right column: a ticket, or the GitHub import panel. Both close with the board. */
export function useTicketColumn(board: Board, boardOnScreen: boolean) {
  const [ticketId, setTicketId] = useState<string | null>(null)
  const [importOpen, setImportOpen] = useState(false)

  useEffect(() => {
    if (!boardOnScreen) {
      setTicketId(null)
      setImportOpen(false)
    }
  }, [boardOnScreen])

  const openTicket: Ticket | null = ticketId ? (board.tickets.find((t) => t.id === ticketId) ?? null) : null
  const selectTicket = useCallback((id: string | null) => {
    setTicketId(id)
    if (id) setImportOpen(false)
  }, [])
  const closeTicket = useCallback(() => setTicketId(null), [])
  const closeImport = useCallback(() => setImportOpen(false), [])
  const toggleImport = useCallback(() => {
    setTicketId(null)
    setImportOpen((open) => !open)
  }, [])

  /** The open ticket's id while it is linked to a GitHub issue. */
  const openIssueTicketId = openTicket?.issue ? openTicket.id : null

  return { openTicket, openIssueTicketId, importing: importOpen && boardOnScreen, selectTicket, closeTicket, closeImport, toggleImport }
}
