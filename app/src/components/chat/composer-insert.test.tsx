/**
 * @vitest-environment jsdom
 */
import { createRef } from 'react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { ComposerBox } from './Composer'

beforeAll(() => {
  ;(window as unknown as { farol: unknown }).farol = {
    project: { listSkills: async () => [], listFiles: async () => [], saveAttachment: async () => null },
    todos: { load: async () => [], save: async () => {}, onChanged: () => () => {} }
  }
})
afterEach(cleanup)

function composer(insert: { text: string; nonce: number } | undefined, onInserted = vi.fn()) {
  return (
    <ComposerBox
      projectPath="/repo"
      availableCount={1}
      isBusy={false}
      modeLocked={false}
      provider="claude"
      mode="build"
      usage={[]}
      onRefreshUsage={vi.fn()}
      textareaRef={createRef<HTMLTextAreaElement>()}
      onMessage={vi.fn()}
      onCancel={vi.fn()}
      onProviderChange={vi.fn()}
      onModeChange={vi.fn()}
      autoApprove={false}
      onAutoApproveChange={vi.fn()}
      sendTextRef={{ current: () => {} }}
      showFade={false}
      insert={insert}
      onInserted={onInserted}
    />
  )
}

describe('ComposerBox insert', () => {
  it('adds an insert after what is typed, once per nonce, and reports it', () => {
    const onInserted = vi.fn()
    const { rerender } = render(composer({ text: 'Element A', nonce: 1 }, onInserted))
    const box = screen.getByRole('textbox') as HTMLTextAreaElement
    expect(box.value).toBe('Element A')
    expect(onInserted).toHaveBeenCalledWith(1)
    rerender(composer({ text: 'Element A', nonce: 1 }, onInserted))
    expect(box.value).toBe('Element A')
    rerender(composer({ text: 'Element B', nonce: 2 }, onInserted))
    expect(box.value).toBe('Element A\n\nElement B')
    expect(onInserted).toHaveBeenCalledTimes(2)
  })
})
