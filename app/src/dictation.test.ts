import { describe, expect, it } from 'vitest'
import type { VoiceEvent } from '@shared/types'
import { DICTATION_IDLE, appendDictated, dictationStep, type Dictation } from './dictation'

function run(events: VoiceEvent[], from: Dictation = { ...DICTATION_IDLE, status: 'starting' }) {
  const texts: string[] = []
  let state = from
  for (const event of events) {
    const next = dictationStep(state, event)
    state = next.state
    if (next.text) texts.push(next.text)
  }
  return { state, texts }
}

describe('dictationStep', () => {
  it('shows partials and hands over only settled text', () => {
    const { state, texts } = run([
      { type: 'installing' },
      { type: 'ready' },
      { type: 'partial', text: 'fix the' },
      { type: 'final', text: 'Fix the build. ' },
      { type: 'partial', text: 'then run' }
    ])
    expect(state).toEqual({ status: 'listening', partial: 'then run', level: 0, error: null })
    expect(texts).toEqual(['Fix the build.'])
  })

  it('follows the microphone level', () => {
    expect(run([{ type: 'ready' }, { type: 'level', value: 0.6 }]).state.level).toBe(0.6)
  })

  it('returns to idle on end and explains an error', () => {
    expect(run([{ type: 'ready' }, { type: 'end' }]).state).toEqual(DICTATION_IDLE)
    const { state } = run([{ type: 'error', code: 'denied' }])
    expect(state.status).toBe('idle')
    expect(state.error).toMatch(/Privacy & Security/)
  })

  it('stays stopping when the helper becomes ready after the user stopped', () => {
    expect(run([{ type: 'ready' }], { ...DICTATION_IDLE, status: 'stopping' }).state.status).toBe('stopping')
  })
})

describe('appendDictated', () => {
  it('joins with a single space', () => {
    expect(appendDictated('', 'Hello')).toBe('Hello')
    expect(appendDictated('Hi', 'there')).toBe('Hi there')
    expect(appendDictated('Hi\n', 'there')).toBe('Hi\nthere')
  })
})
