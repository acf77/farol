// Types for farol-pipeline.gen.js, the JavaScript Dafny compiles from FarolPipeline.dfy.
// Only what pipeline-core.ts uses. Dafny integers are BigNumber values.

export interface DafnyInt {
  toNumber(): number
}
export type DafnySeq<T> = ReadonlyArray<T>
export interface DafnySet<T> {
  readonly Elements: Iterable<T>
}
export interface DafnyStatus {
  is_Waiting: boolean
  is_Running: boolean
  is_Passed: boolean
  is_Failed: boolean
  is_Skipped: boolean
}
export interface DafnyRun {
  dtor_status: DafnySeq<DafnyStatus>
  dtor_cancelled: boolean
}
export interface DafnyPlan {
  is_Ok: boolean
  dtor_order: DafnySeq<DafnyInt>
  dtor_stuck: DafnySet<DafnyInt>
}
export type DafnyNode = { readonly dtor_gate: boolean }
export type DafnyGraph = DafnySeq<DafnyNode>

declare const core: {
  FarolPipeline: {
    Node: { create_Node(after: DafnySeq<DafnyInt>, gate: boolean): DafnyNode }
    __default: {
      WellFormed(g: DafnyGraph): boolean
      Schedule(g: DafnyGraph): DafnyPlan
      Init(g: DafnyGraph): DafnyRun
      ReadySteps(g: DafnyGraph, r: DafnyRun): DafnySet<DafnyInt>
      CanStart(g: DafnyGraph, r: DafnyRun, i: DafnyInt): boolean
      CanFinish(g: DafnyGraph, r: DafnyRun, i: DafnyInt): boolean
      CanCancel(g: DafnyGraph, r: DafnyRun): boolean
      Start(g: DafnyGraph, r: DafnyRun, i: DafnyInt): DafnyRun
      Finish(g: DafnyGraph, r: DafnyRun, i: DafnyInt, ok: boolean): DafnyRun
      Cancel(g: DafnyGraph, r: DafnyRun): DafnyRun
      Green(g: DafnyGraph, r: DafnyRun): boolean
      Settled(g: DafnyGraph, r: DafnyRun): boolean
      AllPassed(g: DafnyGraph, r: DafnyRun): boolean
    }
  }
  _dafny: { Seq: { of<T>(...items: T[]): DafnySeq<T> } }
  BigNumber: new (n: number) => DafnyInt
}
export default core
