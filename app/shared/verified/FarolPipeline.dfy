// Farol pipelines: a verified model of the runner in app/electron/runner.ts
//
// What Farol does today (and what this file models):
//   * A pipeline is a DAG of steps. Each step lists the steps it runs `after`.
//   * validateRunnable rejects graphs with a dependency cycle (topoSort).
//   * pumpReady starts every step whose parents have all finished
//     (passed, failed or skipped). Ready steps run in parallel.
//   * A failed step with `gate` on skips its whole downstream cone (skipCone).
//     A failed step with `gate` off (AI steps by default) lets children run.
//   * Cancel skips every step that has not started; a step that is running
//     when the run is cancelled ends as skipped.
//   * A run is green when no step failed and the run was not cancelled.
//
// What is proved (see the THEOREMS section at the end):
//   1. Schedule accepts a graph exactly when it has no cycle, and returns a
//      run order that respects every dependency. This is about Schedule, which
//      VerifiedRun.create runs; topoSort in graph.ts is separate code that the
//      oracle test compares with it on random graphs.
//   2. No step ever starts before every ancestor has finished running.
//   3. Two steps running at the same time are never ancestor and descendant.
//   4. After a gated failure, no step downstream of it ever runs.
//   5. On an acyclic graph the runner never stalls: if nothing is running and
//      the run is not over, some step is ready.
//   6. Every transition lowers a measure, so a run takes finitely many model
//      transitions. A real run also needs every step command to return; a hung
//      command keeps it from ending.
//   7. Once a run on an acyclic graph is settled (nothing running or ready),
//      green means every step actually ran and passed. Mid-run, a run with
//      waiting steps can be green. On a cyclic graph this fails, which is why
//      validateRunnable has to reject cycles.
//
// Assumed, not proved:
//   * A step reads `${as}` outputs only from its ancestors: ancestorVars reads
//     the steps graph.ts `ancestors()` returns, and those are the model's
//     Ancestor steps. ancestors() is neither compiled from this model nor tested
//     by the oracle. With that, theorem 2 means a step never reads a half-written
//     upstream output.
//   * Each transition finishes before the next starts (JavaScript's one thread).
//   * The runner's loop follows the model: `inflight` holds exactly the Running
//     steps (each removes itself in `.finally` before Promise.race resolves, and
//     runGitFirst awaits each git step), and the last pump() started every ready
//     step. Theorems 5 and 7 reach the runner only through this. A throw inside
//     runGraphNode leaves its step Running, but the run then ends failed, never green.
//   * Every step command returns (theorem 6).
//   * Step ids are unique; pipeline-core.ts throws on a duplicate.

module FarolPipeline {

  // ---------------------------------------------------------------- model

  datatype Node = Node(after: seq<nat>, gate: bool)
  type Graph = seq<Node>

  datatype Status = Waiting | Running | Passed | Failed | Skipped

  datatype Run = Run(status: seq<Status>, cancelled: bool)

  predicate WellFormed(g: Graph) {
    forall i, q :: 0 <= i < |g| && q in g[i].after ==> q < |g|
  }

  predicate Done(s: Status) { s.Passed? || s.Failed? }
  predicate Started(s: Status) { s.Running? || Done(s) }
  predicate Finished(s: Status) { Done(s) || s.Skipped? }

  function Children(g: Graph, i: nat): set<nat> {
    set j | 0 <= j < |g| && i in g[j].after
  }

  function AllNodes(g: Graph): set<nat> {
    set j {:nowarn} | 0 <= j < |g|
  }

  // ------------------------------------------------- ancestors (as paths)

  // xs[0] -> xs[1] -> ... : each node is a parent of the next one.
  ghost predicate IsPath(g: Graph, xs: seq<nat>) {
    |xs| >= 2
    && (forall k :: 0 <= k < |xs| ==> xs[k] < |g|)
    && (forall k :: 0 <= k < |xs| - 1 ==> xs[k] in g[xs[k + 1]].after)
  }

