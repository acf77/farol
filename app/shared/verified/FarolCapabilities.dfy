// What a managed Chat run may do, the same on every harness: the rules Farol's launches and Git
// policy must follow (managedAiCommand, subagentCommand, managedToolRefusal in shared/ai.ts;
// delegateRefusal in shared/delegate-policy.ts; gitActionRefusal in shared/git-action.ts;
// gitFallbackRefusal in shared/capabilities.ts).
//
// These are the rules the code must meet, not a description of the code as it is. Where the code
// breaks one, capabilities-properties.test.ts fails (see "Managed Chat capabilities" in README.md):
//   R1 Shell: in Build, the chat agent and every subagent may run shell commands, confined to
//      the run's folder (never .git or .farol), with network. Plan has no shell.
//   R2 Subagents run on every supported harness (not modelled here; see the assumptions).
//   R3 One rule set per mode and role on every harness. A harness can only refuse a run (in
//      Build, when it cannot confine it); it never widens or narrows the rules. The rule set is a
//      ceiling: a turn's tool focus may narrow it (see the assumptions).
//   R4 Git: only the chat agent uses Git, through Farol's Git actions (FarolApproval.dfy's
//      GitRefused). Subagents never do; the chat agent commits their merged work.
//   R5 git and gh are a fallback for the chat agent in Build: only after the Farol Git action for
//      the same operation failed, or (gh, for a pull request action) Farol had no GitHub sign-in.
//      Never after it was refused, a hook blocked it, or it held on purpose (branch moved, files
//      changed after validation, turn stopped). Only the twelve operations a Git action does
//      (status, diff, log, show, commit, push, and the pull request actions create_pr, pr_list,
//      pr_view, pr_comments, ci_log, edit_pr, comment_pr, and the issue reads issue_list, issue_view), under the same gitActionRefusal refusals, and a
//      write only when no change is waiting for validation. prTargetRefusal is not part of R5: see
//      the assumptions.
//
// What is proved (see the THEOREMS section at the end):
//   1. UniformOrRefused: a run gets its mode and role's rules or is refused; Plan is never refused.
//   2. SameRulesOnEveryHarness: two harnesses that both run a request give it the same rules.
//   3. BuildFailsClosed: in Build, a harness that cannot confine is refused, so a granted edit or
//      shell is always confined.
//   4. ShellOnlyInBuild and GitOnlyForChatAgent: who gets the shell, edits, Git and delegation.
//   5. FallbackOnlyAfterFailure: no fallback after a Git action succeeded, was refused, was
//      blocked by a hook or held; a sign-in fallback is only for a pull request action (IsGitHub:
//      the operations gh does; the model does not tell git from gh).
//   6. FallbackNoWiderThanAction: a fallback runs only what gitActionRefusal would have let the Git
//      action run, for the chat agent in Build. It is not bounded by prTargetRefusal.
//   7. FallbackKeepsGate: a fallback write never runs while a change waits for validation.
//   8. PlanNeverWrites: in Plan, the native setting of every harness (NativeFor) allows no write and
//      no shell, so Farol runs it as it is, with no confinement of its own.
//   9. BuildWithinCeiling: in Build, what Farol runs (Launch) never allows more than Rules: writes and
//      the shell are held to the run's folder, by Claude's or Codex's own sandbox or by Farol's
//      confinement on every other CLI; and Launch runs exactly when Grant does (for a harness that has
//      a launch for the role), so it fails closed with BuildFailsClosed.
//   10. NoFakedMode: a harness with no native setting for a mode and role is refused; what Farol runs
//      stays within Rules even if every call is approved, so no limit rests on how an approval is
//      answered; and a run that approves every call and can write or run commands is Build, inside a
//      sandbox.
//   11. NativeGivesTheRules: a native setting gives exactly its mode's write and shell rules.
//   12. OfferedOpensInChat: every harness the chat picker offers (ChatOffered) has a chat-agent launch,
//      and it starts: Plan always, Build when ChatBuildStarts. That is where its confinement exists, and
//      for Codex only when Codex will honour its permission profile (no loaded config sets sandbox_mode:
//      codexProfileRefusal refuses the run otherwise, a refusal Launch does not have, so the code starts
//      less than Launch allows, never more). ChatOffered is the picker's own
//      list, not HasChatLaunch, so offering a harness that cannot open in chat fails this proof. The goal
//      is every harness; Cursor, OpenCode, OMP and Pi (and OpenRouter, which rides OpenCode or Pi) have no
//      chat-agent launch yet, so the picker leaves them out. capabilities-properties.test.ts checks that
//      chatPickerProviders (the composer and the Plan and Build fallback chains) is ChatOffered and that
//      managedAiCommand builds a launch for each one in both modes, new and resumed (it does not throw).
//      It does not check `profileHonoured`: see the assumption on Codex's chat-agent Build below.
//
// Native settings (NativeFor, theorems 8 to 11). Each harness's own setting for each mode and role,
// reduced to what it enforces: can write, has a shell, who confines them, asks before tools. Plan is
// each CLI's own read-only setting (Claude: permission mode plan and no Bash or edit tools; Codex:
// read-only sandbox and features.shell_tool=false; Cursor: --mode=plan; Antigravity: --mode plan
// without --dangerously-skip-permissions; OpenCode: the plan agent with every tool but reading files and
// the web denied; OMP and Pi: a --tools list of reading tools, plus web_search on OMP). Build subagents on Codex (approval_policy=never), Cursor
// (--force), OpenCode (--auto), OMP (--auto-approve), Pi (never asks) and Antigravity
// (--dangerously-skip-permissions) approve every call, and Claude does too (dontAsk) unless Ask first
// is on. That is a declared full-access mode held to the run's folder by a sandbox (Codex's or Claude's
// own, Farol's for the rest), not a restricted mode imitated by answering approvals; NativeFor models it
// as ApprovesAll with writes and a shell. Cursor's Build turns its own sandbox off (--sandbox disabled)
// because it runs inside Farol's. The chat agent has a launch on Claude, Codex and Antigravity
// (HasChatLaunch, CHAT_AGENT_PROVIDERS; managedAiCommand refuses every other harness, by managedGitRefusal),
// so NativeFor is None elsewhere. Codex's chat agent runs codex exec, resumed by thread id: Plan is the
// read-only sandbox with features.shell_tool=false, as for a subagent; Build is a permission profile on
// Codex's :workspace (writes only in the checkout, its .git read-only) with .farol and the temp folders
// read-only and the network on, and approval_policy=never in both.
// Antigravity's chat agent runs over ACP (agy acp, shared/acp.ts, electron/acp-run.ts): Plan switches the
// session to agy's plan mode, and is refused when the session offers none; Farol answers each of its
// permission requests by acpPermissionPolicy: no in Plan, yes in Build, or the developer's answer with Ask
// first on. Its Build runs under Farol's confinement in the chat's own folder. OpenRouter is OpenCode or Pi.
//
// Every native setting approves every call it allows (ApprovesAll) except Antigravity's Plan, which asks
// and, headless, is answered no (Asks).
//
// Ask first (Claude, Build, with Farol's MCP server, for the chat agent or a Claude subagent) changes
// only the approval: permission mode default and Farol's permission tool, so Asks. NativeFor gives the
// wider ApprovesAll; Within does not depend on approval, so the theorems cover both.
//
// capabilities-properties.test.ts holds NativeFor as a table, reads the native settings each real launch
// builds (subagentCommand on every harness, managedAiCommand on Claude, both modes, Ask first on and
// off) and checks that they equal the table; that a Build launch's own confinement is the table's
// (Codex's workspace-write with no extra writable roots, or for the chat agent its :workspace profile
// with .farol read-only; Claude's sandbox with no unsandboxed retry),
// and every other harness needs Farol's (needsFarolSandbox); and that OMP's and Pi's tool lists and
// Claude's --tools hold nothing beyond reading, editing and the shell, plus web search (Claude, OMP) and
// web fetch (Claude). Which abilities beyond writes and the shell each launch has is FarolParity.dfy's.
//
// capabilities-properties.test.ts reads what each real launch allows (the CLI flags, tool lists and
// permission rules subagentCommand and managedAiCommand build) and checks the shell half of Rules
// against it, in both modes: for a subagent on every harness (OpenRouter on both CLIs), and for the
// chat agent on Claude, Codex and Antigravity, the harnesses managedAiCommand launches (it refuses every other, by
// managedGitRefusal). Edits are read only through the native settings (theorems 8 to 11, below), which
// NativeGivesTheRules ties to Rules' `edit`. The test checks that the code agrees with Rules
// and Grant for the shell; the lemmas are about Rules and Grant themselves, so together they say the
// shell follows rules that are uniform and fail closed. The test reads network
// only from the flags that close it (Codex's network_access=false, a read-only sandbox); it does not
// read Claude's sandbox settings, where Claude's network is decided. It also checks
// delegateRefusal's refusals against Grant, gitActionRefusal against GitRefused, and that the chat
// agent's shell admits git for R5.
//
// R5's conditions (theorems 5 to 7): fallback-properties.test.ts checks gitFallbackRefusal
// (shared/capabilities.ts), which FallbackAllowed models, against them. Nothing calls it yet: the
// classifier that maps a shell command to a Git action, and Git results that tell a failure from a
// refusal, a hook block or a hold, are not built, so in the running app R5 is a prompt rule only.
//
// GitRefused is FarolApproval.dfy's, over the twelve action kinds rather than three classes.
// prTargetRefusal (which pull request an action may touch, FarolPr.dfy's TargetRefused) applies on
// top of a Farol Git action and is not modelled here.
//
// Not covered, and a known gap: a fallback is not held to prTargetRefusal. gitFallbackRefusal
// applies only gitActionRefusal, so a gh fallback for create_pr, edit_pr, comment_pr or ci_log is
// not limited to the branch's own pull request or its jobs by the model or the code; only the
// prompt rule (GIT_FALLBACK_RULE) asks for it. The command classifier must also check the target.
//
// Assumed, not proved:
//   * Rules is a ceiling, not what every turn gets. The tool policy (shared/tool-policy.ts) picks a
//     focus per chat-agent turn: in Build, `inspect` and `answer` drop the shell and edits and only
//     `implement` or the full fallback keep them; in Plan, the `inspect` focus adds web fetch and
//     search, which Caps does not express (the model has no network). The focus never adds what
//     Rules withholds (no shell or edits in Plan) and depends on the turn, not the harness, except that it
//     does not narrow an Antigravity or Codex chat-agent turn, which has no tool list Farol passes: that
//     turn gets its mode's whole Rules.
//   * Every supported CLI has a read-only mode, which Plan runs use (subagentCommand), so Plan
//     needs no confinement. delegateRefusal never refuses Plan for confinement (the test checks
//     that); that this is safe rests on this assumption, which no test checks.
//   * Each native setting enforces what NativeFor says it does: the test checks that the launch passes
//     the setting, not that the CLI honours it. In particular Cursor's --mode=plan (under --force) and
//     Antigravity's --mode plan run no shell command and write nothing. For Antigravity this is the
//     weakest link: its docs give plan mode read-only tools, but if plan mode would run a command after
//     asking, only headless agy's own "no" to every question keeps the shell closed, which is a limit
//     resting on an approval answer (the CLI's, not Farol's) that NoFakedMode takes as given. For the
//     Antigravity chat agent the same holds of the ACP session's plan mode, and the "no" is Farol's
//     (acpPermissionPolicy); that agy's plan mode asks before any write or command, rather than running
//     it unasked, is assumed. In Build, agy's default mode is assumed to ask before each write or command
//     only as far as Ask first goes: the limit is Farol's confinement, not the answers.
//     OpenCode's deny rules hold under --auto (an `ask` rule would not), a --tools list is the whole
//     set of tools OMP and Pi offer, and Claude's --tools is the whole set of built-ins it offers.
//     Codex's chat-agent Build: its permission profile holds only when no loaded Codex config sets
//     sandbox_mode (Codex then uses its older settings instead). Farol refuses the run when a config file
//     it can find sets it (codexProfileRefusal, electron/codex-config.ts): the system config and managed
//     config, $CODEX_HOME's (read from the environment Codex is started with), and .codex/config.toml in
//     the chat's folder or above. A file that exists but cannot be read refuses too. The scan is textual,
//     not a TOML parse: outside whole-line comments, and after every \u and \U escape is decoded, any
//     occurrence of `sandbox_mode` refuses (bare, dotted, quoted or inline-table key, or the word inside a
//     string, so it refuses more than it must). Assumed from Codex's docs, not checked: that these are
//     every file Codex loads (a `-p` profile file is not passed), that a key in them is spelled with these
//     characters once escapes are decoded, and that :workspace keeps .git read-only.
//     The model takes the check's outcome as ChatBuildStarts' `profileHonoured`. That link is not in the
//     property tests: electron/codex-config.test.ts checks codexProfileRefusal (every key form, an
//     unreadable file, CODEX_HOME from the given environment), and agent-controller-git-policy.test.ts
//     that runAgent calls it before a Codex chat Build, with Codex's own environment, and starts nothing
//     when it refuses. That runAgent is the only way a chat-agent Codex Build starts is review only.
//   * Farol's confinement (subagent-sandbox.ts) holds a Build run on Cursor, OpenCode, OMP, Pi and
//     Antigravity, and every process it starts, to its folder; launchRefusal and delegateRefusal start
//     no such run without it (BuildFailsClosed, checked against delegateRefusal by the test). For the
//     Antigravity chat agent the folder is the chat's own (its checkout or worktree), with every other
//     checkout and the Git data protected (runAcpAgent in agent-controller.ts); launchRefusal refuses
//     its Build where Farol cannot confine.
//   * Tools from a developer's own CLI config (OpenCode MCP servers or plugins in Build, for one) are
//     outside NativeFor; in Build they run inside the same confinement.
//   * `confines` is true only when the launch really confines writes and the shell to the run's
//     folder: Claude and Codex by their own sandbox, every other CLI by Farol's (macOS only).
//   * That confinement also denies writes to .git and .farol inside the folder and leaves the
//     network open. The model has no paths and no network: R1's .git, .farol and network parts are
//     requirements on the launch, not theorems. Known violation: Claude's sandbox opens no domain
//     (sandbox.network.allowedDomains is empty), so Claude's Build shell has no network yet.
//   * A fallback Git write (commit, push) needs .git, which the confined shell may not write, so
//     Farol runs it outside that shell (README.md, "Open design point"). The model decides only
//     whether it may run.
//   * R2 (which harnesses run subagents) is not modelled here: FarolDelegate.dfy's RefusedExactly
//     decides when a call starts. `Cli` tells apart only what confinement depends on.
//   * Farol sees every git or gh command a shell runs and classifies it as one Git action kind or
//     Unsupported. A command that runs git through a script it does not see is outside the model.
//     R5's "no force push, reset or rebase" holds only if the classifier puts every such command
//     (including push --force and any history rewrite) in Unsupported; the model enforces it only
//     through `k != Unsupported`.
//   * The outcome reports the Farol Git action faithfully: Failed only for a tool error (git or the
//     GitHub API failed), never for a refusal, a hook block or a safety hold.
//   * `outstanding` is FarolMandatory.dfy's flag. A shell command is not a write tool: its writes
//     set the flag only through the tree snapshot (turnChangedFiles), so FarolMandatory.dfy's
//     assumption about a missing or oversized snapshot applies to them.

