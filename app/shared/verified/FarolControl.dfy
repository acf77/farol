// Farol's control lines: a verified model of shared/control-line.ts and isFinishedPlan in
// shared/questions.ts.
//
// What Farol does today (and what this file models):
//   * An agent's reply is read line by line. A line that starts (after spaces) with one of
//     Farol's markers is a control line; any other line is prose, including one that quotes a
//     marker mid-sentence.
//   * A line starting with ``` or ~~~ opens or closes a fenced code example. A control line
//     inside a fence is an example, never an instruction.
//   * controlLines/allControlLines tag each line with whether it is fenced (inside a fence, or a
//     fence line itself) and keep the untagged control lines. appendControlLines does the same
//     while the reply streams in: it keeps a line when no fence is open, then toggles on a fence.
//   * stripControlMarkerLines drops the untagged control lines and keeps everything else.
//   * lastControlLine is the value of the last such line for one marker; blockedReason is
//     lastControlLine for the blocked marker.
//   * isFinishedPlan holds when the last non-blank line is unfenced and is exactly the
//     finished-plan line.
//
// The model works on lines that are already classified. Splitting text into lines, trimming, and
// the regexes that recognise a fence or a marker are TypeScript, checked by
// control-properties.test.ts, not by this file. A classified line obeys WF: a fence line is not
// a control line, a blank line is neither, and the finished-plan line is a plan control line
// whose value is "finished".
//
// What is proved (see the THEOREMS section at the end):
//   1. StreamMatchesWhole: reading the reply as it streams keeps exactly the control lines that
//      reading the whole reply keeps, over complete lines. (control-properties.test.ts adds random
//      chunk splits.)
//   2. FencedLineIgnored: what any non-fence line inside an open fence says changes no marker's
//      values. A fence line there closes the fence, so it does change what follows.
//   3. StripLeavesNoInstruction: a stripped reply has no unfenced control line left, and keeps every
//      prose line in order (fence lines are prose, by WF).
//   4. FinishedPlanIsLastPlanLine: a finished plan's last plan-marker value is "finished".
//
// Assumed, not proved:
//   * The TypeScript classification of a raw line matches WF (tested, not proved).
//   * No marker is a prefix of another, so a control line has one marker.
//   * The caller calls flushControlLines at the end of the stream, so a last line without a
//     trailing newline is read too; Stream models appendControlLines only. Carrying a line (and
//     a trailing \r) across chunk boundaries is TypeScript, tested only.
//   * Strip works on lines and rejoins them with \n, so \r\n endings are not kept (TypeScript).
//   * Subagent output is scanned only in its last SCAN_WINDOW characters, so a fence opened
//     before that window is not seen, and the cut can start mid-line, so the tail of a line
//     that begins with a marker reads as an unfenced control line (see README).

module FarolControl {

  // ---------------------------------------------------------------- model

  // Positions in CONTROL_MARKERS.
  const PIPELINES: nat := 0
  const QUESTIONS: nat := 1
  const BLOCKED: nat := 2
  const PLAN: nat := 3

  datatype Option<T> = None | Some(value: T)

  datatype Kind = Prose | Control(marker: nat, value: string)

  // fence: isFenceLine. blank: the line is only whitespace. finished: line.trim() is the
  // finished-plan line.
  datatype Line = Line(fence: bool, kind: Kind, blank: bool, finished: bool)

  predicate WF(l: Line) {
    (l.fence ==> l.kind.Prose? && !l.blank)
    && (l.blank ==> l.kind.Prose?)
    && (l.finished ==> l.kind == Control(PLAN, "finished"))
  }

  predicate AllWF(ls: seq<Line>) { forall i :: 0 <= i < |ls| ==> WF(ls[i]) }

  // Whether a fence is open after the line `l`.
  function Toggle(l: Line, open: bool): bool { if l.fence then !open else open }

  // Whether a fence is open after all of `ls`.
  function After(ls: seq<Line>, open: bool): bool
    decreases |ls|
  {
    if |ls| == 0 then open else After(ls[1..], Toggle(ls[0], open))
  }

  // allControlLines(text, marker): fencedLines tags a line `open || fence`; the untagged control
  // lines with the marker give their values.
  function Values(ls: seq<Line>, open: bool, m: nat): seq<string>
    decreases |ls|
  {
    if |ls| == 0 then []
    else
      var l := ls[0];
      var tagged := open || l.fence;
      (if !tagged && l.kind.Control? && l.kind.marker == m then [l.kind.value] else [])
        + Values(ls[1..], Toggle(l, open), m)
  }

  // appendControlLines + allControlLines(state.control, marker): keep a control line while no
  // fence is open, then toggle on a fence.
  function Stream(ls: seq<Line>, open: bool, m: nat): seq<string>
    decreases |ls|
  {
    if |ls| == 0 then []
    else
      var l := ls[0];
      (if !open && l.kind.Control? && l.kind.marker == m then [l.kind.value] else [])
        + Stream(ls[1..], Toggle(l, open), m)
  }

  // lastControlLine(text, marker)
  function Last(ls: seq<Line>, m: nat): Option<string> {
    var vs := Values(ls, false, m);
    if |vs| == 0 then None else Some(vs[|vs| - 1])
  }

