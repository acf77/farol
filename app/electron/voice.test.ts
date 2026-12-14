import { EventEmitter } from 'events'
import { PassThrough } from 'stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChildProcess, spawn } from 'child_process'
import type { VoiceEvent } from '../shared/types'
import { MAX_SESSION_MS, STOP_GRACE_MS, VoiceSession, parseVoiceLine } from './voice'

/** Like a real child process, it reports 'close' later, not inside kill(). */
class FakeHelper extends EventEmitter {
  stdout = new PassThrough()
  stdin = new PassThrough()
  written = ''
  kill = vi.fn(() => true)
  constructor() {
    super()
    this.stdin.on('data', (chunk: Buffer) => (this.written += chunk.toString()))
  }
  say(...lines: object[]): void {
    this.stdout.write(lines.map((l) => JSON.stringify(l) + '\n').join(''))
  }
}

function session(platform: NodeJS.Platform = 'darwin') {
  const events: VoiceEvent[] = []
  const sessions: number[] = []
  const helpers: FakeHelper[] = []
  const fakeSpawn = vi.fn(() => {
    const helper = new FakeHelper()
    helpers.push(helper)
    return helper as unknown as ChildProcess
  })
  const voice = new VoiceSession({
    helperPath: '/app/farol-voice',
    emit: (m) => {
      sessions.push(m.session)
      events.push(m.event)
    },
    spawn: fakeSpawn as unknown as typeof spawn,
    platform
  })
  return { voice, events, sessions, helpers, fakeSpawn }
}

const flush = () => new Promise((resolve) => setImmediate(resolve))

describe('parseVoiceLine', () => {
  it('reads known events and rejects anything else', () => {
    expect(parseVoiceLine('{"type":"partial","text":"hel"}')).toEqual({ type: 'partial', text: 'hel' })
    expect(parseVoiceLine('{"type":"ready"}')).toEqual({ type: 'ready' })
    expect(parseVoiceLine('{"type":"level","value":0.4}')).toEqual({ type: 'level', value: 0.4 })
    expect(parseVoiceLine('{"type":"level","value":7}')).toBeNull()
    expect(parseVoiceLine('{"type":"error","code":"denied"}')).toEqual({ type: 'error', code: 'denied' })
    expect(parseVoiceLine('{"type":"error","code":"rm -rf"}')).toEqual({ type: 'error', code: 'failed' })
    expect(parseVoiceLine('{"type":"final"}')).toBeNull()
    expect(parseVoiceLine('{"type":"other"}')).toBeNull()
    expect(parseVoiceLine('not json')).toBeNull()
  })
})

describe('VoiceSession', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }))
  afterEach(() => vi.useRealTimers())

  it('runs one helper at a time with fixed arguments, and only on macOS', () => {
    const { voice, fakeSpawn } = session()
    expect(voice.start()).toBe(1)
    expect(fakeSpawn).toHaveBeenCalledWith('/app/farol-voice', [], { stdio: ['pipe', 'pipe', 'ignore'] })
    expect(session('linux').voice.start()).toBeNull()
  })

  it('a new start ends the running session, so another chat can dictate at once', async () => {
    const { voice, events, sessions, helpers } = session()
    const first = voice.start()!
    const second = voice.start()!
    expect(second).toBe(first + 1)
    expect(helpers[0].kill).toHaveBeenCalledWith('SIGKILL')
    expect(events).toEqual([{ type: 'end' }])
    expect(sessions).toEqual([first])
    helpers[0].emit('close', null, 'SIGKILL')
    helpers[1].say({ type: 'ready' })
    await flush()
    expect(sessions).toEqual([first, second])
  })

  it('forwards events tagged with the session, keeps text after stop, and allows a new session after close', async () => {
    const { voice, events, sessions, helpers } = session()
    const id = voice.start()!
    helpers[0].say({ type: 'ready' }, { type: 'partial', text: 'hel' })
    voice.stop(id)
    expect(helpers[0].written).toBe('stop\n')
    helpers[0].say({ type: 'final', text: 'hello' }, { type: 'end' })
    await flush()
    helpers[0].emit('close', 0, null)
    expect(events).toEqual([{ type: 'ready' }, { type: 'partial', text: 'hel' }, { type: 'final', text: 'hello' }, { type: 'end' }])
    expect(new Set(sessions)).toEqual(new Set([id]))
    expect(vi.getTimerCount()).toBe(0)
    expect(voice.start()).toBe(id + 1)
  })

  it('ignores a stop for another session', () => {
    const { voice, helpers } = session()
    const id = voice.start()!
    voice.stop(id + 1)
    expect(helpers[0].written).toBe('')
  })

  it('reports a helper that exits without saying why as failed, once', async () => {
    const { voice, events, helpers } = session()
    voice.start()
    helpers[0].say({ type: 'error', code: 'denied' })
    await flush()
    helpers[0].emit('close', 1, null)
    expect(events).toEqual([{ type: 'error', code: 'denied' }])

    voice.start()
    helpers[1].emit('close', null, 'SIGSEGV')
    expect(events.at(-1)).toEqual({ type: 'error', code: 'failed' })
  })

  it('reports a missing helper as unsupported', () => {
    const { voice, events, helpers } = session()
    voice.start()
    helpers[0].emit('error', Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }))
    expect(events).toEqual([{ type: 'error', code: 'unsupported' }])
    expect(voice.start()).not.toBeNull()
  })

  it('kills a helper that does not finish after stop', () => {
    const { voice, helpers } = session()
    voice.stop(voice.start()!)
    vi.advanceTimersByTime(STOP_GRACE_MS)
    expect(helpers[0].kill).toHaveBeenCalledWith('SIGKILL')
  })

  it('stops a session left running at the time limit', () => {
    const { voice, helpers } = session()
    voice.start()
    vi.advanceTimersByTime(MAX_SESSION_MS)
    expect(helpers[0].written).toBe('stop\n')
  })

  it('dispose kills at once, clears timers, frees the slot and emits nothing after', async () => {
    const { voice, events, helpers } = session()
    voice.start()
    voice.dispose()
    expect(helpers[0].kill).toHaveBeenCalledWith('SIGKILL')
    expect(vi.getTimerCount()).toBe(0)
    expect(voice.start()).toBe(2)
    helpers[0].say({ type: 'final', text: 'late' })
    await flush()
    helpers[0].emit('close', null, 'SIGKILL')
    expect(events).toEqual([])
    voice.dispose()
    voice.dispose()
  })
})
