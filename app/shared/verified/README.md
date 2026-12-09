# Verified cores

Models of Farol's core rules, with proofs that Dafny checks by machine. Each is tied to the code it models, by compiled code the app runs or by property tests, so the proved model and the running code cannot drift apart unnoticed.

| Model | What it covers | Tied to the code by |
|---|---|---|
| `FarolPipeline.dfy` | How a pipeline runs (`electron/runner.ts`, `shared/graph.ts`) | Compiled to `farol-pipeline.gen.js`: the runner keeps its step state in a `VerifiedRun` (`pipeline-core.ts`) |
| `FarolMandatory.dfy` | The mandatory validation gate (`shared/mandatory.ts`, `mandatoryOutstanding` in `electron/agent-controller.ts`) | Not compiled. `mandatory-properties.test.ts` checks `mergeWithMandatory` and `mandatoryOptOutError` against theorems 1, 2 and 5. The flag's transitions in `agent-controller.ts` are tied by review only |
| `FarolControl.dfy` | Control lines (`shared/control-line.ts`, `blockedReason`, `isFinishedPlan`) | Not compiled. `control-properties.test.ts` checks every theorem on raw text, including random chunk splits |
| `FarolTodos.dfy` | The todo list (`mergeTodos`, `needsClosingTurn` in `shared/todos.ts`) | Not compiled. `todos-properties.test.ts` checks every theorem. `checkTodos`' once-per-message flag is tied by review only |
| `FarolApproval.dfy` | Tool approvals and Git action policy (`shared/approval.ts`, `gitActionRefusal`, the approvals map and Git queue in `agent-controller.ts`) | Not compiled. `approval-properties.test.ts` checks theorems 1, 6 and 7. The approvals map (2 to 5) and the Git queue (8) are tied by review only |
| `FarolDelegate.dfy` | Subagents (`shared/delegate-policy.ts`, `applyOnTurn`/`applyRuns`/`applyRun`) | Not compiled. `delegate-properties.test.ts` checks theorems 1 and 2 and `applyStep`. The apply loop (3 to 5) is tied by review only |
| `FarolTurn.dfy` | What follows each agent run of a message (`runAttempts`, `cycleAfterRun`, `finish(Plan)CycleAttempt`, `completeCycle`) | Not yet tied: to be compiled to `farol-turn.gen.js` and run through a `VerifiedTurn` wrapper. Until then, review only |

## Pipeline runner: what is proved

The last column says how each theorem reaches Farol's code: through the compiled model the runner runs (`VerifiedRun`), or only through the oracle test, which compares TypeScript with the model on random graphs.

| # | Theorem in `FarolPipeline.dfy` | How it reaches Farol's code |
|---|---|---|
| 1 | `ScheduleIsExact`: `Schedule` accepts a graph exactly when it has no cycle, and the order puts every step after its parents | Compiled: `VerifiedRun.create` runs `Schedule`. `topoSort` is separate TypeScript, compared with `Schedule` by the oracle test only. `validateRunnable`'s cycle check is `topoSort`; its duplicate-id, `as`-clash and git checks are not covered |
| 2 | `NoStepRunsBeforeItsAncestors`: a step starts only after everything upstream has finished | Compiled: `pumpReady` starts only `run.ready()`. `readyIds` by the oracle test. That a `${as}` input is never half-written also needs `ancestors()` to match the model (see Not covered) |
| 3 | `ConcurrentStepsAreIndependent`: two steps running at once never depend on each other | Compiled: parallel starts in `pumpReady` |
| 4 | `GatedFailureBlocksDescendants`: after a gated failure, nothing downstream runs | Compiled: `run.finish`, reported by `reportConeSkips`. `descendants` and `nodeGate` by the oracle test |
| 5 | `Progress`: on an acyclic graph the run never stalls | Compiled: the `while (inflight.size)` loop |
| 6 | `Measure` drops on every `Start`, `Finish` and `Cancel`, so a run takes finitely many model transitions | Compiled: the run loop. A real run also needs every step command to return; a hung command keeps it from ending |
| 7 | `GreenMeansAllPassed`: once a run on an acyclic graph is settled, green means every step ran and passed. Mid-run, a run with waiting steps can be green. `CycleGivesFalseGreen` shows it fails on a cycle, which is why cycles must be rejected | Compiled: `finalizeGraph` reports `run.green`. The theorem covers uncancelled runs, which are settled when the run loop ends. A cancelled run can end with steps still running, so it is not settled; it is never green, by `Green`'s definition rather than by this theorem |

