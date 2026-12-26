/**
 * The pipeline runner's bookkeeping, compiled from the proved model in FarolPipeline.dfy.
 *
 * Dafny proves its transitions correct only when each is taken while allowed (its
 * `requires`). Compiled JavaScript does not check `requires`, so every method here
 * checks the matching compiled guard first: start and finish throw when CanStart or
 * CanFinish fails, and cancel does nothing when CanCancel fails (the run is already
 * cancelled). With those checks, every state a VerifiedRun reaches satisfies the
 * proved invariant. See README.md for the theorems.
 */
import core, { type DafnyGraph, type DafnyInt, type DafnyRun, type DafnyStatus } from './build/farol-pipeline.gen.js'
import { nodeGate } from '../graph'
import type { PipelineNode } from '../types'

const { FarolPipeline: F, _dafny, BigNumber } = core
const P = F.__default

export type StepStatus = 'waiting' | 'running' | 'passed' | 'failed' | 'skipped'

/** A run order that respects every `after`, or the steps caught in a dependency cycle. */
export type VerifiedOrder = { ok: true; order: string[] } | { ok: false; cycle: string[] }

interface Graph {
  ids: string[]
  index: Map<string, number>
  dafny: DafnyGraph
}

const big = (n: number): DafnyInt => new BigNumber(n)

/**
 * Map Farol nodes onto the proved model. Like topoSort, a parent that is not in the
 * pipeline is ignored and a node that waits on itself is a cycle. Duplicate ids are
 * refused, as validateRunnable does.
 */
function toGraph(nodes: PipelineNode[]): Graph {
  const ids = nodes.map((n) => n.id)
  const index = new Map(ids.map((id, i) => [id, i]))
  if (index.size !== ids.length) throw new Error('Pipeline has duplicate node ids')
  const dafny = _dafny.Seq.of(
    ...nodes.map((n) => {
      const parents = n.after.filter((p) => index.has(p)).map((p) => big(index.get(p) as number))
      return F.Node.create_Node(_dafny.Seq.of(...parents), nodeGate(n))
    })
  )
  if (!P.WellFormed(dafny)) throw new Error('Pipeline graph is not well formed')
  return { ids, index, dafny }
}

/** validateRunnable's cycle check, proved exact: ok exactly when the graph has no cycle. */
export function verifiedOrder(nodes: PipelineNode[]): VerifiedOrder {
  const g = toGraph(nodes)
  const plan = P.Schedule(g.dafny)
  if (plan.is_Ok) return { ok: true, order: [...plan.dtor_order].map((i) => g.ids[i.toNumber()]) }
  const stuck = [...plan.dtor_stuck.Elements].map((i) => i.toNumber()).sort((a, b) => a - b)
  return { ok: false, cycle: stuck.map((i) => g.ids[i]) }
}

function statusName(s: DafnyStatus): StepStatus {
  if (s.is_Waiting) return 'waiting'
  if (s.is_Running) return 'running'
  if (s.is_Passed) return 'passed'
  return s.is_Failed ? 'failed' : 'skipped'
}

/** One pipeline run: the done / skipped / started sets of runner.ts, as proved transitions. */
export class VerifiedRun {
  private run: DafnyRun

  private constructor(private readonly g: Graph) {
    this.run = P.Init(g.dafny)
  }

  /** Throws on a dependency cycle, like validateRunnable. */
  static create(nodes: PipelineNode[]): VerifiedRun {
    const order = verifiedOrder(nodes)
    if (!order.ok) throw new Error(`Pipeline has a dependency cycle: ${order.cycle.join(', ')}`)
    return new VerifiedRun(toGraph(nodes))
  }

  private pos(id: string): number {
    const i = this.g.index.get(id)
    if (i === undefined) throw new Error(`Unknown step ${id}`)
    return i
  }

  /** Steps that may start now (readyIds), in declaration order. None after cancel. */
  ready(): string[] {
    if (this.cancelled) return []
    const ready = [...P.ReadySteps(this.g.dafny, this.run).Elements].map((i) => i.toNumber())
    return ready.sort((a, b) => a - b).map((i) => this.g.ids[i])
  }

  start(id: string): void {
    const i = big(this.pos(id))
    if (!P.CanStart(this.g.dafny, this.run, i)) throw new Error(`Step ${id} cannot start now`)
    this.run = P.Start(this.g.dafny, this.run, i)
  }

  /** The step's command returned. A gated failure skips every waiting step downstream (skipCone). */
  finish(id: string, ok: boolean): void {
    const i = big(this.pos(id))
    if (!P.CanFinish(this.g.dafny, this.run, i)) throw new Error(`Step ${id} is not running`)
    this.run = P.Finish(this.g.dafny, this.run, i, ok)
  }

  /** Skip every step not yet started; a step still running ends skipped. A second cancel does nothing. */
  cancel(): void {
    if (P.CanCancel(this.g.dafny, this.run)) this.run = P.Cancel(this.g.dafny, this.run)
  }

  status(id: string): StepStatus {
    return statusName(this.run.dtor_status[this.pos(id)])
  }

  statuses(): Record<string, StepStatus> {
    return Object.fromEntries(this.g.ids.map((id) => [id, this.status(id)]))
  }

  get cancelled(): boolean {
    return this.run.dtor_cancelled
  }

  /** The run's result as finalizeGraph reports it: no step failed and not cancelled. */
  get green(): boolean {
    return P.Green(this.g.dafny, this.run)
  }

  /** Nothing running and nothing ready: the run loop is over. */
  get settled(): boolean {
    return P.Settled(this.g.dafny, this.run)
  }

  /**
   * Proved (GreenMeansAllPassed): once settled on an acyclic graph, green implies every
   * step passed. Not the converse: a run cancelled after every step passed is not green.
   */
  get allPassed(): boolean {
    return P.AllPassed(this.g.dafny, this.run)
  }
}
