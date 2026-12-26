// Farol's tool approvals and Git action policy for a managed Chat: a verified model of
// shared/approval.ts, gitActionRefusal in shared/git-action.ts, and how electron/agent-controller.ts
// keeps approval requests (requestApproval, settleApproval, expireApprovals) and performs a turn's
// Git actions (performGitActions).
//
// What Farol does today (and what this file models):
//   * A tool call that needs approval is refused while no turn runs, or the turn was stopped.
//     A tool the developer allowed for the chat runs without asking, and so does a tool of one of
//     the developer's MCP servers they allowed whole. Any other call waits as a pending request
//     until it is settled.
//   * A tool of the developer's MCP servers always asks, Ask first or not (shared/ai.ts never allows
//     one up front); in a run that otherwise approves without asking, any other call that reaches
//     an approval is refused (requestApproval), which is outside this model.
//   * Settling: `once`, `chat` and `server` allow the call; `chat` also allows the tool for the rest
//     of the chat, and `server` every tool of the tool's MCP server (on a tool of no server it adds
//     nothing); `deny` and `expired` refuse it. A request is settled once; one no longer pending is
//     ignored. Stopping a turn expires every pending request.
//   * A run approves tools without asking unless the CLI can ask, the managed server is there,
//     auto-approve is off and the mode is Build.
//   * A Git action is refused while Git actions are off or no turn runs, when it writes in Plan,
//     and when it commits after another chat shared the checkout. A turn's actions run in order and
//     none runs after the first that fails.
//
// What is proved (see the THEOREMS section at the end):
//   1. SettleAnswers: a pending request is allowed exactly when the decision is once, chat or server.
//   2. SettledOnce: a settled request is no longer pending; settling it again does nothing.
//   3. AllowedOnlyGrows: settling adds the tool to the chat's allowed tools on `chat` only, and the
//      tool's server to its allowed servers on `server` only; neither ever loses one. A server grant
//      covers that server's tools and no other's (ServerGrantStaysInServer).
//   4. ExpireLeavesNothingPending: expiring every request leaves none pending and allows nothing.
//   5. NoApprovalOutsideTurn: no call is allowed, and none waits, while no turn runs.
//   6. AutoApprovesExactly: the auto-approve rule, and that Plan always auto-approves.
//   7. GitRefusedExactly: when a Git action is refused; in particular Plan runs only reads.
//   8. GitQueueStops: no Git action runs after the first that failed.
//
// Theorems 1, 6 and 7 are about approvalAnswer, autoApproves and gitActionRefusal, which
// approval-properties.test.ts checks. Theorems 2 to 5 are about the approvals map and theorem 8
// about performGitActions' loop, which agent-controller.ts keeps; that it takes exactly these
// steps is checked by review only:
//   Settle    settleApproval: delete the request, add the tool on `chat` or its server on `server`,
//             answer approvalAnswer
//   ExpireAll expireApprovals: settle every pending request as `expired`
//   Request   requestApproval after managedToolRefusal and writeApprovalRefusal passed
//   Performed performGitActions: `break` on the first result that is not ok (a hook block
//             returns at once)
//
// Assumed, not proved:
//   * Request ids are fresh (approvalSeq only grows).
//   * A grant for a developer MCP tool or server is kept with a fingerprint of the server's configuration
//     (grantKey, mcpPrint), so a tool or server here stands for the name together with that configuration:
//     the same name configured differently is another tool, another server.
//   * ServerOf is developerMcpServerOf over the servers the chat agent's launch loaded: which
//     server a tool name belongs to, None for a built-in or Farol's own.
//   * The refusals checked before a request waits (managedToolRefusal, writeApprovalRefusal) are
//     outside this model.
//   * A request to start one of the developer's MCP servers (confirmMcpStart) waits in the same map and
//     expires with it, but takes only `start` or `deny` (approvalChoiceRefusal) and grants no tool or
//     server, so Settle does not describe it: `start` only opens the main process's own dialog, whose answer decides. A tool request never takes `start`.

