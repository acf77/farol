/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { Board } from '@shared/board'
import type { GitHubIssue, IssueFilter, IssueList, IssueResult } from '@shared/board-issues'
import ImportIssuesPanel from './ImportIssuesPanel'

afterEach(cleanup)

const NOW = Date.now()
const repo = { owner: 'lighthouse', repo: 'farol' }

function issue(number: number, title: string, labels: string[] = []): GitHubIssue {
  return {
    number,
    title,
    body: '',
    url: `https://github.com/lighthouse/farol/issues/${number}`,
    state: 'open',
    labels,
    createdAt: NOW - 2 * 86_400_000,
    updatedAt: NOW
  }
}

const board: Board = {
  next: 14,
  github: { ...repo, syncedAt: NOW - 120_000 },
  tickets: [
    {
      id: 'T-13',
      title: 'Retry a remote run after sign-in expires',
      description: '',
      column: 'backlog',
      priority: 'high',
      issue: { number: 142, url: 'https://github.com/lighthouse/farol/issues/142', state: 'open', syncedAt: NOW },
      createdAt: NOW,
      changedAt: NOW
    }
  ]
}

const listed: IssueList = {
  ok: true,
  repo,
  labels: ['bug', 'enhancement'],
  syncedAt: NOW - 120_000,
  issues: [issue(158, 'Keep pipeline order after a rename', ['bug']), issue(151, 'Show a diff summary on the PR card'), issue(142, 'Retry a remote run after sign-in expires')]
}

function mount(list: IssueList | ((filter: IssueFilter) => IssueList) = listed, result: IssueResult = { ok: true, changes: [] }) {
  const load = vi.fn(async (filter: IssueFilter) => (typeof list === 'function' ? list(filter) : list))
  const onImport = vi.fn(async (_numbers: number[]) => result)
  const onSignIn = vi.fn(async () => {})
  const onClose = vi.fn()
  render(<ImportIssuesPanel board={board} load={load} onImport={onImport} onSignIn={onSignIn} onClose={onClose} />)
  return { load, onImport, onSignIn, onClose }
}

describe('ImportIssuesPanel', () => {
  it('lists my open issues, with the ones already on the board shown as such', async () => {
    const { load } = mount()
    expect(load).toHaveBeenCalledWith({ scope: 'mine' })
    const row = await screen.findByRole('checkbox', { name: '#158 Keep pipeline order after a rename' })
    expect(row.textContent).toContain('#158 · bug · 2d')
    expect(screen.getByText(/lighthouse\/farol/).parentElement!.textContent).toBe('In lighthouse/farol · synced 2m ago')
    const linked = screen.getByRole('checkbox', { name: '#142 Retry a remote run after sign-in expires' })
    expect(linked.getAttribute('aria-disabled')).toBe('true')
    expect(linked.textContent).toContain('on the board as T-13')
  })

  it('imports the chosen issues and closes', async () => {
    const { onImport, onClose } = mount()
    const button = screen.getByRole('button', { name: 'Choose issues to import' }) as HTMLButtonElement
    expect(button.disabled).toBe(true)
    fireEvent.click(await screen.findByRole('checkbox', { name: /#158/ }))
    fireEvent.click(screen.getByRole('checkbox', { name: /#151/ }))
    fireEvent.click(screen.getByRole('checkbox', { name: /#142/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Import 2 issues' }))
    expect(onImport).toHaveBeenCalledWith([158, 151])
    await waitFor(() => expect(onClose).toHaveBeenCalled())
  })

  it('says why an import failed and stays open', async () => {
    const { onClose } = mount(listed, { ok: false, reason: 'error', message: 'API rate limit exceeded' })
    fireEvent.click(await screen.findByRole('checkbox', { name: /#158/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Import 1 issue' }))
    expect((await screen.findByRole('alert')).textContent).toBe('Not imported: API rate limit exceeded')
    expect(onClose).not.toHaveBeenCalled()
  })

  it('switches to all open issues and to one label', async () => {
    const { load } = mount()
    await screen.findByRole('checkbox', { name: /#158/ })
    fireEvent.click(screen.getByRole('radio', { name: 'All open' }))
    await waitFor(() => expect(load).toHaveBeenLastCalledWith({ scope: 'all' }))
    fireEvent.change(screen.getByRole('combobox', { name: 'Label' }), { target: { value: 'bug' } })
    await waitFor(() => expect(load).toHaveBeenLastCalledWith({ scope: 'all', label: 'bug' }))
  })

  it('offers sign-in when signed out, and reads again after', async () => {
    let signedIn = false
    const { onSignIn, load } = mount(() => (signedIn ? listed : { ok: false, reason: 'signedOut', message: 'Sign in with GitHub to import issues.' }))
    const sign = await screen.findByRole('button', { name: 'Sign in with GitHub' })
    signedIn = true
    fireEvent.click(sign)
    expect(onSignIn).toHaveBeenCalled()
    await screen.findByRole('checkbox', { name: /#158/ })
    expect(load).toHaveBeenCalledTimes(2)
  })

  it('explains a repository with no GitHub remote, and a refusal it can retry', async () => {
    mount({ ok: false, reason: 'noRemote', message: 'x' })
    expect(await screen.findByText('No GitHub remote')).toBeTruthy()
    cleanup()
    const { load } = mount({ ok: false, reason: 'error', message: 'Could not reach GitHub.' })
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('Could not reach GitHub.')
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2))
  })
})