module FarolCapabilities {

  datatype Option<T> = None | Some(value: T)

  // ------------------------------------------------------------ capabilities

  datatype Mode = Plan | Build
  datatype Role = ChatAgent | Subagent

  datatype Caps = Caps(edit: bool, shell: bool, git: bool, delegate: bool)

  // The one rule set for a mode and role.
  function Rules(m: Mode, r: Role): Caps {
    Caps(m == Build, m == Build, r == ChatAgent, r == ChatAgent)
  }

  // What a launch grants. confines: the harness confines writes and the shell to the run's folder.
  function Grant(m: Mode, r: Role, confines: bool): Option<Caps> {
    if m == Build && !confines then None else Some(Rules(m, r))
  }

  // !needsFarolSandbox(provider) || canConfine, by the CLI Farol spawns (OpenRouter runs on
  // OpenCode or Pi, so on OtherCli): Claude and Codex by their own sandbox, every other CLI by Farol's.
  datatype Cli = Claude | Codex | OtherCli

  function Confines(cli: Cli, canConfine: bool): bool {
    cli == Claude || cli == Codex || canConfine
  }

  // ------------------------------------------------------------ Git fallback

  datatype GitKind =
    Status | Diff | Log | Show | Commit | Push
    | CreatePr | PrList | PrView | PrComments | CiLog | EditPr | CommentPr
    | IssueList | IssueView
    | Unsupported