module FarolApproval {

  datatype Option<T> = None | Some(value: T)

  // ------------------------------------------------------------ approvals

  datatype Decision = Once | Chat | Server | Deny | Expired

  // approvalAnswer(decision).allow
  predicate Allows(d: Decision) { d == Once || d == Chat || d == Server }

  // The developer's MCP server a tool belongs to (assumed: see the header).
  function ServerOf(tool: string): Option<string>

  // pending: request id -> tool name. allowed: tools allowed for the rest of the chat. servers: the
  // developer's MCP servers whose every tool is.
  datatype Approvals = Approvals(pending: map<nat, string>, allowed: set<string>, servers: set<string>)

  predicate Granted(s: Approvals, tool: string) {
    tool in s.allowed || (ServerOf(tool).Some? && ServerOf(tool).value in s.servers)
  }

  // settleApproval: the new state, and the answer when the request was pending.
  function Settle(s: Approvals, id: nat, d: Decision): (Approvals, Option<bool>) {
    if id !in s.pending then (s, None)
    else
      var tool := s.pending[id];
      var server := if d == Server && ServerOf(tool).Some? then {ServerOf(tool).value} else {};
      (Approvals(s.pending - {id}, s.allowed + (if d == Chat then {tool} else {}), s.servers + server), Some(Allows(d)))
  }

  // expireApprovals: settle each id as expired, in turn.
  function SettleAll(s: Approvals, ids: seq<nat>): Approvals
    decreases |ids|
  {
    if |ids| == 0 then s else SettleAll(Settle(s, ids[0], Expired).0, ids[1..])
  }

  datatype Outcome = Refused | Allowed | Waiting

  // requestApproval, once the earlier refusals passed. `id` is a fresh request id.
  function Request(s: Approvals, running: bool, cancelled: bool, tool: string, id: nat): (Approvals, Outcome) {
    if !running || cancelled then (s, Refused)
    else if Granted(s, tool) then (s, Allowed)
    else (Approvals(s.pending[id := tool], s.allowed, s.servers), Waiting)
  }

  // autoApproves. autoApprove: the chat's switch, None when never set.
  predicate AutoApproves(canAsk: bool, managed: bool, autoApprove: Option<bool>, plan: bool) {
    !(canAsk && managed && autoApprove == Some(false) && !plan)
  }

  // ------------------------------------------------------------ Git actions

  datatype GitKind = Read | Commit | OtherWrite

  datatype GitRefusal = Off | NoTurn | PlanWrite | SharedCommit

  // gitActionRefusal
  function GitRefused(kind: GitKind, enabled: bool, running: bool, plan: bool, shared: bool): Option<GitRefusal> {
    if !enabled then Some(Off)
    else if !running then Some(NoTurn)
    else if plan && kind != Read then Some(PlanWrite)
    else if kind == Commit && shared then Some(SharedCommit)
    else None
  }

  // How many of a turn's actions run, given whether each would succeed: up to the first failure.
  function Performed(ok: seq<bool>): nat
    ensures Performed(ok) <= |ok|
    ensures |ok| > 0 ==> Performed(ok) >= 1
    decreases |ok|
  {
    if |ok| == 0 then 0 else if ok[0] then 1 + Performed(ok[1..]) else 1
  }

  // ---------------------------------------------------------------- THEOREMS

  // 1. A pending request is allowed exactly on once, chat or server.
  lemma SettleAnswers(s: Approvals, id: nat, d: Decision)
    requires id in s.pending
    ensures Settle(s, id, d).1 == Some(d == Once || d == Chat || d == Server)
  {
  }

