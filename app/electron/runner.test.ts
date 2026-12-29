import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Pipeline, PipelineNode, RunEvent } from '../shared/types'
import { quoteShellArg } from '../shared/graph'
import type { StepVerdict } from '../shared/verdict'

const { spawn, runGit, listGit, onData, onExit, verdictFromOutput } = vi.hoisted(() => ({
  spawn: vi.fn(),
  listGit: vi.fn<(cwd: string, args: string[], signal: AbortSignal) => Promise<string[]>>(),
  runGit: vi.fn<(cwd: string, args: string[], rel: string, signal: AbortSignal) => Promise<{ preview: string; truncated: boolean }>>(),
  onData: vi.fn<(listener: (chunk: string) => void) => void>(),
  onExit: vi.fn<(listener: (event: { exitCode: number; signal?: number }) => void) => void>(),
  verdictFromOutput: vi.fn<(output: string) => Promise<StepVerdict | null>>()
}))

vi.mock('node-pty', () => ({ spawn }))
vi.mock('child_process', () => ({ spawn: vi.fn() }))
vi.mock('./bin', () => ({
  resolveBinFrom: vi.fn(() => 'mock-ai'),
  aiEnv: vi.fn(() => ({}))
}))
const { sessionExec } = vi.hoisted(() => ({
  sessionExec: vi.fn<(cmd: string) => Promise<{ code: number }>>()
}))
vi.mock('./session', () => ({
  PtySession: class {
    proc = { pid: 4242 }
    whenReady = vi.fn().mockResolvedValue(true)
    exec = sessionExec
    interrupt = vi.fn()
    kill = vi.fn()
  },
  defaultShell: vi.fn(() => '/bin/sh'),
  pipelineEnv: vi.fn(() => ({}))
}))
vi.mock('./git-artifact', () => ({ runGitToArtifact: runGit, listGitFiles: listGit }))
const { waitForExit, stillRunning } = vi.hoisted(() => ({
  waitForExit: vi.fn<(pids: number[], timeoutMs?: number) => Promise<boolean>>().mockResolvedValue(true),
  stillRunning: vi.fn<(pids: number[]) => number[]>().mockReturnValue([])
}))
vi.mock('./kill', () => ({ killPty: vi.fn(), killPidTree: vi.fn(), waitForExit, stillRunning }))
vi.mock('./jev', () => ({ verdictFromOutput }))
vi.mock('./remote', () => ({
  openRemote: vi.fn(),
  SignInRequired: class SignInRequired extends Error {},
  PaymentRequired: class PaymentRequired extends Error {}
}))
// The remote tests exercise remote runs, which ship behind this flag.
vi.mock('../shared/features', () => ({ REMOTE_ENABLED: true }))
// The real store reads Electron's userData, which does not exist under vitest.
vi.mock('./store', async () => {
  const { defaultSettings } = await import('../shared/settings')
  return { loadSettings: vi.fn(async () => defaultSettings()) }
})
vi.mock('fs', () => ({
  default: {
    mkdirSync: vi.fn(),
    existsSync: vi.fn(() => false),
    writeFileSync: vi.fn()
  }
}))

import { PipelineRunner } from './runner'
import { PaymentRequired, SignInRequired } from './remote'
import { lockCheckout, unlockCheckout } from './checkout-lock'

const pipeline: Pipeline = {
  id: 'review',
  name: 'Review',
  nodes: [
    {
      id: 'ai-review',
      name: 'AI review',
      type: 'ai',
      ai: 'claude',
      cmd: 'Review the changes',
      after: [],
      x: 0,
      y: 0
    }
  ]
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  spawn.mockReset().mockReturnValue({ onData, onExit, pid: 4242 })
  sessionExec.mockReset().mockResolvedValue({ code: 0 })
  verdictFromOutput.mockReset().mockResolvedValue(null)
  listGit.mockReset().mockResolvedValue([])
})

afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
})

function evaluation() {
  let resolve!: (verdict: StepVerdict | null) => void
  const promise = new Promise<StepVerdict | null>((done) => {
    resolve = done
  })
  verdictFromOutput.mockReturnValueOnce(promise)
  return { promise, resolve }
}

async function startRun(selected: Pipeline = pipeline) {
  const events: RunEvent[] = []
  const runner = new PipelineRunner((event) => events.push(event))
  const result = runner.run(selected, '/mock/project', 'main')
  await vi.waitFor(() => expect(onExit).toHaveBeenCalledTimes(1))
  expect(spawn).toHaveBeenCalledTimes(1)
  expect(onData).toHaveBeenCalledTimes(1)
  return {
    runner,
    events,
    result,
    data: onData.mock.calls[0][0],
    exit: onExit.mock.calls[0][0]
  }
}

describe('PipelineRunner async Jev verdict fallback', () => {
  it.each([
    { verdict: 'pass', exitCode: 7, code: 0, ok: true },
    { verdict: 'fail', exitCode: 0, code: 1, ok: false }
  ])('uses explicit FAROL_VERDICT $verdict without asking Jev', async ({ verdict, exitCode, code, ok }) => {
    const run = await startRun()
    const output = `Review complete\nFAROL_VERDICT: ${verdict}\n`
    run.data(output)
    run.exit({ exitCode })

    const result = await run.result
    expect(verdictFromOutput).not.toHaveBeenCalled()
    expect(result).toMatchObject({ ok, cancelled: undefined })
    expect(result.steps).toEqual([{ nodeId: 'ai-review', ok, code, output }])
    expect(run.events.filter((event) => event.kind === 'step-end')).toEqual([
      expect.objectContaining({ nodeId: 'ai-review', ok, code, cancelled: undefined })
    ])
    expect(run.events.filter((event) => event.kind === 'end')).toEqual([
      expect.objectContaining({ ok, cancelled: undefined })
    ])
  })

  it.each([
    { name: 'zero', exitCode: 0, signal: undefined, code: 0, ok: true },
    { name: 'nonzero', exitCode: 23, signal: undefined, code: 23, ok: false },
    { name: 'SIGABRT', exitCode: 0, signal: 6, code: 134, ok: false }
  ])('keeps the raw $name exit when Jev resolves null', async ({ exitCode, signal, code, ok }) => {
    const jev = evaluation()
    const run = await startRun()
    const output = 'Review complete without a verdict\n'
    run.data(output)
    run.exit({ exitCode, signal })

    expect(verdictFromOutput).toHaveBeenCalledExactlyOnceWith(output)
    await vi.advanceTimersByTimeAsync(0)
    expect(run.events.filter((event) => event.kind === 'step-end' || event.kind === 'end')).toEqual([])
    jev.resolve(null)

    const result = await run.result
    expect(result).toMatchObject({ ok, cancelled: undefined })
    expect(result.steps).toEqual([{ nodeId: 'ai-review', ok, code, output }])
    expect(run.events.filter((event) => event.kind === 'step-end')).toEqual([
      expect.objectContaining({ nodeId: 'ai-review', ok, code, cancelled: undefined })
    ])
    expect(run.events.filter((event) => event.kind === 'end')).toEqual([
      expect.objectContaining({ ok, cancelled: undefined })
    ])
  })

  it.each([
    { verdict: 'pass' as const, exitCode: 23, code: 0, ok: true },
    { verdict: 'fail' as const, exitCode: 0, code: 1, ok: false }
  ])('waits for Jev to resolve $verdict before settling the step', async ({ verdict, exitCode, code, ok }) => {
    const jev = evaluation()
    const run = await startRun()
    const output = 'Review complete without a verdict\n'
    run.data(output)
    run.exit({ exitCode })

    expect(verdictFromOutput).toHaveBeenCalledExactlyOnceWith(output)
    await vi.advanceTimersByTimeAsync(0)
    expect(run.events.filter((event) => event.kind === 'step-end' || event.kind === 'end')).toEqual([])
    jev.resolve(verdict)

    const result = await run.result
    expect(result).toMatchObject({ ok, cancelled: undefined })
    expect(result.steps).toEqual([{ nodeId: 'ai-review', ok, code, output }])
    expect(run.events.filter((event) => event.kind === 'step-end')).toEqual([
      expect.objectContaining({ nodeId: 'ai-review', ok, code, cancelled: undefined })
    ])
  })

  it.each<StepVerdict | null>(['pass', 'fail', null])(
    'stays cancelled when pending Jev later resolves %s',
    async (verdict) => {
      const jev = evaluation()
      const run = await startRun({
        ...pipeline,
        nodes: [
          ...pipeline.nodes,
          { ...pipeline.nodes[0], id: 'follow-up', after: ['ai-review'] }
        ]
      })
      const output = 'Review complete without a verdict\n'
      run.data(output)
      run.exit({ exitCode: 0 })

      expect(verdictFromOutput).toHaveBeenCalledExactlyOnceWith(output)
      await vi.advanceTimersByTimeAsync(0)
      expect(run.events.filter((event) => event.kind === 'step-end' || event.kind === 'end')).toEqual([])
      run.runner.cancel(pipeline.id)

      const result = await run.result
      expect(result).toMatchObject({ ok: false, cancelled: true, reportPath: undefined })
      expect(result.steps).toEqual([
        { nodeId: 'ai-review', ok: false, code: 130, output },
        { nodeId: 'follow-up', ok: false, code: 130, skipped: true, output: '' }
      ])
      expect(run.events.filter((event) => event.kind === 'step-end')).toEqual([
        expect.objectContaining({ nodeId: 'ai-review', ok: false, code: 130, cancelled: true }),
        expect.objectContaining({ nodeId: 'follow-up', ok: false, code: 130, cancelled: true })
      ])
      expect(run.events.filter((event) => event.kind === 'end')).toEqual([
        expect.objectContaining({ ok: false, cancelled: true })
      ])
      const settledEvents = structuredClone(run.events)
      const settledResult = structuredClone(result)

      jev.resolve(verdict)
      await jev.promise
      await Promise.resolve()

      expect(run.events).toEqual(settledEvents)
      expect(await run.result).toEqual(settledResult)
      expect(spawn).toHaveBeenCalledTimes(1)
      expect(verdictFromOutput).toHaveBeenCalledTimes(1)
    }
  )
})

