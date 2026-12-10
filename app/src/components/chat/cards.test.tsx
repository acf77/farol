/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { BabysitCard, BoardCard, PipelineMsgCard, ToolGroup, babysitReason } from './cards'

afterEach(cleanup)

describe('ToolGroup', () => {
  const bash = (toolId: string, detail: string, state: 'running' | 'done' | 'error', extra = {}) => ({ toolId, name: 'Bash', detail, state, ...extra })

  it('shows one call as its line, and opens to its full detail and output', () => {
    render(<ToolGroup tools={[{ toolId: 't1', name: 'Read', detail: 'src/a.ts', state: 'done', startedAt: 0, endedAt: 400 }]} tight={false} />)
    const line = screen.getByRole('button')
    expect(line.textContent).toBe('Readsrc/a.ts0.4s')
    expect(line.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(line)
    expect(screen.getAllByText('src/a.ts')).toHaveLength(2)
  })

  it('folds a burst into one line with a count, what it touched, and the failures', () => {
    const tools = [
      bash('a', 'git diff --stat', 'done', { startedAt: 1_000, endedAt: 1_200 }),
      bash('b', 'npm run typecheck', 'done', { startedAt: 1_300, endedAt: 10_300 }),
      bash('c', 'npx vitest run cards.test.tsx', 'error', { startedAt: 10_400, endedAt: 14_000, output: 'FAIL cards.test.tsx\nTests 1 failed', outputLines: 86 })
    ]
    render(<ToolGroup tools={tools} tight={false} />)
    const line = screen.getByRole('button', { expanded: false })
    expect(line.textContent).toBe('Ran commands31 failedgit diff, npm run, npx vitest13s')
    expect(screen.queryByRole('list')).toBeNull()

    fireEvent.click(line)
    const rows = screen.getAllByRole('listitem')
    expect(rows.map((row) => row.textContent?.split('\n')[0])).toEqual(['git diff --stat0.2s', 'npm run typecheck9.0s', 'npx vitest run cards.test.tsx3.6sFAIL cards.test.tsx'])
    // A failed call's output starts open, with how much of it is shown.
    expect(screen.getByText('Last 2 of 86 lines')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Hide the output of npx vitest run cards.test.tsx' }))
    expect(screen.queryByText('Last 2 of 86 lines')).toBeNull()
  })

  it('spins in the icon\'s place and shows the live call while one runs', () => {
    const tools = [bash('a', 'git status', 'done'), bash('b', 'npx oxlint src', 'running', { startedAt: Date.now() - 2_000 })]
    const { container } = render(<ToolGroup tools={tools} tight={false} />)
    expect(screen.getByRole('button').textContent).toBe('Running commands2npx oxlint src2.0s')
    expect(container.querySelector('svg[style*="bfspin"]')).toBeTruthy()
  })

  it('is a plain line when there is nothing to open', () => {
    render(<ToolGroup tools={[{ toolId: 't2', name: 'mcp__farol__git_status', state: 'done' }]} tight={false} />)
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.getByText('git_status')).toBeTruthy()
  })
})

describe('BoardCard', () => {
  it('says what the turn changed and opens the board', () => {
    const open = vi.fn()
    render(<BoardCard tool={{ toolId: 'b1', name: 'board', detail: 'added T-8, T-9 · moved T-9 to In progress', state: 'done' }} tight={false} onOpenBoard={open} />)
    expect(screen.getByText('Board')).toBeTruthy()
    expect(screen.getByText('added T-8, T-9 · moved T-9 to In progress')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Open board' }))
    expect(open).toHaveBeenCalled()
  })

  it('says the board did not change, and why, for a refused line', () => {
    render(<BoardCard tool={{ toolId: 'b2', name: 'board', detail: 'Board not changed: No ticket T-99.', state: 'error' }} tight={false} onOpenBoard={() => undefined} />)
    expect(screen.getByText('Board not changed')).toBeTruthy()
    expect(screen.getByText('No ticket T-99.')).toBeTruthy()
  })
})

describe('PipelineMsgCard for a Git action', () => {
  const git = {
    pipelineId: 'git:status', pipelineName: 'Git status', status: 'passed' as const,
    startedAt: 1, tabId: 'git:t:1', git: { detail: '' }
  }
  const text = 'Git status done: Branch main: no remote.\n2 changed files:\n  modified: a.ts\n  added: b.ts'

  it('folds the file list and has no Logs button', () => {
    render(<PipelineMsgCard pc={git} text={text} onOpenPipeline={() => undefined} />)
    expect(screen.queryByText('Logs')).toBeNull()
    expect(screen.getByText('- branch main')).toBeTruthy()
    expect(screen.queryByText(/a\.ts/)).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: /Show 2 changed files/ }))

    expect(screen.getByText(/modified: a\.ts/)).toBeTruthy()
  })
})

