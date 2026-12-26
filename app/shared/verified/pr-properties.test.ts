/**
 * prTargetRefusal (shared/git-action.ts) and babysitStep, mergeReady, stopBabysit (shared/pr-babysit.ts)
 * against the theorems FarolPr.dfy proves for its model.
 */
import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import { allowedTarget, validWatchTarget, type RepositoryPr } from '../pr-target'
import { parseGitAction, prTargetRefusal, type GitAction } from '../git-action'
import {
  babysitStep,
  extendBabysit,
  mergeReady,
  sanitizeBabysitWatch,
  seedBabysit,
  startBabysit,
  stopBabysit,
  type BabysitState,
  type BabysitWake,
  type PrSnapshot
} from '../pr-babysit'

const jobId = fc.integer({ min: 1, max: 6 })
const requests: fc.Arbitrary<GitAction> = fc.oneof(
  fc.constantFrom<GitAction>(
    { action: 'create_pr' },
    { action: 'pr_view' },
    { action: 'pr_list' },
    { action: 'issue_list' },
    { action: 'issue_view', number: 3 },
    { action: 'pr_comments' },
    { action: 'edit_pr', title: 't' },
    { action: 'comment_pr', body: 'b' },
    { action: 'status' },
    { action: 'diff' },
    { action: 'log' },
    { action: 'show', ref: 'HEAD' },
    { action: 'commit', message: 'm' },
    { action: 'push' }
  ),
  jobId.map((job): GitAction => ({ action: 'ci_log', job }))
)
const targets = fc.option(fc.record({ number: fc.nat(), jobs: fc.array(jobId, { maxLength: 4 }) }), { nil: undefined })
const NEEDS_OPEN = ['pr_comments', 'ci_log', 'edit_pr', 'comment_pr']

describe('pull request target policy against FarolPr.dfy', () => {
  it('refuses exactly by the rules (TargetRefusedExactly and theorems 1 to 4)', () => {
    fc.assert(
      fc.property(requests, targets, (request, pr) => {
        const refusal = prTargetRefusal(request, pr)
        const notItsJob = request.action === 'ci_log' && pr !== undefined && !pr.jobs.includes(request.job)
        const expected = (request.action === 'create_pr' && pr !== undefined) || (NEEDS_OPEN.includes(request.action) && !pr) || notItsJob
        expect(refusal !== undefined).toBe(expected)
        if (refusal) expect(refusal).toMatchObject({ ok: false, refused: true })
        // AtMostOneOpenPr, NeedsOpenPr
        if (request.action === 'create_pr' && pr) expect(refusal).toBeDefined()
        if (NEEDS_OPEN.includes(request.action) && !pr) expect(refusal).toBeDefined()
        // LogOnlyForOwnJobs
        if (request.action === 'ci_log' && !refusal) expect(pr?.jobs).toContain(request.job)
        // ViewAlwaysAnswers, OtherGitUntouched
        if (!['create_pr', ...NEEDS_OPEN].includes(request.action)) expect(refusal).toBeUndefined()
      })
    )
  })

  it('lets only reads name a pull request (WritesStayOnOwnPr)', () => {
    fc.assert(
      fc.property(requests, fc.integer({ min: 1 }), (request, number) => {
        const named = parseGitAction({ ...request, number })
        expect('number' in named).toBe(['pr_view', 'pr_comments', 'ci_log', 'issue_view'].includes(request.action))
      })
    )
  })
})

const shas = ['a1', 'b2', 'c3']
const checkNames = ['lint', 'test', 'build']
const commentIds = [1, 2, 3, 4]
const allKeys = [
  ...shas.flatMap((sha) => checkNames.map((name) => `check:${sha}:${name}`)),
  ...commentIds.map((id) => `comment:${id}`)
]

