// Farol's managed Chat turn: a verified model of how electron/agent-controller.ts decides what
// follows each agent run of one user message (runAttempts, runCycleAttempt, cycleAfterRun,
// shouldRetryAfterError, switchToFallback, abandonResume, finishCycleAttempt,
// finishPlanCycleAttempt, completeWithGit, handleValidationOutcome, completeCycle, checkTodos).
//
// What Farol does today (and what this file models), after each run of the agent:
//   1. A follow-up that replaced the turn meanwhile (askEpoch moved) ends it: Superseded.
//   2. A stopped turn settles: Settled.
//   3. Questions pause the turn (Asking); a questions line Farol cannot read is a repair.
//   4. A resumed CLI session that would not continue is dropped once per message, and the run
//      tried again on a new session without costing an attempt.
//   5. The agent's own blocked line ends the turn (NeedsAttention); it never falls back, since
//      any model would reach the same judgement.
//   6. A provider failure or a non-zero exit is tried again on the same model up to
//      SAME_MODEL_RETRIES (3) times, then on the next fallback in the chain, without costing an
//      attempt. Switching to a fallback resets the same-model count (switchToFallback follows
//      `sameModelAttempts = 0`), so each fallback also gets one run and up to 3 retries: at most
//      SAME_MODEL_RETRIES + 1 runs per model. A queued follow-up, or an empty chain, ends the
//      turn (NeedsAttention). A usage limit (usageLimit in shared/provider-failure.ts: a spent
//      quota, not a transient rate limit) skips the same-model retries and goes straight to the
//      next fallback, or ends the turn.
//   7. Otherwise the same-model count resets and the turn finishes:
//      Plan: Git reads run first (a read or a hook block is a retry); a finished plan, or a
//            reply with a valid pipelines line, completes; any other ending is a repair.
//            Plan never validates.
//      Build: an invalid pick (unknown id, a catalog command run by hand, a skipped mandatory
//            pipeline) is a repair. Nothing to run completes after the Git actions. Otherwise the
//            pipelines run: passed completes after the Git actions, failed is a repair, stopped
//            ends (NeedsAttention), cancelled settles.
//      Git actions: a read returns its output to the agent (a retry that costs no attempt, at
//            most MAX_GIT_READS (32) per message); a blocking hook or an unreadable FAROL_GIT
//            line is a repair (GitRepair); a stop settles.
//   8. Completing asks for one closing todo turn per message when the list is stale and no
//      follow-up is queued; that turn costs no attempt.
//   A repair costs an attempt; after maxAttempts (1 to 20, default 5) the turn ends
//   (NeedsAttention).
//
// The run's facts arrive as an Observation; the model decides. Which facts the TypeScript
// observes (needsClosingTurn for todoStale, selectedPipelines/catalogShellBypassError/
// mandatoryOptOutError for invalid, FarolMandatory's ToRun for toRun) is outside this file.
//
// What is proved (see the THEOREMS section at the end):
//   1. StepDecreases and RunTurn: every retry lowers a lexicographic measure (attempts left, Git
//      reads left, closing turn left, resume retry left, same-model and fallback tries left), so
//      a message takes finitely many agent runs, whatever each run does.
//   2. AgentStopNeverFallsBack: the agent's own blocked line ends the turn with no retry.
//   3. PlanIgnoresValidation: in Plan, what the agent picked and how validation would go change
//      nothing; in Build, a finished-plan line changes nothing.
//   4. OnlyRepairsCostAttempts: a retry costs an attempt only for a repair (unreadable questions,
//      an invalid pick or Plan ending, failed validation, a blocking hook), and then exactly one.
//   5. ClosingTurnOnce: once the closing todo turn was asked for, the message never asks again.
//   6. UsageLimitSkipsSameModel: a usage limit never retries the same model; it moves to the next
//      fallback at no attempt's cost, or ends the turn.
//
// Not yet tied to the code: this model is to be compiled (like FarolPipeline.dfy) and run by
// agent-controller.ts through a VerifiedTurn wrapper, which needs `bun run build:verified`. Until
// then it matches the TypeScript by review only.
//
// Assumed, not proved:
//   * Each agent run, validation run and Git action returns (a hung one keeps the turn open).
//   * Nothing throws. An unexpected exception (loadTodos, performGitActions, refreshPipelines, a
//     pipeline runner error) leaves the model: cycle's handleCycleError ends the turn as `failed`
//     with no retry, an ending the model's End does not list. It only stops the turn sooner, so
//     the termination claim is unaffected.
//   * The fallback chain does not grow during a message (followUp refills it for the next one).
//   * A message starts with no same-model retries spent (Init's sameModel = 0): runAttempts never
//     resets sameModelAttempts itself; start, continueTask and followUp set it to 0 before the
//     message runs, and setProvider only while no turn runs (during a turn its provider waits in
//     pendingRequest for the next message). Nothing outside the loop changes it mid-message.
//   * maxAttempts is a whole number: MaxAttempts takes an int, and maxAttemptsFor clamps a
//     request's value to 1..20 without rounding it.
//   * The observation reports the run faithfully.

