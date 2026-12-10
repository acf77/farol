import { EventEmitter } from 'events'
import fs from 'fs'
import path from 'path'
import { PassThrough } from 'stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentTaskEvent, AgentTaskRequest } from '../shared/types'

const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }))
vi.mock('child_process', async (original) => ({ ...(await original<typeof import('child_process')>()), spawn }))
vi.mock('./bin', () => ({
  aiEnv: () => ({}),
  resolveBin: (name: string) => name,
  resolveBinFrom: (bins: string[]) => `/fake/${bins[0]}`
}))
vi.mock('./jev', () => ({ selectPipelines: async () => null, selectTools: async () => null }))
vi.mock('./backoff', () => ({ backoffWait: async () => {} }))

import { AgentController } from './agent-controller'
import { makeTempGitRepo } from './agent-controller-test-helpers'
import { SANDBOX_EXEC, canConfine } from './subagent-sandbox'

let repo: string
const platform = Object.getOwnPropertyDescriptor(process, 'platform') as PropertyDescriptor

beforeEach(() => {
  spawn.mockReset()
  repo = makeTempGitRepo('farol-wire-', { 'a.txt': 'one\n' })
})

afterEach(() => {
  Object.defineProperty(process, 'platform', platform)
  fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})

const request = (mode: 'build' | 'plan'): AgentTaskRequest => ({
  id: 'wire',
  provider: 'claude',
  mode,
  prompt: 'Work on it',
  cwd: repo,
  checkout: repo,
  branch: 'main',
  maxAttempts: 1,
  pipelines: [{ id: 'check', name: 'Check', nodes: [{ id: 'check', name: 'Check', type: 'shell', cmd: 'true', after: [], x: 0, y: 0 }] }]
})

interface Launch {
  bin: string
  args: string[]
  cwd: string
}

/** What the nth process the controller started was launched with; the first is the chat's own agent. */
const launched = (n: number): Launch => {
  const [bin, args, options] = spawn.mock.calls[n] as [string, string[], { cwd: string }]
  return { bin, args, cwd: options.cwd }
}

/** The chat's own agent stays running while the test delegates, as it does during its own `delegate` call. */
async function whileAgentRuns(mode: 'build' | 'plan', during: (controller: AgentController) => Promise<void>) {
  const parent = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() })
  spawn.mockReturnValueOnce(parent).mockImplementation(() => {
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() })
    queueMicrotask(() => {
      child.stdout.write(JSON.stringify({ type: 'result', result: 'Done.' }) + '\n')
      child.emit('close', 0)
    })
    return child
  })
  const events: AgentTaskEvent[] = []
  const controller = new AgentController({ run: vi.fn() }, (event) => events.push(event))
  controller.start(request(mode))
  await vi.waitFor(() => expect(spawn).toHaveBeenCalledTimes(1))
  await during(controller)
  parent.stdout.write(JSON.stringify({ type: 'result', result: 'FAROL_PIPELINES: []' }) + '\n')
  parent.emit('close', 0)
  await vi.waitFor(() => expect(events.some((e) => e.kind === 'status' && e.status === 'completed')).toBe(true), { timeout: 15_000 })
}