  // isGitReadAction
  predicate IsRead(k: GitKind) {
    k == Status || k == Diff || k == Log || k == Show || k == PrView || k == PrComments || k == CiLog
    || k == PrList || k == IssueList || k == IssueView
  }

  // isGitHubAction: the pull request and issue actions, which gh does.
  predicate IsGitHub(k: GitKind) {
    k == CreatePr || k == PrView || k == PrComments || k == CiLog || k == EditPr || k == CommentPr
    || k == PrList || k == IssueList || k == IssueView
  }

  datatype GitRefusal = Off | NoTurn | PlanWrite | SharedCommit

  // gitActionRefusal (FarolApproval.dfy's GitRefused).
  function GitRefused(k: GitKind, enabled: bool, running: bool, plan: bool, shared: bool): Option<GitRefusal> {
    if !enabled then Some(Off)
    else if !running then Some(NoTurn)
    else if plan && !IsRead(k) then Some(PlanWrite)
    else if k == Commit && shared then Some(SharedCommit)
    else None
  }

  // How the Farol Git action for the same operation ended.
  datatype Outcome = Done | Refused | Blocked | Held | Failed | SignIn

  // outstanding: a change waits for validation (FarolMandatory.dfy's flag).
  datatype Turn = Turn(enabled: bool, running: bool, shared: bool, outstanding: bool)

