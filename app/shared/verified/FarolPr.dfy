// How a managed Chat agent acts on its branch's pull request, and how Farol babysits that pull
// request: a verified model of prTargetRefusal in shared/git-action.ts and of babysitStep,
// mergeReady, seedBabysit, stopBabysit and extendBabysit in shared/pr-babysit.ts, with the
// held-push stop that src/hooks/useBabysit.ts makes.
//
// What Farol does (and what this file models):
//   * Repository watches use Permitted and Owns below to pin the selected revision and checkout.
//   * Ordinary chat writes only touch the pull request whose head is the checked-out branch:
//     none takes a pull request number. The reads pr_view, pr_comments and ci_log take that one
//     too, or another pull request of the repository when they name its number (TargetOf).
//     create_pr is refused while one is open; pr_comments, ci_log, edit_pr and comment_pr are
//     refused without a target; ci_log reads only the log of a GitHub Actions job of its target's
//     latest commit. pr_view always answers (it says when none is open). Other Git actions,
//     pr_list, issue_list and issue_view among them, are not affected.
//   * Babysitting: Farol polls the pull request and feeds each snapshot to Step. The first watch is
//     seeded with the comments already on the pull request, so only new ones wake it. It stops once
//     the pull request is merged, closed or gone, the developer stops it, or a woken turn's push is
//     held; none of those watches again. While a turn runs it does nothing and marks nothing
//     seen, so what happened stays fresh for the first step after the turn (which may still stop
//     instead, if the pull request closed or the budget is spent). Otherwise it wakes the
//     agent with the fresh events: failed checks, once no check is pending, and comments from
//     people with write access that Farol did not post itself. A failed check is keyed by the
//     commit and the check's name, a comment by its id; an event is delivered once. After
//     `budget` wakes it stops instead of waking again (Farol tells the developer), and only then
//     may the developer extend it (Keep going) with more wakes.
//   * Merging (off unless the developer turns it on in Settings): on a poll where Step neither
//     wakes nor stops, a watch allowed to merge asks GitHub to merge when MergeReady holds: the
//     pull request is open, no turn runs, it has at least one check and every check passed, was
//     skipped or was neutral, and no event is fresh (no unseen failure or trusted comment).
//
// What is proved (see the THEOREMS section at the end):
//   1. AtMostOneOpenPr: create_pr is refused while a pull request is open.
//   2. NeedsOpenPr: pr_comments, ci_log, edit_pr and comment_pr are refused while none is open.
//   3. LogOnlyForOwnJobs: an allowed ci_log reads a job of the open pull request's latest commit.
//   4. ViewAlwaysAnswers and OtherGitUntouched: pr_view and every other Git action are never
//      refused here.
//   5. TargetRefusedExactly: when a pull request action is refused, as an iff.
//   6. StoppedIsFinal: a stopped babysitter stays as it is and never wakes.
//   7. ClosedStops: a merged, closed or missing pull request stops it, with that reason.
//   8. NoWakeDuringTurn: no wake while a turn runs, and nothing is marked seen: the step leaves
//      the fresh events as they were. Whether a later step delivers them is not proved; a closed
//      pull request or a spent budget stops it first.
//   9. WakesOnlyOnFreshEvents: a wake carries at least one event, none seen before, all eligible,
//      and all seen afterwards.
//  10. SeenOnlyGrows: no step forgets an event or lowers the wake count; the budget never changes.
//  11. UntrustedAndOwnNeverWake: a comment without write access, or one marked `own` (an id Farol
//      recorded as its own post), is never delivered.
//  12. FailuresWaitForSettledChecks: no failed check is delivered while a check is pending; a wake
//      that happens once none is carries every unseen failure. A running turn or a spent budget
//      can still withhold that wake (WakesExactly says when it happens).
//  13. WakesExactly: when Step wakes, as an iff, and that it wakes with exactly the fresh events.
//  14. BoundedWakes: one step never takes the wake count past the budget, and RunWakes: a run
//      over any sequence of snapshots wakes at most `budget` times. ExhaustedStops: with fresh
//      events and the budget spent, the step stops with Exhausted instead of waking.
//  15. NewCommitReportsAgain: a check that fails on a new commit is delivered again, whatever was
//      seen for earlier commits.
//  16. StopStops: the developer's stop ends the babysitting.
//  17. RunFromSeedWakesAtMostBudget: a seeded watch wakes at most `budget` times.
//  18. HoldStops: a held push ends the babysitting.
//  19. ExtendOnlyAfterExhausted: only a watch stopped for its budget watches again; it keeps its
//      seen events and wake count, stays within its new budget, and has at least `more` wakes left.
//  20. MergeOnlyWhenGreen: MergeReady implies a watching babysitter, an open pull request, no turn
//      running, at least one check, none pending, none failed, and no fresh event.
//  21. MergeNeverWithWake: when MergeReady holds, Step neither wakes nor changes the state, so a
//      merge never races a woken turn or a stop.
//  22. NoMergeWhenStopped: a stopped, held or developer-stopped babysitter never merges.
//  23. UnseenCommentBlocksMerge: a trusted comment Farol did not post and has not delivered keeps
//      it from merging.
//  24. WritesStayOnOwnPr: whatever number a request names, a write's target is the branch's own
//      pull request.
//
// Theorems 1 to 5 are about prTargetRefusal, 24 about parseGitAction, which drops a write's number, 6 to 19 about babysitStep, seedBabysit, stopBabysit
// and extendBabysit, and 20 to 23 about mergeReady, which pr-properties.test.ts checks (BoundedWakes and RunWakes over
// random snapshot sequences). Hold is the state useBabysit sets when a push fails; the test checks
// that Step leaves a held state alone; src/hooks/useBabysit.test.ts checks that the hook sets
// reason `held` and never wakes after a stop or into a running turn.
// Event keys there are strings, `check:<sha>:<name>` and `comment:<id>`, and a wake lists check
// names and comment ids; Event below is the same key as a datatype.
//
// Assumed, not proved:
//   * The pull request Farol passes as the target is the open one whose head is the checked-out
//     branch, or for a read that names a number that one, and `jobs` are the GitHub Actions job ids among its latest commit's checks.
//   * `trusted` is GitHub's authorAssociation OWNER, MEMBER or COLLABORATOR. `own` means the
//     comment's id is one Farol posted through comment_pr: Farol comments as the signed-in user,
//     so authorship cannot tell its comments from the developer's, and Farol must record the ids.
//     useBabysit adds each id a comment_pr result reports to `own`. When the result has no id (the
//     gh fallback can answer without one), it stops the watch with reason Held instead of keeping
//     on, since Farol's own comment would otherwise arrive as trusted and not own and wake it.
//   * The agent comments on the pull request only through comment_pr while Farol babysits it. Its
//     Build shell may also run `gh pr comment` (rule R5); such a comment has no recorded id, arrives
//     as trusted and not own, and wakes the watch. Nothing here prevents that.
//   * Each id is in `own` before the next poll reads that comment. useBabysit records it when the
//     comment_pr result arrives; a poll that reads the comment before then sees it as not own, and
//     it wakes the watch.
//   * Comment ids are unique within a snapshot, and a check name stands for one check of a commit
//     (two checks with the same name on a commit are one event).
//   * A snapshot is what GitHub reported at one poll. src/hooks/useBabysit.ts runs Step on each
//     poll and records the ids of comments Farol posts in `own`; the polling interval (babysitDelay)
//     and how a wake reaches the agent as a message are outside the model.
//   * MergeReady is Farol's own condition only. Whether GitHub merges is GitHub's: Farol's merge
//     goes through mergePullRequest, which refuses a draft, a conflicted pull request or failing
//     or pending checks, and asks GitHub to merge only the watched number; branch protection
//     (required reviews or checks) can still refuse it. Comments seen before the watch began
//     (seeded) or already delivered do not block a merge. The `merge` switch and the strategy
//     are read by useBabysit, outside the model.
//   * A watch restored from disk has wakes <= budget, which BoundedWakes and RunWakes need:
//     sanitizeBabysitWatch raises a saved budget below the wake count to it.

