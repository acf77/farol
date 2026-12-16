# Farol

A desktop terminal workspace with runnable pipelines. Open a project folder, get
shell tabs backed by your machine's own default shell, and run named pipelines
whose steps are real commands — or prompts handed to Claude, Codex, Cursor,
OpenCode, or OMP — streaming into their own tab.

Implemented from the `Farol.dc.html` design spec in the
[Farol App Design Spec](https://claude.ai/design/p/e5f280c0-b106-4b8d-b38c-a92c4f18a3bb)
Claude Design project.

## Running it

```bash
bun install     # also rebuilds node-pty against Electron's ABI
bun run dev     # dev build with HMR for the renderer
bun run build   # production build into out/
bun start       # alias for electron-vite preview
bun run dist         # Mac .dmg + .zip into dist/, publish local update feed
bun run install:app  # same, then replace /Applications/Farol.app
bun run test         # unit tests for the terminal parser
bun run typecheck
```

After the first install, new builds do not need another DMG. `bun run dist` writes the
update into `~/.farol/updates`; the running app notices and offers **Restart to
update** (or Farol → Check for Updates…). Quit and relaunch once if you are
still on the original 0.1.0 build — that version cannot self-update.

**Upgrading from BuildFlow:** the rename changed the app id, bundle name, and
update feed (`~/.buildflow/updates` → `~/.farol/updates`). An installed
BuildFlow build cannot self-update to Farol — run `bun run install:app` (or
open the DMG and drag Farol into Applications). `install:app` also removes
`/Applications/BuildFlow.app` if it is still present. Opening a project in Farol
migrates `.buildflow/pipelines.json` into `.farol/` and replaces the old
`buildflow` MCP entry with `farol`. Recents and the last workspace layout are
copied once from the old Application Support folder (`BuildFlow` / `buildflow`)
into Farol's userData when those files are not already present.

To install the packaged app the first time, open the DMG in `dist/` and drag
Farol into Applications, or run `bun run install:app`. The build is ad-hoc
signed; on first launch, right-click the app and choose Open.

## How it works

```
electron/
  main.ts      window, application menu, IPC
  shell.ts     raw PTYs for shell panes, forwarded to xterm.js
  session.ts   scripted shell session used by pipeline steps
  git.ts       branch info, checkout, HEAD watching
  runner.ts    pipeline execution, streamed as events
  store.ts     pipelines on disk, recents, last workspace
  preload.ts   the contextBridge API surface
shared/types.ts   contract shared by main, preload and renderer
src/
  App.tsx      state: tabs, panes, runs per branch
  layout.ts    pane split tree and geometry (tested)
  workspace-layout.ts  how Chat / Code / Terminal are split (tested)
  ansi.ts      parser for pipeline step output (tested)
  components/  Toolbar, TabStrip, PaneGrid, XtermPane, LogPane, Sidebar…
```

### Shell panes are real terminals

Each pane runs your default shell (`$SHELL`, falling back to the passwd entry)
as an interactive login shell on a PTY, wired to **xterm.js** — the same
terminal emulator VS Code and Hyper embed. Farol does not interpret the
byte stream at all, so a pane behaves like a window of your own terminal:

- your prompt, your theme, your aliases, your PATH — `.zprofile` and `.zshrc`
  are sourced exactly once per pane;
- full-screen programs work, because xterm gives them a real screen buffer with
  an alternate screen, cursor addressing and scroll regions — an interactive
  agent, `vim`, `less`, `htop` all render properly;
- keystrokes, Ctrl-C, mouse reporting and resize go straight through.

Panes report their directory via OSC 7 when the shell emits it, which is what
the title bar shows after a `cd`.

### Splits

A tab holds a binary tree of panes (`src/layout.ts`, pure and unit-tested).
`⌘D` splits the focused pane to the right, `⇧⌘D` splits it downwards, and each
new pane gets its own shell starting in the same directory. Drag the divider
between panes to resize (clamped to 15–85%); `⇧⌘W` closes a pane, and closing
the last one closes the tab. Once a tab is split, panes get a title bar and the
focused pane is outlined.

### Splitting the workspace

The toolbar's **Split** menu splits the focused panel — Chat, Code or
Terminal — right or down with either of the others. A panel that is already
showing moves beside the focused one instead of being duplicated, and **Close
panel** hands its space to its sibling. Drag a divider to resize. With Chat or
Code focused, `⌘D` / `⇧⌘D` splits beside the next panel not on screen (Terminal
first); with a shell focused it still splits the shell. The arrangement is kept
across restarts (`src/workspace-layout.ts`, pure and unit-tested).

### Branches

When the project is a git repository the status bar shows the current branch,
kept in step with a watch on `.git/HEAD`. Parallel branch work lives in the
**Projects** rail: each open folder is a checkout, and same-repo worktrees nest
under one repo group. The branch icon on a group (or the status-bar branch)
opens another branch as its own project via a git worktree — a sibling folder —
so an agent already working here is not disrupted. Type a name in the dialog to
create a new branch that way. If git refuses (uncommitted changes) the message
is shown rather than swallowed.

Runs are tracked **per branch**. A pipeline that passed on `main` shows as
"Not run on feature/x" after you switch, with the earlier result listed under
"Other branches", and each run tab is tagged with the branch it ran on — amber
once the checkout has moved on.

### Pipelines

A pipeline is a named list of steps, each either `SHELL` (a command) or `AI` (a
prompt). Runs are sequential and a failing step short-circuits the rest, which
are marked skipped. Output streams into a tab named after the pipeline; closing
that tab stops watching without cancelling the run.

- **Shell steps** run through one persistent session in the focused pane's
  directory — a login shell driven by a sentinel prompt, so each step reports a
  real exit code while sharing the environment you'd have by hand. On a worktree
  tab, that's the worktree, not the original checkout.
- **AI steps** shell out to the CLI chosen on the step — Claude (`claude -p`),
  Codex (`codex exec`), Cursor (`agent -p`), OpenCode (`opencode run`), OMP
  (`omp -p`), or OpenRouter (OpenCode or pi plus a saved key) — and are handed the
  run's output so far as context. If that CLI isn't on PATH the step fails with
  a note saying so.

- **GitHub sign-in** — open the account menu, choose **Sign in with GitHub**
  and enter the code on GitHub. The menu checks the board and PR target
  (`upstream` when present). Choose **Install Farol** for your own account or
  **Request access** to continue on GitHub for an organization. An organization
  owner may need to approve. For another person's repository, ask the owner to
  install Farol. Use **Manage repository access** to change the selection.
  For forks, include the repository you push to as well.

  Desktop builds with remote pipelines disabled use a GitHub App directly.
  Sign in again after upgrading from the old OAuth App. Farol stores the
  expiring user and refresh tokens together in encrypted desktop storage.
  Signing out removes the local credentials. To revoke authorization at GitHub,
  choose **Review GitHub authorization** and revoke Farol under Authorized GitHub Apps.
  Separately configured Git and CLI credentials can still provide access outside
  the installation, including through Farol's existing Git and PR fallbacks.

  **Build setup** — [register a GitHub App](https://github.com/settings/apps/new)
  with **Enable Device Flow** and **Expire user authorization tokens** enabled.
  Disable webhooks if this app only serves the desktop. Allow installation on
  other accounts for a public distribution. Grant repository read/write access
  to Issues, Pull requests and Contents, and read access to Metadata, Checks,
  Actions and Commit statuses. Repository selection and the user's own permissions
  both limit access. No app private key, client secret or installation token
  belongs in the build.

  In `app/.env.local`, set `MAIN_VITE_GITHUB_CLIENT_ID` to the public client ID
  and `MAIN_VITE_GITHUB_APP_SLUG` to the name after `github.com/apps/` in the
  app's public URL. Restart the dev server. For release builds use the repository
  Actions variables `FAROL_GITHUB_CLIENT_ID` and `FAROL_GITHUB_APP_SLUG` (GitHub
  refuses variable names that start with `GITHUB_`); the release build fails without them. The desktop process
  also reads the two `MAIN_VITE_` variables at launch if unset at build time.

- **Remote pipelines** — set *Runs on* to *Remote* in the pipeline editor and the
  shell steps run in a fresh, non-persistent sandbox on the Farol service instead
  of on this machine. The sandbox gets a snapshot of the current checkout:
  tracked files plus untracked files that Git does not ignore, so uncommitted
  work is included, while ignored files and secret-looking paths (`.env`, keys)
  stay behind. Nothing is copied back — a remote run reports results and never
  changes local files. AI steps still run here, where the agent CLIs are signed
  in. Runs, cancellation, run tabs, MCP and Chat behave as for local pipelines,
  and the sandbox is stopped when the run ends, fails, or is cancelled. Sign in
  with GitHub from the account avatar at the top right; that is the only setup.
  The service address is built into the app (`electron/service-url.ts`; override
  it at build time with `MAIN_VITE_FAROL_SERVICE_URL`), and sandbox credentials
  live on the service.

- **Git steps** — a *Git* step runs one fixed git command on this machine; there is
  no shell text. Pick an op (`diff`, `diff-stat`, `log`, `status`, `changed-files`),
  an optional ref to compare with (default `HEAD`) and optional paths or globs. The
  result is the step's `${name}` for later steps and is written to
  `.farol/git/<pipeline id>/<name>.patch` (`.txt` for other ops; `<name>` is the output name, else the
  step id; a shell step reads the file as `${name_file}`; a step command with every `${name}` expanded stays under about 120 KB, so large values share the room and end with a note when cut, while the file holds all; a command that is over the limit before any value is added fails; each git step in a pipeline needs its own name). Unlike `${name}` in a shell word, the file has no size limit. That
  folder ignores itself, so git never lists it. In a remote pipeline the git steps run
  first, before the sandbox opens, and their files are added to the snapshot, so a
  shell step can read them; for this a git step may not wait on a shell or AI step. The
  run service does not run git steps. In a remote pipeline a `diff` step leaves out the files that the snapshot also withholds (`.env`, keys, and similar), so their contents never reach the sandbox.

- **Run service** — to start the same sandbox runs from a web or mobile app, deploy
  the standalone service in [`service/`](service/README.md). Clients upload a project
  snapshot with a GitHub session or an API key; it streams output and returns a
  JSON result.

**Settings** (toolbar gear, File menu, or ⌘,) has two tabs. *General* picks the
agent that new chats start with and that failed steps are handed to. *Models*
sets each CLI's default `--model` — leave one on *Default* to let that CLI
decide — and holds the OpenRouter config: paste an API key, which Farol
encrypts locally, and Settings fetches tool-capable models from OpenRouter’s
catalog and pins a short recommended set for Chat and pipeline pickers.
*Runs through* picks the CLI OpenRouter drives — OpenCode (the default) or
upstream [pi](https://github.com/badlogic/pi-mono) (`npm i -g @mariozechner/pi-coding-agent`);
both take the same `openrouter/<slug>` model ids, so pins carry over. The key
is injected as `OPENROUTER_API_KEY` only into Farol-spawned OpenCode and
OpenRouter processes — not into regular shell panes, and not into either CLI’s
own auth file.

The editor is a node canvas. Steps are nodes you drag into position; wires
between them declare order, dragged from the port on one node's bottom edge to
the port on another's top. Middle-drag or hold space to pan, Cmd-scroll to
zoom. Selecting a node opens an inspector: step type, name, the command or (for
AI steps) a provider picker and a multi-line prompt field, and a **Gate**
toggle that decides whether a failure here skips everything downstream. The
detail pane in the sidebar shows the resulting order, annotated with what each
step did on the last run: `then` between steps, `and` where two run off the
same parent, `skipped` under the one that failed.

Pipelines are stored in the project itself, at `.farol/pipelines.json`, so
they can be committed and shared. A project without one is seeded with the four
starter pipelines from the design spec.

### Agent sessions

Open Chat from the toolbar, or **New agent terminal** from the command palette (⌘K):

- **Chat — enforced** runs the coding CLI through Farol's managed harness.
  The agent receives the current pipeline catalog and selects relevant
  pipelines when it finishes a code change (or `[]` when it changed nothing).
  Farol runs every selection directly; failures are fed into another repair
  turn, and the task is only marked complete after all selected pipelines pass
  — or immediately when none were selected. This does not depend on the
  provider granting its CLI permission to call Farol's MCP tools. Assistant
  replies can include Mermaid diagrams in fenced `mermaid` blocks; Chat
  renders them in place so a plan and the later change can be read as steps.
- **Terminal — MCP** opens Claude, Codex, Cursor, OpenCode, or OMP interactively in a
  real terminal. The Farol MCP server is available to list and run
  pipelines, but tool use is controlled by that external CLI and is therefore
  not enforced. Open Terminal from a Chat tab to place both side by side.

### Shortcuts

`⌘T` new tab · `⌘D` split right · `⇧⌘D` split down · `⌘W` close tab ·
`⇧⌘W` close pane · `⌘1–9` jump to tab · `⌘O` open project. Everything else —
`⌃C`, history, completion — is handled by the shell itself, as it should be.

The window is frameless; the traffic lights in the toolbar are wired to close,
minimise and zoom.

Closing the app remembers the last project, its shell tabs (including worktree
tabs), and how those tabs were split. Reopening restores that layout; shells
start fresh in the same directories. **Close Project** forgets which folder to
reopen, but keeps that project's layout for the next time you open it.
