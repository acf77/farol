import fs from 'fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentTaskEvent, AgentTaskRequest } from '../shared/types'

vi.mock('./jev', () => ({
  selectPipelines: vi.fn().mockResolvedValue(null),
  selectTools: vi.fn().mockResolvedValue(null)
}))
vi.mock('./backoff', () => ({ backoffDelayMs: () => 0, backoffWait: () => Promise.resolve() }))

import { AgentController, type AgentExecutor } from './agent-controller'
import { makeTempGitRepo } from './agent-controller-test-helpers'
import type { ProcRegistry } from './proc-sessions'

let repo: string

beforeEach(() => {
  repo = makeTempGitRepo('farol-procs-', { 'app.ts': 'export const name = "Widget"\n' })
})

afterEach(() => fs.rmSync(repo, { recursive: true, force: true }))

const request: () => AgentTaskRequest = () => ({
  id: 'task-1',
  prompt: 'Say hi',
  provider: 'claude',
  mode: 'build',
  pipelines: [{ id: 'check', name: 'Check', nodes: [{ id: 'check', name: 'Check', type: 'shell', cmd: 'true', after: [], x: 0, y: 0 }] }],
  cwd: repo,
  checkout: repo,
  branch: 'main',
  maxAttempts: 1
})

interface Internals {
  tasks: Map<string, Task>
  setProcess(task: Task, delegateId: string | undefined, proc: { pid?: number } | null): void
}

/** The part of a chat's task these tests reach into: the subagents it is running. */
interface Task {
  subagents: Map<string, { provider: string; cwd: string; proc: unknown }>
}

async function controllerWithProcs(): Promise<{ procs: ProcRegistry; internals: Internals; task: Task }> {
  const procs = { register: vi.fn(), finish: vi.fn() } as unknown as ProcRegistry
  const events: AgentTaskEvent[] = []
  const execute: AgentExecutor = async (_request, _prompt, output) => {
    output('Hi.\nFAROL_PIPELINES: []\n')
    return 0
  }
  const controller = new AgentController({ run: vi.fn() }, (event) => events.push(event), execute, undefined, undefined, undefined, undefined, procs)
  controller.start(request())
  await vi.waitFor(() => expect(events.some((e) => e.kind === 'status' && e.status === 'completed')).toBe(true), { timeout: 10_000 })
  const internals = controller as unknown as Internals
  return { procs, internals, task: internals.tasks.get('task-1')! }
}

describe('agent runs report their process to the registry', () => {
  it('registers a run when its process starts and finishes it when the process is cleared', async () => {
    const { procs, internals, task } = await controllerWithProcs()
    internals.setProcess(task, undefined, { pid: 4242 })
    expect(procs.register).toHaveBeenCalledWith('task-1:4242', repo, 4242)
    expect(procs.finish).not.toHaveBeenCalled()
    internals.setProcess(task, undefined, null)
    expect(procs.finish).toHaveBeenCalledWith('task-1:4242')
  })

  it('tracks a subagent apart from the agent', async () => {
    const { procs, internals, task } = await controllerWithProcs()
    task.subagents.set('task-1:d1', { provider: 'claude', cwd: repo, proc: null })
    internals.setProcess(task, undefined, { pid: 10 })
    internals.setProcess(task, 'task-1:d1', { pid: 11 })
    internals.setProcess(task, 'task-1:d1', null)
    expect(procs.finish).toHaveBeenCalledTimes(1)
    expect(procs.finish).toHaveBeenCalledWith('task-1:11')
  })

  it('ignores a spawn that failed and has no pid', async () => {
    const { procs, internals, task } = await controllerWithProcs()
    internals.setProcess(task, undefined, {})
    internals.setProcess(task, undefined, null)
    expect(procs.register).not.toHaveBeenCalled()
    expect(procs.finish).not.toHaveBeenCalled()
  })
})