module FarolPr {

  datatype Option<T> = None | Some(value: T)

  // ------------------------------------------------------------ target policy

  datatype PrKind = CreatePr | PrView | PrComments | CiLog(job: nat) | EditPr | CommentPr | OtherGit

  // The checked-out branch's open pull request: its number and its latest commit's Actions jobs.
  datatype Target = Target(number: nat, jobs: set<nat>)

  datatype TargetRefusal = AlreadyOpen | NoneOpen | NotItsJob

  predicate NeedsOpen(k: PrKind) { k == PrComments || k.CiLog? || k == EditPr || k == CommentPr }

  // The reads that may name a pull request by number; parseGitAction drops a number from any other.
  predicate MayName(k: PrKind) { k == PrView || k == PrComments || k.CiLog? }

  // The pull request an action is about: the one it names, when it may, else the branch's open one.
  function TargetOf(k: PrKind, named: Option<Target>, own: Option<Target>): Option<Target> {
    if MayName(k) && named.Some? then named else own
  }

  // prTargetRefusal(request, pr)
  function TargetRefused(k: PrKind, t: Option<Target>): Option<TargetRefusal> {
    if k == CreatePr && t.Some? then Some(AlreadyOpen)
    else if NeedsOpen(k) && t.None? then Some(NoneOpen)
    else if k.CiLog? && t.Some? && k.job !in t.value.jobs then Some(NotItsJob)
    else None
  }

