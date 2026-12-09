/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { applyBoardOps, emptyBoard, type Board, type BoardOp, type BoardResult } from '@shared/board'
import BoardPane from './BoardPane'

afterEach(cleanup)

const chat = { chatId: 'chat-1', title: 'Board' }

function seeded(): Board {
  const result = applyBoardOps(
    emptyBoard(),
    [
      { op: 'add', title: 'Remember the filter', column: 'backlog', priority: 'low' },
      { op: 'add', title: 'Ask before reopening', column: 'todo', priority: 'high' },
      { op: 'add', title: 'Add the board surface', column: 'in_progress' }
    ],
    { kind: 'agent', chat, branch: 'feat/board' },
    Date.now()
  )
  if (!result.ok) throw new Error(result.error)
  return result.board
}

function mount(board: Board, over: Partial<React.ComponentProps<typeof BoardPane>> = {}) {
  const onApply = vi.fn(async (ops: BoardOp[]): Promise<BoardResult> => applyBoardOps(board, ops, { kind: 'developer' }, Date.now()))
  const onSelect = vi.fn()
  const onWorkInChat = vi.fn()
  render(
    <BoardPane
      repoName="farol"
      board={board}
      loaded
      error={null}
      checkouts={3}
      selectedId={null}
      liveChats={new Set(['chat-1'])}
      onSelect={onSelect}
      onApply={onApply}
      onWorkInChat={onWorkInChat}
      {...over}
    />
  )
  return { onApply, onSelect, onWorkInChat }
}

const column = (name: string) => screen.getByRole('group', { name })