  // blockedReason: the reason on the last unfenced blocked line. (An empty reason becomes a stock
  // one in TypeScript; the model keeps the raw value.)
  function Blocked(ls: seq<Line>): Option<string> { Last(ls, BLOCKED) }

  // stripControlMarkerLines
  function Strip(ls: seq<Line>, open: bool): seq<Line>
    decreases |ls|
  {
    if |ls| == 0 then []
    else
      var l := ls[0];
      var tagged := open || l.fence;
      (if tagged || l.kind.Prose? then [l] else []) + Strip(ls[1..], Toggle(l, open))
  }

  function ProseLines(ls: seq<Line>): seq<Line>
    decreases |ls|
  {
    if |ls| == 0 then [] else (if ls[0].kind.Prose? then [ls[0]] else []) + ProseLines(ls[1..])
  }

  // lastNonEmptyLine, with the line's tag.
  function LastNonBlank(ls: seq<Line>, open: bool): Option<(Line, bool)>
    decreases |ls|
  {
    if |ls| == 0 then None
    else
      var rest := LastNonBlank(ls[1..], Toggle(ls[0], open));
      if rest.Some? then rest
      else if ls[0].blank then None
      else Some((ls[0], open || ls[0].fence))
  }

  // isFinishedPlan
  predicate FinishedPlan(ls: seq<Line>) {
    var x := LastNonBlank(ls, false);
    x.Some? && !x.value.1 && x.value.0.finished
  }

  // ---------------------------------------------------------------- helpers

  lemma NothingAfterMeansNoValues(ls: seq<Line>, open: bool, m: nat)
    requires AllWF(ls) && LastNonBlank(ls, open).None?
    ensures Values(ls, open, m) == []
    decreases |ls|
  {
    if |ls| > 0 {
      assert WF(ls[0]);
      NothingAfterMeansNoValues(ls[1..], Toggle(ls[0], open), m);
    }
  }

  // ---------------------------------------------------------------- THEOREMS

  // 1. Streaming keeps what the whole reply keeps.
  lemma StreamMatchesWhole(ls: seq<Line>, open: bool, m: nat)
    requires AllWF(ls)
    ensures Stream(ls, open, m) == Values(ls, open, m)
    decreases |ls|
  {
    if |ls| > 0 {
      assert WF(ls[0]);
      StreamMatchesWhole(ls[1..], Toggle(ls[0], open), m);
    }
  }

  // 2. A line inside a fence says nothing, whatever it says.
  lemma FencedLineIgnored(a: seq<Line>, x: Line, y: Line, b: seq<Line>, open: bool, m: nat)
    requires !x.fence && !y.fence && After(a, open)
    ensures Values(a + [x] + b, open, m) == Values(a + [y] + b, open, m)
    decreases |a|
  {
    if |a| == 0 {
      assert a + [x] + b == [x] + b;
      assert a + [y] + b == [y] + b;
      assert ([x] + b)[1..] == b;
      assert ([y] + b)[1..] == b;
    } else {
      assert (a + [x] + b)[0] == a[0];
      assert (a + [y] + b)[0] == a[0];
      assert (a + [x] + b)[1..] == a[1..] + [x] + b;
      assert (a + [y] + b)[1..] == a[1..] + [y] + b;
      FencedLineIgnored(a[1..], x, y, b, Toggle(a[0], open), m);
    }
  }

  // 3. Stripping leaves no instruction, and keeps every prose and fence line in order.
  lemma StripLeavesNoInstruction(ls: seq<Line>, open: bool, m: nat)
    ensures Values(Strip(ls, open), open, m) == []
    ensures ProseLines(Strip(ls, open)) == ProseLines(ls)
    decreases |ls|
  {
    if |ls| > 0 {
      var l := ls[0];
      var next := Toggle(l, open);
      var rest := Strip(ls[1..], next);
      StripLeavesNoInstruction(ls[1..], next, m);
      if open || l.fence || l.kind.Prose? {
        assert Strip(ls, open) == [l] + rest;
        assert ([l] + rest)[0] == l;
        assert ([l] + rest)[1..] == rest;
      } else {
        assert Strip(ls, open) == rest;
        assert !l.fence;
        assert next == open;
      }
    }
  }

  // 4. A finished plan's last plan-marker value is "finished".
  lemma FinishedPlanIsLastPlanLine(ls: seq<Line>)
    requires AllWF(ls) && FinishedPlan(ls)
    ensures Last(ls, PLAN) == Some("finished")
  {
    FinishedPlanFrom(ls, false);
  }

  lemma FinishedPlanFrom(ls: seq<Line>, open: bool)
    requires AllWF(ls)
    requires var x := LastNonBlank(ls, open); x.Some? && !x.value.1 && x.value.0.finished
    ensures var vs := Values(ls, open, PLAN); |vs| > 0 && vs[|vs| - 1] == "finished"
    decreases |ls|
  {
    var l := ls[0];
    var next := Toggle(l, open);
    var head := if !(open || l.fence) && l.kind.Control? && l.kind.marker == PLAN then [l.kind.value] else [];
    assert Values(ls, open, PLAN) == head + Values(ls[1..], next, PLAN);
    if LastNonBlank(ls[1..], next).Some? {
      FinishedPlanFrom(ls[1..], next);
    } else {
      assert WF(l);
      NothingAfterMeansNoValues(ls[1..], next, PLAN);
      assert head == ["finished"];
    }
  }
}
