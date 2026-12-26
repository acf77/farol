# Verified cores

Models of Farol's core rules, with proofs that Dafny checks by machine. Each is tied to the code it models as far as the last column says: by compiled code the app runs, by property tests, or, where neither exists yet, by review only. Only the compiled and property-tested parts cannot drift from the running code unnoticed; the review-only parts can, until they are compiled or tested.

| Model | What it covers | Tied to the code by |
|---|---|---|
| `FarolPipeline.dfy` | How a pipeline runs (`electron/runner.ts`, `shared/graph.ts`) | Compiled to `build/farol-pipeline.gen.js`: the runner keeps its step state in a `VerifiedRun` (`pipeline-core.ts`) |
| `FarolMandatory.dfy` | The mandatory validation gate (`shared/mandatory.ts`, `mandatoryOutstanding` in `electron/agent-controller.ts`) | Not compiled. `mandatory-properties.test.ts` checks `mergeWithMandatory` and `mandatoryOptOutError` against theorems 1, 2 and 5. The flag's transitions in `agent-controller.ts` are tied by review only |
| `FarolControl.dfy` | Control lines (`shared/control-line.ts`, `blockedReason`, `isFinishedPlan`) | Not compiled. `control-properties.test.ts` checks every theorem on raw text, including random chunk splits |
| `FarolTodos.dfy` | The todo list (`mergeTodos`, `needsClosingTurn` in `shared/todos.ts`) | Not compiled. `todos-properties.test.ts` checks every theorem. `checkTodos`' once-per-message flag is tied by review only |
| `FarolApproval.dfy` | Tool approvals and Git action policy (`shared/approval.ts`, `gitActionRefusal`, the approvals map and Git queue in `agent-controller.ts`) | Not compiled. `approval-properties.test.ts` checks theorems 1, 6 and 7. The approvals map (2 to 5) and the Git queue (8) are tied by review only |
| `FarolDelegate.dfy` | Subagents (`shared/delegate-policy.ts`, `applyOnTurn`/`applyRuns`/`applyRun`) | Not compiled. `delegate-properties.test.ts` checks theorems 1 and 2 and `applyStep`. The apply loop (3 to 5) is tied by review only |
| `FarolTurn.dfy` | What follows each agent run of a message (`runAttempts`, `cycleAfterRun`, `shouldRetryAfterError`, `finish(Plan)CycleAttempt`, `completeCycle`) | Not yet tied: to be compiled to `farol-turn.gen.js` and run through a `VerifiedTurn` wrapper. Until then, review only. Which output counts as a usage limit (`usageLimit` in `shared/provider-failure.ts`) is checked by `provider-failure.test.ts` and the recorded streams in `agent-stream-transcripts.test.ts`, not by the model |
| `FarolPr.dfy` | Pull request actions and babysitting (`prTargetRefusal` in `shared/git-action.ts`; `babysitStep`, `mergeReady`, `seedBabysit`, `stopBabysit` and `extendBabysit` in `shared/pr-babysit.ts`; the held-push stop in `src/hooks/useBabysit.ts`) | Not compiled. `pr-properties.test.ts` checks every theorem. `useBabysit.ts` runs `babysitStep` on each poll and records Farol's own comment ids; `src/hooks/useBabysit.test.ts` checks that it stops as `held` when a woken turn's push fails or a comment's id does not come back, and never wakes after a stop or into a turn that began while it read the logs |
| `FarolParity.dfy` | How each agent's access compares with Claude's (`managedAiCommand`, `subagentCommand`): reading, edits, the shell and its network, web fetch and search, Farol's MCP tools, and the developer's own MCP servers (required for the chat agent in Build only). A harness gets Claude's access except where its own CLI lacks an ability, loads the developer's MCP servers with no flag to stop it, or `Open` lists a gap; `WhoHasParity` says where it is exact today | Not compiled. `parity-properties.test.ts` reads the abilities each real launch turns on, for a subagent on every harness and the chat agent on Claude, Codex and Antigravity, and checks them against `Access`. What each CLI offers or always loads is assumed (the file's header) |
| `FarolSession.dfy` | A long-lived agent session (`shared/agent-session.ts`): start, turns, approvals, stop, ending and resume | Not compiled. `session-properties.test.ts` checks every theorem on the reducer's `canStep` and `step`. `electron/acp-run.ts` (the Antigravity chat agent over ACP) drives it, checked against a scripted agent by `acp-run.test.ts`; it does not use Stop, Resume or subagents yet (see the header) |
| `FarolCapabilities.dfy` | The rules for shell, Git and harnesses that the launches (`managedAiCommand`, `subagentCommand`, `managedToolRefusal`), `delegateRefusal` and `gitActionRefusal` must meet: see [Managed Chat capabilities](#managed-chat-capabilities-requirements) | Not compiled. `capabilities-properties.test.ts` reads what each real launch allows and fails where it breaks a rule. `fallback-properties.test.ts` checks `gitFallbackRefusal` (`shared/capabilities.ts`) against theorems 5 to 7; nothing calls it yet. For theorems 8 to 11, `capabilities-properties.test.ts` keeps a table of `NativeFor` and checks that each launch passes its harness's native setting; that the CLI honours that setting is assumed `ChatBuildStarts`' `profileHonoured` (Codex config check) is tied by `electron/codex-config.test.ts`, `agent-controller-git-policy.test.ts` and review only |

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
| `FarolControl.dfy` | `StreamMatchesWhole`: streaming keeps the control lines a whole read keeps, over complete lines (it assumes the caller flushes the last line at the end). `FencedLineIgnored`: a non-fence line inside an open fence changes no marker's values. `StripLeavesNoInstruction`: a stripped reply has no unfenced control line and keeps its prose lines in order. `FinishedPlanIsLastPlanLine`: a finished plan's last plan value is `finished`. The model works on classified lines; the classification (line splitting, fence and marker regexes) is checked by the property test only |
| `FarolTodos.dfy` | `MergeKeepsAgentFields`, `MergeIgnoresAgentStamps`, `MergeStamps`: the agent decides text, status and priority, Farol decides source and change time, by fixed rules. `RepeatChangesNothing`: the same list again changes nothing, when its texts are distinct. `ClosingTurnAtMostOnce` |
| `FarolApproval.dfy` | `SettleAnswers`, `SettledOnce`, `AllowedOnlyGrows`, `ServerGrantStaysInServer` (allowing a developer MCP server lets through that server's tools only), `ExpireLeavesNothingPending`, `NoApprovalOutsideTurn`, `AutoApprovesExactly` (Plan always auto-approves), `GitRefusedExactly` (Plan runs only Git reads), `GitQueueStops` |
| `FarolDelegate.dfy` | `RefusedExactly`, `CopiesExactly` (Plan never copies), `AppliedOnlyWhenSafe`, `NothingAfterStop`, `HeldMeansNoFit` |
| `FarolTurn.dfy` | `StepDecreases` and `RunTurn`: every retry lowers a lexicographic measure, so a message takes finitely many agent runs. `AgentStopNeverFallsBack`, `PlanIgnoresValidation`, `OnlyRepairsCostAttempts`, `ClosingTurnOnce`, `UsageLimitSkipsSameModel` (a spent quota moves to the next fallback, or ends the turn, without retrying the same model) |
| `FarolPr.dfy` | See [Pull requests and babysitting](#pull-requests-and-babysitting-what-is-proved) |
| `FarolCapabilities.dfy` | `UniformOrRefused`, `SameRulesOnEveryHarness`, `BuildFailsClosed`, `ShellOnlyInBuild`, `GitOnlyForChatAgent`, `FallbackOnlyAfterFailure`, `FallbackNoWiderThanAction`, `FallbackKeepsGate`, `PlanNeverWrites`, `BuildWithinCeiling`, `NoFakedMode`, `NativeGivesTheRules` (8 to 11: each harness runs its own native setting for a mode and role, which never exceeds the rules, and a harness with no native setting for them is refused rather than faked), `OfferedOpensInChat` (12: every harness the chat picker offers, `chatPickerProviders`, has a chat-agent launch; Plan always starts, Build when `ChatBuildStarts`) |
| `FarolParity.dfy` | `ClaudeIsTheBaseline`, `NothingWithheld` (a launch turns on every required ability its CLI offers), `NothingBeyondClaude` (more only where the CLI loads the developer's MCP servers with no flag to stop it and they are not required), `GapsExplained` (every gap is the CLI's own or listed in `Open`), `ParityExactly`, `PlanHasNoShellOrEdit`, `ChatAgentHarnesses` (the chat agent runs on Claude, Codex and Antigravity only; on Antigravity it has every required ability, on Codex all but web fetch), `WhoHasParity` (today: Claude in Plan; the Antigravity chat agent in Build; as a subagent, Cursor and OpenCode in Plan) |
| `FarolSession.dfy` | `StopOnlyAfterTurnStarted`, `EveryEndingSettles`, `NoApprovalForTheDeveloper` (an answer by policy is accepted only for a kind the provider's mode answers itself), `ResumeKeepsSession`, `StepKeepsValid` and `ReachableValid` (every reachable state is valid) |

`blockedReason` reads the agent's blocked line by the same line rules as every other marker: one quoted mid-sentence or inside a fenced example no longer stops a run. Over a subagent's output the rules apply to its last `SCAN_WINDOW` characters, so a fence opened before that window is not seen, and because the cut can start mid-line, the tail of a line that begins with a marker reads as an unfenced control line.

## Pull requests and babysitting: what is proved

The chat agent changes only the pull request whose head is its checked-out branch; it may read another one of the repository by its number, and the repository's issues. When Farol babysits that pull request, it polls it and passes each snapshot to `babysitStep`, which decides whether to wake the agent with what is new, keep watching, or stop. When the developer allows merging in Settings (off by default), `mergeReady` decides when Farol asks GitHub to merge.

| # | Theorem in `FarolPr.dfy` | Farol code it stands for |
|---|---|---|
| 1 | `AtMostOneOpenPr`: `create_pr` is refused while a pull request is open | `prTargetRefusal` |
| 2 | `NeedsOpenPr`: `pr_comments`, `ci_log`, `edit_pr` and `comment_pr` are refused while none is open | `prTargetRefusal` |
| 3 | `LogOnlyForOwnJobs`: an allowed `ci_log` reads a GitHub Actions job of the open pull request's latest commit | `prTargetRefusal` |
| 4 | `ViewAlwaysAnswers`, `OtherGitUntouched`: `pr_view` and the other Git actions are never refused here | `prTargetRefusal` |
| 5 | `TargetRefusedExactly`: when a pull request action is refused, as an iff | `prTargetRefusal` |
| 6 | `StoppedIsFinal`: a stopped babysitter stays as it is and never wakes | `babysitStep` |
| 7 | `ClosedStops`: a merged, closed or missing pull request stops it, with that reason | `babysitStep` |
| 8 | `NoWakeDuringTurn`: no wake while a turn runs, and nothing is marked seen: the fresh events stay as they were. That a later step delivers them is not proved; a closed pull request or a spent budget stops it first | `babysitStep` |
| 9 | `WakesOnlyOnFreshEvents`: a wake carries at least one event, none seen before, all marked seen after | `babysitStep` |
| 10 | `SeenOnlyGrows`: no step forgets an event or lowers the wake count; the budget stays | `babysitStep` |
| 11 | `UntrustedAndOwnNeverWake`: a comment from someone without write access, or one marked `own` (an id Farol recorded as its own post), is never delivered | `babysitStep` |
| 12 | `FailuresWaitForSettledChecks`: no failed check is delivered while a check is pending; a wake that happens once none is carries every unseen failure (a running turn or a spent budget can still withhold it) | `babysitStep` |
| 13 | `WakesExactly`: when a step wakes, as an iff, and with exactly the fresh events | `babysitStep` |
| 14 | `BoundedWakes`, `RunWakes`, `RunFromStartWakesAtMostBudget`: the wake count never passes the budget, for one step or any sequence of polls. `ExhaustedStops`: with fresh events and the budget spent, the step stops (`Exhausted`) instead of waking | `babysitStep` over random snapshot sequences |
| 15 | `NewCommitReportsAgain`: a check that fails on a new commit is delivered again, whatever was seen for earlier commits | `babysitStep` |
| 16 | `StopStops`: the developer's stop ends the babysitting | `stopBabysit` |
| 17 | `RunFromSeedWakesAtMostBudget`: a watch seeded with the comments already on the pull request still wakes at most `budget` times | `seedBabysit` |
| 18 | `HoldStops`: a woken turn's held or refused push ends the babysitting (`Held`) | the held stop in `useBabysit.ts` (`useBabysit.test.ts`) |
| 19 | `ExtendOnlyAfterExhausted`: only a watch stopped for its budget watches again (Keep going); it keeps its seen events and wake count and has at least `more` wakes left. Merged, closed, missing, held and developer stops stay stopped | `extendBabysit` |
| 20 | `MergeOnlyWhenGreen`: Farol merges only while watching an open pull request between turns, with at least one check, none pending or failed, and no fresh event | `mergeReady` |
| 21 | `MergeNeverWithWake`: when it may merge, the step neither wakes nor stops, so a merge never races a woken turn | `mergeReady` with `babysitStep` |
| 22 | `NoMergeWhenStopped`: a stopped babysitter (by the developer, a held push, its budget or the pull request) never merges | `mergeReady` |
| 23 | `UnseenCommentBlocksMerge`: a trusted comment Farol did not post and has not delivered keeps it from merging | `mergeReady` |
| 24 | `WritesStayOnOwnPr`: whatever number a request names, `create_pr`, `edit_pr` and `comment_pr` act on the branch's own pull request | `parseGitAction`, which drops a write's number |

An event is a failed check, keyed by the commit and the check's name (`check:<sha>:<name>`), or a comment, keyed by its id (`comment:<id>`). Skipped and neutral checks are not failures.

Assumed, not proved:

- The target Farol passes `prTargetRefusal` is the open pull request whose head is the checked-out branch, or for a read that names a number that one, and its `jobs` are the GitHub Actions job ids among its latest commit's checks.
- `trusted` is GitHub's `authorAssociation` `OWNER`, `MEMBER` or `COLLABORATOR`.
- `own` means the comment's id is one Farol posted through `comment_pr`. Farol comments as the signed-in user, so authorship cannot tell its comments from the developer's: Farol must record the ids it posts. `useBabysit.ts` adds each id a `comment_pr` result reports; when a result has no id (the `gh` fallback can answer without one), while the watch is watching or stopped for its budget, it stops the watch as held instead.
- The agent comments on the pull request only through `comment_pr` while Farol babysits it. Its Build shell may also run `gh pr comment` (R5); such a comment has no recorded id, arrives as trusted and not own, and wakes the watch.
- Each id is in `own` before the next poll reads that comment. `useBabysit.ts` records it when the `comment_pr` result arrives; a poll that reads the comment before then sees it as not own, and it wakes the watch.
- With these assumptions, Farol does not wake on its own comment. `UntrustedAndOwnNeverWake` covers only comments marked `own`.
- Comment ids are unique within a snapshot, and two checks of a commit with the same name are one event. The TypeScript keys events as strings (`check:<sha>:<name>`, `comment:<id>`), which are distinct because a commit sha holds no `:`.
- `src/hooks/useBabysit.ts` runs `babysitStep` on each poll and adds the id of each comment Farol posts to `own`. The polling interval (`babysitDelay`) and how a wake reaches the agent as a message are outside the model.
- `mergeReady` is Farol's condition only. The merge goes through `mergePullRequest`, which refuses a draft, a conflicted pull request or failing or pending checks and merges only the watched number; GitHub's branch protection (required reviews or checks) can still refuse it. Comments seen before the watch began, or already delivered, do not block a merge. The switch and the strategy are read by `useBabysit.ts`, outside the model.
- A watch restored from disk has `wakes <= budget`, which `BoundedWakes` and `RunWakes` need: `sanitizeBabysitWatch` raises a saved budget below the wake count to it.

## Managed Chat capabilities: requirements

The rules Farol must apply to what a managed Chat run may do. `FarolCapabilities.dfy` proves they are consistent and fail closed. `capabilities-properties.test.ts` checks Farol's real code against them: it reads the flags, tool lists and permission rules each launch passes its CLI, in both modes, for a subagent on every harness and for the chat agent on Claude, Codex and Antigravity (the harnesses the chat agent runs on, `CHAT_AGENT_PROVIDERS`), and calls the real `managedToolRefusal`, `delegateRefusal` and `gitActionRefusal`. It checks the shell, not edits. It reads network only from the flags that close it (Codex's `network_access=false`, a read-only sandbox) or, for the Codex chat agent, its permission profile's `network.enabled`, not from Claude's sandbox settings. **A failing test there is a place where the code breaks a rule.** The list under "Wiring still to do" is what the test cannot see yet.

How the code meets them:

| Rule | Code |
|---|---|
| R1/R3 shell in Build, with network (Claude's shell has no network yet: see Wiring) | The chat agent runs on Claude, on Codex (`codex exec`, in Build under a permission profile on Codex's `:workspace`: writes only in the checkout, `.farol` and the temp folders read-only (and `.git`, which `:workspace` keeps read-only by Codex's docs: assumed, not checked), network on; refused when a Codex config sets `sandbox_mode`, which would make Codex ignore the profile, or cannot be read: `codexProfileRefusal`, checked by `electron/codex-config.test.ts` and `agent-controller-git-policy.test.ts`, not by the property tests) and on Antigravity (over ACP, in Build under Farol's confinement in the chat's folder, so macOS only); subagents run on every harness below. Claude (chat agent and subagents): `Bash` in `--tools`, run in Claude Code's sandbox (`managedClaudeSettings`: writes only in the working folder, never `.git` or `.farol`, no unsandboxed retry; with Ask first on, each command still goes to Farol's approval). Codex: `workspace-write` with `network_access=true`. OpenCode: no shell rule in Build. OMP and Pi: `bash` in `--tools`. Cursor and Antigravity: unchanged. The tool policy admits the shell under the `implement` focus and the full fallback |
| R1 no shell in Plan | Every CLI's read-only mode. Codex also gets `features.shell_tool=false`, since its `read-only` sandbox still runs commands; the test reads a Codex launch as having a shell unless that flag is there |
| R3 fail closed | `delegateRefusal` and `launchRefusal`, unchanged |
| R4 Git | `gitActionRefusal`; Claude subagents have no Farol Git tool; the subagent prompt forbids Git |
| R5 git/gh fallback | The chat agent's Build shell admits git and gh; the Git prompt (`GIT_FALLBACK_RULE`) states R5's conditions. Nothing enforces them yet: see Wiring |

| # | Requirement | Theorems |
|---|---|---|
| R1 | **Shell.** In Build, the chat agent and every subagent may run shell commands. A command is confined to the run's folder (the checkout, or a subagent's private copy) and may never write `.git` or `.farol`. It has network access. What it changes must be validated: a shell command is not a write tool, so its changes reach the mandatory validation flag through the tree snapshot (`turnChangedFiles`), with that snapshot's limits (see the mandatory gate's assumptions above). Running a catalog pipeline's command by hand is still a repair. Plan has no shell. | `ShellOnlyInBuild`, `BuildFailsClosed`. The test ties their shell half to the launches, not the edit half. The `.git`, `.farol` and network parts are requirements on the launch; the model has no paths or network (an assumption in its header) |
| R2 | **Subagents on every harness:** Claude, Codex, Cursor, OpenCode, OMP, Antigravity and OpenRouter (on OpenCode or Pi). Gemini and Grok are models chosen within a harness, such as Grok on Cursor or OpenRouter. | Not proved here. `FarolDelegate.dfy`'s `RefusedExactly` decides when a delegate call starts |
| R3 | **The same rules on every harness.** Each mode and role has exactly one rule set. A harness can only refuse a run, never widen or narrow the rules (a turn's tool focus may narrow them; see below). It refuses a Build run when it cannot confine it. Claude and Codex confine with their own sandbox; the Codex chat agent's Build is also refused when a Codex config sets `sandbox_mode`, which would make Codex ignore its permission profile, or cannot be read (`codexProfileRefusal`; the model takes its outcome as `ChatBuildStarts`' `profileHonoured`, tied by the electron tests and review, not the property tests). Every other CLI needs Farol's, which only macOS has. Plan uses each CLI's read-only mode, so no Plan run is refused. | `UniformOrRefused`, `SameRulesOnEveryHarness`, `BuildFailsClosed` |
| R4 | **Git in Build.** The chat agent uses every Farol Git action (status, diff, log, show, commit, push, and the pull request actions create_pr, pr_list, pr_view, pr_comments, ci_log, edit_pr, comment_pr, and the issue reads issue_list, issue_view) under `gitActionRefusal`, and the pull request actions also under `prTargetRefusal` (`FarolPr.dfy`). Subagents never use Git. The chat agent commits their merged work. | `GitOnlyForChatAgent` |
| R5 | **git and gh as a fallback.** Only the chat agent, only in Build, and only after the Farol Git action for the same operation failed with a tool error. gh may also do a pull request action (open, view, comment on or edit the pull request, read its CI logs) when Farol has no GitHub sign-in. Never after the action was refused, a hook blocked it, or Farol held it on purpose (the branch moved, files changed after validation, the turn was stopped). Only the twelve operations a Git action does, so no force push, reset or rebase (this needs the command classifier to put every such command in `Unsupported`, an assumption in the model's header). The same `gitActionRefusal` refusals as the action apply (Git switch off, a commit in a shared checkout). `prTargetRefusal` does not: a gh fallback for a pull request action is not held to the branch's own pull request by the model or the code, only by the prompt rule, until the command classifier checks it. A write runs only when no change is waiting for validation. | `FallbackOnlyAfterFailure`, `FallbackNoWiderThanAction`, `FallbackKeepsGate` |

What the model takes as given is listed in the file's header. In particular, Farol must see and classify every git or gh command a shell runs, and a Git action's result must say why it did not succeed. R5's conditions (theorems 5 to 7) are in `gitFallbackRefusal` (`shared/capabilities.ts`), which `fallback-properties.test.ts` checks against them. Nothing calls it yet: the classifier that would is not built, so in the running app R5 is a prompt rule only.

The rules are a ceiling. The tool policy picks a focus for each chat-agent turn: in Build, `inspect` and `answer` drop the shell and edits, and only `implement` or the full fallback keep them; in Plan, `inspect` adds web fetch and search, which the model does not express. A focus never adds what the rules withhold, and it depends on the turn, not the harness (an assumption in the model's header).

### Decisions

- **No runtime git/gh guard for now.** git and gh stay available in every Build shell, the chat agent's and subagents'. The prompt puts Farol's Git actions first and states R4 and R5 (`GIT_FALLBACK_RULE`, the subagent prompt). Nothing stops a shell from running `git push --force`, `git clean` or a `gh` mutation, and any shell can delete uncommitted work in its folder. `gitFallbackRefusal` is the rule a guard would apply.
- **A lone Claude subagent works in the live checkout.** Its Build shell is held to the checkout, and out of `.git` and `.farol`, by Claude's sandbox only. Its changes do not go through the apply step that copied subagents' changes do. `needsCopies` and `FarolDelegate.dfy` stay as they are.

### Wiring still to do

- **Claude shell network:** network stays on for every Build shell (confirmed: a shell can then send its folder's files to any host, Codex's included). Claude Code's sandbox lets a command reach only the domains in `sandbox.network.allowedDomains`, which is empty here, and a headless run cannot answer its prompt. Until a domain list (or an allow-all rule) is chosen, the chat agent's shell has no network in practice, though the launch test cannot see it.
- **Git action outcomes:** `GitActionResult` must tell `held` (`branchMoved`, `staleFilesMessage`, a stopped turn) apart from `failed`, and every pull request action must report a missing sign-in. Today both come back as `ok: false`.
- **Classifying shell commands:** map a git or gh command to a `GitAction` or to none, and allow it exactly when `gitFallbackRefusal` does. This covers subagents' commands too. Until then, R4 for subagents and R5's conditions rest on the prompts alone.
- **Open design point:** the confined shell cannot write `.git`, so a fallback `git commit` or `push` run from it fails. Either Farol runs the checked fallback command itself (as an argv, with no shell), which keeps `.git` closed to every other command, or the sandbox opens `.git` for the turn, which lets any command rewrite history. The first is safer. The model holds either way.

## Files

- `FarolPipeline.dfy`: the runner model, its transitions and the proofs.
- `FarolMandatory.dfy`: the mandatory gate model and its proofs.
- `build/farol-pipeline.gen.js`: compiled from the model (ES module, `bignumber.js` inlined). Committed so tests run without Dafny. Do not edit.
- `build/farol-pipeline.gen.d.ts`: types for the compiled module.
- `pipeline-core.ts`: `verifiedOrder()` and `VerifiedRun`, which take Farol's `PipelineNode`s.
- `pipeline-core.test.ts`: scenarios shaped like the Full Check pipeline.
- `graph-oracle.test.ts`: property tests that drive `graph.ts` through a set bookkeeping (the one `runner.ts` used before `VerifiedRun`) and compare every step with the verified model. They check `graph.ts`, not the runner.
- `mandatory-properties.test.ts`: property tests that check `shared/mandatory.ts` against the theorems of `FarolMandatory.dfy`.
- `FarolControl.dfy`, `FarolTodos.dfy`, `FarolApproval.dfy`, `FarolDelegate.dfy`, `FarolTurn.dfy`, `FarolCapabilities.dfy`, `FarolPr.dfy`, `FarolParity.dfy`, `FarolSession.dfy`: the managed Chat models.
- `control-properties.test.ts`, `todos-properties.test.ts`, `approval-properties.test.ts`, `delegate-properties.test.ts`, `capabilities-properties.test.ts`, `fallback-properties.test.ts`, `pr-properties.test.ts`, `parity-properties.test.ts`, `session-properties.test.ts`: property tests that check the TypeScript against them.

## Commands (in `app/`)

```
bun run test                                 # includes every test file here; no Dafny needed
FAROL_ORACLE_RUNS=10 bunx vitest run shared/verified  # ten times as many random cases
bun run verify:pipeline                      # check the runner proofs (about 8 s)
bun run verify:all                           # check every model, and that build/farol-pipeline.gen.js is current
bun run build:verified                       # check FarolPipeline.dfy and regenerate build/farol-pipeline.gen.js
```

Each proof may take up to 120 s (`--verification-time-limit 120`). Dafny's default of 30 s is wall-clock time, and proofs run in parallel, so a busy machine can push a proof that normally takes a few seconds past it. If a proof times out even at 120 s, the proof needs restructuring: `Deadlock` is `opaque` for this reason, because its body makes the solver loop.

The last two need Dafny 4.11: get it from the [Dafny releases](https://github.com/dafny-lang/dafny/releases), or `brew install dafny` (that formula is deprecated and can lag behind). Point `DAFNY=/path/to/dafny` at it if it is not on `PATH`. `dafny translate` writes no code when a proof fails, so a generated file is always a proved model. `verify:all` then runs `build-verified.mjs --check`, which compiles the model again and fails when the committed `build/farol-pipeline.gen.js` differs, so a model change without a regenerated file cannot pass. A change to lemmas or other ghost code compiles to the same file.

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