describe('PipelineRunner remote target', () => {
  const remotePipeline: Pipeline = {
    id: 'remote',
    name: 'Remote',
    target: 'remote',
    nodes: [
      { id: 'lint', name: 'Lint', type: 'shell', cmd: 'npm run lint', after: [], x: 0, y: 0 },
      { id: 'test', name: 'Test', type: 'shell', cmd: 'npm test', after: ['lint'], x: 0, y: 0 }
    ]
  }

  // A failed sandbox start waits REMOTE_START_BACKOFF_MS (500 ms, then 1 s) on a real timer.
  beforeEach(() => {
    vi.useRealTimers()
  })

  function workspace(codes: Record<string, number> = {}) {
    return {
      summary: '2 files, 0.1 MB',
      exec: vi.fn(async (cmd: string, onChunk: (chunk: string) => void) => {
        onChunk(`ran ${cmd}\r\n`)
        return codes[cmd] ?? 0
      }),
      close: vi.fn().mockResolvedValue(undefined)
    }
  }

  it('runs shell steps in the sandbox and stops it afterwards', async () => {
    const remote = workspace()
    const events: RunEvent[] = []
    const runner = new PipelineRunner((event) => events.push(event), async () => remote)

    const result = await runner.run(remotePipeline, '/mock/project', 'main')

    expect(remote.exec.mock.calls.map(([cmd]) => cmd)).toEqual(['npm run lint', 'npm test'])
    expect(result.ok).toBe(true)
    // Step results keep plain text: plainText turns the terminal's \r\n into \n.
    expect(result.steps[1].output).toBe('ran npm test\n')
    expect(events).toContainEqual(
      expect.objectContaining({ kind: 'output', chunk: expect.stringContaining('2 files, 0.1 MB') })
    )
    expect(remote.close).toHaveBeenCalled()
    expect(spawn).not.toHaveBeenCalled()
  })

  it('runs git steps first, passes the result as a quoted ${as} and sends the file in the snapshot', async () => {
    runGit.mockResolvedValue({ preview: "it's a diff\n", truncated: false })
    const remote = workspace()
    const openRemote = vi.fn(async () => remote)
    const runner = new PipelineRunner(() => undefined, openRemote)
    const gitPipeline: Pipeline = {
      id: 'git',
      name: 'Git',
      target: 'remote',
      nodes: [
        { id: 'lint', name: 'Lint', type: 'shell', cmd: 'echo ${diff} ${diff_file}', after: ['d'], x: 0, y: 0 },
        { id: 'd', name: 'Diff', type: 'git', op: 'diff', base: 'main', paths: ['*.go'], as: 'diff', cmd: '', after: [], x: 0, y: 0 }
      ]
    }

    const result = await runner.run(gitPipeline, '/mock/project', 'main')

    expect(runGit).toHaveBeenCalledWith(
      '/mock/project',
      ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', 'main', '--', '*.go'],
      '.farol/git/git/diff.patch',
      expect.any(AbortSignal)
    )
    expect(openRemote).toHaveBeenCalledWith('/mock/project', expect.any(AbortSignal), ['.farol/git/git/diff.patch'])
    expect(remote.exec.mock.calls.map(([cmd]) => cmd)).toEqual([`echo 'it'\\''s a diff' '.farol/git/git/diff.patch'`])
    expect(result.ok).toBe(true)
  })

  it('fails a step whose own text is over the command limit, without running it', async () => {
    const remote = workspace()
    const runner = new PipelineRunner(() => undefined, vi.fn(async () => remote))
    const pipeline: Pipeline = {
      id: 'big',
      name: 'Big',
      target: 'remote',
      nodes: [{ id: 'a', name: 'A', type: 'shell', cmd: 'x'.repeat(130_000), after: [], x: 0, y: 0 }]
    }

    const result = await runner.run(pipeline, '/mock/project', 'main')

    expect(result.ok).toBe(false)
    expect(remote.exec).not.toHaveBeenCalled()
  })

  it.each([
    ['output longer than the preview', 'x'.repeat(100_000), true],
    ['quotes, which grow when quoted', "'".repeat(30_000), false],
    ['multibyte text', '€'.repeat(40_000), false]
  ])('keeps a command with a long git result (%s) used twice within the limit', async (_, preview, truncated) => {
    runGit.mockResolvedValue({ preview, truncated })
    const remote = workspace()
    const runner = new PipelineRunner(() => undefined, async () => remote)
    await runner.run(
      {
        ...remotePipeline,
        nodes: [
          { id: 'd', name: 'Diff', type: 'git', op: 'diff', as: 'diff', cmd: '', after: [], x: 0, y: 0 },
          { id: 's', name: 'Show', type: 'shell', cmd: 'echo ${diff} ${diff}', after: ['d'], x: 0, y: 0 }
        ]
      },
      '/mock/project',
      'main'
    )
    const [cmd] = remote.exec.mock.calls[0]
    expect(Buffer.byteLength(quoteShellArg(cmd))).toBeLessThanOrEqual(120_000)
    expect(cmd).toContain('[cut')
  })

  it('leaves likely-secret files out of a remote diff', async () => {
    listGit.mockResolvedValue(['src/a.go', '.env', 'keys/id_rsa'])
    runGit.mockResolvedValue({ preview: 'diff', truncated: false })
    const runner = new PipelineRunner(() => undefined, async () => workspace())
    await runner.run(
      {
        ...remotePipeline,
        nodes: [{ id: 'd', name: 'Diff', type: 'git', op: 'diff', base: 'main', cmd: '', after: [], x: 0, y: 0 }]
      },
      '/mock/project',
      'main'
    )
    expect(listGit).toHaveBeenCalledWith(
      '/mock/project',
      ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', '--name-only', '-z', 'main', '--'],
      expect.any(AbortSignal)
    )
    expect(runGit.mock.calls[0][1]).toEqual([
      'diff', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', 'main', '--', ':(top,exclude,literal).env', ':(top,exclude,literal)keys/id_rsa'
    ])
  })

  it('refuses a remote git step that waits on a shell step', async () => {
    const runner = new PipelineRunner(() => undefined, async () => workspace())
    const result = await runner.run(
      {
        ...remotePipeline,
        nodes: [
          remotePipeline.nodes[0],
          { id: 'd', name: 'Diff', type: 'git', op: 'diff', cmd: '', after: ['lint'], x: 0, y: 0 }
        ]
      },
      '/mock/project',
      'main'
    )
    expect(result.ok).toBe(false)
    expect(result.steps[0].output).toContain('cannot run after a shell or AI step')
  })

  it('fails the step and skips its descendants on a non-zero remote exit', async () => {
    const remote = workspace({ 'npm run lint': 2 })
    const runner = new PipelineRunner(() => undefined, async () => remote)

    const result = await runner.run(remotePipeline, '/mock/project', 'main')

    expect(result).toMatchObject({ ok: false, failedNodeId: 'lint' })
    expect(remote.exec).toHaveBeenCalledTimes(1)
    expect(remote.close).toHaveBeenCalled()
  })

  it('skips the whole cone below a gated failure, but runs the children of an ungated one', async () => {
    const remote = workspace({ a: 2, d: 3 })
    const events: RunEvent[] = []
    const runner = new PipelineRunner((event) => events.push(event), async () => remote)
    const shell = (id: string, after: string[], gate?: boolean): PipelineNode => ({
      id,
      name: id,
      type: 'shell',
      cmd: id,
      after,
      x: 0,
      y: 0,
      ...(gate === undefined ? {} : { gate })
    })

    const result = await runner.run(
      { ...remotePipeline, nodes: [shell('a', []), shell('b', ['a']), shell('c', ['b']), shell('d', [], false), shell('e', ['d'])] },
      '/mock/project',
      'main'
    )

    expect(remote.exec.mock.calls.map(([cmd]) => cmd).sort()).toEqual(['a', 'd', 'e'])
    expect(result.ok).toBe(false)
    const step = (id: string) => result.steps.find((s) => s.nodeId === id)
    expect(step('b')).toMatchObject({ skipped: true, code: 0 })
    expect(step('c')).toMatchObject({ skipped: true, code: 0 })
    expect(step('e')).toMatchObject({ ok: true })
    const skippedEnds = events.filter((e) => e.kind === 'step-end' && e.skipped).map((e) => (e as { nodeId: string }).nodeId)
    expect(skippedEnds.sort()).toEqual(['b', 'c'])
  })

  it('ends the run with the reason when the sandbox cannot start', async () => {
    const events: RunEvent[] = []
    const runner = new PipelineRunner(
      (event) => events.push(event),
      async () => {
        throw new Error('Remote service is not configured.')
      }
    )

    const result = await runner.run(remotePipeline, '/mock/project', 'main')

    expect(result).toMatchObject({ ok: false, cancelled: undefined })
    expect(events).toContainEqual(
      expect.objectContaining({ kind: 'output', chunk: expect.stringContaining('Remote service is not configured.') })
    )
    expect(events.at(-1)).toMatchObject({ kind: 'end', ok: false })
  })

  it('asks to sign in, without retrying, when there is no session', async () => {
    const events: RunEvent[] = []
    const open = vi.fn().mockRejectedValue(new SignInRequired())
    const runner = new PipelineRunner((event) => events.push(event), open)

    const result = await runner.run(remotePipeline, '/mock/project', 'main')

    expect(open).toHaveBeenCalledTimes(1)
    expect(result.ok).toBe(false)
    const output = events.flatMap((e) => (e.kind === 'output' ? [e.chunk] : [])).join('')
    expect(output).toContain('Sign in to run remote pipelines.')
    expect(output).not.toMatch(/https?:|attempt/)
  })

  it('shows the 402 message, without retrying or links', async () => {
    const events: RunEvent[] = []
    const open = vi.fn().mockRejectedValue(new PaymentRequired('Free sandboxes used up.'))
    const runner = new PipelineRunner((event) => events.push(event), open)

    const result = await runner.run(remotePipeline, '/mock/project', 'main')

    expect(open).toHaveBeenCalledTimes(1)
    expect(result.ok).toBe(false)
    const output = events.flatMap((e) => (e.kind === 'output' ? [e.chunk] : [])).join('')
    expect(output).toContain('Free sandboxes used up.')
    expect(output).not.toMatch(/https?:|attempt/)
  })

  it('retries the sandbox start up to three times, then fails', async () => {
    const open = vi.fn().mockRejectedValue(new Error('boot failed'))
    const runner = new PipelineRunner(() => undefined, open)

    const result = await runner.run(remotePipeline, '/mock/project', 'main')

    expect(open).toHaveBeenCalledTimes(3)
    expect(result.ok).toBe(false)
    expect(spawn).not.toHaveBeenCalled()
  })

  it('succeeds when a retry brings the sandbox up', async () => {
    const remote = workspace()
    const open = vi.fn().mockRejectedValueOnce(new Error('flaky')).mockResolvedValue(remote)
    const runner = new PipelineRunner(() => undefined, open)

    const result = await runner.run(remotePipeline, '/mock/project', 'main')

    expect(open).toHaveBeenCalledTimes(2)
    expect(result.ok).toBe(true)
  })

  it('runs on this machine after three failed starts when fallbackLocal is set', async () => {
    const open = vi.fn().mockRejectedValue(new Error('boot failed'))
    const events: RunEvent[] = []
    const runner = new PipelineRunner((event) => events.push(event), open)

    await runner.run({ ...remotePipeline, fallbackLocal: true }, '/mock/project', 'main')

    expect(open).toHaveBeenCalledTimes(3)
    expect(events).toContainEqual(
      expect.objectContaining({ kind: 'output', chunk: expect.stringContaining('falling back to this machine') })
    )
    // Shell steps on this machine run in the login shell session.
    expect(sessionExec.mock.calls.map(([cmd]) => cmd)).toEqual(['npm run lint', 'npm test'])
  })
})

