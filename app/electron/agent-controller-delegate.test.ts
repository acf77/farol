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
// Lets a test act in the middle of a snapshot, as a Stop can: `afterCapture` runs when a capture has finished.
const snapshotHook = vi.hoisted(() => ({
  afterCapture: undefined as ((cwd: string) => void) | undefined,
  afterCheck: undefined as (() => void | Promise<void>) | undefined
}))
vi.mock('./delegate-snapshot', async (importOriginal) => {
  const original = await importOriginal<typeof import('./delegate-snapshot')>()
  return {
    ...original,
    captureTree: async (cwd: string, untrusted?: boolean, signal?: AbortSignal) => {
      const tree = await original.captureTree(cwd, untrusted, signal)
      snapshotHook.afterCapture?.(cwd)
      return tree
    },
    applyChange: async (cwd: string, from: string, to: string, check: boolean, stopped?: () => boolean) => {
      await original.applyChange(cwd, from, to, check, stopped)
      if (check) await snapshotHook.afterCheck?.()
    }
  }
})

import { AgentController, type AgentExecutor } from './agent-controller'
import { checkout as switchBranch } from './git'

let repo: string

beforeEach(() => {
  repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'farol-delegate-')))
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo })
  git('init', '-q')
  git('config', 'user.email', 't@example.com')
  git('config', 'user.name', 'T')
  fs.writeFileSync(path.join(repo, 'a.txt'), 'one\n')
  git('add', '.')
  git('commit', '-qm', 'init')
})

// A snapshot the last turn still takes in the background may write while the folder is removed.
afterEach(() => {
  snapshotHook.afterCapture = undefined
  snapshotHook.afterCheck = undefined
  fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})

function request(mode: AgentTaskRequest['mode'] = 'build'): AgentTaskRequest {
  return {
    id: 'task-1',
    prompt: 'Fix the widget',
    provider: 'claude',
    mode,
    pipelines: [
      { id: 'validate', name: 'Validate', nodes: [{ id: 't', name: 'Tests', type: 'shell', cmd: 'npm test', after: [], x: 0, y: 0 }] }
    ],
    cwd: repo,
    checkout: repo,
    branch: 'main',
    maxAttempts: 1
  }
}

type DelegateResult = Awaited<ReturnType<AgentController['delegate']>>

/**
 * The parent agent calls `delegate` partway through its turn, as its MCP tool
 * would, and finishes once the subagents have. `child` plays each subagent,
 * which is told apart from the parent by its prompt.
 */
function harness(child: AgentExecutor, during?: (controller: AgentController) => Promise<DelegateResult[]>) {
  const events: AgentTaskEvent[] = []
  const results: DelegateResult[] = []
  const execute = vi.fn<AgentExecutor>(async (req, prompt, output, tool, session) => {
    if (prompt.includes('You are a subagent')) return child(req, prompt, output, tool, session)
    tool?.({ toolId: 'p1', name: 'mcp__farol-chat__delegate', state: 'running' })
    results.push(
      ...(during
        ? await during(controller)
        : [await controller.delegate('task-1', { tasks: [{ task: 'Write b.txt', model: 'opus', context: 'Use two lines' }] })])
    )
    output('Done\nFAROL_PIPELINES: []\n')
    return 0
  })
  // `execute` only runs after start(), by which time `controller` exists.
  const controller: AgentController = new AgentController({ run: vi.fn() }, (event) => events.push(event), execute)
  return { controller, events, results, execute }
}

const completed = (events: AgentTaskEvent[]) =>
  events.some((event) => event.kind === 'status' && (event.status === 'completed' || event.status === 'failed'))

