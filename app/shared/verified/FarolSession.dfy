// A long-lived coding-agent session: a verified model of shared/agent-session.ts, the state
// machine an adapter for a session-based agent (Codex app-server, the Claude Agent SDK, ACP
// agents) is to drive. One session: its process starts, reports a session id, runs turns one at
// a time, and may exit and be resumed.
//
// What shared/agent-session.ts does (and what this file models):
//   * Start launches the process (Idle -> Starting); Started(id) reports the session id
//     (Starting -> Ready). A resumed session must report the id it had.
//   * TurnStart asks for a turn (Ready -> TurnRequested); TurnStarted is the provider saying it
//     began (-> InTurn).
//   * Approvals, tool calls and subagents are only asked for, started and settled within a
//     started turn, each under an id that is not already pending.
//   * An approval is answered by the developer, or by policy when the provider's own mode
//     auto-answers that approval's kind. The mode is a parameter: the set of kinds it
//     auto-answers. There is no answer by Farol.
//   * StopRequested before TurnStarted is held (stopPending); TurnStarted then sends it
//     (stopSent). Within a started turn it is sent at once; a second one changes nothing.
//   * TurnEnded (Completed, Stopped, Failed or UsageLimit, from TurnRequested or InTurn) returns
//     to Ready; ProcessExited (from any phase with a process) goes to Closed. Either one settles
//     the session: pending approvals expire unanswered, pending tool calls and subagents count
//     as ended, and the stop flags clear.
//   * Resume(id) restarts a Closed session (-> Starting), only with the session id it had.
//   * Every other event in a phase is refused: CanStep is false, and the reducer throws.
//
// What is proved (see the THEOREMS section at the end):
//   1. StopOnlyAfterTurnStarted: a stop requested before TurnStarted is held, not sent; it is
//      sent only by StopRequested within a started turn or by TurnStarted releasing a held one,
//      and TurnStarted always releases it. stopSent is only ever set while InTurn.
//   2. EveryEndingSettles: after TurnEnded or ProcessExited, no approval, tool call or subagent
//      is pending, and no stop is held or sent.
//   3. NoApprovalForTheDeveloper: an answer by policy is accepted only for a kind the mode
//      auto-answers. An approval leaves pending only by an answer to its id or by an ending,
//      which expires it unanswered; no other event settles it.
//   4. ResumeKeepsSession: Resume(id) is accepted exactly when the session is Closed and had
//      id; once a session has an id, no step changes it, so a resumed session reporting a
//      different id is refused.
//   5. StepKeepsValid and ReachableValid: Init is Valid, every allowed step keeps Valid, so every
//      state reached by allowed events is Valid. CanStep is the whole guard: Step is defined
//      only where it holds.
//
// Tied to the code by session-properties.test.ts only: it runs random event sequences through
// canStep and step in shared/agent-session.ts and checks theorems 1 to 5 on every reached state,
// and that step throws exactly when canStep is false. The reducer is the only code tied to this
// model so far. One adapter drives it: electron/acp-run.ts, the Antigravity chat agent over ACP
// (acp-run.test.ts runs it against a scripted agent). It uses Start, Started, TurnStart, TurnStarted
// (sent together, since ACP has no turn-started notice), approvals, tool calls, TurnEnded and
// ProcessExited; it does not use Stop yet (Farol's Stop kills the turn's process, a ProcessExited),
// Resume (each turn is a new process that resumes the agent's session by id) or subagents. Nothing
// shows that the real agy sends its messages as that script does.
//
// Assumed, not proved:
//   * The adapter feeds the reducer every provider message as the matching event, in order, and
//     acts on what it returns: it sends the provider an interrupt exactly when stopSent turns
//     true, and answers an approval only with an ApprovalAnswered the reducer accepted.
//   * The mode's auto-answered kinds are the provider's own (for example an approval policy or
//     permission mode it was started with); the model does not check them against the provider.
//   * Ids are unique within a turn as the provider reports them; one that is already pending is
//     refused, not merged.
//   * An ending's kind does not change the state; the adapter reports it.
//   * A session that exits before reporting an id cannot be resumed; the adapter starts a new one.

module FarolSession {

  datatype Option<T> = None | Some(value: T)

  // ---------------------------------------------------------------- model

  datatype Phase = Idle | Starting | Ready | TurnRequested | InTurn | Closed

  datatype By = Developer | Policy

  datatype Ending = Completed | Stopped | Failed | UsageLimit