  // gitFallbackRefusal(...) === undefined: when the chat agent may run a git or gh command itself (R5).
  predicate FallbackAllowed(m: Mode, r: Role, k: GitKind, o: Outcome, t: Turn) {
    r == ChatAgent && m == Build && k != Unsupported
    && GitRefused(k, t.enabled, t.running, m == Plan, t.shared).None?
    && (o == Failed || (o == SignIn && IsGitHub(k)))
    && (IsRead(k) || !t.outstanding)
  }

  // ------------------------------------------------------------ native settings

  // The CLI Farol spawns. OpenRouter runs on HOpenCode or HPi.
  datatype Harness = HClaude | HCodex | HCursor | HOpenCode | HOmp | HPi | HAntigravity

  function CliOf(h: Harness): Cli {
    match h
    case HClaude => Claude
    case HCodex => Codex
    case _ => OtherCli
  }

  // Who holds a run's writes and shell to its folder.
  datatype Confiner = Unconfined | OwnSandbox | FarolSandbox

  // Asks: a tool call the setting does not allow outright waits for an answer (Farol's approval tool;
  // headless agy, which has no one to ask, answers no). ApprovesAll: every call the setting allows runs
  // without asking (approval_policy=never, --force, --auto, --auto-approve,
  // --dangerously-skip-permissions, permission mode dontAsk or plan, Pi's no prompts at all).
  datatype Approval = Asks | ApprovesAll