  ghost predicate Ancestor(g: Graph, a: nat, b: nat) {
    exists xs :: IsPath(g, xs) && xs[0] == a && xs[|xs| - 1] == b
  }

  lemma ChildIsDescendant(g: Graph, i: nat, c: nat)
    requires i < |g| && c in Children(g, i)
    ensures Ancestor(g, i, c)
  {
    var xs := [i, c];
    assert IsPath(g, xs);
  }

  lemma ExtendPath(g: Graph, a: nat, j: nat, c: nat)
    requires Ancestor(g, a, j) && j < |g| && c in Children(g, j)
    ensures Ancestor(g, a, c)
  {
    var xs :| IsPath(g, xs) && xs[0] == a && xs[|xs| - 1] == j;
    var ys := xs + [c];
    assert IsPath(g, ys);
  }

  lemma PathPrefix(g: Graph, xs: seq<nat>)
    requires IsPath(g, xs) && |xs| > 2
    ensures IsPath(g, xs[..|xs| - 1])
  {
  }

  // -------------------------------------------- scheduling (validateRunnable)

  // Every step appears, and each step comes after all of its parents.
  ghost predicate ValidOrder(g: Graph, order: seq<nat>) {
    (forall k :: 0 <= k < |order| ==> order[k] < |g|)
    && (forall i :: 0 <= i < |g| ==> i in order)
    && (forall k, q :: 0 <= k < |order| && q in g[order[k]].after ==> q in order[..k])
  }

  ghost predicate Acyclic(g: Graph) {
    exists order :: ValidOrder(g, order)
  }

  // A non-empty set of steps that all wait on another step of the same set:
  // a dependency cycle, as Schedule reports it. Opaque: each member yields
  // another member, a loop the solver would chase in every proof that sees it.
  opaque ghost predicate Deadlock(g: Graph, s: set<nat>) {
    s != {}
    && (forall i :: i in s ==> i < |g| && exists q :: q in g[i].after && q in s)
  }

  datatype Plan = Ok(order: seq<nat>) | Cycle(stuck: set<nat>)

  predicate DepsScheduled(g: Graph, i: nat, order: seq<nat>)
    requires i < |g|
  {
    forall q :: q in g[i].after ==> q in order
  }

  method Schedule(g: Graph) returns (plan: Plan)
    requires WellFormed(g)
    ensures plan.Ok? ==> ValidOrder(g, plan.order)
    ensures plan.Ok? ==> forall k, l :: 0 <= k < l < |plan.order| ==> plan.order[k] != plan.order[l]
    ensures plan.Cycle? ==> Deadlock(g, plan.stuck)
  {
    var order: seq<nat> := [];
    var remaining := AllNodes(g);
    while remaining != {}
      invariant remaining <= AllNodes(g)
      invariant forall i :: 0 <= i < |g| ==> (i in order <==> i !in remaining)
      invariant forall k :: 0 <= k < |order| ==> order[k] < |g|
      invariant forall k, l :: 0 <= k < l < |order| ==> order[k] != order[l]
      invariant forall k, q :: 0 <= k < |order| && q in g[order[k]].after ==> q in order[..k]
      decreases |remaining|
    {
      if i :| i in remaining && DepsScheduled(g, i, order) {
        assert forall k :: 0 <= k < |order| ==> (order + [i])[..k] == order[..k];
        assert (order + [i])[..|order|] == order;
        order := order + [i];
        remaining := remaining - {i};
      } else {
        NothingReadyIsDeadlock(g, order, remaining);
        return Cycle(remaining);
      }
    }
    forall i | 0 <= i < |g| ensures i in order {
      assert i !in remaining;
    }
    return Ok(order);
  }