  // ------------------------------------------------------------ babysitting

  datatype PrState = PrOpen | PrMerged | PrClosed | PrMissing
  datatype CheckState = Pending | Passed | Failed | Skipped | Neutral
  datatype Check = Check(name: string, state: CheckState)
  // trusted: the author has write access. own: Farol posted it through comment_pr.
  datatype Comment = Comment(id: nat, trusted: bool, own: bool)
  datatype Snapshot = Snapshot(state: PrState, headSha: string, checks: seq<Check>, comments: seq<Comment>)

  datatype Event = CheckFailed(sha: string, name: string) | CommentPosted(id: nat)

  datatype Reason = Merged | Closed | Missing | Exhausted | Developer | Held
  datatype Status = Watching | Stopped(reason: Reason)
  datatype Babysit = Babysit(status: Status, wakes: nat, budget: nat, seen: set<Event>)

  function Start(budget: nat): Babysit { Babysit(Watching, 0, budget, {}) }

  // seedBabysit: the first watch, with the comments already on the pull request marked seen.
  function Seed(budget: nat, seen: set<Event>): Babysit { Babysit(Watching, 0, budget, seen) }

  function ReasonOf(p: PrState): Reason
    requires p != PrOpen
  {
    match p
    case PrMerged => Merged
    case PrClosed => Closed
    case PrMissing => Missing
  }

  predicate Settled(s: Snapshot) { forall c :: c in s.checks ==> c.state != Pending }

  function FailedEvents(s: Snapshot): set<Event> {
    set c | c in s.checks && c.state == Failed :: CheckFailed(s.headSha, c.name)
  }

  function CommentEvents(s: Snapshot): set<Event> {
    set c | c in s.comments && c.trusted && !c.own :: CommentPosted(c.id)
  }

  // The events this snapshot can deliver: comments always, failures once the checks settled.
  function Eligible(s: Snapshot): set<Event> {
    (if Settled(s) then FailedEvents(s) else {}) + CommentEvents(s)
  }

  function Fresh(b: Babysit, s: Snapshot): set<Event> { Eligible(s) - b.seen }