  // What a provider's own setting enforces: whether the run can write files, has a shell, who confines
  // them to its folder, and whether it asks before tools.
  datatype Native = Native(write: bool, shell: bool, confine: Confiner, approval: Approval)

  // The harnesses the chat agent runs on (CHAT_AGENT_PROVIDERS): managedAiCommand refuses every other, by
  // managedGitRefusal.
  predicate HasChatLaunch(h: Harness) {
    h == HClaude || h == HCodex || h == HAntigravity
  }

  // The harnesses the chat picker offers (chatPickerProviders), listed apart from HasChatLaunch.
  predicate ChatOffered(h: Harness) {
    h == HClaude || h == HCodex || h == HAntigravity
  }

  // The native settings each launch passes, by harness, mode and role. None: Farol has no launch for it.
  function NativeFor(h: Harness, m: Mode, r: Role): Option<Native> {
    if r == ChatAgent && !HasChatLaunch(h) then None
    else match h
      // Plan: --permission-mode plan, --tools without Bash or edit tools. Build: --tools with Edit, Write,
      // NotebookEdit and Bash, permission mode dontAsk, Bash in Claude Code's sandbox, --restricted.
      case HClaude => Some(Native(m == Build, m == Build, OwnSandbox, ApprovesAll))
      // Plan: --sandbox read-only (sandbox_mode on resume) and features.shell_tool=false. Build: a subagent
      // --sandbox workspace-write with no writable_roots or temp folders; the chat agent the :workspace
      // profile with .farol and the temp folders read-only. Both: approval_policy=never.
      case HCodex => Some(Native(m == Build, m == Build, OwnSandbox, ApprovesAll))
      // Plan: --mode=plan. Build: --sandbox disabled. Both: --force.
      case HCursor => Some(Native(m == Build, m == Build, Unconfined, ApprovesAll))
      // Plan: --agent plan with every tool but reading files and the web denied, the shell too. Build: the
      // build agent, no rule. Both: --auto.
      case HOpenCode => Some(Native(m == Build, m == Build, Unconfined, ApprovesAll))
      // Plan: --tools read,glob,grep,lsp,web_search. Build: adds edit,write,notebook,bash. Both: --auto-approve.
      case HOmp => Some(Native(m == Build, m == Build, Unconfined, ApprovesAll))
      // Plan: --tools read,grep,find,ls. Build: adds edit,write,bash. Pi never asks.
      case HPi => Some(Native(m == Build, m == Build, Unconfined, ApprovesAll))
      // Subagent: Plan --mode plan, which headless agy holds by denying what it would ask about; Build
      // --dangerously-skip-permissions, no --sandbox. Chat agent (agy acp): Plan is the session's plan mode,
      // and Farol answers every permission request no; in Build Farol answers yes (or asks the developer).
      case HAntigravity => Some(Native(m == Build, m == Build, Unconfined, if m == Build then ApprovesAll else Asks))
  }

  // How a harness's own setting answers tool calls: Antigravity's Plan is the only one that asks.
  function OwnApproval(h: Harness, m: Mode): Approval {
    if h == HAntigravity && m == Plan then Asks else ApprovesAll
  }

  // Who confines a harness's own setting: Claude and Codex by their own sandbox, every other CLI not at all.
  function OwnConfiner(h: Harness): Confiner {
    if h == HClaude || h == HCodex then OwnSandbox else Unconfined
  }

