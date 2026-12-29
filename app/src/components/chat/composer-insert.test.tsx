/**
 * @vitest-environment jsdom
 */
import { cloneElement, createRef } from 'react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { VoiceEvent, VoiceMessage } from '@shared/types'
import { ComposerBox } from './Composer'

let listener: (message: VoiceMessage) => void = () => {}
const voiceListener = (event: VoiceEvent, session = 7): void => listener({ session, event })
const voice = {
  start: vi.fn(async () => 7),
  stop: vi.fn(async () => {}),
  onEvent: (cb: (message: VoiceMessage) => void) => {
    listener = cb
    return () => {}
  }
}

beforeAll(() => {
  ;(window as unknown as { farol: unknown }).farol = {
    platform: 'darwin',
    voice,
    project: { listSkills: async () => [], listFiles: async () => [], saveAttachment: async () => null },
    todos: { load: async () => [], save: async () => {}, onChanged: () => () => {} }
  }
})
afterEach(cleanup)

function composer(insert: { text: string; nonce: number } | undefined, onInserted = vi.fn(), onMessage = vi.fn()) {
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
      onMessage={onMessage}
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

describe('ComposerBox agent button', () => {
  it('names the model as the discovered catalog does, not by the built-in label', () => {
    const settings = { agent: 'claude' as const, catalogs: { claude: [{ id: 'opus', label: 'Opus 9.9' }] } }
    render(cloneElement(composer(undefined), { model: 'opus', settings }))
    expect(screen.getByTitle('Agent: Claude · Opus 9.9').textContent).toBe('Opus 9.9')
  })
})

describe('ComposerBox dictation', () => {
  it('starts on the mic, shows words in progress, and adds settled text to the draft', async () => {
    render(composer(undefined))
    const box = screen.getByRole('textbox') as HTMLTextAreaElement
    fireEvent.change(box, { target: { value: 'Please' } })
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Dictate' })))
    expect(voice.start).toHaveBeenCalledTimes(1)
    act(() => voiceListener({ type: 'final', text: 'from another chat' }, 3))
    act(() => voiceListener({ type: 'ready' }))
    act(() => voiceListener({ type: 'partial', text: 'fix the' }))
    expect(screen.getByRole('status').textContent).toBe('fix the')
    act(() => voiceListener({ type: 'final', text: 'fix the build.' }))
    expect(box.value).toBe('Please fix the build.')
    fireEvent.click(screen.getByRole('button', { name: 'Stop dictation' }))
    expect(voice.stop).toHaveBeenCalledWith(7)
    act(() => voiceListener({ type: 'end' }))
    expect(screen.getByRole('button', { name: 'Dictate' })).toBeTruthy()
  })
})

describe('ComposerBox dictation start race', () => {
  it('keeps an error that arrives before start() replies', async () => {
    voice.start.mockImplementationOnce(async () => {
      voiceListener({ type: 'error', code: 'unsupported' }, 9)
      return 9
    })
    render(composer(undefined))
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Dictate' })))
    expect(screen.getByRole('alert').textContent).toMatch(/on-device/)
    expect(screen.getByRole('button', { name: 'Dictate' })).toBeTruthy()
  })
})

describe('ComposerBox dictation auto-send', () => {
  afterEach(() => vi.useRealTimers())

  it('counts 4 s of silence beside Send, stops, and sends once the last words settle', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    voice.stop.mockClear()
    const onMessage = vi.fn()
    render(composer(undefined, vi.fn(), onMessage))
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Dictate' })))
    act(() => voiceListener({ type: 'ready' }))
    act(() => voiceListener({ type: 'final', text: 'Run the tests.' }))
    expect(screen.getByRole('button', { name: /Sending in 4 seconds/ })).toBeTruthy()
    act(() => vi.advanceTimersByTime(2_100))
    expect(screen.getByRole('button', { name: /Sending in 2 seconds/ })).toBeTruthy()
    act(() => vi.advanceTimersByTime(2_000))
    expect(voice.stop).toHaveBeenCalledWith(7)
    expect(onMessage).not.toHaveBeenCalled()
    act(() => voiceListener({ type: 'final', text: 'Then commit.' }))
    act(() => voiceListener({ type: 'end' }))
    expect(onMessage).toHaveBeenCalledWith('Run the tests. Then commit.', 'claude', undefined, 'build')
  })

  it('typing cancels the countdown', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    voice.stop.mockClear()
    render(composer(undefined))
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Dictate' })))
    act(() => voiceListener({ type: 'ready' }))
    act(() => voiceListener({ type: 'final', text: 'Draft' }))
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Draft, edited' } })
    expect(screen.queryByRole('button', { name: /Sending in/ })).toBeNull()
    act(() => vi.advanceTimersByTime(5_000))
    expect(voice.stop).not.toHaveBeenCalled()
  })
})