The invariant `Inv` makes one design dependency explicit: `readyIds` may treat a skipped parent as finished only because `skipCone` skips the whole downstream cone at once. If `skipCone` skipped only direct children, the proof would fail.

To confirm the proofs catch real mistakes, four bugs were planted and each was rejected: skipping only direct children, starting a step while a parent still runs, cancel leaving steps waiting, and dropping the no-cycle requirement from theorem 7.

## Mandatory gate: what is proved

| # | Theorem in `FarolMandatory.dfy` | Farol code it stands for |
|---|---|---|
| 1 | `MergeRunsEveryMandatory`, `MergeKeepsSelection`, `MergeAddsOnlyMandatory`: every mandatory pipeline in the request's list runs, every picked pipeline runs (by id), nothing else is added | `mergeWithMandatory` |
| 2 | `AdviceOnlyAdds`: Jev's advice never drops a pipeline the agent picked | `jevAdvisedPipelines` feeding `mergeWithMandatory` |
| 3 | `NextKeepsInv`, `PassCoversChange`, `ReachableKeepsInv`: the flag is set exactly while a change is uncovered, and a passing run covers it (that run always ran every mandatory pipeline). Nothing else clears the flag, by how `Next` is defined rather than by a lemma | the `mandatoryOutstanding` changes, `handleValidationOutcome` |
| 4 | `CompletedTurnIsValidated`: a Build-mode turn that ends with "No validation needed" never leaves a change unvalidated, unless there is no mandatory pipeline | `finishCycleAttempt` |
| 5 | `OptOutRefusedExactlyWhenOwed`: a pick is refused exactly when it is empty, a change is uncovered and a mandatory pipeline exists | `mandatoryOptOutError` |

Theorems 1, 2 and 5 are about functions that `mandatory-properties.test.ts` also checks in `shared/mandatory.ts`. Theorems 3 and 4 are about the model's events. That `agent-controller.ts` takes exactly these events is checked by review only, not by a test or proof:

| Model | `agent-controller.ts` |
|---|---|
| `Wrote` | a finished write tool (a turn's or a subagent's), or a differing tree, sets `mandatoryOutstanding = true` |
| `ToRun` | `finishCycleAttempt`: `mergeWithMandatory(...)` when it must run, else `withJev.filter(p => p.mandatory !== true)` |
| nothing to run | `finishCycleAttempt` completes with "No validation needed" |
| `Passed` | `handleValidationOutcome` sets `mandatoryOutstanding = false` |
| `Failed` | `handleValidationOutcome` sets it to `true` when a mandatory pipeline failed |

Assumed, not proved (the model has no event for these; each is listed in the file header):

- Farol decides with `mustRunMandatory = scan.filesChanged || mandatoryOutstanding`, and the model uses the flag alone. They agree because every place that sets `filesChanged` also sets the flag.
- The pipelines are the request's list (`task.request.pipelines`), which keeps only pipelines with at least one step. A mandatory pipeline with no steps is never run.
- A turn ended by stopping or cancelling validation leaves the flag as it was (`handleValidationOutcome` returns without touching it). No lemma covers such a turn; theorem 4 is only about turns with nothing to run.
- No write lands while a validation run is in flight. If a subagent could still write during validation, `handleValidationOutcome` would clear the flag over an unvalidated change.
- Every file change is seen, as a write tool or a differing tree. Writes git cannot see without a write tool, and `undoDelegate`, `revertTurn` and `undoTurn`, change files without setting the flag. So does a change without a write tool when the tree snapshot is missing or fails, or a file is over `CHECKPOINT_MAX_FILE_BYTES` (`captureLimited`).
- The pipelines and their mandatory flags stay the same across the replayed events, though `refreshPipelines` can change them between attempts and can keep an entry the project no longer has.
- The flag is not persisted, so a restart starts the gate over.
- No other chat writes to the same checkout while this one is validated.
- Build mode only: a Plan-mode turn completes without the gate (`finishPlanCycleAttempt`) and leaves the flag as it was.