describe('PipelineMsgCard step table', () => {
  const run = {
    pipelineId: 'lint', pipelineName: 'Pre-push', status: 'failed' as const, startedAt: 1,
    durationMs: 109_000, tabId: 'run:lint:main',
    steps: [
      { name: 'Lint', status: 'passed' as const, durationMs: 38_000 },
      { name: 'Typecheck', status: 'failed' as const, detail: 'exit 2', durationMs: 12_000 },
      { name: 'Unit tests', status: 'skipped' as const }
    ]
  }

  it('starts with the steps folded and opens them on Steps', () => {
    render(<PipelineMsgCard pc={run} text="failed" onOpenPipeline={() => undefined} />)
    const toggle = screen.getByRole('button', { name: 'Show 3 steps' })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('listitem')).toBeNull()
    // The summary stays visible while the steps are folded.
    expect(screen.getByText('Pre-push failed')).toBeTruthy()

    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getAllByRole('listitem')).toHaveLength(3)

    fireEvent.click(screen.getByRole('button', { name: 'Hide 3 steps' }))
    expect(screen.queryByRole('listitem')).toBeNull()
  })

  it('names the running step while folded', () => {
    const running = { ...run, status: 'running' as const, steps: [run.steps[0], { name: 'Typecheck', status: 'running' as const }, run.steps[2]] }
    render(<PipelineMsgCard pc={running} text="running" onOpenPipeline={() => undefined} />)
    expect(screen.getByText('Step 2 of 3')).toBeTruthy()
  })

  it('lists a row per step with result text and duration', () => {
    render(<PipelineMsgCard pc={run} text="failed" onOpenPipeline={() => undefined} />)
    fireEvent.click(screen.getByRole('button', { name: 'Show 3 steps' }))
    expect(screen.getAllByRole('listitem')).toHaveLength(3)
    expect(screen.getByText('Typecheck')).toBeTruthy()
    expect(screen.getByText('Failed · exit 2')).toBeTruthy()
    expect(screen.getByText('Skipped')).toBeTruthy()
    expect(screen.getByText('38s')).toBeTruthy()
  })

  it('summarises a finished run and offers only the actions it was given', () => {
    const viewed = vi.fn()
    render(<PipelineMsgCard pc={run} text="failed" onOpenPipeline={() => undefined} onViewDiff={viewed} />)
    expect(screen.getByText('Pre-push failed')).toBeTruthy()
    expect(screen.getByText(/3 steps · 1m 49s/)).toBeTruthy()
    expect(screen.queryByText('Undo')).toBeNull()
    fireEvent.click(screen.getByText('View diff'))
    expect(viewed).toHaveBeenCalledTimes(1)
  })

  it('has no table or summary without steps or while running', () => {
    const old = { ...run, steps: undefined }
    render(<PipelineMsgCard pc={old} text="failed" onOpenPipeline={() => undefined} />)
    expect(screen.queryByRole('listitem')).toBeNull()
    expect(screen.queryByText('View diff')).toBeNull()
    cleanup()
    render(<PipelineMsgCard pc={{ ...run, status: 'running' }} text="running" onOpenPipeline={() => undefined} onViewDiff={() => undefined} />)
    fireEvent.click(screen.getByRole('button', { name: 'Show 3 steps' }))
    expect(screen.getAllByRole('listitem')).toHaveLength(3)
    expect(screen.queryByText('View diff')).toBeNull()
  })
})

