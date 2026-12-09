/**
 * The proved model as an oracle for graph.ts.
 *
 * Generates random pipelines and random run histories, drives graph.ts (topoSort,
 * readyIds, descendants, nodeGate) through FarolRun, a written-out set bookkeeping
 * (the one runner.ts kept before it used VerifiedRun), and checks every step against
 * VerifiedRun. This checks graph.ts against the model, not the runner, which runs the
 * model itself. A failure prints a shrunk counterexample.
 *
 * FAROL_ORACLE_RUNS=10 npm test -- graph-oracle   runs ten times as many cases.
 */
import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import { descendants, nodeGate, readyIds, topoSort } from '../graph'
import type { PipelineNode, StepType } from '../types'
import { VerifiedRun, verifiedOrder, type StepStatus } from './pipeline-core'

const runs = (n: number): number => n * Number(Reflect.get(import.meta.env, 'FAROL_ORACLE_RUNS') ?? 1)

/** Random pipelines of up to 7 steps. With `dag`, every edge points to an earlier step; the order is then shuffled. */
function pipelines(opts: { dag: boolean; repeatParents?: boolean }): fc.Arbitrary<PipelineNode[]> {
  return fc
    .integer({ min: 1, max: 7 })
    .chain((size) =>
      fc.tuple(
        fc.array(
          fc.record({
            parents: fc.array(fc.integer({ min: 0, max: size - 1 }), { maxLength: 3 }),
            type: fc.constantFrom<StepType>('shell', 'ai', 'git'),
            gate: fc.option(fc.boolean(), { nil: undefined })
          }),
          { minLength: size, maxLength: size }
        ),
        fc.shuffledSubarray([...Array(size).keys()], { minLength: size, maxLength: size })
      )
    )
    .map(([specs, order]) => {
      const nodes = specs.map((s, i): PipelineNode => {
        // Without `dag`, a step may wait on itself: both sides must call that a cycle.
        const parents = s.parents.filter((p) => !opts.dag || p < i)
        return {
          id: `n${i + 1}`,
          name: `n${i + 1}`,
          type: s.type,
          cmd: '',
          after: (opts.repeatParents ? parents : [...new Set(parents)]).map((p) => `n${p + 1}`),
          ...(s.gate === undefined ? {} : { gate: s.gate }),
          x: 0,
          y: 0
        }
      })
      return order.map((i) => nodes[i])
    })
}

/** One run kept as sets on top of graph.ts: the set bookkeeping runner.ts used before VerifiedRun. */
class FarolRun {
  done = new Set<string>()
  skipped = new Set<string>()
  started = new Set<string>()
  failed = new Set<string>()
  cancelled = false

  constructor(readonly nodes: PipelineNode[]) {}

  ready(): string[] {
    return this.cancelled ? [] : readyIds(this.nodes, this.done, this.skipped, this.started)
  }

  running(): PipelineNode[] {
    return this.nodes.filter((n) => this.started.has(n.id) && !this.done.has(n.id) && !this.skipped.has(n.id))
  }

  cancel(): void {
    this.cancelled = true
    for (const n of this.nodes) if (!this.done.has(n.id) && !this.skipped.has(n.id) && !this.started.has(n.id)) this.skipped.add(n.id)
  }

  finish(node: PipelineNode, ok: boolean): void {
    if (this.cancelled) {
      this.skipped.add(node.id)
      return
    }
    this.done.add(node.id)
    if (ok) return
    this.failed.add(node.id)
    if (!nodeGate(node)) return
    for (const id of descendants(this.nodes, node.id)) {
      if (!this.done.has(id) && !this.skipped.has(id) && !this.started.has(id)) this.skipped.add(id)
    }
  }

  status(id: string): StepStatus {
    if (this.skipped.has(id)) return 'skipped'
    if (this.failed.has(id)) return 'failed'
    if (this.done.has(id)) return 'passed'
    return this.started.has(id) ? 'running' : 'waiting'
  }
}

/** Start every ready step on both sides after checking they agree on which steps are ready. */
function pump(farol: FarolRun, verified: VerifiedRun): void {
  const ready = farol.ready()
  expect([...ready].sort()).toEqual([...verified.ready()].sort())
  for (const id of ready) {
    farol.started.add(id)
    verified.start(id)
  }
}

const moves = fc.array(fc.record({ pick: fc.nat(), ok: fc.boolean(), cancel: fc.boolean() }), { minLength: 20, maxLength: 20 })

describe('graph.ts against the verified model', () => {
  it('topoSort finds a cycle exactly when the proved Schedule does', () => {
    fc.assert(
      fc.property(pipelines({ dag: false }), (nodes) => {
        expect(topoSort(nodes) !== null).toBe(verifiedOrder(nodes).ok)
      }),
      { numRuns: runs(1000) }
    )
  })

  it('topoSort does not take repeated parents for a cycle', () => {
    fc.assert(
      fc.property(pipelines({ dag: true, repeatParents: true }), (nodes) => {
        expect(topoSort(nodes)).not.toBeNull()
      }),
      { numRuns: runs(1000) }
    )
  })

  it('set bookkeeping on graph.ts matches the verified run at every step', () => {
    fc.assert(
      fc.property(pipelines({ dag: true }), moves, (spec, history) => {
        const farol = new FarolRun(topoSort(spec) as PipelineNode[])
        const verified = VerifiedRun.create(spec)
        pump(farol, verified)
        for (const move of history) {
          const running = farol.running()
          if (!running.length) break
          if (move.cancel && move.pick % 4 === 0 && !farol.cancelled) {
            farol.cancel()
            verified.cancel()
          }
          const node = running[move.pick % running.length]
          farol.finish(node, move.ok)
          verified.finish(node.id, move.ok)
          pump(farol, verified)
        }
        // Let whatever is still running finish so both sides settle.
        for (let node = farol.running()[0]; node; node = farol.running()[0]) {
          farol.finish(node, true)
          verified.finish(node.id, true)
          pump(farol, verified)
        }
        expect(Object.fromEntries(spec.map((n) => [n.id, farol.status(n.id)]))).toEqual(verified.statuses())
        expect(verified.settled).toBe(true)
        // A run is green when no step failed and it was not cancelled.
        expect(farol.failed.size === 0 && !farol.cancelled).toBe(verified.green)
        if (verified.green) expect(verified.allPassed).toBe(true)
      }),
      { numRuns: runs(500) }
    )
  })
})