## Managed Chat: what is proved

Each file's header lists its theorems, how they reach the code, and what is assumed. In short:

| Model | Theorems |
|---|---|
| `FarolControl.dfy` | `StreamMatchesWhole`: streaming keeps the control lines a whole read keeps. `FencedLineIgnored`: a line inside a fence changes no marker's values. `StripLeavesNoInstruction`: a stripped reply has no control line and keeps its prose. `FinishedPlanIsLastPlanLine`: a finished plan's last plan value is `finished`. The model works on classified lines; the classification (line splitting, fence and marker regexes) is checked by the property test only |
| `FarolTodos.dfy` | `MergeKeepsAgentFields`, `MergeIgnoresAgentStamps`, `MergeStamps`: the agent decides text, status and priority, Farol decides source and change time, by fixed rules. `RepeatChangesNothing`: the same list again changes nothing. `ClosingTurnAtMostOnce` |
| `FarolApproval.dfy` | `SettleAnswers`, `SettledOnce`, `AllowedOnlyGrows`, `ExpireLeavesNothingPending`, `NoApprovalOutsideTurn`, `AutoApprovesExactly` (Plan always auto-approves), `GitRefusedExactly` (Plan runs only Git reads), `GitQueueStops` |
| `FarolDelegate.dfy` | `RefusedExactly`, `CopiesExactly` (Plan never copies), `AppliedOnlyWhenSafe`, `NothingAfterStop`, `HeldMeansNoFit` |
| `FarolTurn.dfy` | `StepDecreases` and `RunTurn`: every retry lowers a lexicographic measure, so a message takes finitely many agent runs. `AgentStopNeverFallsBack`, `PlanIgnoresValidation`, `OnlyRepairsCostAttempts`, `ClosingTurnOnce` |

`blockedReason` reads the agent's blocked line by the same line rules as every other marker: one quoted mid-sentence or inside a fenced example no longer stops a run. Over a subagent's output the rules apply to its last `SCAN_WINDOW` characters, so a fence opened before that window is not seen.

## Files

- `FarolPipeline.dfy`: the runner model, its transitions and the proofs.
- `FarolMandatory.dfy`: the mandatory gate model and its proofs.
- `farol-pipeline.gen.js`: compiled from the model (ES module, `bignumber.js` inlined). Committed so tests run without Dafny. Do not edit.
- `farol-pipeline.gen.d.ts`: types for the compiled module.
- `pipeline-core.ts`: `verifiedOrder()` and `VerifiedRun`, which take Farol's `PipelineNode`s.
- `pipeline-core.test.ts`: scenarios shaped like the Full Check pipeline.
- `graph-oracle.test.ts`: property tests that drive `graph.ts` through a set bookkeeping (the one `runner.ts` used before `VerifiedRun`) and compare every step with the verified model. They check `graph.ts`, not the runner.
- `mandatory-properties.test.ts`: property tests that check `shared/mandatory.ts` against the theorems of `FarolMandatory.dfy`.
- `FarolControl.dfy`, `FarolTodos.dfy`, `FarolApproval.dfy`, `FarolDelegate.dfy`, `FarolTurn.dfy`: the managed Chat models.
- `control-properties.test.ts`, `todos-properties.test.ts`, `approval-properties.test.ts`, `delegate-properties.test.ts`: property tests that check the TypeScript against them.

