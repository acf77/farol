import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentTaskEvent, AgentTaskRequest } from '../shared/types'

vi.mock('./jev', () => ({
  selectPipelines: vi.fn().mockResolvedValue(null),
  selectTools: vi.fn().mockResolvedValue(null)
}))
vi.mock('./backoff', () => ({ backoffDelayMs: () => 0, backoffWait: () => Promise.resolve() }))

import { AgentController, type AgentExecutor } from './agent-controller'
import { lockCheckout, unlockCheckout } from './checkout-lock'

let repo: string
const git = (...args: string[]): string => execFileSync('git', args, { cwd: repo, encoding: 'utf8' })
const exists = (name: string): boolean => fs.existsSync(path.join(repo, name))

beforeEach(() => {
  repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'farol-turns-')))
  git('init', '-q', '-b', 'main')
  git('config', 'user.email', 't@example.com')
  git('config', 'user.name', 'T')
  fs.writeFileSync(path.join(repo, 'a.txt'), 'one\n')
  git('add', '.')
  git('commit', '-qm', 'init')
})

afterEach(() => fs.rmSync(repo, { recursive: true, force: true }))

function request(): AgentTaskRequest {
  return {
    id: 'task-1',
    prompt: 'Turn one',
    provider: 'claude',
    mode: 'build',
    pipelines: [
      { id: 'validate', name: 'Validate', nodes: [{ id: 't', name: 'Tests', type: 'shell', cmd: 'npm test', after: [], x: 0, y: 0 }] }
    ],
    cwd: repo,
    checkout: repo,
    branch: 'main',
    maxAttempts: 1
  }
}

/** Each turn writes `turn-N.txt`; `hold` parks the next turn until released. */
function harness() {
  const events: AgentTaskEvent[] = []
  const prompts: string[] = []
  let turn = 0
  let hold: Promise<void> | undefined
  const execute: AgentExecutor = async (_req, prompt, output) => {
    prompts.push(prompt)
    turn += 1
    fs.writeFileSync(path.join(repo, `turn-${turn}.txt`), `${turn}\n`)
    if (hold) await hold
    output('Done\nFAROL_PIPELINES: []\n')
    return 0
  }
  const controller = new AgentController({ run: vi.fn() }, (event) => events.push(event), execute)
  return {
    controller,
    events,
    prompts,
    holdNext(): () => void {
      let release!: () => void
      hold = new Promise<void>((resolve) => (release = () => { hold = undefined; resolve() }))
      return release
    }
  }
}

const idle = (events: AgentTaskEvent[], count: number) =>
  events.filter((event) => event.kind === 'status' && event.status === 'completed').length >= count

