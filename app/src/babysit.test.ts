import { describe, expect, it } from 'vitest'
import type { BabysitWatch } from '@shared/pr-babysit'
import type { BabysitRead } from '@shared/pr-babysit-read'
import { ago, babysitCommand, babysitLine, fixesLabel, pillVisible, rememberWakeCard, takeWakeCard } from './babysit'

const watch: BabysitWatch = {
  branch: 'feat/pr-babysit',
  checkout: '/repo',
  pr: 51,
  state: { status: 'watching', wakes: 1, budget: 3, seen: [] },
  push: true,
  reply: false,
  own: []
}

const read = (states: ('pending' | 'passed' | 'failed')[]): BabysitRead => ({
  snapshot: { state: 'open', headSha: 'a', checks: [], comments: [] },
  checks: states.map((state, i) => ({ name: ['Lint', 'Unit tests', 'E2E', 'Build'][i] ?? `c${i}`, state })),
  untrusted: 0
})

describe('babysitLine', () => {
  it('reads the checks while it watches', () => {
    expect(babysitLine(watch, undefined, false)).toEqual({ tone: 'watching', words: 'Checking #51…' })
    expect(babysitLine(watch, read(['passed', 'pending', 'pending']), false)).toMatchObject({ words: 'Checks running', detail: '1 of 3' })
    expect(babysitLine(watch, read(['passed', 'passed']), false)).toMatchObject({ words: 'Checks passed', detail: 'waiting for review' })
    expect(babysitLine({ ...watch, push: false }, read(['failed']), false)).toMatchObject({ words: '1 check failing', detail: 'waiting for your push' })
  })

  it('says a turn holds it, or that it is fixing what woke it', () => {
    expect(babysitLine(watch, read(['failed', 'passed']), true)).toMatchObject({ words: 'Waiting for this turn to end', detail: '1 check failed' })
    const woken = { ...watch, waking: true, woke: { at: 0, checks: 2, comments: 1 } }
    expect(babysitLine(woken, read(['failed']), true).words).toBe('Fixing 2 failed checks, 1 review comment')
  })

  it('says why it stopped, and offers what the amber ones need', () => {
    const stopped = (reason: BabysitWatch['state']['reason']): BabysitWatch => ({ ...watch, state: { ...watch.state, status: 'stopped', reason } })
    expect(babysitLine(stopped('merged'), undefined, false)).toEqual({ tone: 'pass', words: 'Stopped: #51 merged' })
    expect(babysitLine(stopped('closed'), undefined, false)).toEqual({ tone: 'quiet', words: 'Stopped: #51 closed' })
    expect(babysitLine(stopped('developer'), undefined, false)).toEqual({ tone: 'quiet', words: 'Stopped by you' })
    const spent = { ...stopped('exhausted'), state: { status: 'stopped' as const, reason: 'exhausted' as const, wakes: 3, budget: 3, seen: [] } }
    expect(babysitLine(spent, read(['failed', 'passed']), false)).toEqual({
      tone: 'amber',
      words: 'Stopped after 3 fixes',
      detail: '#51 still fails Lint',
      action: 'keep-going'
    })
    expect(babysitLine({ ...stopped(undefined), held: 'pre-push: E2E failed' }, undefined, false)).toEqual({
      tone: 'amber',
      words: 'Push held',
      detail: 'pre-push: E2E failed',
      action: 'open-changes'
    })
  })
})

describe('the pill', () => {
  it('counts fixes', () => expect(fixesLabel(watch)).toBe('1 of 3 fixes'))

  it('stays one more turn after the watch stops, then leaves', () => {
    const stopped = { ...watch, state: { ...watch.state, status: 'stopped' as const }, stoppedAt: 2 }
    const messages = [{ role: 'user' }, { role: 'assistant' }]
    expect(pillVisible(watch, messages)).toBe(true)
    expect(pillVisible(stopped, messages)).toBe(true)
    expect(pillVisible(stopped, [...messages, { role: 'assistant' }])).toBe(true)
    expect(pillVisible(stopped, [...messages, { role: 'user' }])).toBe(false)
    expect(pillVisible(undefined, messages)).toBe(false)
  })

  it('says how long ago at a glance', () => {
    expect(ago(0, 40_000)).toBe('40s')
    expect(ago(0, 12 * 60_000)).toBe('12 min')
    expect(ago(0, 3 * 3_600_000)).toBe('3 h')
  })
})

describe('/babysit', () => {
  it('starts, starts on a number, or stops; anything else goes to the agent', () => {
    expect(babysitCommand('/babysit')).toEqual({ kind: 'start' })
    expect(babysitCommand(' /babysit #51 ')).toEqual({ kind: 'start', pr: 51 })
    expect(babysitCommand('/babysit pr 51')).toEqual({ kind: 'start', pr: 51 })
    expect(babysitCommand('/babysit stop')).toEqual({ kind: 'stop' })
    expect(babysitCommand('/babysit the flaky test')).toBeUndefined()
    expect(babysitCommand('/babysitter')).toBeUndefined()
    expect(babysitCommand('please /babysit')).toBeUndefined()
  })
})

describe('the woken turn card hand-off', () => {
  it('is taken once, by the echo of the same prompt in the same chat', () => {
    const card = { pr: 51, checks: [{ name: 'Lint' }], comments: [] }
    rememberWakeCard('t1', ' Farol woke you ', card)
    expect(takeWakeCard('t2', 'Farol woke you')).toBeUndefined()
    expect(takeWakeCard('t1', 'Farol woke you')).toBe(card)
    expect(takeWakeCard('t1', 'Farol woke you')).toBeUndefined()
  })
})