## Commands (in `app/`)

```
npm test                                     # includes every test file here; no Dafny needed
FAROL_ORACLE_RUNS=10 npx vitest run shared/verified   # ten times as many random cases
bun run verify:pipeline                      # check the runner proofs (about 8 s)
bun run verify:all                           # check every model, and that farol-pipeline.gen.js is current
bun run build:verified                       # check FarolPipeline.dfy and regenerate farol-pipeline.gen.js
```

Each proof may take up to 120 s (`--verification-time-limit 120`). Dafny's default of 30 s is wall-clock time, and proofs run in parallel, so a busy machine can push a proof that normally takes a few seconds past it. If a proof times out even at 120 s, the proof needs restructuring: `Deadlock` is `opaque` for this reason, because its body makes the solver loop.

The last two need Dafny 4.11: get it from the [Dafny releases](https://github.com/dafny-lang/dafny/releases), or `brew install dafny` (that formula is deprecated and can lag behind). Point `DAFNY=/path/to/dafny` at it if it is not on `PATH`. `dafny translate` writes no code when a proof fails, so a generated file is always a proved model. `verify:all` then runs `build-verified.mjs --check`, which compiles the model again and fails when the committed `farol-pipeline.gen.js` differs, so a model change without a regenerated file cannot pass. A change to lemmas or other ghost code compiles to the same file.

## Why the wrapper checks every transition

Dafny proves a transition correct only when its `requires` holds, and compiled JavaScript does not check `requires`. `VerifiedRun` therefore checks the compiled guard before each transition: `start` and `finish` throw when `CanStart` or `CanFinish` fails, and `cancel` does nothing when `CanCancel` fails, because the run is already cancelled. With those checks, every state a `VerifiedRun` can reach satisfies the proved invariant.

`pipeline-core.ts` hands the model every parent that is in the pipeline, the step itself included, so a step that waits on itself is a cycle there as in `topoSort` and `validateRunnable`.

## How the runner uses it

`runner.ts` keeps each run's step state in a `VerifiedRun` (`RunGraph.run`), not in sets of its own:

- `pumpReady` starts `run.ready()` with `run.start(id)`; `runGitFirst` starts waiting git steps the same way.
- `runGraphNode` calls `run.finish(id, ok)`, after `run.cancel()` when the run was cancelled. The steps a gated failure skipped are the ones now `skipped` with no result yet (`reportConeSkips`).
- `markUnstartedCancelled` calls `run.cancel()` and reports the steps it skipped.
- `finalizeGraph` reports `run.green`.

The oracle test still drives `graph.ts` (`topoSort`, `readyIds`, `descendants`, `nodeGate`) against the model, since the pipeline editor uses them.

Theorems 5 and 7 reach the runner only if its loop follows the model, which is assumed, not proved. `inflight` must hold exactly the `Running` steps: each step removes itself in `.finally` before `Promise.race` resolves, and `runGitFirst` awaits each git step. The last `pump()` must also have started every ready step. If `runGraphNode` throws, its step stays `Running`, but the run then ends failed, never green.

## Not covered

- What commands do: step results come in as passed or failed, and every command is assumed to return. A hung command keeps a run from ending.
- `ancestors()` in `graph.ts`, which `ancestorVars` uses to pick the `${as}` outputs a step may read. Theorem 2 rules out a half-written input only if it returns exactly the model's ancestors. It is neither compiled from the model nor tested by the oracle.
- `parallelAsClashIds`: the model has no `as` names.
- Remote runs' `runGitFirst` ordering, git artifact paths and output truncation.
- Trusted base: Dafny's verifier, its JavaScript compiler and runtime, `pipeline-core.ts`, and the runner's event reporting around the model.
- Each `VerifiedRun` transition runs to completion before the next one, which JavaScript's single thread gives the runner. The model has no interleaving within a transition.
- Step ids are unique. The model indexes steps by position, so `pipeline-core.ts` throws on a duplicate id rather than proving anything about one.
