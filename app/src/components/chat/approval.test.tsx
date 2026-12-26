/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { ApprovalCard, ToolGroup } from './cards'
import { AutoApproveChip } from './Composer'
import { applyApprovalEvent, awaitsApproval } from '../../approval-chat'

afterEach(cleanup)

const ask = { requestId: 'r1', provider: 'claude' as const, toolName: 'Bash', detail: 'npm test' }

describe('ApprovalCard', () => {
  it('asks with the command and answers each way', () => {
    const onDecide = vi.fn()
    render(<ApprovalCard card={ask} onDecide={onDecide} />)
    expect(screen.getByText('Claude asks to run Bash')).toBeTruthy()
    expect(screen.getByText('npm test')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Allow once' }))
    fireEvent.click(screen.getByRole('button', { name: 'Allow Bash for this chat' }))
    fireEvent.click(screen.getByRole('button', { name: 'Deny' }))
    expect(onDecide.mock.calls).toEqual([['once'], ['chat'], ['deny']])
  })

  it('shrinks to one line once answered', () => {
    render(<ApprovalCard card={{ ...ask, decision: 'deny' }} onDecide={vi.fn()} />)
    expect(screen.getByText('Declined')).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('names a subagent that asks', () => {
    render(<ApprovalCard card={{ ...ask, provider: 'claude', delegateId: 't:d1' }} onDecide={vi.fn()} />)
    expect(screen.getByText('Claude subagent asks to run Bash')).toBeTruthy()
  })
})

describe('a request to start an MCP server', () => {
  const start = {
    requestId: 'r2',
    provider: 'claude' as const,
    toolName: 'paper',
    detail: 'Runs: npx with 3 arguments\nSets: "TOKEN"',
    mcpStart: { folder: '/work/app' }
  }

  it('shows what runs and where, and takes only start or not', () => {
    const onDecide = vi.fn()
    render(<ApprovalCard card={start} onDecide={onDecide} />)
    expect(screen.getByRole('alert')).toBeTruthy()
    expect(screen.getByText('Start your MCP server paper in this folder?')).toBeTruthy()
    for (const text of ['Runs', 'npx with 3 arguments', 'Sets', '"TOKEN"', 'Folder', '/work/app']) expect(screen.getByText(text)).toBeTruthy()
    for (const button of screen.getAllByRole('button')) fireEvent.click(button)
    expect(onDecide.mock.calls).toEqual([['start'], ['deny']])
  })

  it('keeps only the name in the saved text and the answered line', () => {
    const event = { kind: 'approval' as const, taskId: 't', ...start }
    const asked = applyApprovalEvent([], event)
    expect(asked[0].text).toBe('Farol asks to start: MCP server paper')
    expect(awaitsApproval(asked)).toBe(true)
    const answered = applyApprovalEvent(asked, { ...event, decision: 'start' })
    expect(answered[0].text).toBe('Allowed to start in this folder: MCP server paper')
    expect(awaitsApproval(answered)).toBe(false)
    const { container } = render(<ApprovalCard card={answered[0].approval!} />)
    expect(container.textContent).toBe('Allowed to start in this folderpaper')
  })

  it('says why Farol never starts one', () => {
    render(<ApprovalCard card={{ ...start, detail: undefined, decision: 'deny', mcpStart: { folder: '/w', refused: 'Use an absolute path.' } }} />)
    expect(screen.getByText('Farol does not start')).toBeTruthy()
    expect(screen.getByText('Use an absolute path.')).toBeTruthy()
  })
})

describe('applyApprovalEvent', () => {
  it('updates the request in place when answered', () => {
    const event = { kind: 'approval' as const, taskId: 't', ...ask }
    let messages = applyApprovalEvent([], event)
    messages = applyApprovalEvent(messages, { ...event, decision: 'once' })
    expect(messages).toHaveLength(1)
    expect(messages[0].approval?.decision).toBe('once')
    expect(messages[0].text).toBe('Allowed once: Bash — npm test')
  })
})

describe('AutoApproveChip', () => {
  it('does not offer approval for an unsupported managed provider', () => {
    const onChange = vi.fn()
    render(<AutoApproveChip on provider="codex" mode="build" onChange={onChange} />)
    const chip = screen.getByRole('button', { name: 'Auto-approve' }) as HTMLButtonElement
    expect(chip.disabled).toBe(true)
    fireEvent.click(chip)
    expect(onChange).not.toHaveBeenCalled()
  })

  it('shows on, and turns off for Claude', () => {
    const onChange = vi.fn()
    render(<AutoApproveChip on provider="claude" mode="build" onChange={onChange} />)
    const chip = screen.getByRole('button', { name: 'Auto-approve' })
    expect(chip.getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(chip)
    expect(onChange).toHaveBeenCalledWith(false)
  })

  it('reads "Ask first" when off', () => {
    render(<AutoApproveChip on={false} provider="claude" mode="build" onChange={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'Ask first' }).getAttribute('aria-pressed')).toBe('false')
  })

  it('stays on and disabled for a CLI that cannot ask, naming it', () => {
    render(<AutoApproveChip on={false} provider="cursor" mode="build" onChange={vi.fn()} />)
    const chip = screen.getByRole('button', { name: 'Auto-approve' }) as HTMLButtonElement
    expect(chip.disabled).toBe(true)
    expect(chip.title).toBe('Cursor: Cannot ask for approval')
  })

  it('is hidden in Plan', () => {
    const { container } = render(<AutoApproveChip on provider="claude" mode="plan" onChange={vi.fn()} />)
    expect(container.textContent).toBe('')
  })
})

describe('ToolGroup auto marker', () => {
  it('marks a call that ran without asking', () => {
    render(<ToolGroup tools={[{ toolId: 'w', name: 'Write', detail: 'a.txt', state: 'done', auto: true }]} tight={false} />)
    expect(screen.getByText('auto').getAttribute('title')).toBe('Ran without asking, because auto-approve is on')
  })
})
