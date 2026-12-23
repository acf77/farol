// Parity: how what each agent Farol runs gets compares with what Claude gets. The goal is the same
// access; the exceptions are listed below and proved exact. The baseline is Claude's managed launch
// (managedAiCommand, and subagentCommand for a Claude subagent, in shared/ai.ts), and each other harness's
// launch (subagentCommand) is held to it, ability by ability: reading files, editing, the shell, network
// for the shell, web fetch, web search, Farol's MCP tools (delegate), and the developer's own MCP servers.
//
// What it says, in short: Farol asks every harness for the same abilities as Claude in the same mode and
// role. A harness gets less only where its CLI has no such ability, or where an open gap is listed here
// (Open). It gets more only where its CLI loads something Farol has no flag to turn off (Pinned). Where
// neither applies, it has exactly Claude's access.
//
// The abilities (Cap), and how Claude has them:
//   Read          Read, Glob, Grep: every mode and role.
//   Edit          Edit, Write, NotebookEdit: Build only (FarolCapabilities.dfy's Rules).
//   Shell         Bash: Build only, in Claude Code's sandbox.
//   ShellNetwork  the shell reaching the internet. Required in Build by FarolCapabilities.dfy's R1. Claude's
//                 sandbox opens no domain yet (sandbox.network.allowedDomains is empty), so Claude itself
//                 misses it: the one entry in Open.
//   WebFetch      WebFetch: every mode and role.
//   WebSearch     WebSearch: every mode and role.
//   Delegate      Farol's delegate and delegate_many MCP tools: the chat agent only.
//   UserMcp       the developer's own MCP servers: the chat agent in Build only. Claude loads none by itself
//                 (--restricted, --strict-mcp-config); Farol passes it the developer's Claude config and one
//                 allow rule per server there. In Plan, and for a subagent, no harness is required to have
//                 them, and a harness that loads them has more than Claude.
//
// Required(m, r) is that list for a mode and role. HasLaunch: the chat agent runs on Claude, on Codex
// (codex exec) and on Antigravity (over ACP); managedAiCommand refuses every other harness
// (CHAT_AGENT_PROVIDERS), so for the chat agent there is no parity on any other harness: it has no launch
// at all, and Access is empty.
//
// What is proved (see the THEOREMS section at the end):
//   1. ClaudeIsTheBaseline: Claude offers every required ability and loads nothing extra, so its access is
//      Required less its Open entries.
//   2. NothingWithheld: a launch turns on every required ability its CLI offers, except Open entries.
//   3. NothingBeyondClaude: what a launch has beyond Required is only what its CLI pins on.
//   4. GapsExplained: what a launch misses is exactly the required abilities its CLI lacks, plus Open.
//   5. ParityExactly: a launch has exactly Claude's required access iff its CLI offers all of it, nothing is
//      open, and nothing is pinned.
//   6. PlanHasNoShellOrEdit: in Plan no harness gets edits, a shell or shell network (FarolCapabilities.dfy).
//   7. ChatAgentHarnesses: the chat agent has no access on any harness but Claude, Codex and Antigravity;
//      on Antigravity it has every required ability, Farol's delegate tools included, plus (in Plan, where
//      they are not required) the developer's MCP servers agy loads; on Codex the same, less web fetch.
//   8. WhoHasParity: exactly which harness, mode and role combinations have parity today.
//
// Tied to the code by parity-properties.test.ts: it holds Offers, Pinned and Open as tables, reads the
// abilities each real launch turns on (flags, tool lists, permission rules, settings, environment, the ACP
// session's MCP servers) for a subagent on every harness and for the chat agent on Claude, Codex and Antigravity,
// in both modes, and checks they equal Access.
//
// What each CLI offers (Offers), and what it pins on (Pinned), is assumed, not proved. From each CLI's own
// documentation:
//   * Codex: no web fetch tool (in Build its shell, which has network, can fetch); web search is
//     web_search=live. It takes MCP servers (Farol's, for the chat agent, by -c mcp_servers), which gives
//     the chat agent Delegate. It loads the developer's MCP servers from ~/.codex/config.toml, and Farol
//     passes no setting that removes them.
//   * Cursor: built-in web fetch and search, approved by --force in both modes, Plan included. Its
//     developer MCP servers load only with --approve-mcps, which Farol does not pass.
//   * OpenCode: webfetch built in; websearch needs OPENCODE_ENABLE_EXA (or an OpenCode Zen model). In
//     Build it loads the developer's MCP servers; in Plan the run's `*: deny` rule shuts them out.
//   * OMP: web_search in the --tools list, and `read` takes URLs, which counts as web fetch. Whether
//     --tools also shuts out the developer's MCP servers is not documented, so they count as pinned.
//   * Pi: no web tools and no MCP.
//   * Antigravity: web search and URL reading are on by default and no flag turns them off; it loads the
//     developer's MCP servers from its config, and agy has no flag to skip them in a headless run. Over
//     ACP (the chat agent) it takes Farol's MCP server in session/new, which gives it Delegate.
//   * Claude: everything in the list, with Farol's MCP server passed per run and, for the chat agent in
//     Build, the developer's own (user scope: the servers ~/.claude.json names).
// The test reads what Farol passes; for the abilities no flag controls (Codex's and Antigravity's MCP
// servers, Antigravity's web tools, Cursor's web tools under --force) it states this assumption in code.
// Network for a shell under Farol's confinement (Cursor, OpenCode, OMP, Pi, Antigravity) rests on
// FarolCapabilities.dfy's assumption that the confinement leaves the network open.
//
// Also assumed: a subagent's run starts. Whether it may (Farol's confinement for Build on a CLI without its
// own sandbox, which only macOS has) is FarolCapabilities.dfy's BuildFailsClosed; a refused run has no
// access. A turn's tool focus may narrow what a chat-agent turn gets (FarolCapabilities.dfy's
// assumptions); Required is the ceiling, the same on every harness. Ask first changes how a call is
// approved, not which abilities a run has, so it is not modelled here.