module FarolTurn {

  datatype Option<T> = None | Some(value: T)

  const SAME_MODEL_RETRIES: nat := 3
  const MAX_GIT_READS: nat := 32
  const DEFAULT_MAX_ATTEMPTS: int := 5

  // ---------------------------------------------------------------- model

  datatype Mode = Plan | Build

  datatype State = State(
    mode: Mode,
    attempt: nat,
    maxAttempts: nat,
    sameModel: nat,        // sameModelAttempts
    fallbacks: nat,        // rungs of the chain not yet tried
    resumeAbandoned: bool,
    gitReads: nat,
    todoClosing: bool)

  datatype Questions = NoQuestions | Asked | Unreadable
  datatype Stop = NoStop | AgentStop | ProviderStop | UsageLimit
  datatype Validation = Passed | Failed | Stopped | Cancelled
  // performGitActions, then the cancel check after it.
  datatype Git = GitDone | GitRead | GitRepair | GitCancelled

  datatype Finish = Finish(
    git: Git,
    finished: bool,        // Plan: isFinishedPlan
    pipelinesLine: bool,   // Plan: a readable pipelines line
    invalid: bool,         // Build: the pick is refused
    toRun: bool,           // Build: some pipeline must run
    validation: Validation)

  datatype Observation = Observation(
    superseded: bool,
    cancelled: bool,
    questions: Questions,
    resumeRefused: bool,   // the run was resumed and the session would not continue
    stop: Stop,
    exitOk: bool,
    guidance: bool,        // a follow-up is queued
    todoStale: bool,       // needsClosingTurn, and the chat is not stopped or cleared
    finish: Finish)

  datatype End = Completed | NeedsAttention | Asking | Settled | Superseded

  datatype Next = Continue(s: State) | Halt(end: End)

  // maxAttemptsFor
  function MaxAttempts(requested: Option<int>): nat
    ensures 1 <= MaxAttempts(requested) <= 20
  {
    var r := if requested.Some? then requested.value else DEFAULT_MAX_ATTEMPTS;
    if r < 1 then 1 else if r > 20 then 20 else r
  }

  function Init(mode: Mode, requested: Option<int>, fallbacks: nat): State {
    State(mode, 1, MaxAttempts(requested), 0, fallbacks, false, 0, false)
  }

  predicate Valid(s: State) {
    1 <= s.attempt <= s.maxAttempts && s.sameModel <= SAME_MODEL_RETRIES && s.gitReads <= MAX_GIT_READS
  }

  // A retry that costs an attempt; none left ends the turn.
  function Repair(s: State): Next {
    if s.attempt + 1 > s.maxAttempts then Halt(NeedsAttention) else Continue(s.(attempt := s.attempt + 1))
  }

