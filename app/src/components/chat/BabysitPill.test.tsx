/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { BabysitWatch } from '@shared/pr-babysit'
import type { BabysitRead } from '@shared/pr-babysit-read'
import { BabysitPill } from './BabysitPill'

afterEach(cleanup)

const watch: BabysitWatch = {
  branch: 'feat/pr-babysit',
  checkout: '/repo',
  pr: 51,
  url: 'https://github.com/o/r/pull/51',
  state: { status: 'watching', wakes: 1, budget: 3, seen: [] },
  push: true,
  reply: false,
  own: [],
  checkedAt: Date.now() - 40_000
}

const read: BabysitRead = {
  snapshot: { state: 'open', headSha: 'a', checks: [], comments: [] },
  checks: [
    { name: 'Unit tests', state: 'passed' },
    { name: 'E2E', state: 'pending' },
    { name: 'Lint', state: 'failed' }
  ],
  untrusted: 2
}

const handlers = () => ({ onStop: vi.fn(), onKeepGoing: vi.fn(), onOpenChanges: vi.fn() })

describe('BabysitPill', () => {
  it('reads the checks folded, and opens on the checks, failed first, with what was held back', () => {
    const on = handlers()
    render(<BabysitPill watch={watch} read={read} turnRunning={false} {...on} />)
    expect(screen.getByRole('status').textContent).toBe('#51Checks running · 2 of 3')
    expect(screen.getByText('1 of 3 fixes')).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Show babysitting details' }))
    const items = screen.getAllByRole('listitem').map((item) => item.textContent)
    expect(items).toEqual(['LintFailed', 'E2ERunning', 'Unit testsPassed'])
    expect(screen.getByText(/2 comments from people without write access/)).toBeTruthy()
    expect(screen.getByRole('link', { name: 'GitHub ↗' }).getAttribute('href')).toBe(watch.url)

    fireEvent.click(screen.getByRole('button', { name: 'Stop babysitting' }))
    expect(on.onStop).toHaveBeenCalledOnce()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('offers Keep going once the fixes ran out, and no Stop', () => {
    const on = handlers()
    const spent: BabysitWatch = { ...watch, state: { status: 'stopped', reason: 'exhausted', wakes: 3, budget: 3, seen: [] } }
    render(<BabysitPill watch={spent} read={read} turnRunning={false} {...on} />)
    expect(screen.getByRole('status').textContent).toBe('#51Stopped after 3 fixes · #51 still fails Lint')
    fireEvent.click(screen.getByRole('button', { name: 'Keep going' }))
    expect(on.onKeepGoing).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: 'Show babysitting details' }))
    expect(screen.queryByRole('button', { name: 'Stop babysitting' })).toBeNull()
  })

  it('sends a held push to Changes', () => {
    const on = handlers()
    const held: BabysitWatch = { ...watch, state: { ...watch.state, status: 'stopped' }, held: 'pre-push: E2E failed' }
    render(<BabysitPill watch={held} turnRunning={false} {...on} />)
    expect(screen.getByRole('status').textContent).toBe('#51Push held · pre-push: E2E failed')
    fireEvent.click(screen.getByRole('button', { name: 'Open Changes' }))
    expect(on.onOpenChanges).toHaveBeenCalledOnce()
  })
})
