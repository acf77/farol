/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { BoardCard, PipelineMsgCard, ToolCard } from './cards'

afterEach(cleanup)

describe('ToolCard', () => {
  it('expands to show the full detail', () => {
    render(<ToolCard tool={{ toolId: 't1', name: 'Read', detail: 'src/a.ts', state: 'done' }} tight={false} />)
    const trigger = screen.getByRole('button')
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(screen.getAllByText('src/a.ts')).toHaveLength(1)

    fireEvent.click(trigger)

    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getAllByText('src/a.ts')).toHaveLength(2)
  })

  it('is a plain line without detail', () => {
    render(<ToolCard tool={{ toolId: 't2', name: 'Bash', state: 'running' }} tight={false} />)
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.getByText('Bash').className).toBe('bf-shimmer')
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

  it('lists a row per step with result text and duration', () => {
    render(<PipelineMsgCard pc={run} text="failed" onOpenPipeline={() => undefined} />)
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
