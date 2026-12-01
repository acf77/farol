/**
 * @vitest-environment jsdom
 */
import { describe, expect, it, vi } from 'vitest'
import { makeAgentPane, renderChatPane } from './chat/test-pane'
import type { AgentPane } from '../types'

describe('ChatPane clear-chat overlay', () => {
  it('stays out of the DOM until a clear is requested', () => {
    const html = renderChatPane()
    expect(html).not.toContain('Clear this conversation?')
  })

  it('renders an attention-drawing, modal overlay with an explicit confirmation', () => {
    const html = renderChatPane({ clearChatConfirm: true })
    expect(html).toContain('role="alertdialog"')
    expect(html).toContain('aria-modal="true"')
    expect(html).toContain('Clear this conversation?')
    expect(html).toContain("permanently deletes")
    expect(html).toContain('Clear chat')
    expect(html).toContain('Cancel')
  })
})

describe('ChatPane context meter and fresh start', () => {
  const messages: AgentPane['messages'] = [{ role: 'user', text: 'Fix it' }]

  it('shows nothing without a reading from the CLI', () => {
    const html = renderChatPane({ pane: makeAgentPane({ messages }), onFreshStart: vi.fn() })
    expect(html).not.toContain('Context ')
    expect(html).not.toContain('Fresh start')
  })

  it('shows a quiet reading below the warning level', () => {
    const html = renderChatPane({
      pane: makeAgentPane({ messages, usage: { tokens: 60_000, window: 200_000 } }),
      onFreshStart: vi.fn()
    })
    expect(html).toContain('aria-label="Context 30%"')
    expect(html).not.toContain('consider a fresh start')
    expect(html).not.toContain('Fresh start')
  })

  it('shows only the toolbar link once the context is large', () => {
    const html = renderChatPane({
      pane: makeAgentPane({ messages, usage: { tokens: 150_000, window: 200_000 } }),
      onFreshStart: vi.fn()
    })
    expect(html).toContain('aria-label="Context 75%"')
    expect(html).toContain('consider a fresh start')
    expect(html).toContain('>· Fresh start</button>')
    expect(html).not.toContain('Context is large (150k of 200k tokens).')
    expect(html).not.toContain('>Fresh start</button>')
  })

  it('keeps the banner when the toolbar link is not shown', () => {
    const html = renderChatPane({
      pane: makeAgentPane({
        messages: [...messages, { role: 'system', text: 'Agent stopped: context length exceeded' }]
      }),
      onFreshStart: vi.fn()
    })
    expect(html).toContain('The agent ran out of context.')
    expect(html).toContain('>Fresh start</button>')
    expect(html).not.toContain('>· Fresh start</button>')
  })

  it('shows the default as plain text in the agent trigger when no model is selected', () => {
    const html = renderChatPane({ pane: makeAgentPane({ provider: 'claude' }), onFreshStart: vi.fn() })
    expect(html).toContain('>Default</span>')
    expect(html).not.toContain('· Default')
  })
})

describe('ChatPane pending messages', () => {
  const pending = [{ id: 'p1', text: 'also fix the lint', provider: 'claude' as const, mode: 'build' as const }]

  it('lists queued messages with Send now and remove while the agent works', () => {
    const html = renderChatPane({ pane: makeAgentPane({ status: 'working', pending }) })
    expect(html).toContain('also fix the lint')
    expect(html).toContain('Send now')
    expect(html).toContain('Remove pending message')
  })

  it('shows nothing without a queue', () => {
    expect(renderChatPane({ pane: makeAgentPane({ status: 'working' }) })).not.toContain('Send now')
  })
})

describe('ChatPane effort selector', () => {
  it('shows the effort chip for a CLI with an effort flag and hides it for Cursor', () => {
    const onEffortChange = vi.fn()
    const claude = renderChatPane({ pane: makeAgentPane({ provider: 'claude', effort: 'high' }), effort: 'high', onEffortChange })
    expect(claude).toContain('Effort: High')
    expect(renderChatPane({ pane: makeAgentPane({ provider: 'claude' }), onEffortChange })).toContain('Effort: default')
    expect(renderChatPane({ pane: makeAgentPane({ provider: 'cursor' }), onEffortChange })).not.toContain('aria-label="Effort')
  })
})

describe('ChatPane prose column', () => {
  it('keeps transcript and composer at 640px of content plus 32px side padding', () => {
    const html = renderChatPane({ pane: makeAgentPane({ messages: [{ role: 'user', text: 'Hi' }] }) })
    expect(html).toContain('max-width:704px')
    expect(html).not.toContain('max-width:784px')
    expect(html).toContain('border-radius:14px')
  })
})

describe('ChatPane pipeline summary row', () => {
  const card = {
    runId: 'run-1', pipelineId: 'lint', pipelineName: 'Pre-push', status: 'passed' as const, startedAt: 1,
    durationMs: 38_000, tabId: 'run:lint:main',
    steps: [{ name: 'Lint', status: 'passed' as const, durationMs: 38_000 }]
  }
  const paneWith = (pipeline: NonNullable<AgentPane['messages'][number]['pipeline']>): AgentPane =>
    makeAgentPane({ messages: [{ role: 'system', text: 'passed', pipeline }] })
  const onUndoPipeline = vi.fn().mockResolvedValue({ ok: true })

  it('shows the turn’s file count and Undo for a card that names a checkpoint', () => {
    const html = renderChatPane({ pane: paneWith({ ...card, turn: 3, filesChanged: 2 }), onUndoPipeline })
    expect(html).toContain('2 files changed')
    expect(html).toContain('>Undo</button>')
  })

  it('has no Undo without a handler, without a checkpoint, or once the turn was undone', () => {
    expect(renderChatPane({ pane: paneWith({ ...card, turn: 3, filesChanged: 2 }) })).not.toContain('>Undo</button>')
    const unlinked = renderChatPane({ pane: paneWith(card), onUndoPipeline })
    expect(unlinked).not.toContain('>Undo</button>')
    expect(unlinked).not.toMatch(/files? changed/)
    const undone = renderChatPane({ pane: paneWith({ ...card, turn: 3, filesChanged: 2, undone: true }), onUndoPipeline })
    expect(undone).not.toContain('>Undo</button>')
    expect(undone).toContain('Undone')
  })
})
