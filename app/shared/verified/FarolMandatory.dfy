// Farol's mandatory validation gate: a verified model of shared/mandatory.ts and
// the `mandatoryOutstanding` flag in electron/agent-controller.ts.
//
// What Farol does today (and what this file models):
//   * A write tool that finished, or a working tree that differs after the turn,
//     sets `mandatoryOutstanding`. Mandatory pipelines must run while it is set.
//   * When they must run, the pipelines that run are mergeWithMandatory: every
//     mandatory pipeline first, then each picked pipeline whose id is not a
//     mandatory one. Picks are not deduplicated here; agent-controller does that
//     before. Otherwise mandatory pipelines are dropped from the selection.
//   * mandatoryOptOutError refuses an empty selection while they must run.
//   * A passing run clears the flag. A run where a mandatory pipeline failed sets it.
//   * A Build-mode turn completes when there is nothing to run, after a passing run,
//     or when the user stops or cancels validation (the flag stays as it was).
//
// `changed` below is bookkeeping Farol does not keep: a file change, or a failed
// mandatory run, that no passing run of every mandatory pipeline has covered yet.
// The invariant proves the flag Farol keeps always equals it.
//
// `available` is the request's pipelines (task.request.pipelines), which keeps only
// pipelines with at least one step. "Every mandatory pipeline" below means every
// mandatory pipeline in that list; one with no steps is never run.
//
// What is proved (see the THEOREMS section at the end):
//   1. mergeWithMandatory runs every mandatory pipeline, keeps every pipeline the
//      agent picked (by id), and adds nothing else.
//   2. Jev's advice only adds pipelines: a merge over more picks keeps every
//      pipeline of the merge over fewer.
//   3. The gate's invariant (the flag is set exactly while a change is uncovered)
//      holds after every event, so a run that passes after a change always ran
//      every mandatory pipeline.
//   4. A Build-mode turn that completes with nothing to run ("No validation
//      needed") never leaves a change uncovered, whatever happened before it,
//      unless the project has no mandatory pipeline.
//   5. A selection is refused exactly when it is empty, a change is uncovered and
//      the project has a mandatory pipeline.
//
// Theorems 1, 2 and 5 are about functions that mandatory-properties.test.ts also
// checks in shared/mandatory.ts. Theorems 3 and 4 are about the model's events.
// That agent-controller.ts takes exactly these events is checked by review only,
// not by a test or proof:
//   Wrote          a finished write tool (a turn's or a subagent's) or a differing
//                  tree sets mandatoryOutstanding = true
//   ToRun          finishCycleAttempt: mergeWithMandatory(...) when it must run,
//                  else withJev.filter(p => p.mandatory !== true)
//   nothing to run finishCycleAttempt completes with "No validation needed"
//   Passed         handleValidationOutcome sets mandatoryOutstanding = false
//   Failed         handleValidationOutcome sets it true when a mandatory one failed
//
// Assumed, not proved (the model has no event for these):
//   * A turn ended by stopping or cancelling validation leaves the flag as it was
//     (handleValidationOutcome returns without touching it). No lemma covers such
//     a turn; theorem 4 is only about turns with nothing to run.
//   * Farol decides with mustRunMandatory = scan.filesChanged || mandatoryOutstanding;
//     the model uses the flag alone. They agree because every place that sets
//     filesChanged also sets the flag (noteWrite's callers and the tree check).
//   * No write lands while a validation run is in flight: the agent's turn, its
//     subagents included, has ended before Farol validates.
//   * Every file change is seen, as a write tool or a differing tree. Writes git
//     cannot see outside a write tool, and undoDelegate, revertTurn and undoTurn,
//     change files without setting the flag. So does a change without a write tool
//     when the tree snapshot is missing or fails, or a file is over
//     CHECKPOINT_MAX_FILE_BYTES (captureLimited).
//   * The set of pipelines and their mandatory flags stay the same across the
//     events replayed; refreshPipelines can change them between attempts, and can
//     keep an entry the project no longer has.
//   * The flag is not persisted: after a restart a chat starts at Start().
//   * No other chat writes to the same checkout while this one is validated.
//   * Build mode only. A Plan-mode turn completes without the gate
//     (finishPlanCycleAttempt) and leaves the flag as it was.