describe('BoardPane', () => {
  it('shows each ticket in its column, with counts and what the agent is doing', () => {
    mount(seeded())
    expect(screen.getByText('3 tickets · shared by 3 checkouts')).toBeTruthy()
    expect(within(column('Backlog')).getByText('Remember the filter')).toBeTruthy()
    expect(within(column('To do')).getByText('Ask before reopening')).toBeTruthy()
    const working = within(column('In progress'))
    expect(working.getByText('Agent working')).toBeTruthy()
    expect(working.getByText('feat/board')).toBeTruthy()
    expect(within(column('Done')).getByText('0')).toBeTruthy()
  })

  it('opens a ticket on click and hands it to Chat from its hover action', () => {
    const { onSelect, onWorkInChat } = mount(seeded())
    fireEvent.click(screen.getByRole('button', { name: 'T-2: Ask before reopening' }))
    expect(onSelect).toHaveBeenLastCalledWith('T-2')
    fireEvent.click(screen.getByRole('button', { name: 'Work on T-2 in Chat' }))
    expect(onWorkInChat).toHaveBeenCalledWith(expect.objectContaining({ id: 'T-2' }))
    expect(onSelect).toHaveBeenCalledTimes(1)
  })

  it('closes the open ticket when its card is clicked again', () => {
    const { onSelect } = mount(seeded(), { selectedId: 'T-2' })
    const card = screen.getByRole('button', { name: 'T-2: Ask before reopening' })
    expect(card.getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(card)
    expect(onSelect).toHaveBeenLastCalledWith(null)
  })

  it('adds a ticket to a column from its +, and stays open for the next', async () => {
    const { onApply } = mount(seeded())
    fireEvent.click(screen.getByRole('button', { name: 'Add a ticket to Backlog' }))
    const field = within(column('Backlog')).getByRole('textbox', { name: 'Ticket title' })
    fireEvent.change(field, { target: { value: '  Retry   after sign-in ' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    await waitFor(() => expect(onApply).toHaveBeenCalledWith([{ op: 'add', title: 'Retry after sign-in', column: 'backlog' }]))
    await waitFor(() => expect((field as HTMLTextAreaElement).value).toBe(''))
    fireEvent.keyDown(field, { key: 'Escape' })
    expect(within(column('Backlog')).queryByRole('textbox')).toBeNull()
  })

  it('says why a change was refused', async () => {
    mount(seeded(), { onApply: vi.fn(async () => ({ ok: false as const, error: 'The board holds at most 500 tickets.' })) })
    fireEvent.click(screen.getByRole('button', { name: 'New ticket' }))
    const field = within(column('To do')).getByRole('textbox', { name: 'Ticket title' })
    fireEvent.change(field, { target: { value: 'One more' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    expect((await screen.findByRole('alert')).textContent).toContain('Board not changed: The board holds at most 500 tickets.')
  })

  it('moves a dropped card to the column it lands in', async () => {
    const { onApply } = mount(seeded())
    const card = screen.getByRole('button', { name: 'T-1: Remember the filter' })
    const store = new Map<string, string>()
    const dataTransfer = { setData: (k: string, v: string) => store.set(k, v), getData: (k: string) => store.get(k) ?? '', effectAllowed: '', dropEffect: '' }
    fireEvent.dragStart(card, { dataTransfer })
    fireEvent.dragOver(column('Done'), { dataTransfer, clientY: 400 })
    fireEvent.drop(column('Done'), { dataTransfer, clientY: 400 })
    await waitFor(() => expect(onApply).toHaveBeenCalledWith([{ op: 'move', id: 'T-1', column: 'done' }]))
  })

  it('invites a first ticket on an empty board', () => {
    mount(emptyBoard())
    expect(screen.getByText('No tickets yet')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'New ticket' }))
    expect(within(column('To do')).getByRole('textbox', { name: 'Ticket title' })).toBeTruthy()
  })

  it('narrows to this worktree’s tickets from the header toggle, and adds there', async () => {
    const board = seeded()
    const onFilter = vi.fn()
    const { onApply } = mount(board, { branch: 'feat/board', filter: 'worktree', onFilter })
    expect(screen.getByRole('radio', { name: 'This worktree' }).getAttribute('aria-checked')).toBe('true')
    expect(screen.getByText(/1 of 3 tickets/)).toBeTruthy()
    expect(screen.getByText('Add the board surface')).toBeTruthy()
    expect(screen.queryByText('Ask before reopening')).toBeNull()

    fireEvent.click(screen.getByRole('radio', { name: 'All' }))
    expect(onFilter).toHaveBeenCalledWith('all')

    fireEvent.click(within(column('To do')).getByRole('button', { name: 'Add a ticket to To do' }))
    const field = within(column('To do')).getByRole('textbox', { name: 'Ticket title' })
    fireEvent.change(field, { target: { value: 'Keep the toggle' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    await waitFor(() => expect(onApply).toHaveBeenCalledWith([{ op: 'add', title: 'Keep the toggle', column: 'todo', branch: 'feat/board' }]))
  })

  it('shows a linked ticket’s issue on its card, and opens the import panel from the header', () => {
    const board = seeded()
    const linked: Board = {
      ...board,
      github: { owner: 'lighthouse', repo: 'farol' },
      tickets: board.tickets.map((t, i) => (i === 0 ? { ...t, issue: { number: 142, url: 'https://github.com/lighthouse/farol/issues/142', state: 'open' as const, syncedAt: 0 } } : t))
    }
    const onImportIssues = vi.fn()
    mount(linked, { onImportIssues, importing: true })
    expect(within(column('Backlog')).getByTitle('GitHub issue #142').textContent).toBe('#142')
    const button = screen.getByRole('button', { name: 'Import issues' })
    expect(button.getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(button)
    expect(onImportIssues).toHaveBeenCalled()
  })

  it('offers issues on an empty board, and no import outside a repository', () => {
    const onImportIssues = vi.fn()
    mount(emptyBoard(), { onImportIssues })
    fireEvent.click(screen.getByRole('button', { name: 'Import issues from GitHub' }))
    expect(onImportIssues).toHaveBeenCalled()
    cleanup()
    mount(seeded())
    expect(screen.queryByRole('button', { name: 'Import issues' })).toBeNull()
  })
})

