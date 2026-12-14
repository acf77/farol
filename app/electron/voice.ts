import { spawn, type ChildProcess } from 'child_process'
import { takeLines } from '../shared/bridge'
import type { VoiceErrorCode, VoiceEvent, VoiceMessage } from '../shared/types'

/** A session that is never stopped ends on its own after this long. */
export const MAX_SESSION_MS = 5 * 60_000
/** How long the helper gets to settle its last words after "stop" before it is killed. */
export const STOP_GRACE_MS = 5_000

const CODES: ReadonlySet<string> = new Set<VoiceErrorCode>(['denied', 'unsupported', 'no-model', 'failed'])

/** One stdout line of native/farol-voice.swift, or null when it is not a known event. */
export function parseVoiceLine(line: string): VoiceEvent | null {
  let value: unknown
  try {
    value = JSON.parse(line)
  } catch {
    return null
  }
  if (!value || typeof value !== 'object') return null
  const { type, text, code, value: level } = value as Record<string, unknown>
  if (type === 'installing' || type === 'ready' || type === 'end') return { type }
  if ((type === 'partial' || type === 'final') && typeof text === 'string') return { type, text }
  if (type === 'level' && typeof level === 'number' && level >= 0 && level <= 1) return { type, value: level }
  if (type === 'error') return { type, code: CODES.has(code as string) ? (code as VoiceErrorCode) : 'failed' }
  return null
}

interface VoiceOptions {
  helperPath: string
  emit: (message: VoiceMessage) => void
  spawn?: typeof spawn
  platform?: NodeJS.Platform
}

interface Running {
  id: number
  child: ChildProcess
  timers: NodeJS.Timeout[]
  report: (event: VoiceEvent) => void
}

/**
 * At most one dictation helper at a time; a new start ends the running one with `end`, so moving to
 * another chat can dictate at once. Every session ends with exactly one `end` or `error`, unless it
 * is disposed, after which it emits nothing.
 */
export class VoiceSession {
  private running: Running | null = null
  private nextId = 1

  constructor(private readonly opts: VoiceOptions) {}

  /** The new session's id, or null when this is not a Mac. */
  start(): number | null {
    if ((this.opts.platform ?? process.platform) !== 'darwin') return null
    const previous = this.running
    if (previous) {
      previous.report({ type: 'end' })
      this.dispose()
    }
    const child = (this.opts.spawn ?? spawn)(this.opts.helperPath, [], { stdio: ['pipe', 'pipe', 'ignore'] })
    let ended = false
    const run: Running = {
      id: this.nextId++,
      child,
      timers: [],
      report: (event) => {
        if (this.running !== run || ended) return
        if (event.type === 'end' || event.type === 'error') ended = true
        this.opts.emit({ session: run.id, event })
      }
    }
    this.running = run
    let buffer = ''
    const { report } = run
    const settle = (fallback: VoiceErrorCode): void => {
      report({ type: 'error', code: fallback })
      this.detach(run)
    }

    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => {
      const { lines, rest } = takeLines(buffer + chunk)
      buffer = rest
      for (const line of lines) {
        const event = parseVoiceLine(line)
        if (event) report(event)
      }
    })
    child.stdin?.on('error', () => {})
    child.once('error', (err: NodeJS.ErrnoException) => settle(err.code === 'ENOENT' ? 'unsupported' : 'failed'))
    child.once('close', () => settle('failed'))
    run.timers.push(setTimeout(() => this.stop(run.id), MAX_SESSION_MS))
    return run.id
  }

  /** Asks session `id` to finish; its final text still arrives. Other ids are ignored. */
  stop(id: number): void {
    const run = this.running
    if (!run || run.id !== id) return
    const { stdin } = run.child
    if (!stdin || stdin.writableEnded) return
    stdin.end('stop\n')
    run.timers.push(setTimeout(() => run.child.kill('SIGKILL'), STOP_GRACE_MS))
  }

  /** Ends the session at once and silently, for a closed window, a crashed renderer or quit. */
  dispose(): void {
    const run = this.running
    if (!run) return
    this.detach(run)
    run.child.kill('SIGKILL')
  }

  private detach(run: Running): void {
    if (this.running !== run) return
    this.running = null
    for (const timer of run.timers) clearTimeout(timer)
  }
}
