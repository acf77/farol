/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { BoardOp, BoardResult, Ticket } from '@shared/board'
import TicketPanel, { type TicketWorktree } from './TicketPanel'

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

function mount(
  over: Partial<Ticket> = {},
  result: BoardResult = { ok: true, board: { next: 13, tickets: [] }, changes: [] },
  worktree?: TicketWorktree
) {
  const onApply = vi.fn(async (_ops: BoardOp[]) => result)
  const onClose = vi.fn()
  const onWorkInChat = vi.fn()
  render(<TicketPanel ticket={{ ...ticket, ...over }} onApply={onApply} onClose={onClose} onWorkInChat={onWorkInChat} worktree={worktree} />)
  return { onApply, onClose, onWorkInChat }
}

function worktree(over: Partial<TicketWorktree> = {}): TicketWorktree {
  return { place: 'none', base: 'feat/subagents', onStart: vi.fn(async () => null), onOpen: vi.fn(), ...over }
}

describe('TicketPanel', () => {
  it('sends only the selected issue action and shows a refused link', async () => {
    const onIssue = vi.fn().mockResolvedValue({ ok: false, message: 'Already linked to T-1.' })
    render(<TicketPanel ticket={ticket} onApply={vi.fn()} onClose={vi.fn()} onWorkInChat={vi.fn()} onIssue={onIssue} />)
    const link = screen.getByRole('button', { name: 'Link issue…' })
    fireEvent.click(link)
    expect(onIssue).not.toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText('GitHub issue number'), { target: { value: '12' } })
    fireEvent.click(link)
    expect(onIssue).toHaveBeenCalledWith({ kind: 'link', number: 12 })
    expect(await screen.findByText(/Already linked/)).toBeTruthy()
    fireEvent.click(screen.getByText('Create issue on GitHub…'))
    expect(onIssue).toHaveBeenLastCalledWith({ kind: 'create' })
    await waitFor(() => expect((link as HTMLButtonElement).disabled).toBe(false))
  })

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
    expect(screen.queryByRole('button', { name: 'Start in a new worktree' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Work on this in Chat' }))
    expect(onWorkInChat).toHaveBeenCalledWith(expect.objectContaining({ id: 'T-12' }))
    fireEvent.click(screen.getByRole('radio', { name: 'Medium' }))
    expect((await screen.findByRole('alert')).textContent).toBe('Not changed: No ticket T-12.')
    fireEvent.click(screen.getByRole('button', { name: 'Close ticket' }))
    expect(onClose).toHaveBeenCalled()
  })
})