module FarolMandatory {

  // ---------------------------------------------------------------- model

  datatype Pipeline = Pipeline(id: nat, mandatory: bool)

  // mandatoryPipelines: available.filter(p => p.mandatory)
  function Mandatory(ps: seq<Pipeline>): seq<Pipeline> {
    if |ps| == 0 then []
    else (if ps[0].mandatory then [ps[0]] else []) + Mandatory(ps[1..])
  }

  function Ids(ps: seq<Pipeline>): set<nat> {
    set p | p in ps :: p.id
  }

  // selected.filter(p => !seen.has(p.id))
  function Unseen(ps: seq<Pipeline>, seen: set<nat>): seq<Pipeline> {
    if |ps| == 0 then []
    else (if ps[0].id in seen then [] else [ps[0]]) + Unseen(ps[1..], seen)
  }

  // mergeWithMandatory
  function Merge(available: seq<Pipeline>, selected: seq<Pipeline>): seq<Pipeline> {
    var m := Mandatory(available);
    m + Unseen(selected, Ids(m))
  }

  // withJev.filter(p => p.mandatory !== true), when nothing must run
  function NonMandatory(ps: seq<Pipeline>): seq<Pipeline> {
    if |ps| == 0 then []
    else (if ps[0].mandatory then [] else [ps[0]]) + NonMandatory(ps[1..])
  }

  // mandatoryOptOutError returns a message
  predicate OptOutRefused(available: seq<Pipeline>, selected: seq<Pipeline>, mustRun: bool) {
    |selected| == 0 && mustRun && |Mandatory(available)| > 0
  }

  // Every mandatory pipeline is among those that ran.
  predicate Covers(ran: seq<Pipeline>, available: seq<Pipeline>) {
    forall p :: p in available && p.mandatory ==> p in ran
  }

  // ------------------------------------------------------------ the gate

  datatype Gate = Gate(outstanding: bool, changed: bool)

  datatype Event =
    | Wrote                                           // write tool done, or the tree changed
    | Passed(selected: seq<Pipeline>)                 // the run of ToRun(selected) passed
    | Failed(selected: seq<Pipeline>, mandatoryFailed: bool)

  function Start(): Gate { Gate(false, false) }

  function MustRun(g: Gate): bool { g.outstanding }

  // The pipelines finishCycleAttempt runs for a selection.
  function ToRun(g: Gate, available: seq<Pipeline>, selected: seq<Pipeline>): seq<Pipeline> {
    if MustRun(g) then Merge(available, selected) else NonMandatory(selected)
  }

  function Next(g: Gate, available: seq<Pipeline>, e: Event): Gate {
    match e
    case Wrote => Gate(true, true)
    case Passed(s) => Gate(false, g.changed && !Covers(ToRun(g, available, s), available))
    case Failed(_, mf) => Gate(g.outstanding || mf, g.changed || mf)
  }

  function Replay(g: Gate, available: seq<Pipeline>, events: seq<Event>): Gate
    decreases |events|
  {
    if |events| == 0 then g else Replay(Next(g, available, events[0]), available, events[1..])
  }

  // Mandatory pipelines are owed exactly while a change is uncovered.
  predicate Inv(g: Gate) { g.outstanding == g.changed }

  // ------------------------------------------------------- membership facts

  lemma MandatoryMembers(ps: seq<Pipeline>)
    ensures forall p :: p in Mandatory(ps) <==> p in ps && p.mandatory
  {
    if |ps| > 0 {
      MandatoryMembers(ps[1..]);
      assert ps == [ps[0]] + ps[1..];
    }
  }

  lemma UnseenMembers(ps: seq<Pipeline>, seen: set<nat>)
    ensures forall p :: p in Unseen(ps, seen) <==> p in ps && p.id !in seen
  {
    if |ps| > 0 {
      UnseenMembers(ps[1..], seen);
      assert ps == [ps[0]] + ps[1..];
    }
  }

  // ---------------------------------------------------------------- THEOREMS

  // 1a. Every mandatory pipeline runs.
  lemma MergeRunsEveryMandatory(available: seq<Pipeline>, selected: seq<Pipeline>)
    ensures Covers(Merge(available, selected), available)
  {
    MandatoryMembers(available);
  }

