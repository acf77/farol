/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { AgentPipelineCard } from '../../types'
import { BoardLine, GitLine, GitReadGroup, TodoLine } from './farol-lines'

afterEach(cleanup)

const git = (action: string, detail: string, extra: Partial<AgentPipelineCard> = {}): AgentPipelineCard => ({
  pipelineId: `git:${action}`,
  pipelineName: `Git ${action}`,
  status: 'passed',
  startedAt: 1_000,
  finishedAt: 1_300,
  durationMs: 300,
  tabId: 'x',
  runId: `git:t:${action}`,
  git: { detail },
  ...extra
})

const PATCH = 'diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1,2 @@\n-x\n+y\n+z'

describe('GitLine', () => {
  it('says what a read found and opens to it', () => {
    const viewed = vi.fn()
    render(<GitLine pc={git('diff', `Git diff done: ${PATCH}`)} tight={false} onViewDiff={viewed} />)
    const line = screen.getByRole('button', { expanded: false })
    expect(line.textContent).toBe('Git diff1 file · +2 −10.3s')
    fireEvent.click(line)
    expect(screen.getByText(/a\.ts \| 3 \+\+-/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'View diff' }))
    expect(viewed).toHaveBeenCalled()
  })

  it('ends a commit with View diff and a pull request with GitHub, in place of a time', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    const { container, rerender } = render(<GitLine pc={git('commit', 'Git commit done: Committed 2 files as a91c0e2: test: count calls')} tight={false} onViewDiff={() => undefined} />)
    expect(container.textContent).toBe('Committeda91c0e2 test: count calls · 2 filesView diff')
    rerender(<GitLine pc={git('create_pr', 'Git pull request done: Opened pull request #64: Group calls — https://github.com/o/r/pull/64')} tight={false} />)
    expect(container.textContent).toBe('Opened pull request#64 Group callsGitHub ↗')
    fireEvent.click(screen.getByRole('button', { name: 'GitHub ↗' }))
    expect(open).toHaveBeenCalledWith('https://github.com/o/r/pull/64', '_blank', 'noopener,noreferrer')
    rerender(<GitLine pc={git('push', 'Git push done: Pushed feat/x to origin (1 commit)')} tight={false} />)
    expect(container.textContent).toBe('Pushedfeat/x → origin · 1 commit0.3s')
    open.mockRestore()
  })

  it('says in red what a refused write did not do, and opens to the hook output', () => {
    const detail = 'Git push failed: error: failed to push\nBlocked by pre-push. Its output:\nE2E failed'
    render(<GitLine pc={git('push', detail, { status: 'failed' })} tight={false} onViewDiff={() => undefined} />)
    const title = screen.getByText('Not pushed')
    expect(title.style.color).toBe('rgb(255, 98, 90)')
    fireEvent.click(screen.getByRole('button', { expanded: false }))
    expect(screen.getByText('E2E failed')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Open Changes' })).toBeTruthy()
  })

  it('spins while it runs', () => {
    const { container } = render(<GitLine pc={git('push', '', { status: 'running', startedAt: Date.now() - 1_000, finishedAt: undefined, durationMs: undefined })} tight={false} />)
    expect(container.textContent).toBe('Pushing1.0s')
    expect(container.querySelector('svg[style*="bfspin"]')).toBeTruthy()
  })
})

describe('GitReadGroup', () => {
  it('folds reads into Checked Git with a count, and a row per read', () => {
    const cards = [
      git('status', 'Git status done: Branch feat/x: no remote.\n2 changed files:\n  modified: a.ts\n  added: b.ts', { startedAt: 1_000, finishedAt: 1_200 }),
      git('diff', `Git diff done: ${PATCH}`, { startedAt: 1_300, finishedAt: 1_600 })
    ]
    render(<GitReadGroup cards={cards} tight={false} />)
    const line = screen.getByRole('button', { expanded: false })
    expect(line.textContent).toBe('Checked Git2status, diff · 1 file changed0.6s')
    fireEvent.click(line)
    expect(line.textContent).toBe('Checked Git20.6s')
    expect(screen.getAllByRole('listitem').map((row) => row.textContent)).toEqual(['statusfeat/x · 2 files changed0.3s', 'diff1 file · +2 −10.3s'])
  })

  it('draws a single read as its own line', () => {
    render(<GitReadGroup cards={[git('log', 'Git log done: abc1234 x')]} tight={false} />)
    expect(screen.getByText('Git log')).toBeTruthy()
  })
})

describe('TodoLine', () => {
  const todos = [
    { content: 'Read the log', status: 'completed' as const },
    { content: 'Move T-4 to Done', status: 'in_progress' as const }
  ]

  it('shows the progress and the item in hand, and opens to the list', () => {
    const { container } = render(<TodoLine tool={{ toolId: 'x', name: 'todo', detail: '1 open · 1 done', state: 'done', todos }} tight={false} />)
    const line = screen.getByRole('button')
    expect(line.textContent).toBe('Todos1 of 2 done · Move T-4 to Done')
    // One segment per item, green once done.
    const segments = [...container.querySelectorAll<HTMLElement>('span[style*="width: 14px"]')]
    expect(segments.map((s) => s.style.background)).toEqual(['rgb(135, 201, 174)', 'rgba(240, 240, 236, 0.08)'])
    fireEvent.click(line)
    expect(screen.getAllByRole('listitem').map((row) => row.textContent)).toEqual(['Read the log', 'Move T-4 to Done'])
  })

  it('reads an older card by its counts', () => {
    render(<TodoLine tool={{ toolId: 'x', name: 'todo', detail: '2 open · 0 done', state: 'done' }} tight={false} />)
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.getByText('0 of 2 done')).toBeTruthy()
  })

  it('says in red when the list was not saved', () => {
    render(<TodoLine tool={{ toolId: 'x', name: 'todo', detail: 'the todo line was not valid JSON', state: 'error' }} tight={false} />)
    expect(screen.getByText('Todos not saved').style.color).toBe('rgb(255, 98, 90)')
  })
})

describe('BoardLine', () => {
  it('says what the turn changed and opens the board', () => {
    const open = vi.fn()
    const { container } = render(<BoardLine tool={{ toolId: 'b1', name: 'board', detail: 'moved T-4 to Done', state: 'done' }} tight={false} onOpenBoard={open} />)
    expect(container.textContent).toBe('Boardmoved T-4 to DoneOpen board')
    fireEvent.click(screen.getByRole('button', { name: 'Open board' }))
    expect(open).toHaveBeenCalled()
  })

  it('says the board did not change, and why, for a refused line', () => {
    render(<BoardLine tool={{ toolId: 'b2', name: 'board', detail: 'Board not changed: No ticket T-99.', state: 'error' }} tight={false} onOpenBoard={() => undefined} />)
    expect(screen.getByText('Board not changed').style.color).toBe('rgb(255, 98, 90)')
    expect(screen.getByText('No ticket T-99.')).toBeTruthy()
  })
})
