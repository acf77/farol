/**
 * gitFallbackRefusal (shared/capabilities.ts) against FallbackAllowed and theorems 5 to 7 of
 * FarolCapabilities.dfy.
 */
import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import { gitFallbackRefusal, type GitOutcome } from '../capabilities'
import { gitActionRefusal, isGitReadAction, type GitAction } from '../git-action'

const requests: (GitAction | undefined)[] = [
  { action: 'status' },
  { action: 'diff' },
  { action: 'log' },
  { action: 'show', ref: 'HEAD' },
  { action: 'commit', message: 'm' },
  { action: 'push' },
  { action: 'create_pr' },
  undefined
]
const outcomes: GitOutcome[] = ['done', 'refused', 'blocked', 'held', 'failed', 'sign-in']
const turns = fc.record({
  enabled: fc.boolean(),
  running: fc.boolean(),
  plan: fc.boolean(),
  shared: fc.boolean(),
  subagent: fc.boolean(),
  outstanding: fc.boolean()
})

describe('git and gh fallback against FarolCapabilities.dfy', () => {
  it('falls back only after a failure, never wider than the Git action, and behind the gate', () => {
    fc.assert(
      fc.property(fc.constantFrom(...requests), fc.constantFrom(...outcomes), turns, (request, outcome, turn) => {
        if (gitFallbackRefusal(request, outcome, turn) !== undefined) return
        // FallbackOnlyAfterFailure
        expect(outcome === 'failed' || (outcome === 'sign-in' && request?.action === 'create_pr')).toBe(true)
        // FallbackNoWiderThanAction
        expect(!turn.subagent && !turn.plan && request !== undefined && !gitActionRefusal(request, turn)).toBe(true)
        // FallbackKeepsGate
        if (request && !isGitReadAction(request)) expect(turn.outstanding).toBe(false)
      })
    )
  })

  it('lets the chat agent fall back once the Git action failed, and gh after a missing sign-in', () => {
    const turn = { enabled: true, running: true, plan: false, shared: false, subagent: false, outstanding: false }
    for (const request of requests.filter((r) => r !== undefined)) {
      expect(gitFallbackRefusal(request, 'failed', turn)).toBeUndefined()
    }
    expect(gitFallbackRefusal({ action: 'create_pr' }, 'sign-in', turn)).toBeUndefined()
  })
})
