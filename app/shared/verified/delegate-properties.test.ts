/**
 * delegateRefusal, needsCopies and applyStep (shared/delegate-policy.ts) against the theorems
 * FarolDelegate.dfy proves for its model.
 */
import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import { applyStep, delegateRefusal, needsCopies } from '../delegate-policy'
import { isAiProvider } from '../ai'
import { MAX_PARALLEL_SUBAGENTS } from '../mcp-config'

const provider = fc.constantFrom('claude', 'codex', 'cursor', 'nope')
const providers = fc.array(provider, { maxLength: 5 })
const sandboxed = (p: string): boolean => p !== 'claude' && p !== 'codex'

describe('subagent policy against FarolDelegate.dfy', () => {
  it('refuses a delegate call exactly by the rules (RefusedExactly)', () => {
    fc.assert(
      fc.property(
        fc.record({ running: fc.boolean(), plan: fc.boolean(), delegating: fc.boolean(), canConfine: fc.boolean() }),
        fc.option(providers, { nil: undefined }),
        (turn, list) => {
          const ok =
            turn.running &&
            list !== undefined &&
            list.every(isAiProvider) &&
            (turn.plan || turn.canConfine || !list.some(sandboxed)) &&
            list.length <= MAX_PARALLEL_SUBAGENTS &&
            !turn.delegating
          expect(delegateRefusal(turn, list, sandboxed) === undefined).toBe(ok)
        }
      )
    )
  })

  it('copies only in Build, and always for several tasks (CopiesExactly)', () => {
    fc.assert(
      fc.property(fc.boolean(), providers, (plan, list) => {
        const copies = needsCopies(plan, list)
        expect(copies).toBe(!plan && (list.length > 1 || list.some((p) => p !== 'claude')))
        if (plan) expect(copies).toBe(false)
      })
    )
  })

  it('applies a run only before Stop, when it did not fail and changed files (ApplyStep)', () => {
    fc.assert(
      fc.property(
        fc.option(fc.constantFrom('failed'), { nil: undefined }),
        fc.option(fc.constantFrom('tree'), { nil: undefined }),
        fc.constantFrom('', ' a | 1 +'),
        fc.boolean(),
        (message, after, diffStat, stopped) => {
          const expected = stopped ? 'stopped' : message ? 'failed' : !after || !diffStat ? 'nothing' : 'apply'
          expect(applyStep({ message, after, diffStat }, stopped)).toBe(expected)
        }
      )
    )
  })
})
