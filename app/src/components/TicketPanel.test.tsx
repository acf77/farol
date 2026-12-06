/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { BoardOp, BoardResult, Ticket } from '@shared/board'
import TicketPanel from './TicketPanel'

afterEach(cleanup)

const ticket: Ticket = {
  id: 'T-12',
  title: 'Ask before moving a ticket out of Done',
  description: 'So a finished ticket is not reopened by a slip.',
  column: 'todo',
  priority: 'high',
  source: { chatId: 'chat-1', title: 'Board' },
  createdAt: Date.now() - 3_600_000,
  changedAt: Date.now() - 20 * 60_000
}

function mount(over: Partial<Ticket> = {}, result: BoardResult = { ok: true, board: { next: 13, tickets: [] }, changes: [] }) {
  const onApply = vi.fn(async (_ops: BoardOp[]) => result)
  const onClose = vi.fn()
  const onWorkInChat = vi.fn()
  render(<TicketPanel ticket={{ ...ticket, ...over }} onApply={onApply} onClose={onClose} onWorkInChat={onWorkInChat} />)
  return { onApply, onClose, onWorkInChat }
}

describe('TicketPanel', () => {
  it('shows the ticket and where it came from', () => {
    mount()
    expect(screen.getByText('T-12')).toBeTruthy()
    expect((screen.getByRole('textbox', { name: 'Title' }) as HTMLTextAreaElement).value).toBe(ticket.title)
    expect((screen.getByRole('combobox', { name: 'Column' }) as HTMLSelectElement).value).toBe('todo')
    expect(screen.getByRole('radio', { name: 'High' }).getAttribute('aria-checked')).toBe('true')
    expect(screen.getByText('From chat “Board” · changed 20m ago')).toBeTruthy()
  })

  it('moves, reprioritises and retitles the ticket', async () => {
    const { onApply } = mount()
    fireEvent.change(screen.getByRole('combobox', { name: 'Column' }), { target: { value: 'in_progress' } })
    expect(onApply).toHaveBeenLastCalledWith([{ op: 'move', id: 'T-12', column: 'in_progress' }])
    fireEvent.click(screen.getByRole('radio', { name: 'Low' }))
    expect(onApply).toHaveBeenLastCalledWith([{ op: 'update', id: 'T-12', priority: 'low' }])

    const title = screen.getByRole('textbox', { name: 'Title' })
    fireEvent.focus(title)
    fireEvent.change(title, { target: { value: 'Ask first' } })
    fireEvent.blur(title)
    await waitFor(() => expect(onApply).toHaveBeenLastCalledWith([{ op: 'update', id: 'T-12', title: 'Ask first' }]))
  })

  it('keeps the title when it is emptied or the edit is cancelled', () => {
    const { onApply } = mount()
    const title = screen.getByRole('textbox', { name: 'Title' }) as HTMLTextAreaElement
    fireEvent.focus(title)
    fireEvent.change(title, { target: { value: '   ' } })
    fireEvent.blur(title)
    expect(title.value).toBe(ticket.title)

    fireEvent.focus(title)
    fireEvent.change(title, { target: { value: 'Something else' } })
    fireEvent.keyDown(title, { key: 'Escape' })
    fireEvent.blur(title)
    expect(title.value).toBe(ticket.title)
    expect(onApply).not.toHaveBeenCalled()
  })

  it('asks once before deleting, and Keep leaves the ticket', () => {
    const { onApply } = mount()
    fireEvent.click(screen.getByRole('button', { name: 'Delete ticket' }))
    expect(screen.getByRole('group', { name: 'Delete T-12' }).textContent).toContain('The agent will no longer see it.')
    fireEvent.click(screen.getByRole('button', { name: 'Keep' }))
    expect(onApply).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Delete ticket' }))
    fireEvent.click(screen.getByRole('button', { name: 'Delete ticket' }))
    expect(onApply).toHaveBeenCalledWith([{ op: 'remove', id: 'T-12' }])
  })

  it('hands the ticket to Chat, closes, and says why a change was refused', async () => {
    const { onWorkInChat, onClose } = mount({}, { ok: false, error: 'No ticket T-12.' })
    fireEvent.click(screen.getByRole('button', { name: 'Work on this in Chat' }))
    expect(onWorkInChat).toHaveBeenCalledWith(expect.objectContaining({ id: 'T-12' }))
    fireEvent.click(screen.getByRole('radio', { name: 'Medium' }))
    expect((await screen.findByRole('alert')).textContent).toBe('Not changed: No ticket T-12.')
    fireEvent.click(screen.getByRole('button', { name: 'Close ticket' }))
    expect(onClose).toHaveBeenCalled()
  })
})