  // babysitStep(state, snapshot, turnRunning): the next state, and the events to wake the agent with.
  function Step(b: Babysit, s: Snapshot, turnRunning: bool): (Babysit, Option<set<Event>>) {
    if b.status.Stopped? then (b, None)
    else if s.state != PrOpen then (b.(status := Stopped(ReasonOf(s.state))), None)
    else if turnRunning then (b, None)
    else if Fresh(b, s) == {} then (b, None)
    else if b.wakes >= b.budget then (b.(status := Stopped(Exhausted)), None)
    else (b.(wakes := b.wakes + 1, seen := b.seen + Fresh(b, s)), Some(Fresh(b, s)))
  }

  // stopBabysit
  function Stop(b: Babysit): Babysit { b.(status := Stopped(Developer)) }

  // A woken turn's push was held or refused (useBabysit): the watch stops until the developer acts.
  function Hold(b: Babysit): Babysit { b.(status := Stopped(Held)) }

  // extendBabysit: only a watch that spent its budget watches again, with `more` wakes.
  function Extend(b: Babysit, more: nat): Babysit {
    if b.status == Stopped(Exhausted) then
      Babysit(Watching, b.wakes, (if b.budget >= b.wakes then b.budget else b.wakes) + more, b.seen)
    else b
  }

  // Steps through a sequence of (snapshot, turnRunning) polls: the final state and how many wakes.
  function Run(b: Babysit, polls: seq<(Snapshot, bool)>): (Babysit, nat)
    decreases |polls|
  {
    if |polls| == 0 then (b, 0)
    else
      var r := Step(b, polls[0].0, polls[0].1);
      var rest := Run(r.0, polls[1..]);
      (rest.0, rest.1 + (if r.1.Some? then 1 else 0))
  }

  // mergeReady: every check passed, was skipped or was neutral, and there is at least one.
  predicate Green(s: Snapshot) {
    |s.checks| > 0 && forall c :: c in s.checks ==> c.state == Passed || c.state == Skipped || c.state == Neutral
  }

  // mergeReady(state, snapshot, turnRunning)
  predicate MergeReady(b: Babysit, s: Snapshot, turnRunning: bool) {
    b.status.Watching? && s.state == PrOpen && !turnRunning && Green(s) && Fresh(b, s) == {}
  }

  // ---------------------------------------------------------------- THEOREMS

  // 1. A second pull request is never opened for the branch.
  lemma AtMostOneOpenPr(t: Option<Target>)
    requires t.Some?
    ensures TargetRefused(CreatePr, t) == Some(AlreadyOpen)
  {
  }

  // 2. The actions on an open pull request are refused while none is open.
  lemma NeedsOpenPr(k: PrKind)
    requires k == PrComments || k.CiLog? || k == EditPr || k == CommentPr
    ensures TargetRefused(k, None) == Some(NoneOpen)
  {
  }

  // 3. A CI log is read only for a job of the open pull request's latest commit.
  lemma LogOnlyForOwnJobs(job: nat, t: Option<Target>)
    requires TargetRefused(CiLog(job), t).None?
    ensures t.Some? && job in t.value.jobs
  {
  }

  // 4. pr_view always answers, and the other Git actions are not this policy's to refuse.
  lemma ViewAlwaysAnswers(t: Option<Target>)
    ensures TargetRefused(PrView, t).None?
  {
  }

  lemma OtherGitUntouched(t: Option<Target>)
    ensures TargetRefused(OtherGit, t).None?
  {
  }

  // 24. A write never leaves the branch's own pull request, whatever number the request names.
  lemma WritesStayOnOwnPr(k: PrKind, named: Option<Target>, own: Option<Target>)
    requires k == CreatePr || k == EditPr || k == CommentPr
    ensures TargetOf(k, named, own) == own
  {
  }