  // The first position in `order` whose step is in `s`.
  lemma FirstIn(order: seq<nat>, s: set<nat>) returns (k: nat)
    requires exists j :: 0 <= j < |order| && order[j] in s
    ensures k < |order| && order[k] in s
    ensures forall j :: 0 <= j < k ==> order[j] !in s
  {
    var w :| 0 <= w < |order| && order[w] in s;
    k := 0;
    while order[k] !in s
      invariant k <= w
      invariant forall j :: 0 <= j < k ==> order[j] !in s
      decreases w - k
    {
      k := k + 1;
    }
  }

  // A parent of i that is not scheduled yet. Kept apart so the solver picks it
  // without the caller's quantifiers in scope.
  lemma UnscheduledParent(g: Graph, i: nat, order: seq<nat>) returns (q: nat)
    requires i < |g| && !DepsScheduled(g, i, order)
    ensures q in g[i].after && q !in order
  {
    q :| q in g[i].after && q !in order;
  }

  // When Schedule finds no step whose parents are all scheduled, the steps left
  // are a Deadlock. Proved here, away from Schedule's loop invariants. Each step
  // is spelled out, because Z3 versions differ in how fast they find the witness
  // on their own (the Dafny release's Z3 timed out where a newer one did not).
  lemma {:isolate_assertions} NothingReadyIsDeadlock(g: Graph, order: seq<nat>, remaining: set<nat>)
    requires WellFormed(g)
    requires remaining != {} && remaining <= AllNodes(g)
    requires forall i :: 0 <= i < |g| ==> (i in order <==> i !in remaining)
    requires forall i :: i in remaining ==> i < |g| && !DepsScheduled(g, i, order)
    ensures Deadlock(g, remaining)
  {
    forall i | i in remaining
      ensures i < |g| && exists q :: q in g[i].after && q in remaining
    {
      assert i < |g| && !DepsScheduled(g, i, order);
      var q := UnscheduledParent(g, i, order);
      assert q < |g|;
      assert q !in order;
      assert q in remaining;
    }
    reveal Deadlock();
  }

  // Where x sits in xs. Kept apart so the solver picks the index without the
  // caller's quantifiers in scope.
  lemma IndexOf(xs: seq<nat>, x: nat) returns (i: nat)
    requires x in xs
    ensures i < |xs| && xs[i] == x
  {
    i :| 0 <= i < |xs| && xs[i] == x;
  }

  // A cycle report is never wrong: no run order exists for that graph.
  lemma {:isolate_assertions} DeadlockMeansNoOrder(g: Graph, s: set<nat>, order: seq<nat>)
    requires Deadlock(g, s) && ValidOrder(g, order)
    ensures false
  {
    reveal Deadlock();
    var x :| x in s;
    assert x < |g|;
    assert x in order;
    var w := IndexOf(order, x);
    assert order[w] in s;
    var k := FirstIn(order, s);
    var i := order[k];
    assert i in s;
    var q :| q in g[i].after && q in s;
    assert q in order[..k];
    var j := IndexOf(order[..k], q);
    assert j < k && order[j] == order[..k][j];
    // order[j] is q, in s, before k: FirstIn said no step of s comes before k.
  }

  // ------------------------------------------------------------ the runner

  // The facts that hold in every state the runner can reach.
  ghost predicate Inv(g: Graph, r: Run) {
    WellFormed(g)
    && |r.status| == |g|
    // A started step only started after every parent ran to the end.
    && (forall i, q :: 0 <= i < |g| && Started(r.status[i]) && q in g[i].after ==> Done(r.status[q]))
    // Skipping spreads: every child of a skipped step is skipped too.
    && (forall i, c :: 0 <= i < |g| && r.status[i].Skipped? && c in Children(g, i) ==> r.status[c].Skipped?)
    // A gated failure has skipped all of its children.
    && (forall i, c :: 0 <= i < |g| && r.status[i].Failed? && g[i].gate && c in Children(g, i) ==> r.status[c].Skipped?)
    // After cancel nothing is left waiting.
    && (r.cancelled ==> forall i :: 0 <= i < |g| ==> !r.status[i].Waiting?)
    // Steps are only ever skipped because of a gated failure or a cancel.
    && ((exists i :: 0 <= i < |g| && r.status[i].Skipped?) ==>
          r.cancelled || exists j :: 0 <= j < |g| && r.status[j].Failed? && g[j].gate)
  }

