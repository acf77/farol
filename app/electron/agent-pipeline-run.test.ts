import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Pipeline, PipelineRunResult } from '../shared/types'
import { runForAgent } from './agent-pipeline-run'
import type { PipelineRunner } from './runner'

const node = (id: string, after: string[] = []): Pipeline['nodes'][number] => ({ id, name: id, type: 'shell', cmd: 'true', after, gate: true, x: 0, y: 0 })
const pipeline: Pipeline = { id: 'lint', name: 'Lint', nodes: [node('a'), node('b', ['a'])] }
const passed = (id: string): PipelineRunResult => ({ runId: `${id}:1`, pipelineId: id, ok: true, steps: [] })
const live = (): AbortSignal => new AbortController().signal

/** A runner whose run ends, cancelled, only when its signal aborts. */
const waitingRunner = () => ({
  run: vi.fn<PipelineRunner['run']>(
    (p, _cwd, _branch, _origin, signal) =>
      new Promise((resolve) => signal!.addEventListener('abort', () => resolve({ ...passed(p.id), ok: false, cancelled: true })))
  )
})

afterEach(() => vi.useRealTimers())

describe('runForAgent', () => {
  it('reports each step of its own run, with the output of the one that failed', async () => {
    const run = vi.fn<PipelineRunner['run']>(async (p) => ({
      ...passed(p.id),
      ok: false,
      steps: [
        { nodeId: 'a', ok: false, code: 2, output: 'bad line' },
        { nodeId: 'b', ok: false, code: 0, skipped: true, output: '' }
      ]
    }))
    const { text, failed } = await runForAgent({ run }, pipeline, '/repo', 'main', '/repo', live())
    expect(failed).toBe(true)
    expect(text).toBe('FAILED: Lint on main\n\n[FAIL] a (exit 2)\n[SKIP] b\n\n--- output: a ---\nbad line')
  })

  it('stops the run when whoever asked is gone', async () => {
    const gone = new AbortController()
    const done = runForAgent(waitingRunner(), pipeline, '/repo', 'main', '/repo', gone.signal)
    gone.abort()
    expect(await done).toMatchObject({ failed: true, text: expect.stringContaining('CANCELLED') })
  })

  it('stops the run after 15 minutes', async () => {
    vi.useFakeTimers()
    const done = runForAgent(waitingRunner(), pipeline, '/repo', 'main', '/repo', live())
    await vi.advanceTimersByTimeAsync(15 * 60 * 1000)
    expect(await done).toEqual({ failed: true, text: 'TIMED OUT after 15 minutes: Lint' })
  })

  it('leaves no timer behind when the run cannot start', async () => {
    vi.useFakeTimers()
    const run = vi.fn<PipelineRunner['run']>().mockRejectedValue(new Error('locked'))
    await expect(runForAgent({ run }, pipeline, '/repo', 'main', '/repo', live())).rejects.toThrow('locked')
    expect(vi.getTimerCount()).toBe(0)
  })
})