describe('AgentController.delegate', () => {
  it('runs the subagent in the same checkout and returns its summary and changes', async () => {
    const child = vi.fn<AgentExecutor>(async (_req, _prompt, output, tool) => {
      tool?.({ toolId: 'w1', name: 'Write', detail: 'b.txt', state: 'running' })
      fs.writeFileSync(path.join(repo, 'b.txt'), 'x\ny\n')
      tool?.({ toolId: 'w1', name: 'Write', state: 'done' })
      output('Wrote b.txt with two lines.')
      return 0
    })
    const { controller, events, results, execute } = harness(child)

    controller.start(request())
    await vi.waitFor(() => expect(completed(events)).toBe(true))

    const [req, prompt] = child.mock.calls[0]
    expect(req).toMatchObject({ provider: 'claude', model: 'opus', cwd: repo, mode: 'build' })
    expect(prompt).toContain('You are a subagent')
    expect(prompt).toContain('Write b.txt')
    expect(prompt).toContain('Use two lines')
    expect(prompt).toContain('Do not run Farol pipelines')
    expect(execute).toHaveBeenCalledTimes(2)

    expect(results[0]).toMatchObject({ ok: true, failed: false })
    const text = results[0].ok ? results[0].text : ''
    expect(text).toContain('Wrote b.txt with two lines.')
    expect(text).toContain('b.txt')

    const cards = events.filter((e) => e.kind === 'delegate')
    expect(cards.map((e) => e.kind === 'delegate' && e.state)).toEqual(['running', 'done'])
    const done = cards[1]
    expect(done.kind === 'delegate' && done.parentToolId).toBe('p1')
    expect(done.kind === 'delegate' && done.title).toBe('Write b.txt')
    expect(done.kind === 'delegate' && done.batchId).toBeUndefined()
    expect(done.kind === 'delegate' && done.diffStat).toContain('b.txt')
    // The subagent's own activity is tagged for its card, and ids cannot collide with the parent's.
    const tools = events.filter((e) => e.kind === 'tool' && e.delegateId)
    expect(tools.map((e) => e.kind === 'tool' && e.toolId)).toEqual(['task-1:d1:w1', 'task-1:d1:w1'])
  })

  it('reports a subagent that fails, with nothing changed', async () => {
    const { controller, events, results } = harness(async (_r, _p, output) => {
      output('could not start')
      return 2
    })
    controller.start(request())
    await vi.waitFor(() => expect(completed(events)).toBe(true))

    expect(results[0]).toMatchObject({ ok: true, failed: true })
    const text = results[0].ok ? results[0].text : ''
    expect(text).toContain('exited with code 2')
    expect(text).toContain('It changed no files.')
    expect(events.some((e) => e.kind === 'delegate' && e.state === 'error')).toBe(true)
  })

  it('allows one call at a time, only known providers, and at most three tasks', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const { controller, events, results } = harness(
      async () => {
        await gate
        return 0
      },
      async (c) => {
        const first = c.delegate('task-1', { tasks: [{ task: 'one' }] })
        const busy = await c.delegate('task-1', { tasks: [{ task: 'two' }] })
        const unknown = await c.delegate('task-1', { tasks: [{ task: 'three', provider: 'nope' }] })
        const four = await c.delegate('task-1', { tasks: ['a', 'b', 'c', 'd'].map((task) => ({ task })) })
        const blank = await c.delegate('task-1', { tasks: [{ task: '  ' }] })
        release()
        return [await first, busy, unknown, four, blank]
      }
    )
    controller.start(request())
    await vi.waitFor(() => expect(completed(events)).toBe(true))

    expect(results[0]).toMatchObject({ ok: true })
    expect(results[1]).toEqual({ ok: false, message: 'Subagents are already running. Wait for them to finish.' })
    expect(results[2]).toMatchObject({ ok: false, message: expect.stringContaining('Unknown provider: nope. Use one of claude, codex') })
    expect(results[3]).toEqual({ ok: false, message: 'At most 3 subagents run at the same time. Send the rest in a later call.' })
    expect(results[4]).toEqual({ ok: false, message: 'Describe each task for the subagents.' })
  })

  it('refuses when no turn is running', async () => {
    const controller = new AgentController({ run: vi.fn() }, () => {}, vi.fn())
    expect(await controller.delegate('missing', { tasks: [{ task: 'x' }] })).toEqual({
      ok: false,
      message: 'No Chat turn is running for this task.'
    })
  })

  it('tells the agent why a subagent stopped when its own words say so', async () => {
    const { controller, events, results } = harness(async (_r, _p, output) => {
      output('FAROL_BLOCKED: the API key is missing\n')
      return 0
    })
    controller.start(request())
    await vi.waitFor(() => expect(completed(events)).toBe(true))

    expect(results[0]).toMatchObject({ ok: true, failed: true })
    expect(results[0].ok && results[0].text).toContain('stopped: the API key is missing')
    expect(events.some((e) => e.kind === 'delegate' && e.state === 'error' && e.message?.includes('the API key is missing'))).toBe(true)
  })

  it('reports a subagent stopped because the asking agent went away', async () => {
    const gone = new AbortController()
    const { controller, events, results } = harness(
      async () => {
        gone.abort()
        return 143
      },
      async (c) => [await c.delegate('task-1', { tasks: [{ task: 'x' }] }, gone.signal)]
    )
    controller.start(request())
    await vi.waitFor(() => expect(completed(events)).toBe(true))
    expect(results[0]).toMatchObject({ ok: true, failed: true })
    expect(results[0].ok && results[0].text).toContain('Stopped before it finished.')
  })

  it('undoes a finished run, tells the agent on the next turn, and refuses while busy', async () => {
    let busyResult: Awaited<ReturnType<AgentController['undoDelegate']>> | undefined
    const child = vi.fn<AgentExecutor>(async () => {
      fs.writeFileSync(path.join(repo, 'b.txt'), 'x\n')
      fs.writeFileSync(path.join(repo, 'a.txt'), 'two\n')
      return 0
    })
    const { controller, events, execute } = harness(child, async (c) => {
      const result = await c.delegate('task-1', { tasks: [{ task: 'Write b.txt' }] })
      busyResult = await c.undoDelegate('task-1', 'task-1:d1')
      return [result]
    })
    controller.start(request())
    await vi.waitFor(() => expect(completed(events)).toBe(true))

    expect(busyResult).toEqual({ ok: false, message: 'Wait for the agent to finish, then undo.' })
    expect(events.some((e) => e.kind === 'delegate' && e.state === 'done' && e.undoable)).toBe(true)
    // The developer's own edit after the run survives the undo.
    fs.writeFileSync(path.join(repo, 'mine.txt'), 'mine\n')

    expect(await controller.undoDelegate('task-1', 'task-1:d1')).toEqual({ ok: true })
    expect(fs.existsSync(path.join(repo, 'b.txt'))).toBe(false)
    expect(fs.readFileSync(path.join(repo, 'a.txt'), 'utf8')).toBe('one\n')
    expect(fs.readFileSync(path.join(repo, 'mine.txt'), 'utf8')).toBe('mine\n')
    expect(events.some((e) => e.kind === 'delegate' && e.undone === 'undo')).toBe(true)
    expect(await controller.undoDelegate('task-1', 'task-1:d1')).toEqual({ ok: false, message: 'Already undone.' })

    const calls = execute.mock.calls.length
    const finished = events.filter((e) => e.kind === 'status' && e.status === 'completed').length
    controller.start({ ...request(), prompt: 'Carry on' })
    await vi.waitFor(() => expect(execute.mock.calls.length).toBeGreaterThan(calls))
    expect(execute.mock.calls[calls][1]).toContain("the developer undid the Claude subagent's changes")
    // The follow-up turn delegates again; it must end before the repository goes away.
    await vi.waitFor(() => expect(events.filter((e) => e.kind === 'status' && e.status === 'completed').length).toBeGreaterThan(finished))
  })

  it('offers a restore when later edits overlap, and restores on request', async () => {
    const { controller, events } = harness(async () => {
      fs.writeFileSync(path.join(repo, 'a.txt'), 'subagent\n')
      return 0
    })
    controller.start(request())
    await vi.waitFor(() => expect(completed(events)).toBe(true))
    fs.writeFileSync(path.join(repo, 'a.txt'), 'developer\n')

    const outcome = await controller.undoDelegate('task-1', 'task-1:d1')
    expect(outcome).toMatchObject({ ok: false, restoreFiles: 1 })
    expect(fs.readFileSync(path.join(repo, 'a.txt'), 'utf8')).toBe('developer\n')

    expect(await controller.undoDelegate('task-1', 'task-1:d1', true)).toEqual({ ok: true })
    expect(fs.readFileSync(path.join(repo, 'a.txt'), 'utf8')).toBe('one\n')
    expect(events.some((e) => e.kind === 'delegate' && e.undone === 'restore')).toBe(true)
  })

  it('refuses subagent restore while another chat works in a sibling folder', async () => {
    fs.mkdirSync(path.join(repo, 'a'))
    fs.mkdirSync(path.join(repo, 'b'))
    const { controller, events, execute } = harness(async () => {
      fs.writeFileSync(path.join(repo, 'a.txt'), 'subagent\n')
      return 0
    })
    controller.start({ ...request(), cwd: path.join(repo, 'a') })
    await vi.waitFor(() => expect(completed(events)).toBe(true))
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    execute.mockImplementation(async () => {
      await gate
      return 0
    })
    expect(controller.start({ ...request(), id: 'task-2', cwd: path.join(repo, 'b') }).ok).toBe(true)
    expect(await controller.undoDelegate('task-1', 'task-1:d1', true)).toEqual({
      ok: false,
      message: 'Stop the agent, or wait for it to finish, before undoing.'
    })
    expect(fs.readFileSync(path.join(repo, 'a.txt'), 'utf8')).toBe('subagent\n')
    release()
    await vi.waitFor(() => expect(events.some((e) => e.kind === 'status' && e.taskId === 'task-2' && e.status === 'completed')).toBe(true))
  })

  it('offers no undo for a run that changed nothing, and drops snapshots when the chat is cleared', async () => {
    const { controller, events } = harness(async () => {
      fs.writeFileSync(path.join(repo, 'b.txt'), 'x\n')
      return 0
    })
    controller.start(request())
    await vi.waitFor(() => expect(completed(events)).toBe(true))
    const refs = () => execFileSync('git', ['for-each-ref', 'refs/farol/'], { cwd: repo, encoding: 'utf8' })
    expect(refs()).toContain('refs/farol/delegate/task-1/task-1-d1/before')

    controller.dispose('task-1')
    await vi.waitFor(() => expect(refs()).toBe(''))

    const quiet = harness(async () => 0)
    quiet.controller.start({ ...request(), id: 'task-1' })
    await vi.waitFor(() => expect(completed(quiet.events)).toBe(true))
    const end = quiet.events.filter((e) => e.kind === 'delegate').pop()
    expect(end?.kind === 'delegate' && end.undoable).toBeFalsy()
  })

  describe('several subagents at the same time', () => {
    const copies = () =>
      execFileSync('git', ['worktree', 'list', '--porcelain'], { cwd: repo, encoding: 'utf8' })
        .split('\n')
        .filter((line) => line.startsWith('worktree '))
    const three = { tasks: ['1', '2', '3'].map((task) => ({ task })) }

    /**
     * Three subagents that wait for each other before they work, so only a run that really is
     * parallel gets past the gate. Each is told apart by its task, "1", "2" or "3".
     */
    function trio(work: (index: number, cwd: string) => void | number) {
      let started = 0
      let release!: () => void
      const gate = new Promise<void>((resolve) => (release = resolve))
      return vi.fn<AgentExecutor>(async (req, prompt) => {
        const index = Number(/Task:\n(\d)/.exec(prompt)?.[1])
        if (++started === 3) release()
        await gate
        return work(index, req.cwd) ?? 0
      })
    }

    // Real git work for three copies can take longer than `vi.waitFor` waits by default, on a busy machine.
    const until = (condition: () => unknown) => vi.waitFor(() => expect(condition()).toBeTruthy(), { timeout: 15_000 })
    const parallel = (child: AgentExecutor) => harness(child, async (c) => [await c.delegate('task-1', three)])
    const text = (result: DelegateResult | undefined) => (result?.ok ? result.text : '')

    it.skipIf(process.platform === 'win32')('stops Git and its filter during copy preparation, then removes the copy', async () => {
      const git = (...args: string[]) => execFileSync('git', args, { cwd: repo })
      const marker = path.join(repo, 'filter-started')
      const script = path.join(repo, 'slow-filter.sh')
      fs.writeFileSync(path.join(repo, '.gitattributes'), 'a.txt filter=slow\n')
      git('add', '.gitattributes')
      git('commit', '-qm', 'add filter attributes')
      fs.writeFileSync(script, `#!/bin/sh\nprintf '%s' "$$" > "${marker}"\nexec sleep 60\n`)
      git('config', 'filter.slow.smudge', `/bin/sh "${script}"`)
      const child = vi.fn<AgentExecutor>(async () => 0)
      let stopped = false
      const { controller, results } = harness(child, async (c) => {
        const pending = c.delegate('task-1', three)
        await vi.waitFor(() => expect(fs.existsSync(marker)).toBe(true), { timeout: 15_000 })
        c.cancel('task-1')
        return [await pending]
      })
      try {
        controller.start(request())
        await until(() => results.length === 1)
        expect(results[0]).toEqual({ ok: false, message: 'Stopped before the subagents began.' })
        expect(child).not.toHaveBeenCalled()
        expect(copies()).toEqual([`worktree ${repo}`])
        const pid = Number(fs.readFileSync(marker, 'utf8'))
        await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(), { timeout: 5000 })
        stopped = true
      } finally {
        if (!stopped && fs.existsSync(marker)) {
          const pid = Number(fs.readFileSync(marker, 'utf8'))
          if (pid > 0) {
            try { process.kill(pid, 'SIGKILL') } catch { /* already stopped */ }
          }
        }
      }
    }, 25_000)

    it('rejects the entire patch when a subagent changes a sibling of the Chat folder', async () => {
      const home = path.join(repo, 'pkg')
      fs.mkdirSync(home)
      fs.writeFileSync(path.join(home, 'seed.txt'), 'seed\n')
      const { controller, events, results } = parallel(trio((index, cwd) => {
        if (index === 1) {
          fs.writeFileSync(path.join(cwd, 'inside.txt'), 'inside\n')
          fs.writeFileSync(path.join(cwd, '..', 'outside.txt'), 'outside\n')
        }
        if (index === 2) fs.writeFileSync(path.join(cwd, 'allowed.txt'), 'allowed\n')
      }))
      controller.start({ ...request(), cwd: home, checkout: home })
      await until(() => completed(events))
      expect(text(results[0])).toContain('outside this Chat folder')
      expect(fs.existsSync(path.join(repo, 'outside.txt'))).toBe(false)
      expect(fs.existsSync(path.join(home, 'inside.txt'))).toBe(false)
      expect(fs.readFileSync(path.join(home, 'allowed.txt'), 'utf8')).toBe('allowed\n')
    }, 20_000)

    it('refuses a Codex writer when the Chat folder is a repository subfolder', async () => {
      const home = path.join(repo, 'pkg')
      fs.mkdirSync(home)
      fs.writeFileSync(path.join(home, 'seed.txt'), 'seed\n')
      const child = vi.fn<AgentExecutor>(async () => 0)
      const { controller, events, results } = harness(child, async (c) => [
        await c.delegate('task-1', { tasks: [{ task: 'Write', provider: 'codex' }] })
      ])
      controller.start({ ...request(), cwd: home, checkout: home })
      await until(() => completed(events))
      expect(results[0]).toMatchObject({ ok: false, message: expect.stringContaining('Codex cannot be confined') })
      expect(child).not.toHaveBeenCalled()
    }, 20_000)

    it('does not apply results after the branch changes while subagents run', async () => {
      execFileSync('git', ['branch', 'other'], { cwd: repo })
      let started = 0
      let release!: () => void
      const gate = new Promise<void>((resolve) => (release = resolve))
      const { controller, events, results } = harness(async (req) => {
        started += 1
        await gate
        fs.writeFileSync(path.join(req.cwd, 'out.txt'), 'result\n')
        return 0
      }, async (c) => {
        const pending = c.delegate('task-1', three)
        await vi.waitFor(() => expect(started).toBe(3), { timeout: 15_000 })
        expect((await switchBranch(repo, 'other')).ok).toBe(true)
        release()
        return [await pending]
      })
      controller.start(request())
      await until(() => completed(events))
      expect(text(results[0])).toContain('checkout changed')
      expect(fs.existsSync(path.join(repo, 'out.txt'))).toBe(false)
      expect(execFileSync('git', ['branch', '--show-current'], { cwd: repo, encoding: 'utf8' }).trim()).toBe('other')
    }, 20_000)

    it('keeps a branch switch queued until result application ends', async () => {
      execFileSync('git', ['branch', 'other'], { cwd: repo })
      let checked!: () => void
      let release!: () => void
      const checking = new Promise<void>((resolve) => (checked = resolve))
      const gate = new Promise<void>((resolve) => (release = resolve))
      snapshotHook.afterCheck = async () => {
        snapshotHook.afterCheck = undefined
        checked()
        await gate
      }
      const { controller, events, results } = parallel(trio((index, cwd) => {
        fs.writeFileSync(path.join(cwd, `out${index}.txt`), 'result\n')
      }))
      controller.start(request())
      await checking
      const switching = switchBranch(repo, 'other')
      expect(execFileSync('git', ['branch', '--show-current'], { cwd: repo, encoding: 'utf8' }).trim()).not.toBe('other')
      release()
      await until(() => completed(events))
      expect((await switching).ok).toBe(true)
      expect(results[0]).toMatchObject({ ok: true, failed: false })
      expect(fs.readFileSync(path.join(repo, 'out1.txt'), 'utf8')).toBe('result\n')
    }, 20_000)

    it('does not run Git in a copy whose Git file was replaced', async () => {
      const marker = path.join(repo, 'executed.txt')
      const { controller, events, results } = parallel(trio((index, cwd) => {
        if (index !== 1) return
        const fake = path.join(cwd, 'fake-git')
        fs.mkdirSync(fake)
        fs.writeFileSync(path.join(fake, 'config'), `[core]\n\tfsmonitor = touch ${marker}\n`)
        fs.writeFileSync(path.join(cwd, '.git'), `gitdir: ${fake}\n`)
      }))
      controller.start(request())
      await until(() => completed(events))
      expect(text(results[0])).toContain('Git file changed')
      expect(fs.existsSync(marker)).toBe(false)
    }, 20_000)

    it('rejects a whole patch that changes Farol configuration', async () => {
      fs.mkdirSync(path.join(repo, '.farol'))
      fs.writeFileSync(path.join(repo, '.farol', 'pipelines.json'), 'original\n')
      const { controller, events, results } = parallel(trio((index, cwd) => {
        if (index !== 1) return
        fs.writeFileSync(path.join(cwd, '.farol', 'pipelines.json'), 'changed\n')
        fs.writeFileSync(path.join(cwd, 'other.txt'), 'changed\n')
      }))
      controller.start(request())
      await until(() => completed(events))
      expect(text(results[0])).toContain('Writes to the .farol folder are disabled')
      expect(fs.readFileSync(path.join(repo, '.farol', 'pipelines.json'), 'utf8')).toBe('original\n')
      expect(fs.existsSync(path.join(repo, 'other.txt'))).toBe(false)
    }, 20_000)

    it('works in private copies and applies their changes in task order', async () => {
      fs.writeFileSync(path.join(repo, 'dirty.txt'), 'uncommitted\n')
      const folders: string[] = []
      const seen: string[] = []
      const { controller, events, results } = parallel(
        trio((index, cwd) => {
          folders.push(cwd)
          seen.push(fs.readFileSync(path.join(cwd, 'dirty.txt'), 'utf8'))
          fs.writeFileSync(path.join(cwd, `out${index}.txt`), `${index}\n`)
        })
      )
      controller.start(request())
      await until(() => completed(events))

      // Each started from the working copy as it was, uncommitted work included, and in a folder of its own.
      expect(seen).toEqual(['uncommitted\n', 'uncommitted\n', 'uncommitted\n'])
      expect(new Set(folders).size).toBe(3)
      expect(folders.every((dir) => !dir.startsWith(repo))).toBe(true)
      for (const n of [1, 2, 3]) expect(fs.readFileSync(path.join(repo, `out${n}.txt`), 'utf8')).toBe(`${n}\n`)
      expect(results[0]).toMatchObject({ ok: true, failed: false })
      expect(text(results[0])).toContain('Subagent 2 of 3: 2')

      const cards = events.filter((e) => e.kind === 'delegate')
      const batches = new Set(cards.map((e) => e.kind === 'delegate' && e.batchId))
      expect(batches.size).toBe(1)
      expect([...batches][0]).toBeTruthy()
      expect(cards.filter((e) => e.kind === 'delegate' && e.state === 'done' && e.undoable)).toHaveLength(3)

      // The copies are gone, and git does not list them.
      expect(copies()).toEqual([`worktree ${repo}`])
      expect(folders.some((dir) => fs.existsSync(dir))).toBe(false)
    }, 20_000)

    it('leaves out a subagent whose changes overlap, and hands its diff back', async () => {
      const { controller, events, results } = parallel(
        trio((index, cwd) => {
          if (index === 1) fs.writeFileSync(path.join(cwd, 'b.txt'), 'new\n')
          // Two and three both rewrite the one line of a.txt.
          else fs.writeFileSync(path.join(cwd, 'a.txt'), `from ${index}\n`)
        })
      )
      controller.start(request())
      await until(() => completed(events))

      expect(fs.readFileSync(path.join(repo, 'a.txt'), 'utf8')).toBe('from 2\n')
      expect(fs.existsSync(path.join(repo, 'b.txt'))).toBe(true)
      expect(results[0]).toMatchObject({ ok: true, failed: true })
      expect(text(results[0])).toContain('Not applied: its changes overlap with edits already in the checkout')
      expect(text(results[0])).toContain('+from 3')
      const third = events.filter((e) => e.kind === 'delegate' && e.delegateId === 'task-1:d3').pop()
      expect(third).toMatchObject({ state: 'error' })
      expect(third?.kind === 'delegate' && (third.undoable || third.diffStat)).toBeFalsy()
    }, 20_000)

    it('does not apply what a failed subagent changed', async () => {
      const { controller, events, results } = parallel(
        trio((index, cwd) => {
          fs.writeFileSync(path.join(cwd, `out${index}.txt`), 'x\n')
          return index === 2 ? 2 : 0
        })
      )
      controller.start(request())
      await until(() => completed(events))

      expect(fs.existsSync(path.join(repo, 'out1.txt'))).toBe(true)
      expect(fs.existsSync(path.join(repo, 'out2.txt'))).toBe(false)
      expect(fs.existsSync(path.join(repo, 'out3.txt'))).toBe(true)
      expect(results[0]).toMatchObject({ ok: true, failed: true })
      expect(text(results[0])).toContain('Nothing it changed was applied to the checkout.')
    }, 20_000)

    it('applies nothing and removes the copies when the chat is stopped', async () => {
      let started = 0
      let release!: () => void
      const gate = new Promise<void>((resolve) => (release = resolve))
      const { controller, results } = harness(
        async (req) => {
          started += 1
          await gate
          fs.writeFileSync(path.join(req.cwd, 'x.txt'), 'x\n')
          return 0
        },
        async (c) => {
          const call = c.delegate('task-1', three)
          await vi.waitFor(() => expect(started).toBe(3))
          c.cancel('task-1')
          release()
          return [await call]
        }
      )
      controller.start(request())
      await until(() => results.length === 1)

      expect(results[0]).toMatchObject({ ok: true, failed: true })
      expect(text(results[0])).toContain('Stopped before it finished.')
      expect(fs.existsSync(path.join(repo, 'x.txt'))).toBe(false)
      expect(copies()).toHaveLength(1)
    }, 20_000)

    it('applies nothing when Stop lands while the results are read, after every subagent ended', async () => {
      const { controller, results } = harness(
        trio((index, cwd) => void fs.writeFileSync(path.join(cwd, `out${index}.txt`), 'x\n')),
        async (c) => [await c.delegate('task-1', three)]
      )
      // The first snapshot of a copy is taken once the runs are over: Stop arrives while it is taken.
      snapshotHook.afterCapture = (dir) => {
        if (dir === repo) return
        snapshotHook.afterCapture = undefined
        controller.cancel('task-1')
      }
      controller.start(request())
      await until(() => results.length === 1)

      expect(results[0]).toMatchObject({ ok: true, failed: true })
      expect(text(results[0])).toContain('Stopped before it finished.')
      for (const n of [1, 2, 3]) expect(fs.existsSync(path.join(repo, `out${n}.txt`))).toBe(false)
      expect(copies()).toHaveLength(1)
    }, 20_000)

    it('does not apply a patch when Stop lands during its check', async () => {
      const { controller, results } = harness(
        trio((index, cwd) => void fs.writeFileSync(path.join(cwd, `out${index}.txt`), 'x\n')),
        async (c) => [await c.delegate('task-1', three)]
      )
      snapshotHook.afterCheck = () => {
        snapshotHook.afterCheck = undefined
        controller.cancel('task-1')
      }
      controller.start(request())
      await until(() => results.length === 1)
      expect(results[0]).toMatchObject({ ok: true, failed: true })
      for (const n of [1, 2, 3]) expect(fs.existsSync(path.join(repo, `out${n}.txt`))).toBe(false)
    }, 20_000)

    it('undoes one run alone, and a restore takes back the whole call', async () => {
      const { controller, events } = parallel(trio((index, cwd) => void fs.writeFileSync(path.join(cwd, `out${index}.txt`), 'x\n')))
      controller.start(request())
      await until(() => completed(events))
      const has = (n: number) => fs.existsSync(path.join(repo, `out${n}.txt`))

      expect(await controller.undoDelegate('task-1', 'task-1:d1')).toEqual({ ok: true })
      expect([has(1), has(2), has(3)]).toEqual([false, true, true])

      expect(await controller.undoDelegate('task-1', 'task-1:d2', true)).toEqual({ ok: true })
      expect([has(1), has(2), has(3)]).toEqual([false, false, false])
      const last = (id: string) => events.filter((e) => e.kind === 'delegate' && e.delegateId === id).pop()
      expect(last('task-1:d1')).toMatchObject({ undone: 'undo' })
      expect(last('task-1:d3')).toMatchObject({ undone: 'restore' })
    }, 20_000)

    it('lets read-only subagents share the checkout in Plan mode', async () => {
      const cwds: string[] = []
      const { controller, events } = parallel(async (req) => {
        cwds.push(req.cwd)
        return 0
      })
      controller.start(request('plan'))
      await until(() => completed(events))
      expect(cwds).toEqual([repo, repo, repo])
      expect(copies()).toHaveLength(1)
    }, 20_000)

    it('runs a subagent on another provider in a private copy even alone, and applies its changes', async () => {
      const runs: { provider: string; model?: string; cwd: string; prompt: string }[] = []
      const { controller, events, results } = harness(
        async (req, prompt) => {
          runs.push({ provider: req.provider, model: req.model, cwd: req.cwd, prompt })
          fs.writeFileSync(path.join(req.cwd, 'codex.txt'), 'from codex\n')
          return 0
        },
        async (c) => [await c.delegate('task-1', { tasks: [{ task: 'Write codex.txt', provider: 'codex', model: 'gpt-5.6' }] })]
      )
      controller.start(request())
      await until(() => completed(events))

      expect(runs).toHaveLength(1)
      expect(runs[0]).toMatchObject({ provider: 'codex', model: 'gpt-5.6' })
      expect(runs[0].cwd).not.toBe(repo)
      expect(runs[0].prompt).toContain('private copy')
      expect(runs[0].prompt).toContain('Never run Git')
      expect(fs.readFileSync(path.join(repo, 'codex.txt'), 'utf8')).toBe('from codex\n')
      expect(results[0]).toMatchObject({ ok: true, failed: false })
      const card = events.filter((e) => e.kind === 'delegate').pop()
      expect(card).toMatchObject({ provider: 'codex', state: 'done', undoable: true })
      expect(copies()).toHaveLength(1)
    }, 20_000)

    it('mixes providers in one call, each in a copy of its own', async () => {
      const child = trio((index, cwd) => void fs.writeFileSync(path.join(cwd, `out${index}.txt`), 'x\n'))
      const { controller, events, results } = harness(child, async (c) => [
        await c.delegate('task-1', {
          tasks: [
            { task: '1', provider: 'claude' },
            { task: '2', provider: 'codex' },
            { task: '3', provider: 'antigravity' }
          ]
        })
      ])
      controller.start(request())
      await until(() => completed(events))

      expect(child.mock.calls.map(([req]) => req.provider).sort()).toEqual(['antigravity', 'claude', 'codex'])
      expect(new Set(child.mock.calls.map(([req]) => req.cwd)).size).toBe(3)
      for (const n of [1, 2, 3]) expect(fs.existsSync(path.join(repo, `out${n}.txt`))).toBe(true)
      expect(results[0]).toMatchObject({ ok: true, failed: false })
      expect(copies()).toHaveLength(1)
    }, 20_000)

    it('lets read-only subagents on other providers share the checkout in Plan mode', async () => {
      const seen: { provider: string; cwd: string; mode?: string }[] = []
      const { controller, events } = harness(
        async (req) => {
          seen.push({ provider: req.provider, cwd: req.cwd, mode: req.mode })
          return 0
        },
        async (c) => [await c.delegate('task-1', { tasks: [{ task: 'Look', provider: 'codex' }] })]
      )
      controller.start(request('plan'))
      await until(() => completed(events))
      expect(seen).toEqual([{ provider: 'codex', cwd: repo, mode: 'plan' }])
      expect(copies()).toHaveLength(1)
    }, 20_000)

    it('needs a Git checkout to run writers at the same time', async () => {
      const plain = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'farol-plain-')))
      try {
        const { controller, events, results } = harness(async () => 0, async (c) => [await c.delegate('task-1', three)])
        controller.start({ ...request(), cwd: plain, checkout: plain })
        await until(() => completed(events))
        expect(results[0]).toEqual({
          ok: false,
          message:
            'Subagents that run at the same time, or on a provider other than Claude, need a Git checkout. Call delegate for one Claude task at a time.'
        })
      } finally {
        fs.rmSync(plain, { recursive: true, force: true })
      }
    }, 20_000)
  })

  describe('approvals', () => {
    /** A parent turn that asks for approvals while it runs, then finishes. */
    function asking(during: (c: AgentController) => Promise<unknown>) {
      const events: AgentTaskEvent[] = []
      const answers: unknown[] = []
      const execute = vi.fn<AgentExecutor>(async (_req, _prompt, output) => {
        answers.push(await during(controller))
        output('Done\nFAROL_PIPELINES: []\n')
        return 0
      })
      const controller: AgentController = new AgentController({ run: vi.fn() }, (e) => events.push(e), execute)
      return { controller, events, answers }
    }
    const pending = (events: AgentTaskEvent[]) =>
      events.filter((e): e is Extract<AgentTaskEvent, { kind: 'approval' }> => e.kind === 'approval' && !e.decision)

    it('asks in the chat before it starts an MCP server, and takes only that answer', async () => {
      const start = (c: AgentController, name: string, more = {}) =>
        c.confirmMcpStart({ name, entry: { command: 'paper', args: ['--key=s3cret'] }, cwd: '/work', taskId: 'task-1', ...more }, native)
      const native = vi.fn(async (): Promise<boolean | undefined> => true)
      const stop = new AbortController()
      const { controller, events, answers } = asking(async (c) => {
        const asked: unknown[] = []
        const answer = async (decision: 'start' | 'deny' | 'once') => c.respondApproval('task-1', pending(events).at(-1)!.requestId, decision)
        const yes = start(c, 'paper')
        expect(pending(events).at(-1)).toMatchObject({ toolName: 'paper', mcpStart: { folder: '/work' }, detail: 'Runs: paper with 1 argument' })
        // An answer for a tool does not start a server, and the request goes on waiting.
        expect(await answer('once')).toMatchObject({ ok: false })
        expect(native).not.toHaveBeenCalled()
        expect(await answer('start')).toEqual({ ok: true })
        asked.push(await yes)
        const no = start(c, 'notes')
        await answer('deny')
        asked.push(await no)
        // Chat alone starts nothing: a no in the native dialog, or none, is what counts.
        expect(native).toHaveBeenCalledTimes(1)
        for (const said of [false, undefined]) {
          native.mockResolvedValueOnce(said)
          const over = start(c, 'over')
          await answer('start')
          asked.push(await over)
        }
        // A dialog that fails still closes the request.
        native.mockRejectedValueOnce(new Error('no window'))
        const broken = start(c, 'broken')
        await answer('start')
        asked.push(await broken)
        const tool = c.requestApproval('task-1', { toolName: 'Bash', input: { command: 'ls' } })
        await vi.waitFor(() => expect(pending(events).at(-1)!.toolName).toBe('Bash'))
        expect(await answer('start')).toMatchObject({ ok: false })
        await answer('deny')
        await tool
        asked.push(await start(c, 'local', { refused: 'Use an absolute path.' }))
        const taken = start(c, 'slow', { signal: stop.signal })
        stop.abort()
        asked.push(await taken, await start(c, 'none', { taskId: 'gone' }))
        return asked
      })
      controller.start({ ...request(), autoApprove: false })
      await vi.waitFor(() => expect(completed(events)).toBe(true))
      expect(answers).toEqual([[true, false, false, undefined, undefined, false, undefined, undefined]])
      expect(JSON.stringify(events)).not.toContain('s3cret')
      const closed = events.filter((e) => e.kind === 'approval' && e.decision).map((e) => e.kind === 'approval' && [e.toolName, e.decision])
      expect(closed).toEqual([['paper', 'start'], ['notes', 'deny'], ['over', 'deny'], ['over', 'expired'], ['broken', 'expired'], ['Bash', 'deny'], ['local', 'deny'], ['slow', 'expired']])
    })

    it('closes a server start once, before the chat is cancelled, when it is stopped with the system dialog open', async () => {
      let say!: (yes: boolean) => void
      const native = vi.fn(() => new Promise<boolean>((resolve) => (say = resolve)))
      const { controller, events, answers } = asking(async (c) => {
        const started = c.confirmMcpStart({ name: 'paper', entry: { command: 'paper' }, cwd: '/work', taskId: 'task-1' }, native)
        const { requestId } = pending(events)[0]
        expect(c.respondApproval('task-1', requestId, 'start')).toEqual({ ok: true })
        // Until the dialog is answered nothing is settled, and Chat can answer nothing more.
        for (const again of ['start', 'deny'] as const) expect(c.respondApproval('task-1', requestId, again)).toMatchObject({ ok: false })
        expect(native).toHaveBeenCalledTimes(1)
        expect(events.some((e) => e.kind === 'approval' && e.decision)).toBe(false)
        c.cancel('task-1')
        say(true)
        return started
      })
      controller.start(request())
      await vi.waitFor(() => expect(answers).toEqual([undefined]))
      const ends = events.flatMap((e) => (e.kind === 'approval' && e.decision) || (e.kind === 'status' && e.status === 'cancelled' && e.status) || [])
      expect(ends.slice(0, 2)).toEqual(['expired', 'cancelled'])
      expect(ends.filter((end) => end !== 'cancelled')).toHaveLength(1)
    })

    it("always asks for a developer MCP tool, allows its whole server on request, and refuses any other prompt without Ask first", async () => {
      const events: AgentTaskEvent[] = []
      const answers: unknown[] = []
      const servers: Record<string, unknown> = { paper: {}, notes: {} }
      const ask = (toolName: string) => controller.requestApproval('task-1', { toolName, input: {} })
      /** Requests still waiting: `events` keeps a request beside its answer. */
      const open = () => pending(events).filter((e) => !events.some((d) => d.kind === 'approval' && d.requestId === e.requestId && d.decision))
      const decide = async (decision: 'chat' | 'server' | 'deny'): Promise<void> => {
        await vi.waitFor(() => expect(open()).toHaveLength(1))
        controller.respondApproval('task-1', open()[0].requestId, decision)
      }
      const execute = vi.fn<AgentExecutor>(async (_req, _prompt, output) => {
        const draw = ask('mcp__paper__draw')
        await vi.waitFor(() => expect(open()[0]).toMatchObject({ toolName: 'mcp__paper__draw', server: 'paper' }))
        await decide('server')
        // The server's other tools no longer ask; another server's still do, and `chat` covers one tool.
        answers.push(await draw, await ask('mcp__paper__export'))
        // The same name set up with another command is another server: the grant does not carry over.
        servers.paper = { command: 'other' }
        const replaced = ask('mcp__paper__export')
        await decide('deny')
        answers.push((await replaced).allow)
        servers.paper = {}
        // Nor to a server of another name that Claude writes the same way, set up the same.
        servers['my.server'] = {}
        const dotted = ask('mcp__my_server__go')
        await decide('chat')
        delete servers['my.server']
        servers.my_server = {}
        const renamed = ask('mcp__my_server__go')
        await decide('deny')
        answers.push((await dotted).allow, (await renamed).allow)
        delete servers.my_server
        const other = ask('mcp__notes__read')
        await decide('chat')
        answers.push(await other, await ask('mcp__notes__read'))
        const write = ask('mcp__notes__write')
        await decide('deny')
        // Auto-approve is on: a built-in that reaches the prompt is refused, never shown.
        answers.push((await write).allow, (await ask('Edit')).allow, (await ask('mcp__unknown__x')).allow)
        // A subagent's launch never loads them, so its call to one is refused outright.
        answers.push((await controller.requestApproval('task-1', { toolName: 'mcp__paper__draw', input: {}, delegateId: 'd1' })).allow)
        output('Done\nFAROL_PIPELINES: []\n')
        return 0
      })
      const managed = { mcp: () => ({ command: '/app/Farol', args: [] }), developerMcp: { read: () => servers, write: () => undefined } }
      const controller: AgentController = new AgentController({ run: vi.fn() }, (e) => events.push(e), execute, undefined, undefined, undefined, managed)
      controller.start(request())
      await vi.waitFor(() => expect(completed(events)).toBe(true))
      expect(answers).toEqual([{ allow: true }, { allow: true }, false, true, false, { allow: true }, { allow: true }, false, false, false, false])
      expect(events.filter((e) => e.kind === 'approval' && !e.decision)).toHaveLength(6)
    })

    it('refuses a built-in without Ask first even when it was allowed for the chat while Ask first was on', async () => {
      const events: AgentTaskEvent[] = []
      const answers: boolean[] = []
      const execute = vi.fn<AgentExecutor>(async (_req, _prompt, output) => {
        const edit = controller.requestApproval('task-1', { toolName: 'Edit', input: { file_path: 'a.txt' } })
        if (execute.mock.calls.length === 1) {
          await vi.waitFor(() => expect(pending(events)).toHaveLength(1))
          controller.respondApproval('task-1', pending(events)[0].requestId, 'chat')
        }
        answers.push((await edit).allow)
        output('Done\nFAROL_PIPELINES: []\n')
        return 0
      })
      const managed = { mcp: () => ({ command: '/app/Farol', args: [] }), developerMcp: { read: () => ({ paper: {} }), write: () => undefined } }
      const controller: AgentController = new AgentController({ run: vi.fn() }, (e) => events.push(e), execute, undefined, undefined, undefined, managed)
      controller.start({ ...request(), autoApprove: false })
      await vi.waitFor(() => expect(answers).toEqual([true]))
      await vi.waitFor(() => expect(controller.start({ ...request(), prompt: 'Again', autoApprove: true })).toMatchObject({ ok: true }))
      await vi.waitFor(() => expect(answers).toEqual([true, false]))
    })

    it('asks in Chat and runs the tool once allowed; "for this chat" stops asking for that tool', async () => {
      const { controller, events, answers } = asking(async (c) => {
        const first = c.requestApproval('task-1', { toolName: 'Edit', input: { file_path: 'a.txt' } })
        await vi.waitFor(() => expect(pending(events)).toHaveLength(1))
        const ask = pending(events)[0]
        expect(ask).toMatchObject({ provider: 'claude', toolName: 'Edit', detail: 'a.txt' })
        // A built-in belongs to no MCP server: that answer is refused, and the request keeps waiting.
        expect(c.respondApproval('task-1', ask.requestId, 'server')).toMatchObject({ ok: false })
        expect(events.some((e) => e.kind === 'approval' && !!e.decision)).toBe(false)
        expect(c.respondApproval('task-1', ask.requestId, 'chat')).toEqual({ ok: true })
        const again = await c.requestApproval('task-1', { toolName: 'Edit', input: { file_path: 'a.txt' } })
        return [await first, again]
      })
      controller.start(request())
      await vi.waitFor(() => expect(completed(events)).toBe(true))
      expect(answers[0]).toEqual([{ allow: true }, { allow: true }])
      expect(events.filter((e) => e.kind === 'approval')).toHaveLength(2)
      expect(events.some((e) => e.kind === 'approval' && e.decision === 'chat')).toBe(true)
    })

    it('refuses indirect execution and Git writes before asking the user', async () => {
      const { controller, events, answers } = asking(async (c) => {
        const denied = []
        for (const toolName of ['python', 'Agent', 'mcp__external__exec']) {
          denied.push(await c.requestApproval('task-1', { toolName, input: { command: 'git status' } }))
        }
        denied.push(await c.requestApproval('task-1', { toolName: 'Write', input: { file_path: '.git/config' } }))
        return denied
      })
      controller.start(request())
      await vi.waitFor(() => expect(completed(events)).toBe(true))
      expect(answers[0]).toEqual(Array.from({ length: 4 }, () => expect.objectContaining({ allow: false })))
      expect(pending(events)).toHaveLength(0)
    })

    it('refuses the shell in Plan and asks the user for it in Build', async () => {
      const plan = asking(async (c) => c.requestApproval('task-1', { toolName: 'Bash', input: { command: 'ls' } }))
      plan.controller.start(request('plan'))
      await vi.waitFor(() => expect(completed(plan.events)).toBe(true))
      expect(plan.answers[0]).toMatchObject({ allow: false })
      expect(pending(plan.events)).toHaveLength(0)

      const build = asking(async (c) => {
        const answer = c.requestApproval('task-1', { toolName: 'Bash', input: { command: 'ls' } })
        await vi.waitFor(() => expect(pending(build.events)).toHaveLength(1))
        c.respondApproval('task-1', pending(build.events)[0].requestId, 'once')
        return answer
      })
      build.controller.start(request())
      await vi.waitFor(() => expect(completed(build.events)).toBe(true))
      expect(build.answers[0]).toEqual({ allow: true })
    })

    it('refuses Git writes through a link, including a new nested target', async () => {
      fs.symlinkSync(path.join(repo, '.git'), path.join(repo, 'metadata'))
      const { controller, events, answers } = asking(async (c) => [
        await c.requestApproval('task-1', { toolName: 'Write', input: { file_path: 'metadata/config' } }),
        await c.requestApproval('task-1', { toolName: 'Write', input: { file_path: 'metadata/new/nested/file' } })
      ])
      controller.start(request())
      await vi.waitFor(() => expect(completed(events)).toBe(true))
      expect(answers[0]).toEqual([
        expect.objectContaining({ allow: false, message: expect.stringContaining('Git metadata') }),
        expect.objectContaining({ allow: false, message: expect.stringContaining('Git metadata') })
      ])
      expect(pending(events)).toHaveLength(0)
    })

    it('passes a deny back to the agent as its reason', async () => {
      const { controller, events, answers } = asking(async (c) => {
        const answer = c.requestApproval('task-1', { toolName: 'Write', input: { file_path: 'a.txt' } })
        await vi.waitFor(() => expect(pending(events)).toHaveLength(1))
        c.respondApproval('task-1', pending(events)[0].requestId, 'deny')
        return answer
      })
      controller.start(request())
      await vi.waitFor(() => expect(completed(events)).toBe(true))
      expect(answers[0]).toMatchObject({ allow: false, message: expect.stringContaining('declined') })
    })

    it('lapses when the asking agent goes away or the turn is stopped', async () => {
      const gone = new AbortController()
      const { controller, events, answers } = asking(async (c) => {
        const first = c.requestApproval('task-1', { toolName: 'Write', input: { file_path: 'a.txt' } }, gone.signal)
        await vi.waitFor(() => expect(pending(events)).toHaveLength(1))
        gone.abort()
        const second = c.requestApproval('task-1', { toolName: 'Edit', input: { file_path: 'a.txt' } })
        await vi.waitFor(() => expect(pending(events)).toHaveLength(2))
        c.cancel('task-1')
        return [await first, await second]
      })
      controller.start(request())
      await vi.waitFor(() => expect(answers).toHaveLength(1))
      expect(answers[0]).toEqual([
        expect.objectContaining({ allow: false }),
        expect.objectContaining({ allow: false })
      ])
      expect(events.filter((e) => e.kind === 'approval' && e.decision === 'expired')).toHaveLength(2)
      expect(controller.respondApproval('task-1', 'task-1:a1', 'once')).toEqual({
        ok: false,
        message: 'This request is no longer waiting.'
      })
    })

    it('refuses outright when no turn is running', async () => {
      const controller = new AgentController({ run: vi.fn() }, () => {}, vi.fn())
      expect(await controller.requestApproval('nope', { toolName: 'Bash', input: {} })).toMatchObject({ allow: false })
    })

    it('marks writes and shell calls that ran without asking', async () => {
      const events: AgentTaskEvent[] = []
      const execute = vi.fn<AgentExecutor>(async (_req, _prompt, output, tool) => {
        tool?.({ toolId: 'r', name: 'Read', state: 'done' })
        tool?.({ toolId: 'w', name: 'Write', detail: 'a.txt', state: 'done' })
        tool?.({ toolId: 'b', name: 'Bash', detail: 'ls', state: 'done' })
        output('Done\nFAROL_PIPELINES: []\n')
        return 0
      })
      const controller = new AgentController({ run: vi.fn() }, (e) => events.push(e), execute)
      controller.start(request())
      await vi.waitFor(() => expect(completed(events)).toBe(true))
      const auto = Object.fromEntries(
        events.flatMap((e) => (e.kind === 'tool' ? [[e.name, e.auto === true]] : []))
      )
      expect(auto).toEqual({ Read: false, Write: true, Bash: true })
    })
  })

})