  // 5. Exactly when a pull request action is refused.
  lemma TargetRefusedExactly(k: PrKind, t: Option<Target>)
    ensures TargetRefused(k, t).Some?
            <==> ((k == CreatePr && t.Some?)
                  || (NeedsOpen(k) && t.None?)
                  || (k.CiLog? && t.Some? && k.job !in t.value.jobs))
  {
  }

  // 6. Stopped is final.
  lemma StoppedIsFinal(b: Babysit, s: Snapshot, turnRunning: bool)
    requires b.status.Stopped?
    ensures Step(b, s, turnRunning) == (b, None)
  {
  }

  // 7. A pull request that is no longer open stops the babysitting, with that reason.
  lemma ClosedStops(b: Babysit, s: Snapshot, turnRunning: bool)
    requires b.status.Watching? && s.state != PrOpen
    ensures Step(b, s, turnRunning) == (b.(status := Stopped(ReasonOf(s.state))), None)
  {
  }

  // 8. Nothing wakes the agent while a turn runs, and nothing is marked seen.
  lemma NoWakeDuringTurn(b: Babysit, s: Snapshot)
    ensures Step(b, s, true).1 == None
    ensures Step(b, s, true).0.seen == b.seen
    ensures Step(b, s, true).0.wakes == b.wakes
    ensures b.status.Watching? && s.state == PrOpen ==> Step(b, s, true).0 == b
    ensures Fresh(Step(b, s, true).0, s) == Fresh(b, s)
  {
  }

  // 9. A wake carries fresh, eligible events only, and marks them seen.
  lemma WakesOnlyOnFreshEvents(b: Babysit, s: Snapshot, turnRunning: bool)
    requires Step(b, s, turnRunning).1.Some?
    ensures var e := Step(b, s, turnRunning).1.value;
            e != {} && e !! b.seen && e <= Eligible(s) && e <= Step(b, s, turnRunning).0.seen
  {
  }

  // 10. Seen events and the wake count only grow; the budget stays.
  lemma SeenOnlyGrows(b: Babysit, s: Snapshot, turnRunning: bool)
    ensures b.seen <= Step(b, s, turnRunning).0.seen
    ensures b.wakes <= Step(b, s, turnRunning).0.wakes
    ensures Step(b, s, turnRunning).0.budget == b.budget
  {
  }

  // 11. A comment without write access, or one Farol posted, never wakes the agent.
  lemma UntrustedAndOwnNeverWake(b: Babysit, s: Snapshot, turnRunning: bool, c: Comment)
    requires c in s.comments && (!c.trusted || c.own)
    requires forall d :: d in s.comments && d.id == c.id ==> d == c
    requires Step(b, s, turnRunning).1.Some?
    ensures CommentPosted(c.id) !in Step(b, s, turnRunning).1.value
  {
    if CommentPosted(c.id) in CommentEvents(s) {
      var d :| d in s.comments && d.trusted && !d.own && CommentPosted(d.id) == CommentPosted(c.id);
      assert d == c;
    }
  }

  // 12. Failures wait until no check is pending, then every unseen one comes in the same wake.
  lemma FailuresWaitForSettledChecks(b: Babysit, s: Snapshot, turnRunning: bool)
    requires Step(b, s, turnRunning).1.Some?
    ensures !Settled(s) ==> forall e :: e in Step(b, s, turnRunning).1.value ==> e.CommentPosted?
    ensures Settled(s) ==> FailedEvents(s) - b.seen <= Step(b, s, turnRunning).1.value
  {
    var e := Step(b, s, turnRunning).1.value;
    assert e == Fresh(b, s);
    if !Settled(s) {
      assert Eligible(s) == CommentEvents(s);
      forall x | x in e ensures x.CommentPosted? {
        assert x in CommentEvents(s);
      }
    }
  }

  // 13. Exactly when Step wakes, and with what.
  lemma WakesExactly(b: Babysit, s: Snapshot, turnRunning: bool)
    ensures Step(b, s, turnRunning).1.Some?
            <==> b.status.Watching? && s.state == PrOpen && !turnRunning && Fresh(b, s) != {} && b.wakes < b.budget
    ensures Step(b, s, turnRunning).1.Some? ==> Step(b, s, turnRunning).1.value == Fresh(b, s)
  {
  }