describe('how a subagent that writes is launched', () => {
  it.skipIf(!canConfine())('puts an OMP writer in its copy under a profile that protects the checkout and its Git data', async () => {
    await whileAgentRuns('build', async (controller) => {
      const result = await controller.delegate('wire', { tasks: [{ task: 'Edit a.txt', provider: 'omp' }] })
      expect(result).toMatchObject({ ok: true, failed: false })
    })
    expect(spawn).toHaveBeenCalledTimes(2)
    const omp = launched(1)
    expect(omp.bin).toBe(SANDBOX_EXEC)
    expect(omp.args.slice(0, 1)).toEqual(['-p'])
    const [, profile, cli, ...rest] = omp.args
    expect(cli).toBe('/fake/omp')
    expect(rest).toEqual(expect.arrayContaining(['--mode', 'json', '--tools']))
    expect(profile).toContain(`(subpath ${JSON.stringify(repo)})`)
    expect(profile).toContain(`(subpath ${JSON.stringify(path.join(repo, '.git'))})`)
    expect(profile).toMatch(/\(require-not \(subpath "[^"]*farol-subagents[^"]*"\)\)/)
    // It works in a private copy, never in the checkout.
    expect(omp.cwd).not.toBe(repo)
    expect(omp.cwd).toContain('farol-subagents')
  }, 30_000)

  it('leaves Codex to its own sandbox: it is not started under Farol’s, and not without one', async () => {
    await whileAgentRuns('build', async (controller) => {
      expect(await controller.delegate('wire', { tasks: [{ task: 'Edit a.txt', provider: 'codex' }] })).toMatchObject({ ok: true })
    })
    const codex = launched(1)
    expect(codex.bin).toBe('/fake/codex')
    expect(codex.args.slice(0, 2)).toEqual(['exec', '--json'])
    expect(codex.args[codex.args.indexOf('--sandbox') + 1]).toBe('workspace-write')
    expect(codex.cwd).not.toBe(repo)
  }, 30_000)

  it('does not wrap a read-only subagent in Plan, which uses the CLI’s own read-only mode in the checkout', async () => {
    await whileAgentRuns('plan', async (controller) => {
      expect(await controller.delegate('wire', { tasks: [{ task: 'Look', provider: 'omp' }] })).toMatchObject({ ok: true })
    })
    const omp = launched(1)
    expect(omp.bin).toBe('/fake/omp')
    expect(omp.args[omp.args.indexOf('--tools') + 1]).toBe('read,glob,grep,lsp,web_search')
    expect(omp.cwd).toBe(repo)
  }, 30_000)

  it('passes an OpenCode subagent the environment its launch asks for: web search on, its run config merged in', async () => {
    await whileAgentRuns('plan', async (controller) => {
      expect(await controller.delegate('wire', { tasks: [{ task: 'Look', provider: 'opencode' }] })).toMatchObject({ ok: true })
    })
    const [, , options] = spawn.mock.calls[1] as [string, string[], { env: Record<string, string> }]
    expect(options.env.OPENCODE_ENABLE_EXA).toBe('1')
    expect(JSON.parse(options.env.OPENCODE_CONFIG_CONTENT)).toMatchObject({ permission: { webfetch: 'allow', websearch: 'allow' } })
  }, 30_000)

  it('refuses a writer that Farol cannot confine here, before anything starts, and still allows Claude and Codex', async () => {
    Object.defineProperty(process, 'platform', { value: 'linux' })
    expect(canConfine()).toBe(false)
    await whileAgentRuns('build', async (controller) => {
      for (const provider of ['omp', 'opencode', 'cursor', 'antigravity', 'openrouter']) {
        expect(await controller.delegate('wire', { tasks: [{ task: 'Edit a.txt', provider }] })).toEqual({
          ok: false,
          message: `Farol can confine a ${provider} subagent that writes only on macOS. Use Claude or Codex, or Plan mode.`
        })
      }
      expect(spawn).toHaveBeenCalledTimes(1)
      expect(await controller.delegate('wire', { tasks: [{ task: 'Edit a.txt', provider: 'codex' }] })).toMatchObject({ ok: true })
    })
    expect(spawn).toHaveBeenCalledTimes(2)
  }, 30_000)

  it('never starts a writer without the confinement its CLI needs, whoever asks', async () => {
    const controller = new AgentController({ run: vi.fn() }, () => {})
    const refusal = (task: object, provider: string, subagent?: { sandbox?: string }) =>
      (controller as unknown as { launchRefusal(t: object, p: string, s?: object): string | undefined }).launchRefusal(task, provider, subagent)
    const build = { request: { mode: 'build' } }
    expect(refusal(build, 'omp', {})).toContain("without Farol's confinement")
    expect(refusal(build, 'omp', { sandbox: '(version 1)' })).toBeUndefined()
    expect(refusal({ request: { mode: 'plan' } }, 'omp', {})).toBeUndefined()
    expect(refusal(build, 'codex', {})).toBeUndefined()
    expect(refusal(build, 'claude', {})).toBeUndefined()
    // The chat's own agent is never anything but Claude.
    expect(refusal(build, 'codex')).toContain('cannot enforce')
    expect(refusal(build, 'claude')).toBeUndefined()
  })
})