describe('PipelineMsgCard turn summary', () => {
  const run = {
    runId: 'run-1', pipelineId: 'lint', pipelineName: 'Pre-push', status: 'failed' as const, startedAt: 1,
    durationMs: 38_000, tabId: 'run:lint:main',
    steps: [{ name: 'Lint', status: 'failed' as const, detail: 'exit 1', durationMs: 38_000 }]
  }
  const undo = () => vi.fn().mockResolvedValue({ ok: true })
  const show = (pc: Parameters<typeof PipelineMsgCard>[0]['pc'], props: Partial<Parameters<typeof PipelineMsgCard>[0]> = {}) =>
    render(<PipelineMsgCard pc={pc} text="failed" onOpenPipeline={() => undefined} {...props} />)

  it('counts the files the turn changed, in the singular and the plural', () => {
    show({ ...run, turn: 3, filesChanged: 2 })
    expect(screen.getByText(/1 step · 38s · 2 files changed/)).toBeTruthy()
    cleanup()
    show({ ...run, turn: 3, filesChanged: 1 })
    expect(screen.getByText(/1 step · 38s · 1 file changed/)).toBeTruthy()
  })

  it('leaves the count out when no file changed or the number is unknown', () => {
    show({ ...run, turn: 3, filesChanged: 0 })
    expect(screen.queryByText(/changed/)).toBeNull()
    cleanup()
    show({ ...run, turn: 3 })
    expect(screen.queryByText(/changed/)).toBeNull()
  })

  it('offers Undo only when the card names a turn checkpoint with changes', () => {
    show({ ...run, turn: 3, filesChanged: 2 }, { onUndo: undo() })
    expect(screen.getByRole('button', { name: 'Undo' })).toBeTruthy()
    cleanup()
    // No handler, no checkpoint, a turn still running, or a turn that changed nothing: no Undo.
    show({ ...run, turn: 3, filesChanged: 2 })
    expect(screen.queryByText('Undo')).toBeNull()
    cleanup()
    show({ ...run, filesChanged: 2 }, { onUndo: undo() })
    expect(screen.queryByText('Undo')).toBeNull()
    cleanup()
    show({ ...run, turn: 3 }, { onUndo: undo() })
    expect(screen.queryByText('Undo')).toBeNull()
    cleanup()
    show({ ...run, turn: 3, filesChanged: 0 }, { onUndo: undo() })
    expect(screen.queryByText('Undo')).toBeNull()
  })

  it('hides Undo and says so once the turn was undone', () => {
    show({ ...run, turn: 3, filesChanged: 2, undone: true }, { onUndo: undo() })
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
    expect(screen.getByText('Undone')).toBeTruthy()
  })

  it('calls the handler once and shows why an undo was refused', async () => {
    const onUndo = vi.fn().mockResolvedValue({ ok: false, message: 'Later changes overlap with this turn’s, so nothing was undone.' })
    show({ ...run, turn: 3, filesChanged: 2 }, { onUndo })
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(onUndo).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('nothing was undone'))
    expect(screen.getByRole('button', { name: 'Undo' })).toBeTruthy()
  })

  it('makes Undo wait while the agent works', () => {
    const onUndo = undo()
    show({ ...run, turn: 3, filesChanged: 2 }, { onUndo, busy: true })
    const button = screen.getByRole('button', { name: 'Undo' }) as HTMLButtonElement
    expect(button.disabled).toBe(true)
    fireEvent.click(button)
    expect(onUndo).not.toHaveBeenCalled()
  })
})

describe('BabysitCard', () => {
  const card = {
    pr: 51,
    checks: [
      { name: 'Lint', jobId: 501, url: 'https://github.com/o/r/actions/runs/1/job/501' },
      { name: 'Unit tests', jobId: 503 }
    ],
    comments: [{ id: 9, author: 'mara-k', excerpt: 'Back off on 403 too', path: 'src/babysit.ts', line: 88 }]
  }

  it('says why the turn woke, in one line, folded by default', () => {
    render(<BabysitCard card={card} />)
    expect(screen.getByText('#51')).toBeTruthy()
    expect(screen.getByText(/woke on 2 failed checks, 1 review comment/)).toBeTruthy()
    expect(screen.queryByRole('listitem')).toBeNull()
  })

  it('lists each failed job and comment when shown', () => {
    render(<BabysitCard card={card} />)
    const toggle = screen.getByRole('button', { name: 'Show' })
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getAllByRole('listitem')).toHaveLength(3)
    expect(screen.getByText('job 501')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Log of Lint' }).getAttribute('href')).toBe(card.checks[0]!.url)
    // A check without a job URL has no Log link.
    expect(screen.queryByRole('link', { name: 'Log of Unit tests' })).toBeNull()
    expect(screen.getByText('src/babysit.ts:88')).toBeTruthy()
  })

  it('starts open for the turn that is running', () => {
    render(<BabysitCard card={card} defaultOpen />)
    expect(screen.getAllByRole('listitem')).toHaveLength(3)
    expect(screen.getByRole('button', { name: 'Hide' })).toBeTruthy()
  })

  it('words the reason in the singular, and for comments alone', () => {
    expect(babysitReason({ pr: 1, checks: [{ name: 'Lint' }], comments: [] })).toBe('woke on 1 failed check')
    expect(babysitReason({ pr: 1, checks: [], comments: [{ id: 1, author: 'a' }, { id: 2, author: 'b' }] })).toBe('woke on 2 review comments')
  })
})