const snapshots: fc.Arbitrary<PrSnapshot> = fc.record({
  state: fc.constantFrom('open', 'open', 'open', 'merged', 'closed', 'missing'),
  headSha: fc.constantFrom(...shas),
  checks: fc.array(
    fc.record({
      name: fc.constantFrom(...checkNames),
      state: fc.constantFrom('pending', 'passed', 'failed', 'failed', 'skipped', 'neutral')
    }),
    { maxLength: 4 }
  ),
  comments: fc.uniqueArray(fc.record({ id: fc.constantFrom(...commentIds), trusted: fc.boolean(), own: fc.boolean() }), {
    maxLength: 4,
    selector: (comment) => comment.id
  })
})

const states: fc.Arbitrary<BabysitState> = fc.oneof(
  fc.record({
    status: fc.constant('watching' as const),
    wakes: fc.nat(4),
    budget: fc.nat(4),
    seen: fc.subarray(allKeys)
  }),
  fc.record({
    status: fc.constant('stopped' as const),
    reason: fc.constantFrom('merged', 'closed', 'missing', 'exhausted', 'developer', 'held'),
    wakes: fc.nat(4),
    budget: fc.nat(4),
    seen: fc.subarray(allKeys)
  })
)

const settled = (snapshot: PrSnapshot): boolean => snapshot.checks.every((check) => check.state !== 'pending')

/** Eligible(s) in FarolPr.dfy, as event keys. */
function eligible(snapshot: PrSnapshot): Set<string> {
  const failed = settled(snapshot) ? snapshot.checks.filter((check) => check.state === 'failed') : []
  return new Set([
    ...failed.map((check) => `check:${snapshot.headSha}:${check.name}`),
    ...snapshot.comments.filter((comment) => comment.trusted && !comment.own).map((comment) => `comment:${comment.id}`)
  ])
}

const wakeKeys = (wake: BabysitWake, snapshot: PrSnapshot): string[] => [
  ...wake.failed.map((name) => `check:${snapshot.headSha}:${name}`),
  ...wake.comments.map((id) => `comment:${id}`)
]

