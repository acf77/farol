/**
 * @vitest-environment jsdom
 */
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { startBabysit, stopBabysit, type BabysitWatch } from '@shared/pr-babysit'
import type { BabysitRead } from '@shared/pr-babysit-read'
import type { GitActionEvent, MergeStrategy } from '@shared/types'
import type { AgentPane, Pane, Tab } from '../types'

const babysitRead = vi.fn()
const babysitWake = vi.fn()
const babysitMerge = vi.fn()
const github = vi.fn()
const actionListeners = new Set<(event: GitActionEvent) => void>()
const onAction = (event: GitActionEvent): void => actionListeners.forEach((listener) => listener(event))
;(window as unknown as { farol: unknown }).farol = {
  git: {
    github,
    babysitRead,
    babysitWake,
    babysitMerge,
    onAction: (cb: (event: GitActionEvent) => void) => {
      actionListeners.add(cb)
      return () => actionListeners.delete(cb)
    }
  }
}

const { useBabysit, createWatchOwners } = await import('./useBabysit')

const read: BabysitRead = {
  snapshot: { state: 'open', headSha: 'a1', checks: [{ name: 'Lint', state: 'failed' }], comments: [] },
  checks: [{ name: 'Lint', state: 'failed' }],
  untrusted: 0
}
const watch: BabysitWatch = { branch: 'feat/x', checkout: '/repo', pr: 51, state: startBabysit(3), push: true, reply: false, own: [] }

const place = { checkout: '/repo', branch: 'feat/x' }

/** One chat tab, watching #51 unless told otherwise; patchPane edits it in place and re-renders, as App does. */
function setup(status = 'idle', { babysit = watch as BabysitWatch | null, auto = false, merge = undefined as MergeStrategy | undefined } = {}) {
  let pane = { id: 'p1', kind: 'agent', taskId: 'task', status, messages: [], ...(babysit ? { babysit } : {}) } as unknown as AgentPane
  const tabs = (): Tab[] => [{ id: 't', kind: 'agent', title: '', status: null, root: 'p1', focus: 'p1', panes: { p1: pane } } as unknown as Tab]
  const wake = vi.fn()
  const hook = renderHook(({ tabs }) => useBabysit({ tabs, patchPane, wake, locate: () => place, auto: { on: auto, push: true, budget: 3 }, merge }), {
    initialProps: { tabs: tabs() }
  })
  function patchPane(_id: string, fn: (pane: Pane) => Pane) {
    pane = fn(pane) as AgentPane
    hook.rerender({ tabs: tabs() })
  }
  const change = (patch: Partial<AgentPane>) => act(() => patchPane('p1', (current) => ({ ...current, ...patch }) as Pane))
  return { wake, change, pane: () => pane }
}

/** Lets the first poll reach babysitWake and returns the function that answers it. */
async function wakePending(): Promise<(value: unknown) => void> {
  let answer: (value: unknown) => void = () => undefined
  babysitWake.mockReturnValue(new Promise((resolve) => (answer = resolve)))
  await vi.waitFor(() => expect(babysitWake).toHaveBeenCalled())
  return answer
}

const woke = { ok: true, value: { prompt: 'Lint failed', card: { pr: 51, checks: [{ name: 'Lint' }], comments: [] } } }

const openPr = (number: number) => ({ available: true, prs: [{ number, url: `https://github.com/o/r/pull/${number}` }] })

