// Farol's subagents for a managed Chat: a verified model of shared/delegate-policy.ts and of how
// applyOnTurn/applyRuns/applyRun in electron/agent-controller.ts bring isolated runs back.
//
// What Farol does today (and what this file models):
//   * A delegate call is refused while no turn runs (or it was stopped), when a task says nothing
//     to do, when a provider is unknown, when a Build-mode task needs Farol's sandbox and this
//     machine cannot confine, with more than MAX_PARALLEL_SUBAGENTS (3) tasks, and while another
//     call's subagents still run (delegateRefusal, in that order).
//   * In Build, several tasks, or one on a provider other than Claude, each work in a private copy
//     of the project (needsCopies). Plan never copies: its runs only read.
//   * After isolated runs end, Farol brings their changes to the checkout in task order, only if
//     the checkout is still on the head the turn began on and not locked (applyOnTurn). Each run is
//     applied whole or not at all (applyStep, applyRun): not once Stop came, not when it failed,
//     trivially when it changed nothing; otherwise applied when its changes fit, else held back
//     with its diff for the agent.
//
// What is proved (see the THEOREMS section at the end):
//   1. RefusedExactly: when a delegate call may start.
//   2. CopiesExactly: Plan never copies; in Build several tasks always do.
//   3. AppliedOnlyWhenSafe: a run is applied only on the turn's head, before Stop, when it did not
//      fail, and when its changes fit (or it had none).
//   4. NothingAfterStop: no run from the one Stop came at onwards is applied or held.
//   5. HeldMeansNoFit: a held run had changes that did not fit, and was not applied.
//
// Theorems 1 and 2, and applyStep, are what delegate-properties.test.ts checks in
// shared/delegate-policy.ts. That applyRuns takes the runs in order and acts on applyStep as
// ApplyOne does is checked by review only:
//   head check    applyOnTurn: headIdentity equals the turn's head and the checkout is not locked
//   Stopped       applyStep 'stopped', or stopped() after the dry run in applyRun
//   Failed        applyStep 'failed'
//   Nothing       applyStep 'nothing': applied = true
//   fit / no fit  applyRun: subagentChangeRefusal or applyChange throwing means no fit
//
// Assumed, not proved:
//   * `fits` stands for applyChange succeeding on the checkout as it is when that run's turn comes;
//     the model takes it as given per run.
//   * Stop, once seen, stays seen (an AbortSignal does not un-abort), so `stopAt` is the first run
//     that saw it.
//   * Every finished subagent write sets mandatoryOutstanding (delegateSink), which is
//     FarolMandatory.dfy's Wrote event; that is checked by review only.

module FarolDelegate {

  datatype Option<T> = None | Some(value: T)

  const MAX_PARALLEL_SUBAGENTS: nat := 3

  // ------------------------------------------------------------ starting

  datatype Refusal = NotRunning | NoTasks | UnknownProvider | NoConfinement | TooMany | Busy

  // delegateRefusal. tasks: None when a task says nothing to do.
  datatype Call = Call(running: bool, plan: bool, delegating: bool, canConfine: bool,
                       tasks: Option<nat>, unknownProvider: bool, needsSandbox: bool)

  function Refused(c: Call): Option<Refusal> {
    if !c.running then Some(NotRunning)
    else if c.tasks.None? then Some(NoTasks)
    else if c.unknownProvider then Some(UnknownProvider)
    else if !c.plan && !c.canConfine && c.needsSandbox then Some(NoConfinement)
    else if c.tasks.value > MAX_PARALLEL_SUBAGENTS then Some(TooMany)
    else if c.delegating then Some(Busy)
    else None
  }

  // needsCopies
  predicate NeedsCopies(plan: bool, tasks: nat, notClaude: bool) {
    !plan && (tasks > 1 || notClaude)
  }

  // ------------------------------------------------------------ applying

  datatype Step = Stopped | Failed | Nothing | Apply

  // applyStep
  function ApplyStep(stopped: bool, failed: bool, changed: bool): Step {
    if stopped then Stopped else if failed then Failed else if !changed then Nothing else Apply
  }

  datatype Run = Run(failed: bool, changed: bool, fits: bool)

  datatype Result = Applied | Held | NotApplied

  function ApplyOne(r: Run, stopped: bool, headOk: bool): Result {
    if !headOk then NotApplied
    else match ApplyStep(stopped, r.failed, r.changed)
      case Stopped => NotApplied
      case Failed => NotApplied
      case Nothing => Applied
      case Apply => if r.fits then Applied else Held
  }

  // applyRuns: in task order; Stop is seen from run `stopAt` on.
  function ApplyAll(runs: seq<Run>, stopAt: nat, headOk: bool): seq<Result> {
    seq(|runs|, i requires 0 <= i < |runs| => ApplyOne(runs[i], i >= stopAt, headOk))
  }

  // ---------------------------------------------------------------- THEOREMS

  // 1. When a delegate call may start.
  lemma RefusedExactly(c: Call)
    ensures Refused(c).None? <==>
      c.running && c.tasks.Some? && !c.unknownProvider
      && (c.plan || c.canConfine || !c.needsSandbox)
      && c.tasks.value <= MAX_PARALLEL_SUBAGENTS && !c.delegating
  {
  }

  // 2. Plan never copies; several tasks in Build always do.
  lemma CopiesExactly(plan: bool, tasks: nat, notClaude: bool)
    ensures plan ==> !NeedsCopies(plan, tasks, notClaude)
    ensures !plan && tasks > 1 ==> NeedsCopies(plan, tasks, notClaude)
  {
  }

  // 3. Applied only on the turn's head, before Stop, not failed, and fitting (or nothing to fit).
  lemma AppliedOnlyWhenSafe(runs: seq<Run>, stopAt: nat, headOk: bool, i: nat)
    requires i < |runs| && ApplyAll(runs, stopAt, headOk)[i] == Applied
    ensures headOk && i < stopAt && !runs[i].failed && (!runs[i].changed || runs[i].fits)
  {
  }

  // 4. From the run Stop came at onwards, nothing is applied or held.
  lemma NothingAfterStop(runs: seq<Run>, stopAt: nat, headOk: bool, i: nat)
    requires stopAt <= i < |runs|
    ensures ApplyAll(runs, stopAt, headOk)[i] == NotApplied
  {
  }

  // 5. Held back only when there were changes that did not fit.
  lemma HeldMeansNoFit(runs: seq<Run>, stopAt: nat, headOk: bool, i: nat)
    requires i < |runs| && ApplyAll(runs, stopAt, headOk)[i] == Held
    ensures runs[i].changed && !runs[i].fits && !runs[i].failed && i < stopAt && headOk
  {
  }
}