  function Init(g: Graph): Run {
    Run(seq(|g|, _ => Waiting), false)
  }

  lemma InitInv(g: Graph)
    requires WellFormed(g)
    ensures Inv(g, Init(g))
  {
  }

  // Farol's readyIds: waiting, and every parent finished (passed, failed or skipped).
  predicate Ready(g: Graph, r: Run, i: nat) {
    i < |g| && |r.status| == |g| && r.status[i].Waiting?
    && forall q :: q in g[i].after ==> q < |g| && Finished(r.status[q])
  }

  function ReadySteps(g: Graph, r: Run): set<nat> {
    set i | 0 <= i < |g| && Ready(g, r, i)
  }

  // Run-time checks the TypeScript side calls before each transition.
  predicate CanStart(g: Graph, r: Run, i: nat) { !r.cancelled && Ready(g, r, i) }
  predicate CanFinish(g: Graph, r: Run, i: nat) { i < |g| && |r.status| == |g| && r.status[i].Running? }
  predicate CanCancel(g: Graph, r: Run) { !r.cancelled }

  // Farol's run result: ok when no step failed and the run was not cancelled.
  predicate Green(g: Graph, r: Run) {
    |r.status| == |g| && !r.cancelled && forall i :: 0 <= i < |g| ==> !r.status[i].Failed?
  }

  // The run loop has nothing left to do: nothing in flight, nothing ready.
  predicate Settled(g: Graph, r: Run) {
    |r.status| == |g|
    && (forall i :: 0 <= i < |g| ==> !r.status[i].Running?)
    && (forall i :: 0 <= i < |g| ==> !Ready(g, r, i))
  }

  predicate AllPassed(g: Graph, r: Run) {
    |r.status| == |g| && forall i :: 0 <= i < |g| ==> r.status[i].Passed?
  }

  // Terminal statuses never change once reached.
  ghost predicate KeepsFinished(g: Graph, r: Run, r': Run) {
    |r.status| == |g| && |r'.status| == |g|
    && forall j :: 0 <= j < |g| && Finished(r.status[j]) ==> r'.status[j] == r.status[j]
  }

