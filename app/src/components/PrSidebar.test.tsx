/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import PrSidebar from './PrSidebar'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('filters by author and branch, excludes read-only PRs and starts only the selected rows', async () => {
  const rows = ['me', 'alice', 'bob'].map((author, i) => ({
    repo: 'org/project',
    number: i + 1,
    title: 'Fix ' + i,
    author,
    viewer: 'me',
    headRepo: 'org/project',
    headRefName: 'branch-' + i,
    eligible: i !== 2,
    push: i === 0,
    reply: true,
    merge: false,
    checks: []
  }))
  const repositoryPrs = vi.fn().mockResolvedValue({ ok: true, value: rows })
  vi.stubGlobal('farol', { git: { repositoryPrs } })
  const start = vi.fn().mockResolvedValue(undefined)
  render(
    <PrSidebar
      cwd="/project"
      visible
      panes={[]}
      reads={{}}
      errors={{}}
      budget={3}
      gitActions
      merge={false}
      start={start}
      cleaned={vi.fn()}
      stop={vi.fn()}
      extend={vi.fn()}
      pause={vi.fn()}
      chat={vi.fn()}
      open={vi.fn()}
    />
  )
  expect(await screen.findByText('@bob · read-only')).toBeTruthy()
  expect(screen.queryByLabelText('Select #3')).toBeNull()
  fireEvent.click(screen.getByText('Mine'))
  expect(screen.queryByText('#2')).toBeNull()
  fireEvent.click(screen.getByLabelText('Select #1'))
  fireEvent.click(screen.getByText('All open'))
  fireEvent.click(screen.getByLabelText('Search pull requests'))
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'branch-1' } })
  expect(screen.queryByText('#1')).toBeNull()
  fireEvent.click(screen.getByLabelText('Select #2'))
  fireEvent.click(screen.getByLabelText('Reply to reviewers'))
  expect(screen.getByText('Babysit 2 pull requests')).toBeTruthy()
  fireEvent.click(screen.getByText('Start babysitting'))
  await waitFor(() => expect(start).toHaveBeenCalledTimes(2))
  expect(start.mock.calls.map(([row]) => row.number)).toEqual([1, 2])
  expect(start.mock.calls[0][1]).toEqual({ push: false, reply: true, merge: false, budget: 3 })
})