  datatype Event =
    | Start
    | Started(sessionId: string)
    | TurnStart
    | TurnStarted
    | ApprovalAsked(id: string, kind: string)
    | ApprovalAnswered(id: string, answeredBy: By)
    | ToolStarted(id: string)
    | ToolSettled(id: string)
    | SubagentStarted(id: string)
    | SubagentSettled(id: string)
    | StopRequested
    | TurnEnded(ending: Ending)
    | ProcessExited
    | Resume(sessionId: string)

  // approvals: pending approval id -> its kind. tools, subagents: pending ids.
  datatype State = State(
    phase: Phase,
    sessionId: Option<string>,
    approvals: map<string, string>,
    tools: set<string>,
    subagents: set<string>,
    stopPending: bool,     // asked before TurnStarted, not yet sent
    stopSent: bool)        // sent to the provider in this turn

  function Init(): State {
    State(Idle, None, map[], {}, {}, false, false)
  }

  predicate HasProcess(p: Phase) {
    p == Starting || p == Ready || p == TurnRequested || p == InTurn
  }

  predicate InATurn(p: Phase) {
    p == TurnRequested || p == InTurn
  }

  predicate NothingPending(s: State) {
    s.approvals == map[] && s.tools == {} && s.subagents == {}
  }

  predicate Valid(s: State) {
    (s.phase == Idle ==> s.sessionId.None?)
    && (s.phase == Ready || InATurn(s.phase) ==> s.sessionId.Some?)
    && (s.phase != InTurn ==> NothingPending(s))
    && (s.stopPending ==> s.phase == TurnRequested)
    && (s.stopSent ==> s.phase == InTurn)
  }

  // `auto`: the approval kinds the provider's own mode auto-answers.
  predicate CanStep(s: State, e: Event, auto: set<string>) {
    match e
    case Start => s.phase == Idle
    case Started(id) => s.phase == Starting && (s.sessionId.None? || s.sessionId == Some(id))
    case TurnStart => s.phase == Ready
    case TurnStarted => s.phase == TurnRequested
    case ApprovalAsked(id, _) => s.phase == InTurn && id !in s.approvals
    case ApprovalAnswered(id, answeredBy) =>
      s.phase == InTurn && id in s.approvals && (answeredBy == Developer || s.approvals[id] in auto)
    case ToolStarted(id) => s.phase == InTurn && id !in s.tools
    case ToolSettled(id) => s.phase == InTurn && id in s.tools
    case SubagentStarted(id) => s.phase == InTurn && id !in s.subagents
    case SubagentSettled(id) => s.phase == InTurn && id in s.subagents
    case StopRequested => InATurn(s.phase)
    case TurnEnded(_) => InATurn(s.phase)
    case ProcessExited => HasProcess(s.phase)
    case Resume(id) => s.phase == Closed && s.sessionId == Some(id)
  }

  // An ending: approvals expire, tool calls and subagents count as ended, stop flags clear.
  function Settle(s: State, p: Phase): State {
    s.(phase := p, approvals := map[], tools := {}, subagents := {}, stopPending := false, stopSent := false)
  }

  function Step(s: State, e: Event, auto: set<string>): State
    requires CanStep(s, e, auto)
  {
    match e
    case Start => s.(phase := Starting)
    case Started(id) => s.(phase := Ready, sessionId := Some(id))
    case TurnStart => s.(phase := TurnRequested, stopPending := false, stopSent := false)
    case TurnStarted => s.(phase := InTurn, stopSent := s.stopPending, stopPending := false)
    case ApprovalAsked(id, kind) => s.(approvals := s.approvals[id := kind])
    case ApprovalAnswered(id, _) => s.(approvals := s.approvals - {id})
    case ToolStarted(id) => s.(tools := s.tools + {id})
    case ToolSettled(id) => s.(tools := s.tools - {id})
    case SubagentStarted(id) => s.(subagents := s.subagents + {id})
    case SubagentSettled(id) => s.(subagents := s.subagents - {id})
    case StopRequested =>
      if s.phase == TurnRequested then s.(stopPending := true) else s.(stopSent := true)
    case TurnEnded(_) => Settle(s, Ready)
    case ProcessExited => Settle(s, Closed)
    case Resume(_) => s.(phase := Starting)
  }

  // Events applied in order; None at the first refused one.
  function Run(s: State, es: seq<Event>, auto: set<string>): Option<State>
    decreases |es|
  {
    if |es| == 0 then Some(s)
    else if !CanStep(s, es[0], auto) then None
    else Run(Step(s, es[0], auto), es[1..], auto)
  }

  // ---------------------------------------------------------------- THEOREMS