describe('babysitting against FarolPr.dfy', () => {
  it('stays stopped (StoppedIsFinal) and stops when the pull request is not open (ClosedStops)', () => {
    fc.assert(
      fc.property(states, snapshots, fc.boolean(), (state, snapshot, turnRunning) => {
        const next = babysitStep(state, snapshot, turnRunning)
        if (state.status === 'stopped') expect(next).toEqual({ state })
        else if (snapshot.state !== 'open') expect(next).toEqual({ state: { ...state, status: 'stopped', reason: snapshot.state } })
      })
    )
  })

  it('never wakes during a turn and keeps the events for later (NoWakeDuringTurn)', () => {
    fc.assert(
      fc.property(states, snapshots, (state, snapshot) => {
        const next = babysitStep(state, snapshot, true)
        expect(next.wake).toBeUndefined()
        expect(next.state.seen).toEqual(state.seen)
        expect(next.state.wakes).toBe(state.wakes)
        if (state.status === 'watching' && snapshot.state === 'open') expect(next.state).toEqual(state)
      })
    )
  })

  it('wakes exactly on fresh events within the budget, with those events (theorems 9 to 13, ExhaustedStops)', () => {
    fc.assert(
      fc.property(states, snapshots, fc.boolean(), (state, snapshot, turnRunning) => {
        const next = babysitStep(state, snapshot, turnRunning)
        const fresh = [...eligible(snapshot)].filter((key) => !state.seen.includes(key))
        // WakesExactly
        const wakes = state.status === 'watching' && snapshot.state === 'open' && !turnRunning && fresh.length > 0 && state.wakes < state.budget
        expect(next.wake !== undefined).toBe(wakes)
        // SeenOnlyGrows
        for (const key of state.seen) expect(next.state.seen).toContain(key)
        expect(next.state.wakes).toBeGreaterThanOrEqual(state.wakes)
        expect(next.state.budget).toBe(state.budget)
        if (!next.wake) {
          expect(next.state.wakes).toBe(state.wakes)
          // ExhaustedStops
          if (state.status === 'watching' && snapshot.state === 'open' && !turnRunning && fresh.length > 0 && !wakes) {
            expect(next.state).toEqual({ ...state, status: 'stopped', reason: 'exhausted' })
          }
          return
        }
        const keys = wakeKeys(next.wake, snapshot)
        // WakesOnlyOnFreshEvents, with exactly the fresh events
        expect(new Set(keys).size).toBe(keys.length)
        expect(new Set(keys)).toEqual(new Set(fresh))
        for (const key of keys) expect(next.state.seen).toContain(key)
        expect(next.state.wakes).toBe(state.wakes + 1)
        // UntrustedAndOwnNeverWake
        for (const comment of snapshot.comments) {
          if (!comment.trusted || comment.own) expect(next.wake.comments).not.toContain(comment.id)
        }
        // FailuresWaitForSettledChecks
        if (!settled(snapshot)) expect(next.wake.failed).toEqual([])
      })
    )
  })

  it('treats skipped and neutral checks as no failure', () => {
    const snapshot: PrSnapshot = {
      state: 'open',
      headSha: 'a1',
      checks: [
        { name: 'lint', state: 'skipped' },
        { name: 'test', state: 'neutral' },
        { name: 'build', state: 'passed' }
      ],
      comments: []
    }
    expect(babysitStep(startBabysit(3), snapshot, false)).toEqual({ state: startBabysit(3) })
  })

  it('never wakes more than the budget over any run of polls, seeded or not (BoundedWakes, RunWakes, RunFromSeedWakesAtMostBudget)', () => {
    fc.assert(
      fc.property(fc.nat(4), snapshots, fc.boolean(), fc.array(fc.tuple(snapshots, fc.boolean()), { maxLength: 12 }), (budget, first, seeded, polls) => {
        let state = seeded ? seedBabysit(budget, first) : startBabysit(budget)
        expect(state).toMatchObject({ status: 'watching', wakes: 0, budget })
        let count = 0
        for (const [snapshot, turnRunning] of polls) {
          const next = babysitStep(state, snapshot, turnRunning)
          if (next.wake) count++
          state = next.state
          expect(state.wakes).toBeLessThanOrEqual(state.budget)
        }
        expect(state.wakes).toBe(count)
        expect(count).toBeLessThanOrEqual(budget)
      })
    )
  })

  it('reports a check again when it fails on a new commit (NewCommitReportsAgain)', () => {
    fc.assert(
      fc.property(fc.constantFrom(...checkNames), fc.constantFrom(...shas), fc.constantFrom(...shas), (name, first, second) => {
        fc.pre(first !== second)
        const failing = (headSha: string): PrSnapshot => ({ state: 'open', headSha, checks: [{ name, state: 'failed' }], comments: [] })
        const once = babysitStep(startBabysit(3), failing(first), false)
        expect(once.wake).toEqual({ failed: [name], comments: [] })
        expect(babysitStep(once.state, failing(first), false).wake).toBeUndefined()
        expect(babysitStep(once.state, failing(second), false).wake).toEqual({ failed: [name], comments: [] })
      })
    )
  })

  it('stops when the developer stops it (StopStops)', () => {
    fc.assert(
      fc.property(states, snapshots, fc.boolean(), (state, snapshot, turnRunning) => {
        const stopped = stopBabysit(state)
        expect(stopped).toMatchObject({ status: 'stopped', reason: 'developer' })
        expect(babysitStep(stopped, snapshot, turnRunning)).toEqual({ state: stopped })
      })
    )
  })

  it('watches again only after the budget ran out, keeping what it saw (ExtendOnlyAfterExhausted)', () => {
    fc.assert(
      fc.property(states, fc.nat(5), (state, more) => {
        const extended = extendBabysit(state, more)
        if (state.status !== 'stopped' || state.reason !== 'exhausted') {
          expect(extended).toBe(state)
          return
        }
        expect(extended).toMatchObject({ status: 'watching', wakes: state.wakes, seen: state.seen })
        expect(extended.reason).toBeUndefined()
        expect(extended.budget - extended.wakes).toBeGreaterThanOrEqual(more)
        if (state.wakes >= state.budget) expect(extended.budget - extended.wakes).toBe(more)
      })
    )
  })

  it('restores a saved watch within its budget, so the wake bound holds after a restart', () => {
    fc.assert(
      fc.property(fc.nat(10), fc.nat(10), (wakes, budget) => {
        const saved = { branch: 'feat/x', checkout: '/repo', pr: 51, state: { status: 'watching', wakes, budget, seen: [] } }
        const restored = sanitizeBabysitWatch(saved)!
        expect(restored.state.wakes).toBe(wakes)
        expect(restored.state.wakes).toBeLessThanOrEqual(restored.state.budget)
      })
    )
    for (const wakes of [-1, 1.5, '2']) {
      expect(sanitizeBabysitWatch({ branch: 'b', checkout: '/r', pr: 1, state: { status: 'watching', wakes, budget: 3, seen: [] } })).toBeUndefined()
    }
  })

  it('merges exactly when the model says, never alongside a wake or after a stop (theorems 20 to 23)', () => {
    fc.assert(
      fc.property(states, snapshots, fc.boolean(), (state, snapshot, turnRunning) => {
        const ready = mergeReady(state, snapshot, turnRunning)
        // MergeReady in FarolPr.dfy
        const green = snapshot.checks.length > 0 && snapshot.checks.every((check) => ['passed', 'skipped', 'neutral'].includes(check.state))
        const fresh = [...eligible(snapshot)].filter((key) => !state.seen.includes(key))
        expect(ready).toBe(state.status === 'watching' && snapshot.state === 'open' && !turnRunning && green && fresh.length === 0)
        // MergeNeverWithWake
        if (ready) expect(babysitStep(state, snapshot, turnRunning)).toEqual({ state })
        // NoMergeWhenStopped
        expect(mergeReady(stopBabysit(state), snapshot, turnRunning)).toBe(false)
        // UnseenCommentBlocksMerge
        const unseen = snapshot.comments.some((c) => c.trusted && !c.own && !state.seen.includes(`comment:${c.id}`))
        if (unseen) expect(ready).toBe(false)
      })
    )
  })
})