  // What Farol runs: the native setting, with Farol's confinement added where it writes or has a shell and
  // the provider does not confine it; refused (None) where Farol cannot confine it or has no launch.
  function Launch(h: Harness, m: Mode, r: Role, canConfine: bool): Option<Native> {
    match NativeFor(h, m, r)
    case None => None
    case Some(n) =>
      if (n.write || n.shell) && n.confine == Unconfined then
        (if canConfine then Some(n.(confine := FarolSandbox)) else None)
      else Some(n)
  }

  // A native setting allows no more than the caps: no write or shell they withhold, and any write or
  // shell held to the run's folder. Whether it asks plays no part.
  predicate Within(n: Native, c: Caps) {
    (n.write ==> c.edit) && (n.shell ==> c.shell) && ((n.write || n.shell) ==> n.confine != Unconfined)
  }

  // NativeFor in closed form, proved case by case so the theorems below need no case split on h.
  lemma NativeShape(h: Harness, m: Mode, r: Role)
    ensures NativeFor(h, m, r) ==
      (if r == ChatAgent && !HasChatLaunch(h) then None
       else Some(Native(m == Build, m == Build, OwnConfiner(h), OwnApproval(h, m))))
  {
    if r == ChatAgent && !HasChatLaunch(h) {
      assert NativeFor(h, m, r) == None;
    } else {
      match h {
        case HClaude => assert NativeFor(h, m, r) == Some(Native(m == Build, m == Build, OwnSandbox, ApprovesAll));
        case HCodex => assert NativeFor(h, m, r) == Some(Native(m == Build, m == Build, OwnSandbox, ApprovesAll));
        case HCursor => assert NativeFor(h, m, r) == Some(Native(m == Build, m == Build, Unconfined, ApprovesAll));
        case HOpenCode => assert NativeFor(h, m, r) == Some(Native(m == Build, m == Build, Unconfined, ApprovesAll));
        case HOmp => assert NativeFor(h, m, r) == Some(Native(m == Build, m == Build, Unconfined, ApprovesAll));
        case HPi => assert NativeFor(h, m, r) == Some(Native(m == Build, m == Build, Unconfined, ApprovesAll));
        case HAntigravity =>
          assert NativeFor(h, m, r) == Some(Native(m == Build, m == Build, Unconfined, if m == Build then ApprovesAll else Asks));
      }
    }
  }

  // Launch in closed form, from NativeShape.
  lemma LaunchShape(h: Harness, m: Mode, r: Role, canConfine: bool)
    ensures Launch(h, m, r, canConfine) ==
      (if r == ChatAgent && !HasChatLaunch(h) then None
       else if m == Plan then Some(Native(false, false, OwnConfiner(h), OwnApproval(h, Plan)))
       else if OwnConfiner(h) == OwnSandbox then Some(Native(true, true, OwnSandbox, ApprovesAll))
       else if canConfine then Some(Native(true, true, FarolSandbox, ApprovesAll))
       else None)
  {
    NativeShape(h, m, r);
    if r == ChatAgent && !HasChatLaunch(h) {
      assert NativeFor(h, m, r) == None;
    } else {
      var n := Native(m == Build, m == Build, OwnConfiner(h), OwnApproval(h, m));
      assert NativeFor(h, m, r) == Some(n);
      if m == Plan {
        assert !n.write && !n.shell;
        assert Launch(h, m, r, canConfine) == Some(n);
      } else if OwnConfiner(h) == OwnSandbox {
        assert OwnApproval(h, m) == ApprovesAll;
        assert n.confine != Unconfined;
        assert Launch(h, m, r, canConfine) == Some(n);
      } else {
        assert OwnApproval(h, m) == ApprovesAll;
        assert n.write && n.confine == Unconfined;
        assert canConfine ==> Launch(h, m, r, canConfine) == Some(n.(confine := FarolSandbox));
        assert !canConfine ==> Launch(h, m, r, canConfine) == None;
      }
    }
  }

  // ---------------------------------------------------------------- THEOREMS

  // 1. A run gets its mode and role's rules, or is refused; Plan is never refused.
  lemma UniformOrRefused(m: Mode, r: Role, confines: bool)
    ensures Grant(m, r, confines) == None || Grant(m, r, confines) == Some(Rules(m, r))
    ensures m == Plan ==> Grant(m, r, confines) == Some(Rules(m, r))
  {
  }

