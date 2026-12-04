# Verified pipeline core

`FarolPipeline.dfy` is a model of how Farol runs a pipeline (`electron/runner.ts` and `shared/graph.ts`), with proofs that Dafny checks by machine. It compiles to `farol-pipeline.gen.js`, which `pipeline-core.ts` wraps for TypeScript.

## What is proved

| # | Theorem in `FarolPipeline.dfy` | Farol code it covers |
|---|---|---|
| 1 | `ScheduleIsExact`: a graph is accepted exactly when it has no cycle, and the order puts every step after its parents | `topoSort`, `validateRunnable` |
| 2 | `NoStepRunsBeforeItsAncestors`: a step starts only after everything upstream has finished, so a `${as}` input is never half-written | `readyIds`, `pumpReady`, `ancestorVars` |
| 3 | `ConcurrentStepsAreIndependent`: two steps running at once never depend on each other | parallel starts, `parallelAsClashIds` |
| 4 | `GatedFailureBlocksDescendants`: after a gated failure, nothing downstream runs | `skipCone`, `nodeGate` |
| 5 | `Progress`: on an acyclic graph the run never stalls | the `while (inflight.size)` loop |
| 6 | `Measure` drops on every `Start`, `Finish` and `Cancel`, so every run ends | the run loop |
| 7 | `GreenMeansAllPassed`: a green run means every step ran and passed. `CycleGivesFalseGreen` shows it fails on a cycle, which is why cycles must be rejected | `finalizeGraph`'s `ok` |

The invariant `Inv` makes one design dependency explicit: `readyIds` may treat a skipped parent as finished only because `skipCone` skips the whole downstream cone at once. If `skipCone` skipped only direct children, the proof would fail.

To confirm the proofs catch real mistakes, four bugs were planted and each was rejected: skipping only direct children, starting a step while a parent still runs, cancel leaving steps waiting, and dropping the no-cycle requirement from theorem 7.

## Files

- `FarolPipeline.dfy`: the model, its transitions and the proofs.
- `farol-pipeline.gen.js`: compiled from the model (ES module, `bignumber.js` inlined). Committed so tests run without Dafny. Do not edit.
- `farol-pipeline.gen.d.ts`: types for the compiled module.
- `pipeline-core.ts`: `verifiedOrder()` and `VerifiedRun`, which take Farol's `PipelineNode`s.
- `pipeline-core.test.ts`: scenarios shaped like the Full Check pipeline.
- `graph-oracle.test.ts`: property tests that drive `graph.ts` with the runner's bookkeeping and compare every step with the verified model.

## Commands (in `app/`)

```
npm test                                     # includes both test files; no Dafny needed
FAROL_ORACLE_RUNS=10 npx vitest run shared/verified   # ten times as many random cases
bun run verify:pipeline                      # check the proofs (about 8 s)
bun run build:verified                       # check the proofs and regenerate farol-pipeline.gen.js
```

The last two need Dafny 4.11: get it from the [Dafny releases](https://github.com/dafny-lang/dafny/releases), or `brew install dafny` (that formula is deprecated and can lag behind). Point `DAFNY=/path/to/dafny` at it if it is not on `PATH`. `dafny translate` writes no code when a proof fails, so the generated file is always the proved model.

## Why the wrapper checks every transition

Dafny proves a transition correct only when its `requires` holds, and compiled JavaScript does not check `requires`. `VerifiedRun` therefore checks the compiled guards (`CanStart`, `CanFinish`, `CanCancel`) before each transition and throws when one fails. With those checks, every state a `VerifiedRun` can reach satisfies the proved invariant.

## Using it in the runner

Today the runner does not use this code. The oracle test keeps `graph.ts` honest against the proof. The next step is to replace the `done` / `skipped` / `started` sets in `runner.ts` with a `VerifiedRun`:

- `pumpReady` calls `run.ready()` and `run.start(id)`.
- `runGraphNode` calls `run.finish(id, ok)`.
- `cancel` calls `run.cancel()`.
- `finalizeGraph` reads `run.green`.

## Not covered

- What commands do: step results come in as passed or failed.
- Remote runs' `runGitFirst` ordering, `as` clashes, git artifact paths and output truncation.
- The rule that mandatory pipelines must pass on the current working tree. That's a good next proof.
- Trusted base: Dafny's verifier, its JavaScript compiler and runtime, and `pipeline-core.ts`.
