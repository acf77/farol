/** @vitest-environment jsdom */
import { useMemo } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { BoardColumn } from '@shared/board'
import { useIssueSync } from './useIssueSync'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function Status({ column, state = 'open' }: { column: BoardColumn; state?: 'open' | 'closed' }) {
  const board = useMemo(() => ({ next: 2, tickets: [{
    id: 'T-1', title: 'Title', description: '', priority: 'high' as const, createdAt: 0, changedAt: 0,
    column, issue: { number: 7, url: 'https://github.com/a/b/issues/7', state, syncedAt: 1 }
  }] }), [column, state])
  return useIssueSync('/project', board, true, null)
}

it('retries failed sync and offers closure only when an open issue moves into Done', async () => {
  const issueAction = vi.fn().mockResolvedValue({ ok: true })
  const syncIssues = vi.fn().mockResolvedValueOnce({ ok: false, message: 'Offline' }).mockResolvedValue({ ok: true })
  vi.stubGlobal('farol', { board: { syncIssues, issueAction } })
  const view = render(<Status column="done" />)
  expect(await screen.findByText('Offline')).toBeTruthy()
  expect(screen.queryByText('Leave open')).toBeNull()
  fireEvent.click(screen.getByText('Retry'))
  await screen.findByText('Sync now')
  expect(screen.queryByText('Offline')).toBeNull()
  view.rerender(<Status column="todo" />)
  view.rerender(<Status column="done" state="closed" />)
  expect(screen.queryByText('Leave open')).toBeNull()
  view.rerender(<Status column="todo" />)
  view.rerender(<Status column="done" />)
  fireEvent.click(screen.getByText('Leave open'))
  expect(issueAction).not.toHaveBeenCalled()
  view.rerender(<Status column="todo" />)
  view.rerender(<Status column="done" />)
  fireEvent.click(screen.getByText('Close issue…'))
  expect(issueAction).toHaveBeenCalledWith('/project', 'T-1', { kind: 'close', number: 7 })
})