describe('per-turn checkpoints in Chat', () => {
  it('checkpoint every turn, refuse a revert while the agent works, then revert and undo it', async () => {
    const { controller, events, prompts, holdNext } = harness()
    /** `runs` agent turns have ended and `checkpoints` are saved, a revert's safety checkpoint among them. */
    const settled = async (runs: number, checkpoints = runs) => {
      await vi.waitFor(() => expect(idle(events, runs)).toBe(true))
      await vi.waitFor(async () => {
        const list = await controller.turns('task-1')
        expect(list).toHaveLength(checkpoints)
        expect(list.every((entry) => entry.done)).toBe(true)
      })
    }

    controller.start(request())
    await settled(1)
    controller.message('task-1', 'Turn two')
    await settled(2)
    // A turn in flight cannot be reverted over.
    const release = holdNext()
    controller.message('task-1', 'Turn three')
    await vi.waitFor(() => expect(prompts).toHaveLength(3))
    expect(await controller.revertTurn('task-1', 2)).toEqual({
      ok: false,
      message: 'Stop the agent, or wait for it to finish, before reverting.'
    })
    expect(exists('turn-3.txt')).toBe(true)
    release()
    await settled(3)

    const turns = await controller.turns('task-1')
    expect(turns.map((entry) => [entry.turn, entry.prompt, entry.files.map((file) => file.path)])).toEqual([
      [1, 'Turn one', ['turn-1.txt']],
      [2, 'Turn two', ['turn-2.txt']],
      [3, 'Turn three', ['turn-3.txt']]
    ])
    const head = git('rev-parse', 'HEAD')

    expect(await controller.revertTurn('task-1', 2)).toMatchObject({ ok: true, fileCount: 2 })
    expect(exists('turn-1.txt')).toBe(true)
    expect(exists('turn-2.txt') || exists('turn-3.txt')).toBe(false)
    expect(git('rev-parse', 'HEAD')).toBe(head)
    const afterRevert = await controller.turns('task-1')
    expect(afterRevert[3]).toMatchObject({ turn: 4, kind: 'revert', done: true })

    // The agent hears about it, and the next message is a turn of its own.
    controller.message('task-1', 'Turn five')
    await settled(4, 5)
    expect(prompts[3]).toContain('the developer reverted the files to how they were before turn 2')

    // Undo: back to before the revert, with the turn-five file gone and turns two and three back.
    expect(await controller.revertTurn('task-1', 4)).toMatchObject({ ok: true })
    expect(exists('turn-2.txt') && exists('turn-3.txt')).toBe(true)
    expect(exists('turn-4.txt')).toBe(false)
    expect(git('branch', '--format=%(refname)').trim()).toBe('refs/heads/main')
  })

  it('refuses an undo or revert while another chat works in the same checkout', async () => {
    const { controller, events, prompts, holdNext } = harness()
    controller.start(request())
    await vi.waitFor(() => expect(idle(events, 1)).toBe(true))
    await vi.waitFor(async () => expect((await controller.turns('task-1')).every((entry) => entry.done)).toBe(true))

    const release = holdNext()
    expect(controller.start({ ...request(), id: 'task-2', prompt: 'Other chat' }).ok).toBe(true)
    await vi.waitFor(() => expect(prompts).toHaveLength(2))
    expect(await controller.undoTurn('task-1', 1)).toEqual({
      ok: false,
      message: 'Stop the agent, or wait for it to finish, before undoing.'
    })
    expect(await controller.revertTurn('task-1', 1)).toEqual({
      ok: false,
      message: 'Stop the agent, or wait for it to finish, before reverting.'
    })
    expect(exists('turn-1.txt')).toBe(true)

    release()
    await vi.waitFor(() => expect(idle(events, 2)).toBe(true))
  })

  it('refuses an undo while a chat works in a sibling folder of the same repository', async () => {
    fs.mkdirSync(path.join(repo, 'a'))
    fs.mkdirSync(path.join(repo, 'b'))
    const { controller, events, prompts, holdNext } = harness()
    controller.start({ ...request(), cwd: path.join(repo, 'a') })
    await vi.waitFor(() => expect(idle(events, 1)).toBe(true))
    await vi.waitFor(async () => expect((await controller.turns('task-1')).every((entry) => entry.done)).toBe(true))

    // The other chat works in `repo/b`, which is neither inside `repo/a` nor holds it, yet a revert rewrites both.
    const release = holdNext()
    expect(controller.start({ ...request(), id: 'task-2', prompt: 'Other chat', cwd: path.join(repo, 'b') }).ok).toBe(true)
    await vi.waitFor(() => expect(prompts).toHaveLength(2))
    expect(await controller.revertTurn('task-1', 1)).toEqual({
      ok: false,
      message: 'Stop the agent, or wait for it to finish, before reverting.'
    })
    expect(exists('turn-1.txt')).toBe(true)

    release()
    await vi.waitFor(() => expect(idle(events, 2)).toBe(true))
  })

  it('refuses to start any chat in a checkout while an undo runs there', async () => {
    const { controller, events } = harness()
    controller.start(request())
    await vi.waitFor(() => expect(idle(events, 1)).toBe(true))
    await vi.waitFor(async () => expect((await controller.turns('task-1')).every((entry) => entry.done)).toBe(true))

    const undoing = controller.undoTurn('task-1', 1)
    const waiting = { ok: false, message: 'Wait for the revert to finish.' }
    expect(controller.start({ ...request(), id: 'task-2' })).toEqual(waiting)
    expect(controller.start(request())).toEqual(waiting)
    await undoing
  })

  it('drops a chat’s checkpoints when it is disposed', async () => {
    const { controller, events } = harness()
    controller.start(request())
    await vi.waitFor(() => expect(idle(events, 1)).toBe(true))
    await vi.waitFor(async () => expect(await controller.turns('task-1')).toHaveLength(1))
    controller.dispose('task-1')
    await vi.waitFor(() => expect(git('for-each-ref', 'refs/farol/checkpoints/')).toBe(''))
  })

  it('disposes only the chats working inside a folder', async () => {
    const { controller, events } = harness()
    controller.start(request())
    controller.start({ ...request(), id: 'task-2', cwd: path.join(os.tmpdir(), 'elsewhere') })
    await vi.waitFor(() => expect(idle(events, 2)).toBe(true))

    expect(await controller.disposeIn(path.join(repo, '.'))).toBe(true)

    expect(controller.taskIds()).toEqual(['task-2'])
  })

  it('reports a chat that has not stopped when disposeIn runs out of time', async () => {
    const { controller, events, prompts, holdNext } = harness()
    controller.start(request())
    await vi.waitFor(() => expect(idle(events, 1)).toBe(true))
    const release = holdNext()
    controller.message('task-1', 'Turn two')
    await vi.waitFor(() => expect(prompts).toHaveLength(2))

    expect(await controller.disposeIn(repo, 0)).toBe(false)

    release()
    expect(await controller.disposeIn(repo)).toBe(true)
  })

  it('refuses to start a chat inside a folder that is being deleted', async () => {
    const { controller, events } = harness()
    controller.start(request())
    await vi.waitFor(() => expect(idle(events, 1)).toBe(true))
    const key = lockCheckout(repo)!
    expect(lockCheckout(repo)).toBeNull()
    try {
      expect(controller.message('task-1', 'More', undefined, undefined, undefined, undefined, undefined, repo)).toEqual({
        ok: false,
        message: 'This checkout is being deleted.'
      })
      expect(await controller.revertTurn('task-1', 1)).toEqual({ ok: false, message: 'This checkout is being deleted.' })
      expect(controller.start({ ...request(), cwd: path.join(repo, '..', path.basename(repo)) })).toEqual({
        ok: false,
        message: 'This checkout is being deleted.'
      })
    } finally {
      unlockCheckout(key)
    }
    expect(controller.message('task-1', 'More').ok).toBe(true)
  })

  it('reads and reverts a chat after a restart, from the checkout the pane remembers', async () => {
    const first = harness()
    first.controller.start(request())
    await vi.waitFor(() => expect(idle(first.events, 1)).toBe(true))
    await vi.waitFor(async () => expect((await first.controller.turns('task-1')).every((entry) => entry.done)).toBe(true))

    const restarted = new AgentController({ run: vi.fn() }, () => undefined)
    expect(await restarted.turns('task-1')).toEqual([])
    expect(await restarted.turns('task-1', repo)).toHaveLength(1)
    expect(await restarted.revertTurn('task-1', 1, repo)).toMatchObject({ ok: true })
    expect(exists('turn-1.txt')).toBe(false)
  })
})