describe('PipelineRunner waiting for a busy slot', () => {
  it('lets a caller that gives up leave at once, without touching the run it waited behind', async () => {
    const runner = new PipelineRunner(() => undefined)
    const first = runner.run(pipeline, '/mock/one', 'main')
    await vi.waitFor(() => expect(onExit).toHaveBeenCalledTimes(1))
    const gone = new AbortController()
    let left: unknown
    const second = runner.run(pipeline, '/mock/two', 'fix', 'agent', gone.signal).then((result) => (left = result))
    gone.abort()
    await second

    expect(left).toMatchObject({ ok: false, cancelled: true, steps: [] })
    expect(onExit).toHaveBeenCalledTimes(1)
    runner.cancel(pipeline.id)
    expect(await first).toMatchObject({ cancelled: true })
  })

  it('starts nothing once the app quits, not even a run that waited for its slot', async () => {
    const starts: string[] = []
    const runner = new PipelineRunner((event) => {
      if (event.kind === 'start') starts.push(event.cwd)
    })
    const first = runner.run(pipeline, '/mock/one', 'main')
    await vi.waitFor(() => expect(onExit).toHaveBeenCalledTimes(1))
    const second = runner.run(pipeline, '/mock/two', 'fix', 'agent', new AbortController().signal)
    runner.shutdown()

    expect(await first).toMatchObject({ cancelled: true })
    expect(await second).toMatchObject({ ok: false, cancelled: true, steps: [] })
    expect(await runner.run(pipeline, '/mock/three', 'main')).toMatchObject({ cancelled: true })
    expect(() => runner.start(pipeline, '/mock/four', 'main')).toThrow('quitting')
    expect(starts).toEqual(['/mock/one'])
  })

  it('gives each caller the result of its own run, in its own folder', async () => {
    const starts: string[] = []
    const runner = new PipelineRunner((event) => {
      if (event.kind === 'start') starts.push(event.cwd)
    })
    const first = runner.run(pipeline, '/mock/one', 'main')
    await vi.waitFor(() => expect(onExit).toHaveBeenCalledTimes(1))
    const second = runner.run(pipeline, '/mock/two', 'fix')
    expect(starts).toEqual(['/mock/one'])
    runner.cancel(pipeline.id)
    await first
    await vi.waitFor(() => expect(starts).toEqual(['/mock/one', '/mock/two']))
    runner.cancel(pipeline.id)
    expect((await second).cancelled).toBe(true)
  })
})