/** An `agy acp` child that answers one turn: a session, then a reply ending with the pipelines marker. */
function acpChild(): EventEmitter & { stdin: PassThrough; stdout: PassThrough; stderr: PassThrough; exitCode: number | null; pid: undefined } {
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null as number | null, pid: undefined })
  const send = (msg: object): void => {
    child.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`)
  }
  child.stdin.on('data', (chunk: Buffer) => {
    for (const line of chunk.toString().split('\n').filter(Boolean)) {
      const msg = JSON.parse(line) as { id?: number; method?: string }
      if (msg.id === undefined || !msg.method) continue
      if (msg.method === 'session/new') send({ id: msg.id, result: { sessionId: 's1', modes: { currentModeId: 'default', availableModes: [{ id: 'default' }, { id: 'plan' }] } } })
      else if (msg.method === 'session/prompt') {
        send({ method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Looked.\nFAROL_PIPELINES: []\n' } } } })
        send({ id: msg.id, result: { stopReason: 'end_turn' } })
      } else send({ id: msg.id, result: {} })
    }
  })
  child.stdin.on('finish', () => {
    child.exitCode = 0
    queueMicrotask(() => child.emit('close', 0))
  })
  return child
}

describe('Antigravity as the chat agent', () => {
  async function chat(mode: 'build' | 'plan', cwd = repo) {
    spawn.mockImplementation(() => acpChild())
    const events: AgentTaskEvent[] = []
    const controller = new AgentController({ run: vi.fn() }, (event) => events.push(event))
    controller.start({ ...request(mode), provider: 'antigravity', cwd })
    await vi.waitFor(() => expect(events.some((e) => e.kind === 'status' && e.status === 'completed')).toBe(true), { timeout: 15_000 })
    return spawn.mock.calls[0] as [string, string[], { cwd: string; stdio: string[] }]
  }

  it('runs a Plan turn over ACP in the checkout, unconfined, in agy’s plan mode', async () => {
    const [bin, args, options] = await chat('plan')
    expect(bin).toBe('/fake/agy')
    expect(args).toEqual(['acp'])
    expect(options.cwd).toBe(repo)
    expect(options.stdio[0]).toBe('pipe')
  }, 30_000)

  it.skipIf(!canConfine())('runs a Build turn under Farol’s confinement that protects Git data and .farol', async () => {
    const [bin, args] = await chat('build')
    expect(bin).toBe(SANDBOX_EXEC)
    const [, profile, cli, ...rest] = args
    expect(cli).toBe('/fake/agy')
    expect(rest).toEqual(['acp'])
    expect(profile).toContain('[.][fF][aA][rR][oO][lL]')
    expect(profile).toContain(`(require-not (subpath ${JSON.stringify(fs.realpathSync(repo))}))`)
  }, 30_000)

  it.skipIf(!canConfine())('lets a Build turn in a project subfolder write there: its checkout’s root is not protected', async () => {
    const sub = path.join(repo, 'pkg')
    fs.mkdirSync(sub)
    const [bin, args] = await chat('build', sub)
    expect(bin).toBe(SANDBOX_EXEC)
    const profile = args[1]
    expect(profile).not.toContain(`  (subpath ${JSON.stringify(fs.realpathSync(repo))})`)
    expect(profile).toContain(`(subpath ${JSON.stringify(path.join(fs.realpathSync(repo), '.git'))})`)
    expect(profile).toContain(`(require-not (subpath ${JSON.stringify(fs.realpathSync(sub))}))`)
  }, 30_000)

  it('starts no agent when the chat stops before its turn begins', async () => {
    spawn.mockImplementation(() => acpChild())
    const events: AgentTaskEvent[] = []
    const controller = new AgentController({ run: vi.fn() }, (event) => events.push(event))
    controller.start({ ...request('build'), provider: 'antigravity' })
    controller.cancel('wire')
    await vi.waitFor(() => expect(events.some((e) => e.kind === 'status' && e.status === 'cancelled')).toBe(true), { timeout: 15_000 })
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(spawn).not.toHaveBeenCalled()
  }, 30_000)

  it('refuses a Build turn where Farol cannot confine it', async () => {
    Object.defineProperty(process, 'platform', { value: 'linux' })
    const events: AgentTaskEvent[] = []
    const controller = new AgentController({ run: vi.fn() }, (event) => events.push(event))
    controller.start({ ...request('build'), provider: 'antigravity' })
    await vi.waitFor(() => expect(events.some((e) => e.kind === 'status' && e.status === 'needs-attention')).toBe(true), { timeout: 15_000 })
    expect(spawn).not.toHaveBeenCalled()
  }, 30_000)
})