module FarolParity {

  datatype Mode = Plan | Build
  datatype Role = ChatAgent | Subagent
  // The CLI Farol spawns. OpenRouter runs on HOpenCode or HPi.
  datatype Harness = HClaude | HCodex | HCursor | HOpenCode | HOmp | HPi | HAntigravity
  datatype Cap = Read | Edit | Shell | ShellNetwork | WebFetch | WebSearch | Delegate | UserMcp

  // ------------------------------------------------------------ the baseline

  // What Claude's launch is meant to give, so what every harness must give.
  function Required(m: Mode, r: Role): set<Cap> {
    {Read, WebFetch, WebSearch}
      + (if m == Build then {Edit, Shell, ShellNetwork} else {})
      + (if r == ChatAgent then {Delegate} else {})
      + (if r == ChatAgent && m == Build then {UserMcp} else {})
  }

  // The chat agent runs on Claude, Codex and Antigravity; a subagent runs on every harness.
  predicate HasLaunch(h: Harness, r: Role) {
    r == Subagent || h == HClaude || h == HCodex || h == HAntigravity
  }

  // ------------------------------------------------------------ the harnesses

  // What each CLI can give a run at all (assumed: see the header). Delegate and UserMcp only matter for
  // the chat agent, which runs on Claude, Codex and Antigravity. Every CLI but Pi takes MCP servers.
  function Offers(h: Harness): set<Cap> {
    match h
    case HClaude => {Read, Edit, Shell, ShellNetwork, WebFetch, WebSearch, Delegate, UserMcp}
    case HCodex => {Read, Edit, Shell, ShellNetwork, WebSearch, Delegate, UserMcp}
    case HCursor => {Read, Edit, Shell, ShellNetwork, WebFetch, WebSearch, UserMcp}
    case HOpenCode => {Read, Edit, Shell, ShellNetwork, WebFetch, WebSearch, UserMcp}
    case HOmp => {Read, Edit, Shell, ShellNetwork, WebFetch, WebSearch, UserMcp}
    case HPi => {Read, Edit, Shell, ShellNetwork}
    case HAntigravity => {Read, Edit, Shell, ShellNetwork, WebFetch, WebSearch, Delegate, UserMcp}
  }

  // What a CLI loads whatever Farol passes: the developer's own MCP servers.
  function Pinned(h: Harness, m: Mode): set<Cap> {
    match h
    case HCodex => {UserMcp}
    case HOpenCode => if m == Build then {UserMcp} else {}
    case HOmp => {UserMcp}
    case HAntigravity => {UserMcp}
    case _ => {}
  }

  // Required abilities a CLI offers but Farol's launch does not turn on yet. Only Claude's shell network:
  // the sandbox's domain list is not chosen yet (README.md, "Wiring still to do").
  function Open(h: Harness, m: Mode): set<Cap> {
    if h == HClaude && m == Build then {ShellNetwork} else {}
  }

  // What a launch gives its run.
  function Access(h: Harness, m: Mode, r: Role): set<Cap> {
    if !HasLaunch(h, r) then {} else (Required(m, r) * Offers(h)) - Open(h, m) + Pinned(h, m)
  }

  predicate Parity(h: Harness, m: Mode, r: Role) {
    HasLaunch(h, r) && Access(h, m, r) == Required(m, r)
  }

  // ------------------------------------------------------------ helpers

  // What a CLI pins on, it offers, and it is never an open gap.
  lemma PinnedIsOffered(h: Harness, m: Mode)
    ensures Pinned(h, m) <= Offers(h) - Open(h, m)
  {
  }

  lemma OpenIsOffered(h: Harness, m: Mode)
    ensures Open(h, m) <= Offers(h)
  {
  }

  // ------------------------------------------------------------ THEOREMS