it('OnlySelectedRevision requires a matching repository, PR, fork, branch, SHA and action grant', () => {
  const target = { repo: 'base/r', number: 7, headRepo: 'peer/r', headRefName: 'fix', headRefOid: 'a' }
  fc.assert(
    fc.property(
      fc.boolean(),
      fc.boolean(),
      fc.boolean(),
      fc.constantFrom('watch', 'push', 'merge', 'reply') as fc.Arbitrary<'watch' | 'push' | 'merge' | 'reply'>,
      (open, eligible, grant, op) => {
        const actual = { ...target, state: open ? 'OPEN' : 'CLOSED', eligible, push: grant, reply: grant, merge: grant } as RepositoryPr
        expect(allowedTarget(target, actual, op)).toBe(open && eligible && (op === 'watch' || grant))
        for (const change of [{ repo: 'other/r' }, { number: 8 }, { headRepo: 'base/r' }, { headRefName: 'feat' }, { headRefOid: 'b' }]) {
          expect(allowedTarget({ ...target, ...change }, actual, op)).toBe(false)
        }
      }
    )
  )
})

it('restores a paused repository watch independently of its last worktree and drops a stale wake', () => {
  const watch = {
    repo: 'acme/r',
    headRepo: 'fork/r',
    pr: 2,
    branch: 'x',
    checkout: '/project',
    worktree: '/work',
    paused: true,
    merge: false,
    push: false,
    reply: true,
    state: startBabysit(3),
    own: [7]
  }
  expect(sanitizeBabysitWatch({ ...watch, waking: true })).toEqual(watch)
})

it('requires a matching PR number, repositories, safe branch and full SHA at the IPC boundary', () => {
  const target = { number: 52, repo: 'base/repo', headRepo: 'fork/repo', headRefName: 'feat/watch', headRefOid: 'a'.repeat(40) }
  expect(validWatchTarget(target, 52)).toBe(true)
  for (const patch of [{ number: 51 }, { repo: '../repo' }, { headRepo: 'fork' }, { headRefName: '--help' }, { headRefOid: 'abc' }]) {
    expect(validWatchTarget({ ...target, ...patch }, 52)).toBe(false)
  }
})