  // 2. Two harnesses that both run a request give it the same rules.
  lemma SameRulesOnEveryHarness(m: Mode, r: Role, a: Cli, b: Cli, canConfine: bool)
    requires Grant(m, r, Confines(a, canConfine)).Some? && Grant(m, r, Confines(b, canConfine)).Some?
    ensures Grant(m, r, Confines(a, canConfine)) == Grant(m, r, Confines(b, canConfine))
  {
  }

  // 3. Build on a harness that cannot confine is refused; a granted edit or shell is confined.
  lemma BuildFailsClosed(m: Mode, r: Role, confines: bool)
    ensures m == Build && !confines ==> Grant(m, r, confines) == None
    ensures Grant(m, r, confines).Some? && (Grant(m, r, confines).value.edit || Grant(m, r, confines).value.shell)
            ==> confines
  {
  }

  // 4. The shell and edits are Build's; Git and delegation are the chat agent's.
  lemma ShellOnlyInBuild(m: Mode, r: Role)
    ensures Rules(m, r).shell <==> m == Build
    ensures Rules(m, r).edit <==> m == Build
  {
  }

  lemma GitOnlyForChatAgent(m: Mode, r: Role)
    ensures Rules(m, r).git <==> r == ChatAgent
    ensures Rules(m, r).delegate <==> r == ChatAgent
  {
  }

  // 5. A fallback follows a tool failure only; a sign-in fallback is for a pull request action.
  lemma FallbackOnlyAfterFailure(m: Mode, r: Role, k: GitKind, o: Outcome, t: Turn)
    ensures o == Done || o == Refused || o == Blocked || o == Held ==> !FallbackAllowed(m, r, k, o, t)
    ensures FallbackAllowed(m, r, k, o, t) && o == SignIn ==> IsGitHub(k)
  {
  }

  // 6. A fallback runs only what the Git action would have been allowed to, for the chat agent in Build.
  lemma FallbackNoWiderThanAction(m: Mode, r: Role, k: GitKind, o: Outcome, t: Turn)
    requires FallbackAllowed(m, r, k, o, t)
    ensures r == ChatAgent && m == Build && k != Unsupported
    ensures GitRefused(k, t.enabled, t.running, false, t.shared).None?
    ensures Rules(m, r).git && Rules(m, r).shell
  {
  }

  // 7. A fallback write never runs while a change waits for validation.
  lemma FallbackKeepsGate(m: Mode, r: Role, k: GitKind, o: Outcome, t: Turn)
    requires FallbackAllowed(m, r, k, o, t) && !IsRead(k)
    ensures !t.outstanding
  {
  }

  // 8. In Plan, every harness's native setting allows no write and no shell, so Plan needs no
  //    confinement: Farol runs the native setting as it is.
  lemma {:isolate_assertions} PlanNeverWrites(h: Harness, r: Role, canConfine: bool)
    ensures NativeFor(h, Plan, r).Some? ==> !NativeFor(h, Plan, r).value.write && !NativeFor(h, Plan, r).value.shell
    ensures Launch(h, Plan, r, canConfine) == NativeFor(h, Plan, r)
  {
    NativeShape(h, Plan, r);
    LaunchShape(h, Plan, r, canConfine);
    if r == ChatAgent && !HasChatLaunch(h) {
      assert NativeFor(h, Plan, r) == None;
      assert Launch(h, Plan, r, canConfine) == None;
    } else {
      var n := Native(false, false, OwnConfiner(h), OwnApproval(h, Plan));
      assert NativeFor(h, Plan, r) == Some(n);
      assert Launch(h, Plan, r, canConfine) == Some(n);
    }
  }

  // 9. In Build, what Farol runs never allows more than Rules: writes and the shell are held to the run's
  //    folder, by the provider's own sandbox (Claude, Codex) or by Farol's (every other CLI). It runs
  //    exactly when Grant does (for a harness that has a launch for the role), so it fails closed as
  //    BuildFailsClosed says.
  lemma {:isolate_assertions} BuildWithinCeiling(h: Harness, r: Role, canConfine: bool)
    ensures Launch(h, Build, r, canConfine).Some? ==> Within(Launch(h, Build, r, canConfine).value, Rules(Build, r))
    ensures Launch(h, Build, r, canConfine).Some? ==>
              Launch(h, Build, r, canConfine).value.confine == (if CliOf(h) == OtherCli then FarolSandbox else OwnSandbox)
    ensures Launch(h, Build, r, canConfine).Some? <==>
              NativeFor(h, Build, r).Some? && Grant(Build, r, Confines(CliOf(h), canConfine)).Some?
  {
    NativeShape(h, Build, r);
    LaunchShape(h, Build, r, canConfine);
    var rules := Rules(Build, r);
    assert rules.edit && rules.shell;
    assert OwnConfiner(h) == OwnSandbox <==> CliOf(h) != OtherCli;
    assert Confines(CliOf(h), canConfine) <==> CliOf(h) != OtherCli || canConfine;
    assert Grant(Build, r, Confines(CliOf(h), canConfine)).Some? <==> Confines(CliOf(h), canConfine);
    if r == ChatAgent && !HasChatLaunch(h) {
      assert NativeFor(h, Build, r) == None;
      assert Launch(h, Build, r, canConfine) == None;
    } else if CliOf(h) != OtherCli {
      var n := Native(true, true, OwnSandbox, ApprovesAll);
      assert Launch(h, Build, r, canConfine) == Some(n);
      assert Within(n, rules);
    } else if canConfine {
      var n := Native(true, true, FarolSandbox, ApprovesAll);
      assert Launch(h, Build, r, canConfine) == Some(n);
      assert Within(n, rules);
    } else {
      assert Launch(h, Build, r, canConfine) == None;
      assert !Confines(CliOf(h), canConfine);
    }
  }

