/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { CliModelMenu } from './controls'

const pos = { left: 0, top: 0, width: 260, maxHeight: 400 }

afterEach(cleanup)

describe('flat agent menu', () => {
  it('has no Provider · Default rows but keeps the first real model of each provider', () => {
    render(<CliModelMenu flat provider="claude" pos={pos} onPick={vi.fn()} onClose={vi.fn()} />)
    const labels = screen.getAllByRole('menuitem').map((item) => item.textContent ?? '')
    expect(labels.some((label) => / · Default$/.test(label))).toBe(false)
    expect(labels).toContain('Claude · Sonnet 5.5')
    expect(labels).toContain('Codex · GPT-5.6 Terra')
  })

  it('keeps the Default row in the non-flat per-provider picker', () => {
    render(<CliModelMenu locked provider="claude" pos={pos} onPick={vi.fn()} onClose={vi.fn()} />)
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toContain('Default')
  })
})
