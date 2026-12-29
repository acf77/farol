import { EventEmitter } from 'events'
import net from 'net'
import { beforeEach, expect, it, vi } from 'vitest'
import type { Pipeline } from '../shared/types'
import type { PipelineRunner } from './runner'
import { closeBridge, closeBridges, handleBridge, listenBridge, type BridgeHost } from './bridge-server'

const node: Pipeline['nodes'][number] = { id: 'n', name: 'n', type: 'shell', cmd: 'true', after: [], gate: true, x: 0, y: 0 }
const pipelines: Pipeline[] = ['one', 'two'].map((id) => ({ id, name: id, nodes: [node], gitHooks: ['pre-commit'] }))
vi.mock('./store', () => ({ loadPipelines: async () => pipelines }))
vi.mock('./git', () => ({ info: async () => ({ branch: 'main' }), currentBranch: async () => 'main' }))

const run = vi.fn<PipelineRunner['run']>()
const host = {
  runner: { run } as unknown as PipelineRunner,
  confinedCwd: async () => ({ dir: '/repo', checkout: '/repo' }),
  runGitAction: vi.fn()
} satisfies BridgeHost

beforeEach(() => {
  run.mockReset()
})

/** The run ends, cancelled, when its signal aborts; the caller goes away as soon as it began. */
function hangUpDuringRun(gone: AbortController): void {
  run.mockImplementation((p, _cwd, _branch, _origin, signal) =>
    new Promise((resolve) => {
      signal!.addEventListener('abort', () => resolve({ runId: 'r', pipelineId: p.id, ok: false, cancelled: true, steps: [] }))
      gone.abort()
    })
  )
}

it('stops a pipeline an agent asked for when the agent disconnects', async () => {
  const gone = new AbortController()
  hangUpDuringRun(gone)
  const reply = await handleBridge(host, { id: 1, op: 'run', cwd: '/repo', pipeline: 'one' }, '/repo', gone.signal)
  expect(reply).toMatchObject({ ok: true, op: 'run', failed: true })
})

it('stops a hook pipeline when the hook disconnects, and starts none after it', async () => {
  const gone = new AbortController()
  hangUpDuringRun(gone)
  const reply = await handleBridge(host, { id: 1, op: 'hook', cwd: '/repo', event: 'pre-commit' }, '/repo', gone.signal)
  expect(reply).toMatchObject({ ok: true, op: 'hook', failed: true })
  expect(run).toHaveBeenCalledTimes(1)
})

it('aborts what every open connection asked for when the app quits', async () => {
  const server = Object.assign(new EventEmitter(), { listen: vi.fn(), close: vi.fn() })
  const createServer = vi.spyOn(net, 'createServer').mockReturnValue(server as unknown as net.Server)
  const signals: AbortSignal[] = []
  listenBridge('/nowhere/bridge.sock', (_req, signal) => {
    signals.push(signal)
    return new Promise(() => undefined)
  })
  const connect = createServer.mock.calls[0]![0] as unknown as (socket: unknown) => void
  const sockets = [1, 2].map(() => Object.assign(new EventEmitter(), { write: vi.fn(), destroy: vi.fn() }))
  for (const socket of sockets) {
    connect(socket)
    socket.emit('data', Buffer.from('{"id":1,"op":"list","cwd":"/repo"}\n'))
  }
  expect(signals.map((s) => s.aborted)).toEqual([false, false])

  closeBridges()
  expect(server.close).toHaveBeenCalled()
  expect(signals.map((s) => s.aborted)).toEqual([true, true])
  for (const socket of sockets) expect(socket.destroy).toHaveBeenCalled()
  createServer.mockRestore()
})

it('stops serving a closed project, with its connections, and leaves the others alone', () => {
  const servers = [1, 2].map(() => Object.assign(new EventEmitter(), { listen: vi.fn(), close: vi.fn() }))
  const createServer = vi.spyOn(net, 'createServer')
  for (const server of servers) createServer.mockReturnValueOnce(server as unknown as net.Server)
  const signals: AbortSignal[] = []
  for (const file of ['/nowhere/one.sock', '/nowhere/two.sock']) {
    listenBridge(file, (_req, signal) => {
      signals.push(signal)
      return new Promise(() => undefined)
    })
    const connect = createServer.mock.calls.at(-1)![0] as unknown as (socket: unknown) => void
    const socket = Object.assign(new EventEmitter(), { write: vi.fn(), destroy: vi.fn() })
    connect(socket)
    socket.emit('data', Buffer.from('{"id":1,"op":"list","cwd":"/repo"}\n'))
  }
  closeBridge('/nowhere/one.sock')
  expect(servers.map((server) => server.close.mock.calls.length)).toEqual([1, 0])
  expect(signals.map((signal) => signal.aborted)).toEqual([true, false])
  closeBridges()
  createServer.mockRestore()
})