  // 1b. Every pipeline the agent picked runs (its mandatory twin stands in for it).
  lemma MergeKeepsSelection(available: seq<Pipeline>, selected: seq<Pipeline>)
    ensures forall p :: p in selected ==> exists q :: q in Merge(available, selected) && q.id == p.id
  {
    var m := Mandatory(available);
    UnseenMembers(selected, Ids(m));
    forall p | p in selected
      ensures exists q :: q in Merge(available, selected) && q.id == p.id
    {
      if p.id in Ids(m) {
        var q :| q in m && q.id == p.id;
        assert q in Merge(available, selected) && q.id == p.id;
      } else {
        assert p in Unseen(selected, Ids(m));
        assert p in Merge(available, selected) && p.id == p.id;
      }
    }
  }

  // 1c. Nothing else is added.
  lemma MergeAddsOnlyMandatory(available: seq<Pipeline>, selected: seq<Pipeline>)
    ensures forall q :: q in Merge(available, selected) ==> q in selected || (q in available && q.mandatory)
  {
    MandatoryMembers(available);
    UnseenMembers(selected, Ids(Mandatory(available)));
  }

  // 2. Jev's advice only adds to the agent's pick.
  lemma AdviceOnlyAdds(available: seq<Pipeline>, selected: seq<Pipeline>, advised: seq<Pipeline>)
    ensures forall p :: p in Merge(available, selected) ==> p in Merge(available, selected + advised)
  {
    var seen := Ids(Mandatory(available));
    UnseenMembers(selected, seen);
    UnseenMembers(selected + advised, seen);
  }

  // 3. Every event keeps the invariant, and a pass covers every change.
  lemma NextKeepsInv(g: Gate, available: seq<Pipeline>, e: Event)
    requires Inv(g)
    ensures Inv(Next(g, available, e))
  {
    if e.Passed? && g.changed {
      MergeRunsEveryMandatory(available, e.selected);
    }
  }

  lemma PassCoversChange(g: Gate, available: seq<Pipeline>, selected: seq<Pipeline>)
    requires Inv(g)
    ensures !Next(g, available, Passed(selected)).changed
  {
    if g.changed {
      MergeRunsEveryMandatory(available, selected);
    }
  }

  lemma ReplayKeepsInv(g: Gate, available: seq<Pipeline>, events: seq<Event>)
    requires Inv(g)
    ensures Inv(Replay(g, available, events))
    decreases |events|
  {
    if |events| > 0 {
      NextKeepsInv(g, available, events[0]);
      ReplayKeepsInv(Next(g, available, events[0]), available, events[1..]);
    }
  }

  // 4. "No validation needed" is only ever said when nothing is uncovered.
  lemma NothingToRunMeansCovered(g: Gate, available: seq<Pipeline>, selected: seq<Pipeline>)
    requires Inv(g) && |ToRun(g, available, selected)| == 0
    ensures !g.changed || |Mandatory(available)| == 0
  {
  }

  lemma CompletedTurnIsValidated(available: seq<Pipeline>, events: seq<Event>, selected: seq<Pipeline>)
    requires |ToRun(Replay(Start(), available, events), available, selected)| == 0
    ensures !Replay(Start(), available, events).changed || |Mandatory(available)| == 0
  {
    ReplayKeepsInv(Start(), available, events);
    NothingToRunMeansCovered(Replay(Start(), available, events), available, selected);
  }

  // 5. The opt-out check refuses a selection exactly when it is empty while a change
  //    is uncovered and a mandatory pipeline exists.
  lemma OptOutRefusedExactlyWhenOwed(g: Gate, available: seq<Pipeline>, selected: seq<Pipeline>)
    requires Inv(g)
    ensures OptOutRefused(available, selected, MustRun(g))
            <==> |selected| == 0 && g.changed && |Mandatory(available)| > 0
  {
  }

  // Theorems 3 to 5 apply to every reachable gate.
  lemma ReachableKeepsInv(available: seq<Pipeline>, events: seq<Event>)
    ensures Inv(Replay(Start(), available, events))
  {
    ReplayKeepsInv(Start(), available, events);
  }
}