  // A Git read's output goes back to the agent at no attempt's cost, up to MAX_GIT_READS.
  function ReadRetry(s: State): Next {
    if s.gitReads + 1 > MAX_GIT_READS then Halt(NeedsAttention) else Continue(s.(gitReads := s.gitReads + 1))
  }

  // shouldRetryAfterError and switchToFallback. A usage limit skips the same-model retries: a
  // spent quota does not come back within a backoff.
  function ErrorRetry(s: State, guidance: bool, limited: bool): Next {
    if guidance then Halt(NeedsAttention)
    else if !limited && s.sameModel + 1 <= SAME_MODEL_RETRIES then Continue(s.(sameModel := s.sameModel + 1))
    else if s.fallbacks > 0 then Continue(s.(sameModel := 0, fallbacks := s.fallbacks - 1))
    else Halt(NeedsAttention)
  }

  // completeCycle and checkTodos
  function Complete(s: State, o: Observation): Next {
    if !o.guidance && !s.todoClosing && o.todoStale then Continue(s.(todoClosing := true))
    else Halt(Completed)
  }

  function AfterGit(s: State, o: Observation, onDone: Next): Next {
    match o.finish.git
    case GitCancelled => Halt(Settled)
    case GitRead => ReadRetry(s)
    case GitRepair => Repair(s)
    case GitDone => onDone
  }

  // finishPlanCycleAttempt
  function FinishPlan(s: State, o: Observation): Next {
    AfterGit(s, o,
      if o.finish.finished || o.finish.pipelinesLine then Complete(s, o) else Repair(s))
  }

  // finishCycleAttempt, handleValidationOutcome and completeWithGit
  function FinishBuild(s: State, o: Observation): Next {
    var f := o.finish;
    if f.invalid then Repair(s)
    else if !f.toRun then AfterGit(s, o, Complete(s, o))
    else match f.validation
      case Cancelled => Halt(Settled)
      case Stopped => Halt(NeedsAttention)
      case Failed => Repair(s)
      case Passed => AfterGit(s, o, Complete(s, o))
  }

  // runCycleAttempt and cycleAfterRun
  function Step(s: State, o: Observation): Next {
    if o.superseded then Halt(Superseded)
    else if o.cancelled then Halt(Settled)
    else if o.questions == Asked then Halt(Asking)
    else if o.questions == Unreadable then Repair(s)
    else if o.resumeRefused && !s.resumeAbandoned then Continue(s.(resumeAbandoned := true))
    else if o.stop == AgentStop then Halt(NeedsAttention)
    else if o.stop == ProviderStop || o.stop == UsageLimit || !o.exitOk then ErrorRetry(s, o.guidance, o.stop == UsageLimit)
    else
      var s' := s.(sameModel := 0);
      if s.mode == Plan then FinishPlan(s', o) else FinishBuild(s', o)
  }

  // ------------------------------------------------- termination measure

  function Flag(b: bool): nat { if b then 1 else 0 }

  function Tries(s: State): int { s.fallbacks * (SAME_MODEL_RETRIES + 1) + (SAME_MODEL_RETRIES - s.sameModel) }