  // 10. No faked mode. A harness with no native setting for a mode and role is refused. What Farol runs
  //     stays within Rules even when every call is approved, so no limit rests on how an approval is
  //     answered. Where a run approves every call and can write or run commands, that is Build's declared
  //     full access, held to the run's folder by a sandbox.
  lemma {:isolate_assertions} NoFakedMode(h: Harness, m: Mode, r: Role, canConfine: bool)
    ensures NativeFor(h, m, r).None? ==> Launch(h, m, r, canConfine).None?
    ensures Launch(h, m, r, canConfine).Some? ==>
              Within(Launch(h, m, r, canConfine).value.(approval := ApprovesAll), Rules(m, r))
    ensures Launch(h, m, r, canConfine).Some? && Launch(h, m, r, canConfine).value.approval == ApprovesAll
            && (Launch(h, m, r, canConfine).value.write || Launch(h, m, r, canConfine).value.shell)
            ==> m == Build && Launch(h, m, r, canConfine).value.confine != Unconfined
  {
    NativeShape(h, m, r);
    LaunchShape(h, m, r, canConfine);
    match Launch(h, m, r, canConfine) {
      case None =>
      case Some(n) =>
        assert NativeFor(h, m, r).Some?;
        if m == Plan {
          PlanNeverWrites(h, r, canConfine);
          assert n == Native(false, false, OwnConfiner(h), OwnApproval(h, Plan));
          assert Within(n.(approval := ApprovesAll), Rules(m, r));
        } else {
          BuildWithinCeiling(h, r, canConfine);
          assert Within(n, Rules(m, r));
          assert n.(approval := ApprovesAll).confine == n.confine;
          assert Within(n.(approval := ApprovesAll), Rules(m, r));
        }
    }
  }

  // 11. A native setting gives exactly its mode's rules for writes and the shell, never fewer: a harness
  //     does not narrow them either (R3).
  lemma {:isolate_assertions} NativeGivesTheRules(h: Harness, m: Mode, r: Role)
    ensures NativeFor(h, m, r).Some? ==>
              NativeFor(h, m, r).value.write == Rules(m, r).edit && NativeFor(h, m, r).value.shell == Rules(m, r).shell
  {
    NativeShape(h, m, r);
    if NativeFor(h, m, r).Some? {
      assert NativeFor(h, m, r).value == Native(m == Build, m == Build, OwnConfiner(h), OwnApproval(h, m));
      assert Rules(m, r).edit == (m == Build) && Rules(m, r).shell == (m == Build);
    }
  }

  // When the chat agent's Build starts (launchRefusal, and codexProfileRefusal for Codex): its confinement
  // exists. Codex's is a permission profile, honoured only when no loaded Codex config sets sandbox_mode.
  predicate ChatBuildStarts(h: Harness, canConfine: bool, profileHonoured: bool) {
    if h == HCodex then profileHonoured else OwnConfiner(h) == OwnSandbox || canConfine
  }

  // 12. Every harness the chat picker offers opens as the chat agent: Plan always, Build when
  //     ChatBuildStarts. What starts is always a Launch, so within Rules (BuildWithinCeiling).
  lemma OfferedOpensInChat(h: Harness, m: Mode, canConfine: bool, profileHonoured: bool)
    requires ChatOffered(h)
    ensures HasChatLaunch(h)
    ensures m == Plan ==> Launch(h, m, ChatAgent, canConfine).Some?
    ensures m == Build && ChatBuildStarts(h, canConfine, profileHonoured) ==> Launch(h, m, ChatAgent, canConfine).Some?
  {
    LaunchShape(h, m, ChatAgent, canConfine);
  }
}