  // 2. Settled once: the second settle finds nothing and changes nothing.
  lemma SettledOnce(s: Approvals, id: nat, d: Decision, d': Decision)
    ensures var s' := Settle(s, id, d).0; id !in s'.pending && Settle(s', id, d') == (s', None)
  {
  }

  // 3. Allowed tools only grow, and only on `chat`; allowed servers only grow, and only on `server`.
  lemma AllowedOnlyGrows(s: Approvals, id: nat, d: Decision)
    ensures s.allowed <= Settle(s, id, d).0.allowed
    ensures d != Chat ==> Settle(s, id, d).0.allowed == s.allowed
    ensures d == Chat && id in s.pending ==> s.pending[id] in Settle(s, id, d).0.allowed
    ensures s.servers <= Settle(s, id, d).0.servers
    ensures d != Server ==> Settle(s, id, d).0.servers == s.servers
    ensures d == Server && id in s.pending && ServerOf(s.pending[id]).Some? ==> Granted(Settle(s, id, d).0, s.pending[id])
  {
  }

  //    A server grant lets through that server's tools only: a tool it newly grants shares the server
  //    of the tool that was asked about.
  lemma ServerGrantStaysInServer(s: Approvals, id: nat, other: string)
    requires id in s.pending
    requires !Granted(s, other) && Granted(Settle(s, id, Server).0, other)
    ensures ServerOf(other).Some? && ServerOf(other) == ServerOf(s.pending[id])
  {
  }

  // 4. Expiring every pending request leaves none, and allows no tool.
  lemma ExpireLeavesNothingPending(s: Approvals, ids: seq<nat>)
    requires forall id :: id in s.pending ==> id in ids
    ensures SettleAll(s, ids).pending == map[]
    ensures SettleAll(s, ids).allowed == s.allowed
    ensures SettleAll(s, ids).servers == s.servers
    decreases |ids|
  {
    if |ids| == 0 {
      assert s.pending.Keys == {};
    } else {
      var s' := Settle(s, ids[0], Expired).0;
      assert ids == [ids[0]] + ids[1..];
      assert forall id :: id in s'.pending ==> id in ids[1..] by {
        forall id | id in s'.pending ensures id in ids[1..] {
          assert id != ids[0] && id in ids;
        }
      }
      ExpireLeavesNothingPending(s', ids[1..]);
    }
  }

  // 5. Outside a running turn nothing is allowed and nothing waits.
  lemma NoApprovalOutsideTurn(s: Approvals, running: bool, cancelled: bool, tool: string, id: nat)
    requires !running || cancelled
    ensures Request(s, running, cancelled, tool, id) == (s, Refused)
  {
  }

  // 6. The auto-approve rule, and Plan always auto-approves.
  lemma AutoApprovesExactly(canAsk: bool, managed: bool, autoApprove: Option<bool>, plan: bool)
    ensures !AutoApproves(canAsk, managed, autoApprove, plan)
            <==> canAsk && managed && autoApprove == Some(false) && !plan
    ensures plan ==> AutoApproves(canAsk, managed, autoApprove, plan)
  {
  }

  // 7. When a Git action may run; Plan runs only reads.
  lemma GitRefusedExactly(kind: GitKind, enabled: bool, running: bool, plan: bool, shared: bool)
    ensures GitRefused(kind, enabled, running, plan, shared).None?
            <==> enabled && running && (!plan || kind == Read) && !(kind == Commit && shared)
    ensures plan && kind != Read ==> GitRefused(kind, enabled, running, plan, shared).Some?
  {
  }

  // 8. Every action before the last one performed succeeded, so none runs after a failure.
  lemma GitQueueStops(ok: seq<bool>)
    ensures forall k :: 0 <= k < Performed(ok) - 1 ==> ok[k]
    ensures Performed(ok) < |ok| ==> !ok[Performed(ok) - 1]
    decreases |ok|
  {
    if |ok| > 0 && ok[0] {
      GitQueueStops(ok[1..]);
      assert forall k :: 1 <= k < Performed(ok) - 1 ==> ok[k] == ok[1..][k - 1];
    }
  }
}