  // The measure, lexicographically: the first component that differs decides.
  predicate Lower(s': State, s: State) {
    var a := s.maxAttempts - s.attempt;
    var a' := s'.maxAttempts - s'.attempt;
    var g := MAX_GIT_READS - s.gitReads;
    var g' := MAX_GIT_READS - s'.gitReads;
    var t := Flag(!s.todoClosing);
    var t' := Flag(!s'.todoClosing);
    var r := Flag(!s.resumeAbandoned);
    var r' := Flag(!s'.resumeAbandoned);
    a' < a
    || (a' == a && (g' < g
    || (g' == g && (t' < t
    || (t' == t && (r' < r
    || (r' == r && Tries(s') < Tries(s))))))))
  }

  // A repair: the retries that cost an attempt.
  predicate RepairCause(s: State, o: Observation) {
    o.questions == Unreadable
    || (s.mode == Plan && o.finish.git == GitDone && !o.finish.finished && !o.finish.pipelinesLine)
    || (s.mode == Build && (o.finish.invalid || (o.finish.toRun && o.finish.validation == Failed)))
    || o.finish.git == GitRepair
  }

  // ---------------------------------------------------------------- THEOREMS

  lemma InitValid(mode: Mode, requested: Option<int>, fallbacks: nat)
    ensures Valid(Init(mode, requested, fallbacks))
  {
  }

  // 1. Every retry lowers the measure and keeps the state valid.
  lemma StepDecreases(s: State, o: Observation)
    requires Valid(s) && Step(s, o).Continue?
    ensures Valid(Step(s, o).s) && Lower(Step(s, o).s, s)
    ensures Step(s, o).s.mode == s.mode && Step(s, o).s.maxAttempts == s.maxAttempts
  {
  }

  // ...so a message ends after finitely many agent runs, whatever each run reports.
  method RunTurn(s0: State, observe: (State, nat) -> Observation) returns (end: End, runs: nat)
    requires Valid(s0)
  {
    var s := s0;
    runs := 0;
    while true
      invariant Valid(s) && s.maxAttempts == s0.maxAttempts
      decreases s.maxAttempts - s.attempt, MAX_GIT_READS - s.gitReads, Flag(!s.todoClosing),
                Flag(!s.resumeAbandoned), Tries(s)
    {
      var o := observe(s, runs);
      runs := runs + 1;
      var next := Step(s, o);
      if next.Halt? {
        return next.end, runs;
      }
      StepDecreases(s, o);
      s := next.s;
    }
  }

  // 2. The agent's own blocked line ends the turn: no retry, no fallback.
  lemma AgentStopNeverFallsBack(s: State, o: Observation)
    requires !o.superseded && !o.cancelled && o.questions == NoQuestions
    requires !(o.resumeRefused && !s.resumeAbandoned)
    requires o.stop == AgentStop
    ensures Step(s, o) == Halt(NeedsAttention)
  {
  }

  // 3. Plan ignores the pick and validation; Build ignores a finished-plan line.
  lemma PlanIgnoresValidation(s: State, o: Observation, invalid: bool, toRun: bool, v: Validation, finished: bool)
    ensures s.mode == Plan ==>
      Step(s, o) == Step(s, o.(finish := o.finish.(invalid := invalid, toRun := toRun, validation := v)))
    ensures s.mode == Build ==>
      Step(s, o) == Step(s, o.(finish := o.finish.(finished := finished)))
  {
  }

  // 4. Only a repair costs an attempt, and exactly one.
  lemma OnlyRepairsCostAttempts(s: State, o: Observation)
    requires Valid(s) && Step(s, o).Continue? && Step(s, o).s.attempt != s.attempt
    ensures Step(s, o).s.attempt == s.attempt + 1
    ensures RepairCause(s, o)
  {
  }

  // 5. Once the closing todo turn was asked for, it stays asked for this message.
  lemma ClosingTurnOnce(s: State, o: Observation)
    requires s.todoClosing && Step(s, o).Continue?
    ensures Step(s, o).s.todoClosing
  {
  }

  // 6. A usage limit never retries the same model: it moves to the next fallback at no
  //    attempt's cost, or ends the turn.
  lemma UsageLimitSkipsSameModel(s: State, o: Observation)
    requires !o.superseded && !o.cancelled && o.questions == NoQuestions
    requires !(o.resumeRefused && !s.resumeAbandoned)
    requires o.stop == UsageLimit
    ensures Step(s, o).Continue? ==>
      s.fallbacks > 0 && Step(s, o).s == s.(sameModel := 0, fallbacks := s.fallbacks - 1)
    ensures Step(s, o).Halt? ==> Step(s, o).end == NeedsAttention
    ensures !o.guidance && s.fallbacks == 0 ==> Step(s, o) == Halt(NeedsAttention)
  {
  }
}
