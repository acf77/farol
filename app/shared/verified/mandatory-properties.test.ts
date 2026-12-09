/**
 * shared/mandatory.ts against the theorems FarolMandatory.dfy proves for its model.
 *
 * The model is not compiled; these property tests check that the TypeScript has the
 * proved properties, so the model and the code cannot drift apart unnoticed.
 */
import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import { mandatoryOptOutError, mandatoryPipelines, mergeWithMandatory } from '../mandatory'
import type { Pipeline } from '../types'

// Few ids, so a pick often shares an id with a mandatory pipeline.
const pipeline: fc.Arbitrary<Pipeline> = fc
  .record({ id: fc.constantFrom('a', 'b', 'c', 'd', 'e'), mandatory: fc.boolean() })
  .map(({ id, mandatory }) => ({ id, name: id, nodes: [], ...(mandatory ? { mandatory: true } : {}) }))
const pipelines = fc.array(pipeline, { maxLength: 6 })

describe('mergeWithMandatory and mandatoryOptOutError against FarolMandatory.dfy', () => {
  it('runs every mandatory pipeline (MergeRunsEveryMandatory)', () => {
    fc.assert(
      fc.property(pipelines, pipelines, (available, selected) => {
        const merged = mergeWithMandatory(available, selected)
        for (const p of available.filter((q) => q.mandatory)) expect(merged).toContain(p)
      })
    )
  })

  it('keeps every picked pipeline by id (MergeKeepsSelection)', () => {
    fc.assert(
      fc.property(pipelines, pipelines, (available, selected) => {
        const ids = new Set(mergeWithMandatory(available, selected).map((p) => p.id))
        for (const p of selected) expect(ids.has(p.id)).toBe(true)
      })
    )
  })

  it('adds nothing but mandatory pipelines (MergeAddsOnlyMandatory)', () => {
    fc.assert(
      fc.property(pipelines, pipelines, (available, selected) => {
        for (const q of mergeWithMandatory(available, selected)) {
          expect(selected.includes(q) || (available.includes(q) && q.mandatory === true)).toBe(true)
        }
      })
    )
  })

  it("never drops a pick when Jev's advice is added (AdviceOnlyAdds)", () => {
    fc.assert(
      fc.property(pipelines, pipelines, pipelines, (available, selected, advised) => {
        const more = mergeWithMandatory(available, [...selected, ...advised])
        for (const p of mergeWithMandatory(available, selected)) expect(more).toContain(p)
      })
    )
  })

  it('refuses exactly an empty pick while mandatory pipelines are owed (OptOutRefusedExactlyWhenOwed)', () => {
    fc.assert(
      fc.property(pipelines, pipelines, fc.boolean(), (available, selected, owed) => {
        const refused = mandatoryOptOutError(available, selected, owed) !== undefined
        expect(refused).toBe(selected.length === 0 && owed && mandatoryPipelines(available).length > 0)
      })
    )
  })
})