describe('TicketPanel worktrees', () => {
  it('starts a ticket without a branch in a new worktree named after it', async () => {
    const tree = worktree()
    mount({}, undefined, tree)
    expect(screen.queryByText('Branch')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Start in a new worktree' }))

    const form = screen.getByRole('form', { name: 'New worktree' })
    const name = screen.getByRole('textbox', { name: 'Branch name' }) as HTMLInputElement
    expect(name.value).toBe('t-12-ask-before-moving')
    expect(form.textContent).toContain('From feat/subagents. Its chat gets T-12.')
    expect(screen.queryByRole('button', { name: 'Work on this in Chat' })).toBeNull()

    fireEvent.change(name, { target: { value: 't-12-ask-first' } })
    fireEvent.click(screen.getByRole('button', { name: 'Start worktree' }))
    expect(tree.onStart).toHaveBeenCalledWith(expect.objectContaining({ id: 'T-12' }), 't-12-ask-first')
    await waitFor(() => expect(screen.queryByRole('form', { name: 'New worktree' })).toBeNull())
  })

  it("says why git refused, keeps the form, and is busy while git works", async () => {
    let answer: (refusal: string | null) => void = () => {}
    const onStart = vi.fn(() => new Promise<string | null>((resolve) => (answer = resolve)))
    mount({}, undefined, worktree({ onStart }))
    fireEvent.click(screen.getByRole('button', { name: 'Start in a new worktree' }))
    fireEvent.click(screen.getByRole('button', { name: 'Start worktree' }))
    expect((screen.getByRole('button', { name: 'Starting…' }) as HTMLButtonElement).disabled).toBe(true)

    answer("fatal: 't-12-ask-before-moving' is already checked out")
    expect((await screen.findByRole('alert')).textContent).toBe("fatal: 't-12-ask-before-moving' is already checked out")
    expect(screen.getByRole('form', { name: 'New worktree' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Start worktree' })).toBeTruthy()
  })

  it('puts the footer back on Escape or Cancel', () => {
    mount({}, undefined, worktree())
    fireEvent.click(screen.getByRole('button', { name: 'Start in a new worktree' }))
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Branch name' }), { key: 'Escape' })
    expect(screen.queryByRole('form', { name: 'New worktree' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Start in a new worktree' }))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.getByRole('button', { name: 'Work on this in Chat' })).toBeTruthy()
  })

  it('works on a ticket of this branch here, with nothing to start', () => {
    mount({ branch: 'feat/subagents' }, undefined, worktree({ place: 'here' }))
    expect(screen.getByText('Branch')).toBeTruthy()
    expect(screen.getByText('feat/subagents')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Work on this in Chat' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Start in a new worktree' })).toBeNull()
  })

  it('opens the worktree that has the branch out, instead of working on it here', () => {
    const tree = worktree({ place: 'elsewhere' })
    mount({ branch: 't-12-ask-before-moving', column: 'in_progress' }, undefined, tree)
    expect(screen.queryByRole('button', { name: 'Work on this in Chat' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Start in a new worktree' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Open worktree' }))
    expect(tree.onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: 'T-12' }))
  })

  it('starts again on the same branch when its worktree is gone', () => {
    mount({ branch: 't-12-ask-first' }, undefined, worktree({ place: 'gone' }))
    fireEvent.click(screen.getByRole('button', { name: 'Start in a new worktree' }))
    expect((screen.getByRole('textbox', { name: 'Branch name' }) as HTMLInputElement).value).toBe('t-12-ask-first')
  })
})

describe('TicketPanel linked to an issue', () => {
  const issue = { number: 142, url: 'https://github.com/lighthouse/farol/issues/142', state: 'open' as const, syncedAt: Date.now() - 120_000 }

  it('shows GitHub’s title and text as they are, with the issue and a link to it', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    mount({ issue, description: 'When the sign-in expires mid-run, retry once.' })
    expect(screen.queryByRole('textbox', { name: 'Title' })).toBeNull()
    expect(screen.queryByRole('textbox', { name: 'Description' })).toBeNull()
    expect(screen.getByRole('heading', { name: ticket.title })).toBeTruthy()
    expect(screen.getByText('When the sign-in expires mid-run, retry once.')).toBeTruthy()
    expect(screen.getByText('· from the issue')).toBeTruthy()
    expect(screen.getByText('#142').parentElement!.textContent).toBe('#142open')
    expect(screen.getByText('Imported from GitHub · synced 2m ago')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Open #142 on GitHub' }))
    expect(open).toHaveBeenCalledWith(issue.url, '_blank', 'noopener,noreferrer')
    open.mockRestore()
  })

  it('still takes column and priority, and says the issue stays when the ticket is deleted', () => {
    const { onApply } = mount({ issue })
    fireEvent.click(screen.getByRole('radio', { name: 'Low' }))
    expect(onApply).toHaveBeenLastCalledWith([{ op: 'update', id: 'T-12', priority: 'low' }])
    fireEvent.click(screen.getByRole('button', { name: 'Delete ticket' }))
    expect(screen.getByRole('group', { name: 'Delete T-12' }).textContent).toContain('Delete T-12? #142 stays open on GitHub, and Import issues can bring it back.')
  })
})