  method Start(g: Graph, r: Run, i: nat) returns (r': Run)
    requires Inv(g, r) && CanStart(g, r, i)
    ensures Inv(g, r') && KeepsFinished(g, r, r')
    ensures r' == r.(status := r.status[i := Running])
    ensures Measure(g, r') < Measure(g, r)
  {
    r' := r.(status := r.status[i := Running]);
    forall q | q in g[i].after ensures Done(r'.status[q]) {
      if r.status[q].Skipped? {
        assert i in Children(g, q);
      }
    }
    SkipWitness(g, r, r');
    MeasureDrops(g, r, r');
  }

  // Finish a running step: Farol's runGraphNode after the command returns.
  method Finish(g: Graph, r: Run, i: nat, ok: bool) returns (r': Run)
    requires Inv(g, r) && CanFinish(g, r, i)
    ensures Inv(g, r') && KeepsFinished(g, r, r')
    ensures r.cancelled ==> r'.status == r.status[i := Skipped]
    ensures !r.cancelled && ok ==> r'.status == r.status[i := Passed]
    ensures !r.cancelled && !ok ==> r'.status[i].Failed?
    ensures !r.cancelled && !ok && !g[i].gate ==> r'.status == r.status[i := Failed]
    // skipCone: a gated failure skips exactly the waiting descendants
    ensures !r.cancelled && !ok && g[i].gate ==>
      forall j :: 0 <= j < |g| && j != i ==>
        r'.status[j] == (if r.status[j].Waiting? && Ancestor(g, i, j) then Skipped else r.status[j])
    ensures r'.cancelled == r.cancelled
    ensures Measure(g, r') < Measure(g, r)
  {
    if r.cancelled {
      r' := r.(status := r.status[i := Skipped]);
      forall c | c in Children(g, i) ensures r'.status[c].Skipped? {
        assert c != i;
      }
    } else if ok {
      r' := r.(status := r.status[i := Passed]);
    } else if !g[i].gate {
      r' := r.(status := r.status[i := Failed]);
    } else {
      var cone := Cone(g, i);
      var st := seq(|g|, j requires 0 <= j < |g| =>
        if j == i then Failed
        else if j in cone && r.status[j].Waiting? then Skipped
        else r.status[j]);
      r' := r.(status := st);
      assert forall j :: 0 <= j < |g| ==> r'.status[j] == st[j];
      ConeSkipKeepsInv(g, r, i, cone, r');
      assert r'.status[i].Failed? && g[i].gate;
    }
    SkipWitness(g, r, r');
    MeasureDrops(g, r, r');
  }

  // Cancel: every step not yet started becomes skipped.
  method Cancel(g: Graph, r: Run) returns (r': Run)
    requires Inv(g, r) && CanCancel(g, r)
    ensures Inv(g, r') && KeepsFinished(g, r, r')
    ensures r'.cancelled
    ensures forall j :: 0 <= j < |g| ==>
      r'.status[j] == (if r.status[j].Waiting? then Skipped else r.status[j])
    ensures Measure(g, r') < Measure(g, r)
  {
    var st := seq(|g|, j requires 0 <= j < |g| => if r.status[j].Waiting? then Skipped else r.status[j]);
    r' := Run(st, true);
    forall j, c | 0 <= j < |g| && r'.status[j].Skipped? && c in Children(g, j)
      ensures r'.status[c].Skipped?
    {
      if r.status[j].Waiting? && Started(r.status[c]) {
        assert j in g[c].after;
        assert Done(r.status[j]);
      }
    }
    MeasureDrops(g, r, r');
  }

  // The downstream cone of i: computed by a worklist, proved equal to the
  // set of descendants.
  method Cone(g: Graph, i: nat) returns (cone: set<nat>)
    requires WellFormed(g) && i < |g|
    ensures cone <= AllNodes(g)
    ensures forall j :: j in cone <==> Ancestor(g, i, j)
    ensures Children(g, i) <= cone
    ensures forall j :: j in cone ==> Children(g, j) <= cone
  {
    cone := Children(g, i);
    var todo := cone;
    forall c | c in cone ensures Ancestor(g, i, c) { ChildIsDescendant(g, i, c); }
    while todo != {}
      invariant cone <= AllNodes(g)
      invariant todo <= cone
      invariant Children(g, i) <= cone
      invariant forall j :: j in cone ==> Ancestor(g, i, j)
      invariant forall j :: j in cone - todo ==> Children(g, j) <= cone
      decreases |AllNodes(g) - cone|, |todo|
    {
      var j :| j in todo;
      var added := Children(g, j) - cone;
      forall c | c in added ensures Ancestor(g, i, c) { ExtendPath(g, i, j, c); }
      if added != {} {
        assert AllNodes(g) - (cone + added) < AllNodes(g) - cone;
      }
      cone := cone + added;
      todo := (todo - {j}) + added;
    }
    forall j | Ancestor(g, i, j) ensures j in cone {
      var xs :| IsPath(g, xs) && xs[0] == i && xs[|xs| - 1] == j;
      DescendantInClosedSet(g, i, cone, xs);
    }
  }

  lemma DescendantInClosedSet(g: Graph, i: nat, s: set<nat>, xs: seq<nat>)
    requires IsPath(g, xs) && xs[0] == i
    requires Children(g, i) <= s
    requires forall j :: j in s ==> Children(g, j) <= s
    ensures xs[|xs| - 1] in s
    decreases |xs|
  {
    var n := |xs|;
    if n == 2 {
      assert xs[1] in Children(g, i);
    } else {
      PathPrefix(g, xs);
      DescendantInClosedSet(g, i, s, xs[..n - 1]);
      assert xs[n - 2] in s;
      assert xs[n - 1] in Children(g, xs[n - 2]);
    }
  }

  lemma ConeSkipKeepsInv(g: Graph, r: Run, i: nat, cone: set<nat>, r': Run)
    requires Inv(g, r) && i < |g| && r.status[i].Running? && !r.cancelled && g[i].gate
    requires Children(g, i) <= cone && cone <= AllNodes(g)
    requires forall j :: j in cone ==> Children(g, j) <= cone
    requires |r'.status| == |g| && !r'.cancelled
    requires r'.status[i].Failed?
    requires forall j :: 0 <= j < |g| && j != i ==>
      r'.status[j] == (if j in cone && r.status[j].Waiting? then Skipped else r.status[j])
    ensures Inv(g, r')
  {
    // A step in the cone that has started would need i done first: impossible.
    forall j, c | 0 <= j < |g| && (r'.status[j].Skipped? || j == i) && c in Children(g, j)
      ensures r'.status[c].Skipped?
    {
      if j == i || !r.status[j].Skipped? {
        assert j in cone || j == i;
        assert c in cone;
        assert j in g[c].after;
        if Started(r.status[c]) { assert Done(r.status[j]); }
        assert c != i;
      }
    }
  }

  // ------------------------------------------------- termination measure

  function Rank(s: Status): nat {
    match s
    case Waiting => 2
    case Running => 1
    case _ => 0
  }

  function SumRanks(st: seq<Status>): nat {
    if |st| == 0 then 0 else SumRanks(st[..|st| - 1]) + Rank(st[|st| - 1])
  }

  function Measure(g: Graph, r: Run): nat {
    SumRanks(r.status) + (if r.cancelled then 0 else 1)
  }

  lemma SumRanksMonotone(a: seq<Status>, b: seq<Status>)
    requires |a| == |b|
    requires forall k :: 0 <= k < |a| ==> Rank(b[k]) <= Rank(a[k])
    ensures SumRanks(b) <= SumRanks(a)
    ensures (exists k :: 0 <= k < |a| && Rank(b[k]) < Rank(a[k])) ==> SumRanks(b) < SumRanks(a)
    decreases |a|
  {
    if |a| > 0 {
      var n := |a|;
      SumRanksMonotone(a[..n - 1], b[..n - 1]);
      if exists k :: 0 <= k < n && Rank(b[k]) < Rank(a[k]) {
        var k :| 0 <= k < n && Rank(b[k]) < Rank(a[k]);
        if k < n - 1 {
          assert a[..n - 1][k] == a[k] && b[..n - 1][k] == b[k];
        }
      }
    }
  }

  lemma MeasureDrops(g: Graph, r: Run, r': Run)
    requires |r.status| == |g| && |r'.status| == |g|
    requires forall k :: 0 <= k < |g| ==> Rank(r'.status[k]) <= Rank(r.status[k])
    requires r.cancelled ==> r'.cancelled
    requires (!r.cancelled && r'.cancelled) || exists k :: 0 <= k < |g| && Rank(r'.status[k]) < Rank(r.status[k])
    ensures Measure(g, r') < Measure(g, r)
  {
    SumRanksMonotone(r.status, r'.status);
  }

  // Keeps the "skipped only after a gated failure or a cancel" fact for
  // transitions that add no new skip without a reason.
  lemma SkipWitness(g: Graph, r: Run, r': Run)
    requires |r.status| == |g| && |r'.status| == |g|
    requires r.cancelled ==> r'.cancelled
    requires (exists i :: 0 <= i < |g| && r.status[i].Skipped?) ==>
               r.cancelled || exists j :: 0 <= j < |g| && r.status[j].Failed? && g[j].gate
    requires forall j :: 0 <= j < |g| && r.status[j].Failed? ==> r'.status[j].Failed?
    requires forall j :: 0 <= j < |g| && r'.status[j].Skipped? && !r.status[j].Skipped? ==>
               r'.cancelled || exists x :: 0 <= x < |g| && r'.status[x].Failed? && g[x].gate
    ensures (exists i :: 0 <= i < |g| && r'.status[i].Skipped?) ==>
              r'.cancelled || exists j :: 0 <= j < |g| && r'.status[j].Failed? && g[j].gate
  {
  }

  // ---------------------------------------------------------------- THEOREMS

  // 2. No step starts before every ancestor has run to the end.
  lemma StartedMeansAncestorsDone(g: Graph, r: Run, xs: seq<nat>)
    requires Inv(g, r) && IsPath(g, xs) && Started(r.status[xs[|xs| - 1]])
    ensures Done(r.status[xs[0]])
    decreases |xs|
  {
    var n := |xs|;
    assert xs[n - 2] in g[xs[n - 1]].after;
    if n > 2 {
      PathPrefix(g, xs);
      StartedMeansAncestorsDone(g, r, xs[..n - 1]);
    }
  }

  lemma NoStepRunsBeforeItsAncestors(g: Graph, r: Run, a: nat, b: nat)
    requires Inv(g, r) && b < |g| && Started(r.status[b]) && Ancestor(g, a, b)
    ensures Done(r.status[a])
  {
    var xs :| IsPath(g, xs) && xs[0] == a && xs[|xs| - 1] == b;
    StartedMeansAncestorsDone(g, r, xs);
  }

  // 3. Steps running side by side are independent (never ancestor/descendant).
  lemma ConcurrentStepsAreIndependent(g: Graph, r: Run, a: nat, b: nat)
    requires Inv(g, r) && a < |g| && b < |g| && r.status[a].Running? && r.status[b].Running?
    ensures !Ancestor(g, a, b)
  {
    if Ancestor(g, a, b) { NoStepRunsBeforeItsAncestors(g, r, a, b); }
  }

  // 4. A gated failure blocks its whole cone.
  lemma GatedFailureBlocksDescendants(g: Graph, r: Run, xs: seq<nat>)
    requires Inv(g, r) && IsPath(g, xs)
    requires r.status[xs[0]].Failed? && g[xs[0]].gate
    ensures r.status[xs[|xs| - 1]].Skipped?
    decreases |xs|
  {
    var n := |xs|;
    if n == 2 {
      assert xs[1] in Children(g, xs[0]);
    } else {
      PathPrefix(g, xs);
      GatedFailureBlocksDescendants(g, r, xs[..n - 1]);
      assert xs[n - 1] in Children(g, xs[n - 2]);
    }
  }

  // 5. Progress: on an acyclic graph the runner never stalls.
  lemma Progress(g: Graph, r: Run, order: seq<nat>) returns (i: nat)
    requires Inv(g, r) && ValidOrder(g, order) && !r.cancelled
    requires forall j :: 0 <= j < |g| ==> !r.status[j].Running?
    requires exists j :: 0 <= j < |g| && r.status[j].Waiting?
    ensures CanStart(g, r, i)
  {
    var waiting := set j | 0 <= j < |g| && r.status[j].Waiting?;
    var w :| 0 <= w < |g| && r.status[w].Waiting?;
    assert w in order;
    var p := IndexOf(order, w);
    assert order[p] in waiting;
    var k := FirstIn(order, waiting);
    i := order[k];
    forall q | q in g[i].after ensures q < |g| && Finished(r.status[q]) {
      assert q in order[..k];
      var m := IndexOf(order[..k], q);
      assert m < k && order[m] == q && order[m] !in waiting;
    }
  }

  // 7. Green means every step ran and passed (given the graph was validated).
  lemma GreenMeansAllPassed(g: Graph, r: Run)
    requires Inv(g, r) && Acyclic(g) && Settled(g, r) && Green(g, r)
    ensures AllPassed(g, r)
  {
    if exists j :: 0 <= j < |g| && r.status[j].Waiting? {
      var order :| ValidOrder(g, order);
      var i := Progress(g, r, order);
      assert Ready(g, r, i);
    }
  }

  // ...and why validation matters: on a 2-cycle the run is settled and
  // green on the very first tick, with nothing having run.
  lemma CycleGivesFalseGreen()
    ensures var g := [Node([1], true), Node([0], true)];
      WellFormed(g) && Inv(g, Init(g)) && Settled(g, Init(g)) && Green(g, Init(g)) && !AllPassed(g, Init(g))
  {
    var g := [Node([1], true), Node([0], true)];
    var r := Init(g);
    assert !Ready(g, r, 0) by { assert 1 in g[0].after; }
    assert !Ready(g, r, 1) by { assert 0 in g[1].after; }
  }

  // 1. Schedule is exact: it accepts precisely the acyclic graphs.
  lemma {:isolate_assertions} ScheduleIsExact(g: Graph, plan: Plan)
    requires plan.Ok? ==> ValidOrder(g, plan.order)
    requires plan.Cycle? ==> Deadlock(g, plan.stuck)
    ensures plan.Ok? <==> Acyclic(g)
  {
    if plan.Ok? {
      OrderMeansAcyclic(g, plan.order);
    } else {
      DeadlockMeansCyclic(g, plan.stuck);
    }
  }

  // The two directions of ScheduleIsExact, each proved on its own.
  lemma OrderMeansAcyclic(g: Graph, order: seq<nat>)
    requires ValidOrder(g, order)
    ensures Acyclic(g)
  {
  }

  lemma DeadlockMeansCyclic(g: Graph, s: set<nat>)
    requires Deadlock(g, s)
    ensures !Acyclic(g)
  {
    // No order is valid; stated per order so the solver never unfolds the existential.
    forall order | ValidOrder(g, order) ensures false {
      DeadlockMeansNoOrder(g, s, order);
    }
  }

  // 6 + 7 together, executable: run every step to the end with a given
  // outcome per step. It always terminates, never stalls, and ends green
  // exactly when every step passed.
  method RunAll(g: Graph, order: seq<nat>, outcome: nat -> bool) returns (r: Run)
    requires WellFormed(g) && ValidOrder(g, order)
    ensures Inv(g, r) && Settled(g, r) && !r.cancelled
    ensures forall i :: 0 <= i < |g| ==> Finished(r.status[i])
    ensures Green(g, r) <==> AllPassed(g, r)
    ensures (forall i :: 0 <= i < |g| ==> outcome(i)) ==> AllPassed(g, r)
  {
    r := Init(g);
    InitInv(g);
    while exists j :: 0 <= j < |g| && r.status[j].Waiting?
      invariant Inv(g, r) && !r.cancelled
      invariant forall j :: 0 <= j < |g| ==> !r.status[j].Running?
      invariant (forall i :: 0 <= i < |g| ==> outcome(i)) ==> forall j :: 0 <= j < |g| ==> !r.status[j].Failed?
      decreases Measure(g, r)
    {
      ghost var w := Progress(g, r, order);
      assert w in ReadySteps(g, r);
      var i :| i in ReadySteps(g, r);
      r := Start(g, r, i);
      r := Finish(g, r, i, outcome(i));
    }
    if Green(g, r) {
      GreenMeansAllPassed(g, r);
    }
  }
}