  // 1. A stop is held before TurnStarted and sent only within a started turn.
  lemma {:isolate_assertions} StopOnlyAfterTurnStarted(s: State, e: Event, auto: set<string>)
    requires Valid(s) && CanStep(s, e, auto)
    ensures s.phase == TurnRequested && e == StopRequested ==>
      Step(s, e, auto).stopPending && !Step(s, e, auto).stopSent
    ensures !s.stopSent && Step(s, e, auto).stopSent ==>
      (e == StopRequested && s.phase == InTurn) || (e == TurnStarted && s.stopPending)
    ensures e == TurnStarted && s.stopPending ==> Step(s, e, auto).stopSent
    ensures Step(s, e, auto).stopSent ==> Step(s, e, auto).phase == InTurn
  {
    StepKeepsValid(s, e, auto);
    var s' := Step(s, e, auto);
    if !s.stopSent && s'.stopSent {
      assert e.StopRequested? || e.TurnStarted?;
      if e.StopRequested? {
        assert s.phase == InTurn;
      } else {
        assert s.stopPending;
      }
    }
  }

  // 2. After any ending, nothing is pending and no stop is held or sent.
  lemma {:isolate_assertions} EveryEndingSettles(s: State, e: Event, auto: set<string>)
    requires CanStep(s, e, auto) && (e.TurnEnded? || e.ProcessExited?)
    ensures NothingPending(Step(s, e, auto))
    ensures !Step(s, e, auto).stopPending && !Step(s, e, auto).stopSent
    ensures Step(s, e, auto).phase == (if e.TurnEnded? then Ready else Closed)
  {
    var s' := Step(s, e, auto);
    assert s' == Settle(s, if e.TurnEnded? then Ready else Closed);
    assert s'.approvals == map[];
  }

  // 3. A policy answer only for an auto-answered kind; an approval leaves pending only by an
  //    answer to it or by an ending.
  lemma {:isolate_assertions} NoApprovalForTheDeveloper(s: State, e: Event, auto: set<string>, id: string)
    requires CanStep(s, e, auto)
    ensures e.ApprovalAnswered? && e.answeredBy == Policy ==> e.id in s.approvals && s.approvals[e.id] in auto
    ensures id in s.approvals && id !in Step(s, e, auto).approvals ==>
      (e.ApprovalAnswered? && e.id == id) || e.TurnEnded? || e.ProcessExited?
  {
    var s' := Step(s, e, auto);
    if id in s.approvals && id !in s'.approvals {
      if !e.ApprovalAnswered? && !e.TurnEnded? && !e.ProcessExited? {
        assert s'.approvals == s.approvals || (e.ApprovalAsked? && s'.approvals == s.approvals[e.id := e.kind]);
        assert id in s'.approvals;
        assert false;
      }
      if e.ApprovalAnswered? {
        assert s'.approvals == s.approvals - {e.id};
        assert e.id == id;
      }
    }
  }

  // 4. Resume only on a Closed session with the id it had; the id never changes once known.
  lemma {:isolate_assertions} ResumeKeepsSession(s: State, id: string, e: Event, auto: set<string>)
    ensures CanStep(s, Resume(id), auto) <==> s.phase == Closed && s.sessionId == Some(id)
    ensures CanStep(s, Resume(id), auto) ==>
      Step(s, Resume(id), auto).sessionId == Some(id) && Step(s, Resume(id), auto).phase == Starting
    ensures s.sessionId.Some? && CanStep(s, e, auto) ==> Step(s, e, auto).sessionId == s.sessionId
    ensures s.sessionId.Some? && s.sessionId != Some(id) ==> !CanStep(s, Started(id), auto)
  {
    if s.sessionId.Some? && CanStep(s, e, auto) {
      if e.Started? {
        assert s.sessionId == Some(e.sessionId);
      }
    }
  }

  // 5. The invariant.
  lemma InitValid()
    ensures Valid(Init())
  {
  }

  lemma {:isolate_assertions} StepKeepsValid(s: State, e: Event, auto: set<string>)
    requires Valid(s) && CanStep(s, e, auto)
    ensures Valid(Step(s, e, auto))
  {
    var s' := Step(s, e, auto);
    match e {
      case TurnEnded(_) =>
        assert s' == Settle(s, Ready);
        assert s.sessionId.Some?;
      case ProcessExited =>
        assert s' == Settle(s, Closed);
      case Started(id) =>
        assert s'.sessionId == Some(id);
        assert NothingPending(s);
      case _ =>
    }
  }

  lemma ReachableValid(s: State, es: seq<Event>, auto: set<string>)
    requires Valid(s) && Run(s, es, auto).Some?
    ensures Valid(Run(s, es, auto).value)
    decreases |es|
  {
    if |es| > 0 {
      StepKeepsValid(s, es[0], auto);
      ReachableValid(Step(s, es[0], auto), es[1..], auto);
    }
  }
}