  // 14. The wake count never passes the budget, for one step and over any run.
  lemma StepCounts(b: Babysit, s: Snapshot, turnRunning: bool)
    ensures var r := Step(b, s, turnRunning);
            r.0.budget == b.budget && r.0.wakes == b.wakes + (if r.1.Some? then 1 else 0)
    ensures Step(b, s, turnRunning).1.Some? ==> b.wakes < b.budget
  {
  }

  lemma BoundedWakes(b: Babysit, s: Snapshot, turnRunning: bool)
    requires b.wakes <= b.budget
    ensures Step(b, s, turnRunning).0.wakes <= Step(b, s, turnRunning).0.budget
  {
    StepCounts(b, s, turnRunning);
  }

  lemma RunWakes(b: Babysit, polls: seq<(Snapshot, bool)>)
    requires b.wakes <= b.budget
    ensures Run(b, polls).0.budget == b.budget
    ensures Run(b, polls).0.wakes == b.wakes + Run(b, polls).1
    ensures b.wakes + Run(b, polls).1 <= b.budget
    decreases |polls|
  {
    if |polls| > 0 {
      var r := Step(b, polls[0].0, polls[0].1);
      StepCounts(b, polls[0].0, polls[0].1);
      BoundedWakes(b, polls[0].0, polls[0].1);
      RunWakes(r.0, polls[1..]);
    }
  }

  lemma RunFromStartWakesAtMostBudget(budget: nat, polls: seq<(Snapshot, bool)>)
    ensures Run(Start(budget), polls).1 <= budget
  {
    RunWakes(Start(budget), polls);
  }

  // 15. A check failing on a new commit is delivered, whatever was seen for earlier commits.
  lemma NewCommitReportsAgain(b: Babysit, s: Snapshot, name: string)
    requires b.status.Watching? && s.state == PrOpen && Settled(s) && b.wakes < b.budget
    requires Check(name, Failed) in s.checks
    requires forall e :: e in b.seen && e.CheckFailed? ==> e.sha != s.headSha
    ensures Step(b, s, false).1.Some? && CheckFailed(s.headSha, name) in Step(b, s, false).1.value
  {
    var e := CheckFailed(s.headSha, name);
    assert e in FailedEvents(s);
    assert e in Eligible(s);
    assert e !in b.seen;
    assert e in Fresh(b, s);
  }

  // 16. The developer's stop ends the babysitting.
  lemma StopStops(b: Babysit, s: Snapshot, turnRunning: bool)
    ensures Stop(b).status == Stopped(Developer)
    ensures Step(Stop(b), s, turnRunning) == (Stop(b), None)
  {
  }

  // 17. A seeded watch wakes at most `budget` times, whatever it starts with marked seen.
  lemma RunFromSeedWakesAtMostBudget(budget: nat, seen: set<Event>, polls: seq<(Snapshot, bool)>)
    ensures Run(Seed(budget, seen), polls).1 <= budget
  {
    RunWakes(Seed(budget, seen), polls);
  }

  // 18. A held push stops the babysitting.
  lemma HoldStops(b: Babysit, s: Snapshot, turnRunning: bool)
    ensures Hold(b).status == Stopped(Held)
    ensures Step(Hold(b), s, turnRunning) == (Hold(b), None)
  {
  }

  // 19. Only a watch stopped for its budget watches again. It keeps what it saw and its wake
  //     count, and leaves room for at least `more` wakes.
  lemma ExtendOnlyAfterExhausted(b: Babysit, more: nat)
    ensures b.status != Stopped(Exhausted) ==> Extend(b, more) == b
    ensures b.status == Stopped(Exhausted) ==>
              var e := Extend(b, more);
              e.status == Watching && e.seen == b.seen && e.wakes == b.wakes
              && e.wakes <= e.budget && e.budget - e.wakes >= more
    ensures b.wakes <= b.budget ==> Extend(b, more).wakes <= Extend(b, more).budget
  {
  }

