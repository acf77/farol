// Farol's todo list: a verified model of mergeTodos and needsClosingTurn in shared/todos.ts, and
// of how checkTodos in electron/agent-controller.ts uses the latter.
//
// What Farol does today (and what this file models):
//   * A todos line replaces the whole list. The agent writes text, status and priority; Farol
//     keeps a source chat and a change time on each item (mergeTodos):
//       - an item whose text is already on the list keeps that item's source, and keeps its
//         change time while status and priority are unchanged;
//       - any other item gets this chat as its source and `now` as its change time;
//       - when the old list has the same text twice, the later item counts (a Map keeps the last).
//     Whatever the agent wrote in those two fields is ignored.
//   * Once a request's work is done, Farol asks for one closing todo turn when the list is not
//     empty and the agent's last turn did not end on a saved list, or one of this chat's items is
//     still in_progress (needsClosingTurn). checkTodos asks only while no closing turn was asked
//     for this request, and the request's start clears that.
//
// What is proved (see the THEOREMS section at the end):
//   1. MergeKeepsAgentFields: the merged list has the agent's items, in its order, with its text,
//      status and priority.
//   2. MergeIgnoresAgentStamps: what the agent wrote as source or change time changes nothing.
//   3. MergeStamps: the source and change time rules above, item by item.
//   4. RepeatChangesNothing: sending the same list again (texts all different) changes no item,
//      whoever sends it and whenever.
//   5. ClosingTurnAtMostOnce: once the closing turn is asked for, no other is asked for until the
//      next request; and a list that ended saved with none of this chat's items in progress needs
//      none.
//
// Theorems 1 to 4 are about mergeTodos, 5 about needsClosingTurn; todos-properties.test.ts checks
// both in shared/todos.ts. That checkTodos guards needsClosingTurn with the closing flag, and that
// beginRequest clears it, is checked by review only.
//
// Assumed, not proved:
//   * Chats are told apart by id, and the clock value is the one Farol passes in.

module FarolTodos {

  datatype Option<T> = None | Some(value: T)

  datatype Status = Pending | InProgress | Completed | Cancelled
  datatype Priority = High | Medium | Low

  // source: the chat id; changedAt: epoch ms.
  datatype Todo = Todo(content: string, status: Status, priority: Priority, source: Option<string>, changedAt: Option<int>)

  // known.get(content), where known = new Map(previous.map(t => [t.content, t])): the last match.
  function Lookup(prev: seq<Todo>, c: string): Option<Todo>
    decreases |prev|
  {
    if |prev| == 0 then None
    else if prev[|prev| - 1].content == c then Some(prev[|prev| - 1])
    else Lookup(prev[..|prev| - 1], c)
  }

  function MergeOne(prev: seq<Todo>, t: Todo, chat: Option<string>, now: int): Todo {
    var prior := Lookup(prev, t.content);
    var source := if prior.Some? then prior.value.source else chat;
    var changedAt :=
      if prior.Some? && prior.value.status == t.status && prior.value.priority == t.priority
      then prior.value.changedAt else Some(now);
    Todo(t.content, t.status, t.priority, source, changedAt)
  }

  // mergeTodos
  function Merge(prev: seq<Todo>, next: seq<Todo>, chat: Option<string>, now: int): seq<Todo> {
    seq(|next|, i requires 0 <= i < |next| => MergeOne(prev, next[i], chat, now))
  }

  predicate SameAgentFields(a: Todo, b: Todo) {
    a.content == b.content && a.status == b.status && a.priority == b.priority
  }

  predicate DistinctTexts(s: seq<Todo>) {
    forall i, j :: 0 <= i < j < |s| ==> s[i].content != s[j].content
  }

  // needsClosingTurn: the list is stale for this chat.
  predicate NeedsClosingTurn(todos: seq<Todo>, chat: string, endOk: bool) {
    |todos| > 0
    && (!endOk || exists i :: 0 <= i < |todos| && todos[i].status == InProgress && todos[i].source == Some(chat))
  }

  // checkTodos (the cancel and dispose guards aside): asks only while none was asked.
  predicate AsksClosingTurn(closing: bool, todos: seq<Todo>, chat: string, endOk: bool) {
    !closing && NeedsClosingTurn(todos, chat, endOk)
  }

  // ---------------------------------------------------------------- helpers

  lemma LookupFound(s: seq<Todo>, i: nat)
    requires i < |s| && DistinctTexts(s)
    ensures Lookup(s, s[i].content) == Some(s[i])
    decreases |s|
  {
    var n := |s|;
    if i < n - 1 {
      var p := s[..n - 1];
      assert s[n - 1].content != s[i].content;
      assert p[i] == s[i];
      assert DistinctTexts(p);
      LookupFound(p, i);
    }
  }

  // ---------------------------------------------------------------- THEOREMS

  // 1. The agent's items, in its order, with its text, status and priority.
  lemma MergeKeepsAgentFields(prev: seq<Todo>, next: seq<Todo>, chat: Option<string>, now: int)
    ensures |Merge(prev, next, chat, now)| == |next|
    ensures forall i :: 0 <= i < |next| ==> SameAgentFields(Merge(prev, next, chat, now)[i], next[i])
  {
  }

  // 2. What the agent wrote as source or change time is ignored.
  lemma MergeIgnoresAgentStamps(prev: seq<Todo>, next: seq<Todo>, next': seq<Todo>, chat: Option<string>, now: int)
    requires |next| == |next'|
    requires forall i :: 0 <= i < |next| ==> SameAgentFields(next[i], next'[i])
    ensures Merge(prev, next, chat, now) == Merge(prev, next', chat, now)
  {
  }

  // 3. Known text keeps its source, and its change time while status and priority hold; new text
  //    is this chat's, changed now.
  lemma MergeStamps(prev: seq<Todo>, next: seq<Todo>, chat: Option<string>, now: int, i: nat)
    requires i < |next|
    ensures var m := Merge(prev, next, chat, now)[i]; var prior := Lookup(prev, next[i].content);
      (prior.Some? ==> m.source == prior.value.source)
      && (prior.None? ==> m.source == chat && m.changedAt == Some(now))
      && ((prior.Some? && prior.value.status == next[i].status && prior.value.priority == next[i].priority)
            ==> m.changedAt == prior.value.changedAt)
      && ((prior.Some? && (prior.value.status != next[i].status || prior.value.priority != next[i].priority))
            ==> m.changedAt == Some(now))
  {
  }

  // 4. Sending the same list again changes nothing.
  lemma RepeatChangesNothing(prev: seq<Todo>, next: seq<Todo>, chat: Option<string>, now: int, chat': Option<string>, now': int)
    requires DistinctTexts(next)
    ensures Merge(Merge(prev, next, chat, now), next, chat', now') == Merge(prev, next, chat, now)
  {
    var m := Merge(prev, next, chat, now);
    assert DistinctTexts(m);
    forall i | 0 <= i < |next|
      ensures MergeOne(m, next[i], chat', now') == m[i]
    {
      LookupFound(m, i);
    }
  }

  // 5. At most one closing turn per request, and none for a list that is current.
  lemma ClosingTurnAtMostOnce(todos: seq<Todo>, todos': seq<Todo>, chat: string, endOk: bool, endOk': bool)
    ensures AsksClosingTurn(false, todos, chat, endOk) ==> !AsksClosingTurn(true, todos', chat, endOk')
    ensures (endOk && forall i :: 0 <= i < |todos| ==> !(todos[i].status == InProgress && todos[i].source == Some(chat)))
              ==> !NeedsClosingTurn(todos, chat, endOk)
  {
  }
}