describe('PipelineRunner cancelIn', () => {
  it('stops runs inside the folder, waits for them, and leaves other folders alone', async () => {
    const events: RunEvent[] = []
    const runner = new PipelineRunner((event) => events.push(event))
    const inside = runner.run(pipeline, '/mock/project/wt', 'feat')
    await vi.waitFor(() => expect(onExit).toHaveBeenCalledTimes(1))
    const other = runner.start({ ...pipeline, id: 'other' }, '/mock/project-other', 'main')

    expect(await runner.cancelIn('/mock/project/wt')).toBe(true)

    expect(await inside).toMatchObject({ cancelled: true })
    expect(events.filter((event) => event.kind === 'end' && event.runId === other)).toEqual([])
    runner.cancelAll()
  })

  it('keeps a process that did not exit, so a retry waits for it again', async () => {
    const runner = new PipelineRunner(() => undefined)
    const inside = runner.run(pipeline, '/mock/project/wt', 'feat')
    await vi.waitFor(() => expect(onExit).toHaveBeenCalledTimes(1))
    waitForExit.mockResolvedValueOnce(false)
    stillRunning.mockReturnValueOnce([4242])

    expect(await runner.cancelIn('/mock/project/wt')).toBe(false)
    await inside
    expect(await runner.cancelIn('/mock/project/wt')).toBe(true)
    expect(waitForExit).toHaveBeenLastCalledWith([4242], expect.any(Number))
  })

  it('remembers processes of a run cancelled through the normal path', async () => {
    const runner = new PipelineRunner(() => undefined)
    const inside = runner.run(pipeline, '/mock/project/wt', 'feat')
    await vi.waitFor(() => expect(onExit).toHaveBeenCalledTimes(1))
    runner.cancel(pipeline.id)
    await inside

    await runner.cancelIn('/mock/project/wt')

    expect(waitForExit).toHaveBeenLastCalledWith([4242], expect.any(Number))
  })

  it('refuses to start a run inside a folder that is being deleted', () => {
    const runner = new PipelineRunner(() => undefined)
    const key = lockCheckout('/mock/project/wt')!
    try {
      expect(() => runner.start(pipeline, '/mock/project/wt/sub', 'feat')).toThrow('being deleted')
    } finally {
      unlockCheckout(key)
    }
  })
})