  // 14 (cont.). With fresh events and the budget spent, the step stops instead of waking.
  lemma ExhaustedStops(b: Babysit, s: Snapshot)
    requires b.status.Watching? && s.state == PrOpen && Fresh(b, s) != {} && b.wakes >= b.budget
    ensures Step(b, s, false) == (b.(status := Stopped(Exhausted)), None)
  {
  }

  // 20. Farol merges only an open, green pull request, between turns, with nothing new waiting.
  lemma MergeOnlyWhenGreen(b: Babysit, s: Snapshot, turnRunning: bool)
    requires MergeReady(b, s, turnRunning)
    ensures b.status.Watching? && s.state == PrOpen && !turnRunning
    ensures |s.checks| > 0 && Settled(s) && FailedEvents(s) == {}
    ensures Fresh(b, s) == {}
  {
    forall e | e in FailedEvents(s) ensures false {
      var c :| c in s.checks && c.state == Failed && e == CheckFailed(s.headSha, c.name);
    }
  }

  // 21. When it may merge, the step neither wakes the agent nor stops.
  lemma MergeNeverWithWake(b: Babysit, s: Snapshot, turnRunning: bool)
    requires MergeReady(b, s, turnRunning)
    ensures Step(b, s, turnRunning) == (b, None)
  {
  }

  // 22. A stopped babysitter never merges, whoever stopped it.
  lemma NoMergeWhenStopped(b: Babysit, s: Snapshot, turnRunning: bool)
    ensures b.status.Stopped? ==> !MergeReady(b, s, turnRunning)
    ensures !MergeReady(Stop(b), s, turnRunning) && !MergeReady(Hold(b), s, turnRunning)
  {
  }

  // 23. A trusted comment Farol did not post and has not delivered keeps it from merging.
  lemma UnseenCommentBlocksMerge(b: Babysit, s: Snapshot, turnRunning: bool, c: Comment)
    requires c in s.comments && c.trusted && !c.own && CommentPosted(c.id) !in b.seen
    ensures !MergeReady(b, s, turnRunning)
  {
    assert CommentPosted(c.id) in CommentEvents(s);
    assert CommentPosted(c.id) in Fresh(b, s);
  }

  datatype WatchKey = WatchKey(repo: string, number: nat)
  datatype Revision = Revision(key: WatchKey, headRepo: string, branch: string, sha: string)
  datatype Operation = Monitor | Push | Reply | MergePr
  predicate Permitted(expected: Revision, actual: Revision, active: bool, eligible: bool,
                      allowed: set<Operation>, op: Operation) {
    active && eligible && expected == actual && (op == Monitor || op in allowed)
  }

  lemma OnlySelectedRevision(e: Revision, a: Revision, active: bool, eligible: bool, rights: set<Operation>, op: Operation)
    requires Permitted(e, a, active, eligible, rights, op)
    ensures e.key == a.key && e.headRepo == a.headRepo && e.branch == a.branch && e.sha == a.sha
    ensures active && eligible && (op != Monitor ==> op in rights)
  {}

  predicate Owns(leases: map<string, WatchKey>, checkout: string, key: WatchKey) {
    checkout in leases && leases[checkout] == key
  }

  lemma ExclusiveCheckout(leases: map<string, WatchKey>, checkout: string, a: WatchKey, b: WatchKey)
    requires Owns(leases, checkout, a) && Owns(leases, checkout, b)
    ensures a == b
  {}

  lemma IndependentWatches(watches: map<WatchKey, Babysit>, a: WatchKey, b: WatchKey, next: Babysit)
    requires a != b && b in watches
    ensures watches[a := next][b] == watches[b]
  {}
}