beforeEach(() => {
  github.mockReset().mockResolvedValue(openPr(51))
  babysitRead.mockReset().mockResolvedValue({ ok: true, value: read })
  babysitWake.mockReset()
  babysitMerge.mockReset()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('useBabysit', () => {
  it('wakes the chat once checks failed', async () => {
    const { wake, pane } = setup()
    const answer = await wakePending()
    await act(async () => answer(woke))
    expect(wake).toHaveBeenCalledWith(expect.objectContaining({ id: 'p1' }), 'Lint failed', undefined)
    expect(pane().babysit).toMatchObject({ waking: true, state: { wakes: 1 } })
  })

  it('does not wake after the developer stopped it while the logs were fetched', async () => {
    const { wake, change, pane } = setup()
    const answer = await wakePending()
    change({ babysit: { ...watch, state: stopBabysit(watch.state) } })
    await act(async () => answer(woke))
    expect(wake).not.toHaveBeenCalled()
    expect(pane().babysit?.state).toMatchObject({ status: 'stopped', reason: 'developer', wakes: 0 })
  })

  it('does not join a turn that started while the logs were fetched (NoWakeDuringTurn)', async () => {
    const { wake, change, pane } = setup()
    const answer = await wakePending()
    change({ status: 'working' })
    await act(async () => answer(woke))
    expect(wake).not.toHaveBeenCalled()
    expect(pane().babysit?.state.wakes).toBe(0)
  })

  it("stops rather than wake on its own comment when the comment's id did not come back", async () => {
    babysitRead.mockResolvedValue({ ok: true, value: { ...read, snapshot: { ...read.snapshot, checks: [] }, checks: [] } })
    const { pane } = setup()
    await vi.waitFor(() => expect(babysitRead).toHaveBeenCalled())
    act(() => onAction({ projectPath: '/repo', action: 'comment_pr', ok: true, message: 'Commented' }))
    expect(pane().babysit?.state).toMatchObject({ status: 'stopped', reason: 'held' })
    act(() => onAction({ projectPath: '/repo', action: 'comment_pr', ok: true, message: 'Commented', commentId: 7 }))
    expect(pane().babysit?.own).toEqual([7])
  })

  it("stops as held when a woken turn's push fails (HoldStops)", async () => {
    const { change, pane } = setup()
    const answer = await wakePending()
    await act(async () => answer(woke))
    change({ status: 'working' })
    act(() => onAction({ projectPath: '/repo', action: 'push', ok: false, message: 'Blocked by pre-push\nlint failed' }))
    expect(pane().babysit).toMatchObject({ state: { status: 'stopped', reason: 'held' }, held: 'Blocked by pre-push', waking: false })
  })

  it('keeps its pace while a turn runs instead of polling every tick', async () => {
    vi.useFakeTimers()
    setup('working')
    await act(async () => vi.advanceTimersByTimeAsync(0))
    expect(babysitRead).toHaveBeenCalledTimes(1)
    await act(async () => vi.advanceTimersByTimeAsync(4 * 60_000))
    expect(babysitRead).toHaveBeenCalledTimes(1)
    expect(babysitWake).not.toHaveBeenCalled()
    await act(async () => vi.advanceTimersByTimeAsync(60_000))
    expect(babysitRead).toHaveBeenCalledTimes(2)
  })

  it('stops for a merge it reads while a turn runs', async () => {
    babysitRead.mockResolvedValue({ ok: true, value: { ...read, snapshot: { ...read.snapshot, state: 'merged' } } })
    const { wake, pane } = setup('working')
    await vi.waitFor(() => expect(pane().babysit?.state).toMatchObject({ status: 'stopped', reason: 'merged' }))
    expect(wake).not.toHaveBeenCalled()
  })
})

describe('useBabysit merging', () => {
  const green: BabysitRead = { ...read, snapshot: { ...read.snapshot, checks: [{ name: 'Lint', state: 'passed' }] }, checks: [{ name: 'Lint', state: 'passed' }] }
  beforeEach(() => babysitRead.mockResolvedValue({ ok: true, value: green }))

  it('merges the watched pull request once every check passed, when allowed', async () => {
    babysitMerge.mockResolvedValue({ ok: true, message: 'Pull Request successfully merged' })
    const { wake, pane } = setup('idle', { merge: 'squash' })
    await vi.waitFor(() => expect(babysitMerge).toHaveBeenCalledWith('/repo', 51, 'squash', undefined))
    await vi.waitFor(() => expect(pane().messages.at(-1)).toMatchObject({ role: 'system', text: expect.stringContaining('merged #51') }))
    expect(wake).not.toHaveBeenCalled()
  })

  it('never merges when merging is off, or while a turn runs', async () => {
    setup('idle')
    await vi.waitFor(() => expect(babysitRead).toHaveBeenCalled())
    await act(async () => undefined)
    setup('working', { merge: 'squash' })
    await vi.waitFor(() => expect(babysitRead).toHaveBeenCalledTimes(2))
    await act(async () => undefined)
    expect(babysitMerge).not.toHaveBeenCalled()
  })

  it('says once why GitHub refused the merge, and keeps watching', async () => {
    vi.useFakeTimers()
    babysitMerge.mockResolvedValue({ ok: false, message: 'At least 1 approving review is required.' })
    const { pane } = setup('idle', { merge: 'squash' })
    await act(async () => vi.advanceTimersByTimeAsync(0))
    await act(async () => vi.advanceTimersByTimeAsync(5 * 60_000))
    expect(babysitMerge).toHaveBeenCalledTimes(2)
    expect(pane().messages.filter((m) => m.text.includes('could not merge'))).toHaveLength(1)
    expect(pane().babysit).toMatchObject({ mergeRefused: 'At least 1 approving review is required.', state: { status: 'watching' } })
  })
})

describe('useBabysit on its own', () => {
  const merged: BabysitWatch = { ...watch, pr: 50, state: { ...watch.state, status: 'stopped', reason: 'merged' } }

  it("starts watching the branch's open pull request, and says so in the chat", async () => {
    const { pane } = setup('idle', { babysit: null, auto: true })
    await vi.waitFor(() => expect(pane().babysit).toMatchObject({ pr: 51, branch: 'feat/x', checkout: '/repo', push: true, reply: false }))
    expect(github).toHaveBeenCalledWith('/repo')
    expect(pane().babysit?.state).toMatchObject({ status: 'watching', budget: 3 })
    expect(pane().messages.at(-1)).toMatchObject({ role: 'system', text: expect.stringContaining('Babysitting #51') })
  })

  it('leaves alone a pull request it already stopped watching', async () => {
    const stopped = { ...watch, state: stopBabysit(watch.state) }
    const { pane } = setup('idle', { babysit: stopped, auto: true })
    await vi.waitFor(() => expect(github).toHaveBeenCalled())
    await act(async () => undefined)
    expect(pane().babysit).toBe(stopped)
    expect(pane().messages).toEqual([])
  })

  it('takes up the next pull request once the last one merged', async () => {
    const { pane } = setup('idle', { babysit: merged, auto: true })
    await vi.waitFor(() => expect(pane().babysit).toMatchObject({ pr: 51, state: { status: 'watching' } }))
  })

  it('does nothing when it is switched off', async () => {
    const { pane } = setup('idle', { babysit: null, auto: false })
    await act(async () => undefined)
    expect(github).not.toHaveBeenCalled()
    expect(pane().babysit).toBeUndefined()
  })

  it('looks again soon after Farol opens a pull request', async () => {
    vi.useFakeTimers()
    github.mockResolvedValue({ available: true, prs: [] })
    const { pane } = setup('idle', { babysit: null, auto: true })
    await act(async () => vi.advanceTimersByTimeAsync(0))
    expect(github).toHaveBeenCalledTimes(1)
    github.mockResolvedValue(openPr(52))
    act(() => onAction({ projectPath: '/repo', action: 'create_pr', ok: true, message: 'Opened #52' }))
    await act(async () => vi.advanceTimersByTimeAsync(5_000))
    expect(github).toHaveBeenCalledTimes(2)
    expect(pane().babysit?.pr).toBe(52)
  })
})

it('wakes two selected fork PRs in independent worktrees and excludes a duplicate project view', async () => {
  const panes = [51, 52, 51].map(
    (pr, i) =>
      ({
        kind: 'agent',
        id: 'p' + i,
        taskId: 'task' + i,
        status: 'idle',
        messages: [],
        babysit: { ...watch, pr, repo: 'o/r', headRepo: 'fork' + pr + '/r' }
      }) as unknown as AgentPane
  )
  const tabs = panes.map((p) => ({ kind: 'agent', id: p.id, panes: { [p.id]: p } }) as unknown as Tab)
  babysitRead.mockImplementation(async (_cwd, n) => ({ ok: true, value: { ...read, headRepo: 'fork' + n + '/r', branch: watch.branch } }))
  babysitWake.mockImplementation(async (_cwd, n) => ({ ok: true, value: { ...woke.value, worktree: '/work/' + n } }))
  const wake = vi.fn()
  const patchPane = (id: string, fn: (p: Pane) => Pane) => {
    const tab = tabs.find((t) => t.id === id)!
    tab.panes[id] = fn(tab.panes[id])
  }
  renderHook(() => useBabysit({ tabs, patchPane, wake, locate: () => undefined, auto: { on: false, push: false, budget: 1 } }))
  await vi.waitFor(() => expect(wake).toHaveBeenCalledTimes(2))
  expect(babysitRead.mock.calls).toEqual([
    ['/repo', 51, 'o/r'],
    ['/repo', 52, 'o/r']
  ])
  expect(wake.mock.calls.map((call) => call[2])).toEqual(['/work/51', '/work/52'])
  expect(babysitWake.mock.calls[0][4]).toMatchObject({
    task: 'task0',
    target: { repo: 'o/r', headRepo: 'fork51/r', headRefOid: 'a1', number: 51 }
  })
  expect(tabs.map((t) => (t.panes[t.id] as AgentPane).babysit?.state.wakes)).toEqual([1, 1, 0])
})

it('does not spend a fix or create a worktree for a changed source branch', async () => {
  babysitRead.mockResolvedValue({ ok: true, value: { ...read, headRepo: 'other/r', branch: watch.branch } })
  const { pane } = setup('idle', { babysit: { ...watch, repo: 'o/r', headRepo: 'peer/r' } })
  await vi.waitFor(() => expect(babysitRead).toHaveBeenCalled())
  expect(babysitWake).not.toHaveBeenCalled()
  expect(pane().babysit?.state.wakes).toBe(0)
})

it('hands a PR to another workspace only after its owner stops or unmounts', () => {
  const owners = createWatchOwners()
  const a = {}, b = {}
  let active = true
  const claim = () => owners.claim('o/r#52', 'second', b, () => true)
  expect(owners.claim('o/r#52', 'first', a, () => active)).toBe(true)
  expect(claim()).toBe(false)
  active = false
  expect(claim()).toBe(true)
  owners.release(a)
  expect(owners.claim('o/r#52', 'first', a, () => true)).toBe(false)
  owners.release(b)
  expect(owners.claim('o/r#52', 'first', a, () => true)).toBe(true)
})