  // 1. Claude is the baseline.
  lemma ClaudeIsTheBaseline(m: Mode, r: Role)
    ensures Required(m, r) <= Offers(HClaude)
    ensures Pinned(HClaude, m) == {}
    ensures Access(HClaude, m, r) == Required(m, r) - Open(HClaude, m)
  {
  }

  // 2. Nothing a CLI offers is withheld, except what Open lists.
  lemma NothingWithheld(h: Harness, m: Mode, r: Role)
    requires HasLaunch(h, r)
    ensures (Required(m, r) * Offers(h)) - Open(h, m) <= Access(h, m, r)
  {
  }

  // 3. Nothing beyond Claude's, except what a CLI pins on.
  lemma NothingBeyondClaude(h: Harness, m: Mode, r: Role)
    ensures Access(h, m, r) - Required(m, r) <= Pinned(h, m)
  {
  }

  // 4. Every gap is the CLI's own, or listed in Open.
  lemma GapsExplained(h: Harness, m: Mode, r: Role)
    requires HasLaunch(h, r)
    ensures Required(m, r) - Access(h, m, r) == (Required(m, r) - Offers(h)) + (Required(m, r) * Open(h, m))
  {
    PinnedIsOffered(h, m);
    OpenIsOffered(h, m);
    var req, off, open, pin := Required(m, r), Offers(h), Open(h, m), Pinned(h, m);
    assert Access(h, m, r) == (req * off) - open + pin;
    forall c | c in req
      ensures c !in Access(h, m, r) <==> c !in off || c in open
    {
    }
  }

  // 5. Parity exactly where the CLI offers everything, nothing is open, and nothing is pinned beyond Required.
  lemma ParityExactly(h: Harness, m: Mode, r: Role)
    requires HasLaunch(h, r)
    ensures Parity(h, m, r) <==> Required(m, r) <= Offers(h) && Required(m, r) * Open(h, m) == {} && Pinned(h, m) <= Required(m, r)
  {
    GapsExplained(h, m, r);
    NothingBeyondClaude(h, m, r);
    var req, pin := Required(m, r), Pinned(h, m);
    if Parity(h, m, r) {
      assert req - Access(h, m, r) == {};
      forall c | c in pin ensures c in req {
        assert c in Access(h, m, r);
      }
    }
  }

  // 6. Plan has no edits, no shell and no shell network, on any harness.
  lemma PlanHasNoShellOrEdit(h: Harness, r: Role)
    ensures Edit !in Access(h, Plan, r) && Shell !in Access(h, Plan, r) && ShellNetwork !in Access(h, Plan, r)
  {
  }

  // 7. The chat agent has no access outside Claude, Codex and Antigravity; on Antigravity it has every
  //    required ability, plus only the developer's MCP servers (required in Build); on Codex the same,
  //    less web fetch.
  lemma ChatAgentHarnesses(h: Harness, m: Mode)
    ensures h != HClaude && h != HCodex && h != HAntigravity ==> Access(h, m, ChatAgent) == {}
    ensures Access(HAntigravity, m, ChatAgent) == Required(m, ChatAgent) + {UserMcp}
    ensures Access(HCodex, m, ChatAgent) == Required(m, ChatAgent) - {WebFetch} + {UserMcp}
  {
  }

  // 8. Who has parity today: Claude in Plan (in Build it misses shell network); the Antigravity chat agent in
  //    Build, where the developer's MCP servers it loads are required; as a subagent only (neither has a chat
  //    launch), Cursor in both modes and OpenCode in Plan (in Build it loads the developer's MCP servers).
  //    Codex lacks web fetch, Pi the web, and Codex, OMP and Antigravity load the developer's MCP servers
  //    where they are not required.
  lemma {:isolate_assertions} WhoHasParity(h: Harness, m: Mode, r: Role)
    ensures Parity(h, m, r) <==>
      (h == HClaude && m == Plan)
      || (h == HAntigravity && r == ChatAgent && m == Build)
      || (r == Subagent && (h == HCursor || (h == HOpenCode && m == Plan)))
  {
    if HasLaunch(h, r) {
      ParityExactly(h, m, r);
      if h == HCodex { assert WebFetch in Required(m, r) - Offers(h); }
      if h == HPi { assert WebSearch in Required(m, r) - Offers(h); }
      if h == HAntigravity && r == ChatAgent && m == Build {
        assert Required(m, r) <= Offers(h);
        assert Pinned(h, m) <= Required(m, r);
      } else if h == HOmp || h == HAntigravity || (h == HOpenCode && m == Build) {
        assert UserMcp in Pinned(h, m) - Required(m, r);
      }
      if h == HClaude && m == Build { assert ShellNetwork in Required(m, r) * Open(h, m); }
      if h == HClaude && m == Plan { assert Required(m, r) <= Offers(h); }
      if h == HCursor || (h == HOpenCode && m == Plan) {
        assert r == Subagent;
        assert Required(m, r) <= Offers(h);
      }
    }
  }
}
