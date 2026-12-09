// What a managed Chat run may do, the same on every harness: the rules Farol's launches and Git
// policy must follow (managedAiCommand, subagentCommand, managedToolRefusal in shared/ai.ts;
// delegateRefusal in shared/delegate-policy.ts; gitActionRefusal in shared/git-action.ts).
//
// These are the rules the code must meet, not a description of the code as it is. Where the code
// breaks one, capabilities-properties.test.ts fails (see "Managed Chat capabilities" in README.md):
//   R1 Shell: in Build, the chat agent and every subagent may run shell commands, confined to
//      the run's folder (never .git or .farol), with network. Plan has no shell.
//   R2 Subagents run on every supported harness (not modelled here; see the assumptions).
//   R3 One rule set per mode and role on every harness. A harness can only refuse a run (in
//      Build, when it cannot confine it); it never widens or narrows the rules.
//   R4 Git: only the chat agent uses Git, through Farol's Git actions (FarolApproval.dfy's
//      GitRefused). Subagents never do; the chat agent commits their merged work.
//   R5 git and gh are a fallback for the chat agent in Build: only after the Farol Git action for
//      the same operation failed, or (gh, for a pull request) Farol had no GitHub sign-in. Never
//      after it was refused, a hook blocked it, or it held on purpose (branch moved, files changed
//      after validation, turn stopped). Only the seven operations a Git action does, under the
//      same refusals, and a write only when no change is waiting for validation.
//
// What is proved (see the THEOREMS section at the end):
//   1. UniformOrRefused: a run gets its mode and role's rules or is refused; Plan is never refused.
//   2. SameRulesOnEveryHarness: two harnesses that both run a request give it the same rules.
//   3. BuildFailsClosed: in Build, a harness that cannot confine is refused, so a granted edit or
//      shell is always confined.
//   4. ShellOnlyInBuild and GitOnlyForChatAgent: who gets the shell, edits, Git and delegation.
//   5. FallbackOnlyAfterFailure: no fallback after a Git action succeeded, was refused, was
//      blocked by a hook or held; a sign-in fallback is only for a pull request (the operation gh
//      does; the model does not tell git from gh).
//   6. FallbackNoWiderThanAction: a fallback runs only what the Git action itself would have been
//      allowed to run, for the chat agent in Build.
//   7. FallbackKeepsGate: a fallback write never runs while a change waits for validation.
//
// capabilities-properties.test.ts reads what each real launch allows (the CLI flags, tool lists and
// permission rules subagentCommand and managedAiCommand build) and checks it against Rules for
// every harness (OpenRouter on both CLIs) in both modes: shell exactly in Build, with network.
// Agreeing with Rules on every harness is theorems 1, 2 and 4 for the shell. It checks
// delegateRefusal against BuildFailsClosed and UniformOrRefused, gitActionRefusal against
// GitRefused (theorem 4 for Git), and that the chat agent's shell admits git for R5.
//
// Not testable until the code exists: R5's conditions (theorems 5 to 7) need a classifier for the
// git and gh commands a shell runs, and Git results that tell a failure from a refusal, a hook
// block or a hold. FallbackAllowed is the rule that classifier must follow.
//
// GitRefused is FarolApproval.dfy's, over the seven action kinds rather than three classes.
//
// Assumed, not proved:
//   * Every supported CLI has a read-only mode, which Plan runs use (subagentCommand), so Plan
//     needs no confinement.
//   * `confines` is true only when the launch really confines writes and the shell to the run's
//     folder: Claude and Codex by their own sandbox, every other CLI by Farol's (macOS only).
//   * That confinement also denies writes to .git and .farol inside the folder and leaves the
//     network open. The model has no paths and no network: R1's .git, .farol and network parts are
//     requirements on the launch, not theorems.
//   * A fallback Git write (commit, push) needs .git, which the confined shell may not write, so
//     Farol runs it outside that shell (README.md, "Open design point"). The model decides only
//     whether it may run.
//   * R2 (which harnesses run subagents) is not modelled here: FarolDelegate.dfy's RefusedExactly
//     decides when a call starts. `Cli` tells apart only what confinement depends on.
//   * Farol sees every git or gh command a shell runs and classifies it as one Git action kind or
//     Unsupported. A command that runs git through a script it does not see is outside the model.
//   * The outcome reports the Farol Git action faithfully: Failed only for a tool error (git or the
//     GitHub API failed), never for a refusal, a hook block or a safety hold.
//   * `outstanding` is FarolMandatory.dfy's flag; a shell command counts as a write that sets it.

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

  datatype GitKind = Status | Diff | Log | Show | Commit | Push | CreatePr | Unsupported

  predicate IsRead(k: GitKind) { k == Status || k == Diff || k == Log || k == Show }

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

  // When the chat agent may run a git or gh command itself (R5); no code decides this yet.
  predicate FallbackAllowed(m: Mode, r: Role, k: GitKind, o: Outcome, t: Turn) {
    r == ChatAgent && m == Build && k != Unsupported
    && GitRefused(k, t.enabled, t.running, m == Plan, t.shared).None?
    && (o == Failed || (o == SignIn && k == CreatePr))
    && (IsRead(k) || !t.outstanding)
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

  // 5. A fallback follows a tool failure only; a sign-in fallback is for a pull request.
  lemma FallbackOnlyAfterFailure(m: Mode, r: Role, k: GitKind, o: Outcome, t: Turn)
    ensures o == Done || o == Refused || o == Blocked || o == Held ==> !FallbackAllowed(m, r, k, o, t)
    ensures FallbackAllowed(m, r, k, o, t) && o == SignIn ==> k == CreatePr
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
}
