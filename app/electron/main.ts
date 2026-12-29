import { scanAgents } from './agent-scan'
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, protocol, shell as electronShell } from 'electron'
import path from 'path'
import fs from 'fs'
import type {
  AppSettings,
  GitActionEvent,
  Pipeline,
  RunEvent,
  ShellCwd,
  ShellActivity,
  ShellData,
  ShellExit,
  Project
} from '../shared/types'
import { ShellManager } from './shell'
import { HeadWatcher, currentBranch, info as gitInfo, ownWorktreePaths, pipelineStoreRootFor, syncManagedHooks, type GitScope } from './git'
import { WatchWorktrees } from './pr-babysit'
import type { Confined } from './confine'
import { performGitAction } from './git-actions'
import { type GitAction, type GitActionResult } from '../shared/git-action'
import { PipelineRunner } from './runner'
import { loadPipelines, pushRecent, lastProjectPath, loadOpenProjects, loadProjectSession, saveProjectSession, clearLastProject, loadSettings, saveSettings, flushWorkspace, PipelineWatcher } from './store'
import { registerKeyIpc } from './ipc-keys'
import { registerProjectIpc } from './ipc-project'
import { ProjectAccess } from './project-access'
import { createDeveloperMcp, refreshAgentCatalogs, type McpStartConfirm } from './agent-models'
import { REPO_URL, feedbackIssueUrl, isFeedbackTemplate, type FeedbackTemplate } from '../shared/feedback'
import { onPaymentRequired } from './billing-links'
import { openBilling, remoteBilling } from './billing'
import { cancelRemoteSignIn, githubSettingsPage, remoteAccount, signOutRemote, startRemoteSignIn, waitRemoteSignIn } from './remote'
import { configureJevLogs } from './jev-log'
import { configureAgentFailureLogs } from './agent-failure-log'
import { clearMedia, revokeMedia, serveMedia } from './media'
import { MEDIA_SCHEME } from '../shared/media'
import { AppUpdater } from './update'
import { VoiceSession } from './voice'
import {
  MANAGED_MCP_TOOLS,
  managedMcpEntry,
  TOKEN_ENV,
  mergeMcpConfig,
  MCP_CONFIG_REL_PATHS,
  type McpServerEntry,
  mcpServerSummary
} from '../shared/mcp-config'
import type { ProjectSession } from '../shared/session'
import { pruneTrees } from './delegate-snapshot'
import { sweepSubagentWorktrees } from './subagent-worktree'
import { pruneCheckpoints } from './checkpoints'
import { BRIDGE_ENV, socketPathFor } from '../shared/bridge'
import { isAiProvider } from '../shared/ai'
import { AgentController } from './agent-controller'
import { createTodoStore } from './todos'
import { createBoardStore } from './board'
import { MAX_IMPORT } from '../shared/board-issues'
import { createIssueService, NoGitHubRemote } from './board-issues'
import { repositoryAccess, createIssue, closeIssue, fetchIssue, GitHubUnavailable, issuesChangedSince, listIssueLabels, listOpenIssues, repoRef } from './github-api'
import { createCustomPromptStore } from './custom-prompts'
import { mergeTodos, parseTodos } from '../shared/todos'
import { boardOpsFrom } from '../shared/board'
import { closedProjects } from '../shared/session'
import { owningWorktree } from '../shared/worktree'
import { CHECKOUT_LOCKED, awaitIdle, checkoutLocked } from './checkout-lock'
import { BrowserManager } from './browser'
import { probeLocalPort } from './port-probe'
import { isHttpUrl, normalizeBrowserUrl } from '../shared/browser'
import { randomBytes } from 'crypto'
import os from 'os'
import { ProcRegistry } from './proc-sessions'
import { listPorts, ProcSampler } from './proc-sampler'
import { ProcCleanup } from './proc-cleanup'
import { redact, type ProcSnapshot } from '../shared/proc'
import { sanitizeSettings } from '../shared/settings'
import { closeBridge, closeBridges, handleBridge, listenBridge } from './bridge-server'
import { registerTaskIpc } from './ipc-agent'
import { savedPipelines } from './saved-pipelines'
import { registerBabysitIpc, registerGitIpc, registerWorktreeIpc } from './ipc-git'

let win: BrowserWindow | null = null

function send(channel: string, payload: unknown): void {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload)
}

const browsers = new BrowserManager(
  (checkout, state) => send('browser:state', { checkout, state })
)

let memoryLimits = { warnGb: 2, alertGb: 4 }
const rememberMemoryLimits = (s: AppSettings): void => {
  memoryLimits = { warnGb: s.memoryWarnGb, alertGb: s.memoryAlertGb }
}
const withLimits = (snapshot: ProcSnapshot): ProcSnapshot => ({ ...redact(snapshot), ...memoryLimits })

const procCleanup = new ProcCleanup({
  sample: () => procSampler.sample(),
  sessions: () => procs.list(),
  autoCleanEnabled: async () => (await loadSettings()).autoCleanLeftovers,
  uid: process.getuid?.() ?? -1
})
const procs = new ProcRegistry((session) => procCleanup.schedule(session))
const procSampler = new ProcSampler({
  registry: procs,
  helperPath: path.join(app.isPackaged ? process.resourcesPath : path.join(__dirname, '../../build'), 'procsnap'),
  isVisible: () => !!win && !win.isDestroyed() && win.isVisible() && !win.isMinimized(),
  onSnapshot: (snapshot) => send('proc:snapshot', withLimits(snapshot)),
  worktreeExists: (dir) => fs.existsSync(dir),
  onWorktreeGone: (sessionId) => procCleanup.runAuto(sessionId),
  uid: process.getuid?.() ?? -1
})

const voice = new VoiceSession({
  helperPath: path.join(app.isPackaged ? process.resourcesPath : path.join(__dirname, '../../build'), 'farol-voice'),
  emit: (message) => send('voice:event', message)
})

const shells = new ShellManager(
  (e: ShellData) => send('shell:data', e),
  (e: ShellExit) => send('shell:exit', e),
  (e: ShellCwd) => send('shell:cwd', e),
  (e: ShellActivity) => send('shell:activity', e),
  procs
)
const runner = new PipelineRunner((e: RunEvent) => send('run:event', e))
const todos = createTodoStore(
  () => app.getPath('userData'),
  (event) => send('todos:changed', event)
)
const prompts = createCustomPromptStore(() => app.getPath('userData'), pipelineStoreRootFor)
// One board per repository: linked worktrees resolve to the primary checkout, like pipelines.
const boards = createBoardStore(
  () => app.getPath('userData'),
  pipelineStoreRootFor,
  (event) => send('board:changed', event)
)
// Linked tickets read their issues from the repository pull requests go to.
const issues = createIssueService(boards, {
  repoOf: async (checkout) => {
    try {
      const ref = await repoRef(checkout)
      return { owner: ref.owner, repo: ref.repo }
    } catch (error) {
      throw error instanceof GitHubUnavailable ? new NoGitHubRemote(error.message) : error
    }
  },
  listOpen: listOpenIssues,
  labels: listIssueLabels,
  changedSince: issuesChangedSince,
  create: createIssue,
  close: closeIssue,
  confirm: async (message, detail) => {
    const answer = await dialog.showMessageBox({ type: 'question', message, detail, buttons: ['Cancel', 'Confirm'], cancelId: 0, defaultId: 0 })
    return answer.response === 1
  },
  fetch: fetchIssue
})
const watchTrees = new WatchWorktrees((dir) => agents.busyIn(dir))
/** The last word on starting an MCP server, which the app's window cannot give: its whole configuration, in a native dialog. */
const confirmMcpNatively: McpStartConfirm = async ({ name, entry, cwd, signal }) => {
  if (!win || win.isDestroyed()) return undefined
  const answer = await dialog.showMessageBox(win, {
    type: 'question',
    message: `Let Chat start your MCP server "${name}" in this folder?`,
    detail: `${mcpServerSummary(entry)}\nIn: ${cwd}\n\nIt starts with every Chat turn in Build there, outside Farol's sandbox. Each of its tools still asks before it runs. Asked again for another folder, or if this configuration changes.`,
    buttons: ["Don't start", 'Start'],
    cancelId: 0,
    defaultId: 0,
    signal
  })
  // The chat was stopped, which closed the dialog: that is no answer.
  return signal?.aborted ? undefined : answer.response === 1
}
const developerMcp = createDeveloperMcp(() => app.getPath('userData'), (ask) => agents.confirmMcpStart(ask, confirmMcpNatively))

const agents = new AgentController(
  runner,
  (event) => {
    if (event.kind === 'status' && ['completed','cancelled','failed','needs-attention'].includes(event.status)) {
      watchTrees.release(event.taskId)
    }
    send('agent:event',event)
  },
  undefined,
  todos,
  prompts,
  namedPipelines,
  MANAGED_MCP_TOOLS.length
    ? {
        mcp: (taskId, delegateId, tools) => managedMcpEntry(managedScript('mcp.js'), taskId, delegateId, tools),
        developerMcp
      }
    : undefined,
  procs,
  { enabled: async () => (await loadSettings()).gitActions, branch: managedBranch, run: runManagedGitAction },
  boards
)
const head = new HeadWatcher(async (cwd) =>
  send('git:changed', { projectPath: cwd, info: await gitInfo(cwd) })
)
const pipelineFiles = new PipelineWatcher((dir, projectPath, pipelines) => {
  send('pipelines:changed', { projectPath, pipelines })
  void syncProjectGitHooks(dir, projectPath, pipelines)
})
const updater = new AppUpdater((s) => send('update:status', s))

function brandIconCandidates(): string[] {
  const root = app.isPackaged ? process.resourcesPath : path.join(__dirname, '../../build')
  // Prefer PNG for dock.setIcon; keep .icns as a fallback for Finder/About.
  return [path.join(root, 'icon.png'), path.join(root, 'icon.icns')]
}

function loadBrandIcon(): Electron.NativeImage | undefined {
  for (const candidate of brandIconCandidates()) {
    if (!fs.existsSync(candidate)) continue
    const image = nativeImage.createFromPath(candidate)
    if (!image.isEmpty()) return image
  }
  return undefined
}

const RENDERER_PERMISSIONS: ReadonlySet<string> = new Set(['clipboard-sanitized-write', 'notifications'])

function createWindow(): void {
  const icon = loadBrandIcon()

  win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 860,
    minHeight: 520,
    show: false,
    ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 24, y: 20 } } : {}),
    backgroundColor: '#181817',
    ...(icon ? { icon } : {}),
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      webviewTag: true,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  })

  browsers.watch(win.webContents)
  // Only what the renderer uses: copy buttons and babysit notifications. Dictation captures audio in
  // the native helper, so the renderer never gets the microphone or camera.
  win.webContents.session.setPermissionRequestHandler((_wc, permission, done) => done(RENDERER_PERMISSIONS.has(permission)))
  win.webContents.session.setPermissionCheckHandler((_wc, permission) => RENDERER_PERMISSIONS.has(permission))

  const loadRenderer = (): void => {
    if (!win || win.isDestroyed()) return
    if (process.env.ELECTRON_RENDERER_URL) {
      void win.loadURL(process.env.ELECTRON_RENDERER_URL)
    } else {
      void win.loadFile(path.join(__dirname, '../renderer/index.html'))
    }
  }

  win.on('ready-to-show', () => {
    // Re-apply after the window exists — Dock can ignore an early setIcon
    // while Launch Services still thinks this binary is stock Electron.
    applyBrandIcon()
    win?.show()
  })
  const disconnectWatches = () => watchTrees.disconnect(task=>agents.cancel(task))
  win.on('closed', () => {
    disconnectWatches()
    clearMedia()
    voice.dispose()
    win = null
  })

  // Keep navigation inside the app; send real http(s) links to the system browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    openInAppBrowser(url)
    return { action: 'deny' }
  })
  // A reload skips React's unmount, so the helper would outlive the composer that started it.
  win.webContents.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) {
      disconnectWatches()
      clearMedia()
      voice.dispose()
    }
  })
  win.webContents.on('will-navigate', (event) => {
    event.preventDefault()
  })
  // OOM / GPU faults kill the renderer and leave an empty frame — reload it.
  win.webContents.on('render-process-gone', (_event, details) => {
    disconnectWatches()
    console.error('[farol] renderer process gone', details)
    voice.dispose()
    loadRenderer()
  })
  win.webContents.on('unresponsive', () => {
    console.error('[farol] renderer unresponsive')
  })

  loadRenderer()
}

/**
 * A deliberately small menu: the renderer owns ⌘T / ⌘W / ⌘1–9 (tab commands),
 * so those accelerators are kept off the menu where they would win.
 */
function buildMenu(): void {
  const isMac = process.platform === 'darwin'
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      ...(isMac
        ? ([
            {
              label: app.name,
              submenu: [
                { role: 'about' },
                {
                  label: 'Check for Updates…',
                  click: () => void updater.check({ informNone: true })
                },
                { type: 'separator' },
                {
                  label: 'Settings…',
                  accelerator: 'CmdOrCtrl+,',
                  click: () => send('ui:settings', undefined)
                },
                { type: 'separator' },
                { role: 'hide' },
                { role: 'hideOthers' },
                { role: 'unhide' },
                { type: 'separator' },
                { role: 'quit' }
              ]
            }
          ] as Electron.MenuItemConstructorOptions[])
        : []),
      {
        label: 'File',
        submenu: [
          {
            label: 'Open Project…',
            accelerator: 'CmdOrCtrl+O',
            click: async () => {
              const p = await openProjectDialog()
              if (p) send('project:opened', p)
            }
          },
          ...(isMac
            ? []
            : ([
                { type: 'separator' },
                {
                  label: 'Settings…',
                  accelerator: 'CmdOrCtrl+,',
                  click: () => send('ui:settings', undefined)
                }
              ] as Electron.MenuItemConstructorOptions[])),
          { type: 'separator' },
          // Not `role: 'close'` — that would claim ⌘W, which closes a tab here.
          isMac
            ? { label: 'Close Window', accelerator: 'Shift+CmdOrCtrl+W', click: () => win?.close() }
            : { role: 'quit' }
        ]
      },
      { role: 'editMenu' },
      {
        label: 'View',
        submenu: [
          { role: 'reload' },
          { role: 'toggleDevTools' },
          { type: 'separator' },
          { role: 'resetZoom' },
          { role: 'zoomIn' },
          { role: 'zoomOut' },
          { type: 'separator' },
          { role: 'togglefullscreen' }
        ]
      },
      {
        role: 'help',
        submenu: [
          { label: 'Send Feedback…', click: () => openFeedback('feedback.yml') },
          { label: 'Report a Bug…', click: () => openFeedback('bug.yml') },
          { label: 'Suggest an Idea…', click: () => openFeedback('idea.yml') },
          { type: 'separator' },
          { label: 'Farol on GitHub', click: () => void openInBrowser(REPO_URL) }
        ]
      }
    ])
  )
}

/** Opens a GitHub issue form in the browser with this build's version and macOS version filled in. */
async function openFeedback(template: FeedbackTemplate): Promise<boolean> {
  return openInBrowser(
    feedbackIssueUrl(template, {
      appVersion: app.getVersion(),
      osVersion: process.getSystemVersion(),
      arch: process.arch
    })
  )
}

/** Sends an HTTP(S) link to the workspace's Browser panel. */
function openInAppBrowser(url: string): boolean {
  const normalized = isHttpUrl(url) ? normalizeBrowserUrl(url) : null
  if (!normalized || !win || win.isDestroyed()) return false
  send('browser:open', normalized)
  return true
}

/** Opens `url` in the system browser; false when the system could not, so callers do not act as if it opened. */
async function openInBrowser(url: string): Promise<boolean> {
  try {
    await electronShell.openExternal(url)
    return true
  } catch {
    return false
  }
}

/** The main process's own answer to which folders may be open projects. */
const projectAccess = new ProjectAccess(ownWorktreePaths)

/** The saved pipelines behind ids that belong to an open project. */
function namedPipelines(asked: unknown): Promise<Pipeline[]> {
  return savedPipelines((slotId) => projectAccess.pipelineHome(slotId), asked)
}

async function openProjectDialog(): Promise<Project | null> {
  if (!win) return null
  const res = await dialog.showOpenDialog(win, {
    title: 'Open Project',
    properties: ['openDirectory', 'createDirectory'],
    buttonLabel: 'Open'
  })
  if (res.canceled || !res.filePaths.length) return null
  return openedProject(await projectAccess.choose(res.filePaths[0]))
}

/** Set up a project that was just opened: remember it, and let agents and git hooks in it reach the app. */
async function openedProject(project: Project): Promise<Project> {
  await pushRecent(project)
  installMcpConfig(project.path)
  startBridge(project.path)
  void syncProjectGitHooks(project.path)
  return project
}

/** Open the folder the window named, if it is one the window may open. */
async function openProjectAt(dir: unknown): Promise<Project | null> {
  const project = await projectAccess.open(dir)
  return project ? openedProject(project) : null
}

/**
 * Point agents at this project's pipelines by declaring Farol's MCP server
 * in each supported client's project config (`.mcp.json`, `.cursor/mcp.json`).
 * Run through Electron with ELECTRON_RUN_AS_NODE so there is no dependency on a
 * `node` binary — `process.execPath` is the same Electron in development and in
 * the packaged app.
 */

/**
 * Where an agent's `cwd` really is, when that is the open project or one of its linked worktrees
 * (or inside one); undefined otherwise. The answer follows symlinks (see `confineTo`), and a
 * caller that acts on the folder runs in the `dir` it returns, not the `cwd` it was sent.
 */
async function confinedCwd(projectPath: string, cwd: unknown): Promise<{ dir: string; checkout: string } | undefined> {
  return projectAccess.confine(cwd, projectPath)
}

/**
 * The same for a managed Chat, whose `cwd` the renderer sends: it must be inside a project the app
 * has open, or a linked worktree of one. The app decides here which repository an action may touch.
 */
async function openProjectDir(cwd: unknown): Promise<Confined | undefined> {
  return projectAccess.confine(cwd)
}

/** Commit/push only run in a project the app currently has open. */
async function openProjectCwd(
  projectPath: unknown
): Promise<{ path: string } | { ok: false; error: string }> {
  if (typeof projectPath !== 'string' || !projectPath.trim()) {
    return { ok: false, error: 'Invalid project path' }
  }
  const paths = await projectAccess.openPaths()
  const resolved = path.resolve(projectPath).replace(/[/\\]+$/, '')
  const match = paths.find((p) => path.resolve(p).replace(/[/\\]+$/, '') === resolved)
  if (!match) return { ok: false, error: 'Not an open project' }
  if (watchTrees.reserved(match)) return {ok:false,error:'This checkout is reserved for a PR watch.'}
  if (checkoutLocked(match)) return { ok: false, error: CHECKOUT_LOCKED }
  return { path: path.resolve(match) }
}

/**
 * A Git action an agent asked for, run in `cwd`, which must already be confined to `checkout`:
 * the action may touch only that checkout's repository. Farol refuses it when the Git actions
 * switch is off, and tells the Git panel what happened so its log and status follow. `scope` is
 * what a managed Chat turn's actions hold fixed; a request over the bridge holds its branch and its connection's signal.
 */
async function runGitAction(cwd: string, request: GitAction, checkout: string, scope?: GitScope): Promise<GitActionResult> {
  const binding = watchTrees.binding(scope?.taskId)
  if (!watchTrees.permits(scope?.taskId ?? '', cwd, checkout)) {
    return { ok: false, refused: true, message: 'This PR worktree belongs to a different watch.' }
  }
  const result: GitActionResult = (await loadSettings()).gitActions
    ? await performGitAction(cwd, request, checkout, scope, binding)
    : { ok: false, refused: true, message: 'Git actions are turned off in Settings, so Farol did not do this.' }
  if (request.action !== 'status' || !result.ok) {
    // A comment Farol posted carries its id, so babysitting never wakes on it.
    send('git:action', {
      projectPath: checkout,
      action: request.action,
      ok: result.ok,
      message: result.message,
      ...(result.commentId !== undefined ? { commentId: result.commentId } : {})
    } satisfies GitActionEvent)
  }
  return result
}

/** A managed Chat's Git action runs in the folder the app found for it among the open projects, never in the one the renderer named. */
async function runManagedGitAction(cwd: string, request: GitAction, scope: GitScope): Promise<GitActionResult> {
  const at = await openProjectDir(cwd)
  if (!at) return { ok: false, refused: true, message: 'This folder is not in a project the app has open, so Farol did not do this.' }
  return runGitAction(at.dir, request, at.checkout, scope)
}

/** The branch a managed Chat's checkout is on, read only in a folder the app found among the open projects. */
async function managedBranch(cwd: string): Promise<string | undefined> {
  const at = await openProjectDir(cwd)
  return at ? currentBranch(at.dir) : undefined
}

/**
 * Drop subagent snapshots for chats that are gone: neither saved in the
 * project's session nor held by the app. Best effort; a project that is not a
 * git checkout has none.
 */
async function pruneDelegateSnapshots(projectPath: string, session: ProjectSession | null): Promise<void> {
  const saved = (session?.tabs ?? []).flatMap((tab) =>
    tab.panes.flatMap((pane) => (pane.kind === 'agent' ? [pane.taskId] : []))
  )
  const keep = [...saved, ...agents.taskIds()]
  await pruneTrees(projectPath, keep).catch(() => undefined)
  await pruneCheckpoints(projectPath, keep).catch(() => undefined)
}

function startBridge(projectPath: string): void {
  listenBridge(socketPath(projectPath), async (req, signal) =>
    req.op === 'delegate' || req.op === 'approve'
      ? { id: req.id, ok: false, message: `${req.op} is only available in managed Chat.` }
      : handleBridge({ runner, confinedCwd, runGitAction }, req, projectPath, signal)
  )
}

/**
 * Managed Chat's own socket, one for the whole app: its requests name a task,
 * not a project, and the controller already knows each task's checkout.
 */
const managedSocket = path.join(os.tmpdir(), `farol-chat-${process.pid}.sock`)
const managedToken = randomBytes(24).toString('hex')

function startManagedBridge(): void {
  listenBridge(managedSocket, async (req, signal) => {
    if (req.op !== 'delegate' && req.op !== 'approve') {
      return { id: req.id, ok: false, message: 'Only managed Chat tools are served here.' }
    }
    if (req.token !== managedToken) return { id: req.id, ok: false, message: 'Not authorized.' }
    if (req.op === 'approve') {
      const answer = await agents.requestApproval(
        req.taskId,
        { toolName: req.toolName, input: req.input, ...(req.delegateId ? { delegateId: req.delegateId } : {}) },
        signal
      )
      return { id: req.id, ok: true, op: 'approve', ...answer }
    }
    const result = await agents.delegate(req.taskId, { tasks: req.tasks }, signal)
    return result.ok
      ? { id: req.id, ok: true, op: 'delegate', text: result.text, failed: result.failed }
      : { id: req.id, ok: false, message: result.message }
  })
}

function socketPath(projectPath: string): string {
  return socketPathFor(projectPath, os.tmpdir(), path.sep)
}

/** One of Farol's own scripts, run as plain Node through the app's own Electron. */
function mcpScript(file = 'mcp.js'): McpServerEntry {
  return {
    command: process.execPath,
    args: [path.join(app.getAppPath(), 'out', 'main', file)],
    env: { ELECTRON_RUN_AS_NODE: '1' }
  }
}

/** A script managed Chat starts, pointed at the managed socket. */
function managedScript(file: string): McpServerEntry {
  const script = mcpScript(file)
  return { ...script, env: { ...script.env, [BRIDGE_ENV]: managedSocket, [TOKEN_ENV]: managedToken } }
}

function mcpEntry(projectPath: string): McpServerEntry {
  const script = mcpScript()
  return { ...script, env: { ...script.env, [BRIDGE_ENV]: socketPath(projectPath) } }
}

/**
 * Brings `.git/hooks` in line with which pipelines have `gitHooks` set, for
 * the project whose app instance serves `socketFor`'s bridge (see
 * `installMcpConfig` for why those two paths can differ, e.g. a worktree).
 */
async function syncProjectGitHooks(dir: string, socketFor = dir, pipelines?: Pipeline[]): Promise<void> {
  try {
    const list = pipelines ?? (await loadPipelines(dir))
    await syncManagedHooks(dir, list, {
      execPath: process.execPath,
      scriptPath: path.join(app.getAppPath(), 'out', 'main', 'git-hook.js'),
      socketPath: socketPath(socketFor)
    })
  } catch (err) {
    // Callers do not wait for this, and a hooks folder that cannot be written is no reason to fail the open.
    console.error('Could not update the git hooks:', err)
  }
}

/**
 * `dir` is where project-local configs are written; `socketFor` is the project
 * whose app instance serves the bridge. They differ for a worktree: its agents
 * talk to the app that owns the main checkout, and pass their own cwd with each
 * request.
 *
 * Also merges into `~/.cursor/mcp.json`. Cursor's CLI (and often the IDE agent)
 * ignores project `.cursor/mcp.json`; the user-level file is what they load.
 * Last opened project wins for the shared `farol` key.
 */
function installMcpConfig(dir: string, socketFor = dir): void {
  const entry = mcpEntry(socketFor)
  const files = [
    ...MCP_CONFIG_REL_PATHS.map((rel) => path.join(dir, ...rel.split('/'))),
    path.join(os.homedir(), '.cursor', 'mcp.json')
  ]
  for (const file of files) {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      const existing = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
      const next = mergeMcpConfig(existing, entry)
      if (next !== null) fs.writeFileSync(file, next, 'utf8')
    } catch {
      /* a read-only or unusual project is not a reason to fail the open */
    }
  }
}

async function checkoutOf(projectPath: string): Promise<string> {
  const resolved = path.resolve(projectPath)
  const info = await gitInfo(resolved)
  return path.resolve(owningWorktree(resolved, info.worktrees ?? [])?.path ?? resolved)
}

/** Save the open projects. For those that closed, stop serving and watching them, and forget todo lists no open project uses. */
async function saveOpenProjectList(paths: unknown, activePath: unknown): Promise<void> {
  const { previous, current } = await projectAccess.save(paths, activePath)
  const closed = closedProjects(previous, current)
  if (!closed.length) return
  for (const projectPath of closed) {
    closeBridge(socketPath(projectPath))
    pipelineFiles.unwatch(projectPath)
    head.unwatch(projectPath)
  }
  // Folders inside a closed project were watched too, under their own paths.
  for (const watcher of [pipelineFiles, head]) {
    for (const dir of watcher.paths()) if (!(await openProjectDir(dir))) watcher.unwatch(dir)
  }
  await revokeMedia(async (dir) => (await openProjectDir(dir))?.dir === dir)
  // Todos are keyed by the checkout a chat resolves to, not the opened path —
  // a subdirectory project still shares its repo root's list. Only forget a
  // checkout once no remaining project points at it.
  const openCheckouts = new Set(await Promise.all(current.map(checkoutOf)))
  await Promise.all(
    closed.map(async (projectPath) => {
      const checkout = await checkoutOf(projectPath)
      if (!openCheckouts.has(checkout)) await todos.forget(checkout)
    })
  )
}

function registerSessionIpc(): void {
  ipcMain.handle('session:last', () => lastProjectPath())
  ipcMain.handle('session:openProjects', () => loadOpenProjects())
  ipcMain.handle('session:saveOpenProjects', (_e, paths: unknown, activePath: unknown) =>
    saveOpenProjectList(paths, activePath)
  )
  ipcMain.handle('session:load', async (_e, projectPath: string) => {
    const session = await loadProjectSession(projectPath, projectPath)
    void pruneDelegateSnapshots(projectPath, session)
    return session
  })
  ipcMain.handle('session:save', (_e, projectPath: string, session: unknown, last: boolean) => {
    if (typeof projectPath !== 'string') return
    return saveProjectSession(
      projectPath,
      session as Parameters<typeof saveProjectSession>[1],
      !!last
    )
  })
  ipcMain.handle('session:clearLast', () => clearLastProject())
}

function registerTodosIpc(): void {
  ipcMain.handle('todos:load', async (_e, projectPath: unknown) => {
    if (typeof projectPath !== 'string' || !projectPath.trim()) {
      throw new Error('Invalid project path')
    }
    const checkout = await checkoutOf(projectPath)
    return { checkout, todos: await todos.load(checkout) }
  })
  ipcMain.handle('todos:save', async (_e, checkout: unknown, value: unknown, expected: unknown) => {
    if (typeof checkout !== 'string' || !checkout.trim()) {
      throw new Error('Invalid checkout path')
    }
    const next = parseTodos(value)
    const previous = parseTodos(expected)
    if (!next || !previous) throw new Error('Invalid todo list')
    const key = path.resolve(checkout)
    const paths = await projectAccess.openPaths()
    const checkouts = await Promise.all(paths.map(checkoutOf))
    if (!checkouts.includes(key)) throw new Error('Not an open checkout')
    await todos.save(key, mergeTodos(previous, next, undefined, Date.now()), previous)
  })
}

/** The checkout an open project is, or a refusal: the board is changed only for open checkouts. */
async function openCheckout(projectPath: unknown): Promise<string> {
  if (typeof projectPath !== 'string' || !projectPath.trim()) throw new Error('Invalid project path')
  const checkout = await checkoutOf(projectPath)
  const paths = await projectAccess.openPaths()
  const checkouts = await Promise.all(paths.map(checkoutOf))
  if (!checkouts.includes(checkout)) throw new Error('Not an open checkout')
  return checkout
}

/** The import panel's filter, from whatever the renderer sent. */
function issueFilterFrom(filter: unknown): Parameters<typeof issues.list>[1] {
  const value = filter && typeof filter === 'object' ? (filter as Record<string, unknown>) : {}
  const label = typeof value.label === 'string' && value.label.length <= 100 ? value.label : undefined
  return { scope: value.scope === 'all' ? 'all' : 'mine', ...(label ? { label } : {}) }
}

const isIssueNumbers = (numbers: unknown): numbers is number[] =>
  Array.isArray(numbers) && numbers.length <= MAX_IMPORT && numbers.every((n) => Number.isInteger(n) && n > 0 && n < 1e9)

function registerBoardIpc(): void {
  ipcMain.handle('board:load', async (_e, projectPath: unknown) => {
    if (typeof projectPath !== 'string' || !projectPath.trim()) throw new Error('Invalid project path')
    return boards.load(await checkoutOf(projectPath))
  })
  ipcMain.handle('board:apply', async (_e, projectPath: unknown, value: unknown) => {
    const checkout = await openCheckout(projectPath)
    const parsed = boardOpsFrom(value)
    if ('error' in parsed) return { ok: false, error: parsed.error }
    return boards.apply(checkout, parsed.ops, { kind: 'developer' })
  })
}

function registerIssuesIpc(): void {
  ipcMain.handle('board:issues', async (_e, projectPath: unknown, filter: unknown) =>
    issues.list(await openCheckout(projectPath), issueFilterFrom(filter))
  )
  ipcMain.handle('board:importIssues', async (_e, projectPath: unknown, numbers: unknown) => {
    const checkout = await openCheckout(projectPath)
    if (!isIssueNumbers(numbers)) throw new Error('Invalid issue numbers')
    return issues.import(checkout, numbers)
  })
  ipcMain.handle('board:issueAction', async (_e, path: unknown, id: unknown, action: unknown) => {
    const checkout = await openCheckout(path)
    if (typeof id !== 'string' || !/^T-\d{1,6}$/.test(id) || !action || typeof action !== 'object' || !('kind' in action))
      throw new Error('Invalid ticket action')
    const { kind } = action
    if (kind === 'create') return issues.act(checkout, id, { kind })
    if ((kind === 'link' || kind === 'close') && 'number' in action && typeof action.number === 'number' && isIssueNumbers([action.number]))
      return issues.act(checkout, id, { kind, number: action.number })
    throw new Error('Invalid issue action')
  })
  ipcMain.handle('board:syncIssues', async (_e, projectPath: unknown) => issues.sync(await openCheckout(projectPath)))
  ipcMain.handle('board:refreshIssue', async (_e, projectPath: unknown, ticketId: unknown) => {
    const checkout = await openCheckout(projectPath)
    if (typeof ticketId !== 'string' || !/^T-\d{1,6}$/.test(ticketId)) throw new Error('Invalid ticket id')
    return issues.refresh(checkout, ticketId)
  })
}

function registerShellIpc(): void {
  ipcMain.handle(
    'shell:open',
    (_e, paneId: string, cwd: string, cols?: number, rows?: number, provider?: unknown) =>
      shells.open(paneId, cwd, cols, rows, isAiProvider(provider) ? provider : undefined)
  )
  ipcMain.handle('shell:write', (_e, paneId: string, data: string) => shells.write(paneId, data))
  ipcMain.handle('shell:resize', (_e, paneId: string, cols: number, rows: number) =>
    shells.resize(paneId, cols, rows)
  )
  ipcMain.handle('shell:dispose', (_e, paneId: string) => shells.dispose(paneId))
  ipcMain.handle('shell:send', (_e, paneId: string, data: string) => shells.send(paneId, data))
}

/** Stop everything working in `dir`, in order. Names the first thing that would not stop. */
async function quiesce(dir: string): Promise<string | null> {
  const steps: Array<[() => Promise<boolean>, string]> = [
    [() => agents.disposeIn(dir), 'An agent did not stop in time.'],
    [() => shells.disposeIn(dir), 'A shell did not stop in time.'],
    [() => runner.cancelIn(dir), 'A pipeline process did not stop in time.'],
    [() => awaitIdle(dir), 'A git command is still running.']
  ]
  for (const [step, message] of steps) if (!(await step())) return `${message} Try again.`
  return null
}

function registerRemoteIpc(): void {
  ipcMain.handle('remote:signInStart', () => startRemoteSignIn())
  ipcMain.handle('remote:signInWait', () => waitRemoteSignIn())
  ipcMain.handle('remote:signInCancel', () => cancelRemoteSignIn())
  ipcMain.handle('remote:repositoryAccess', async (_e, path: unknown) => repositoryAccess(await openCheckout(path)))
  ipcMain.handle('remote:githubSettings', async (_e, page: unknown) => {
    const url = githubSettingsPage(page)
    if (!url) return { error: 'Set MAIN_VITE_GITHUB_APP_SLUG to the GitHub App slug to enable installation.' }
    return await openInBrowser(url) ? {} : { error: 'Could not open GitHub in your browser.' }
  })
  ipcMain.handle('remote:account', () => remoteAccount())
  ipcMain.handle('remote:signOut', () => signOutRemote())
  ipcMain.handle('remote:billing', () => remoteBilling())
  ipcMain.handle('remote:openBilling', (_e, kind: unknown) => openBilling(kind))
  ipcMain.handle('feedback:open', (_e, template: unknown) =>
    isFeedbackTemplate(template) ? openFeedback(template) : false
  )
  onPaymentRequired((e) => send('remote:paymentRequired', e))
}

/** Browser pages are keyed by checkout path. The key names a view and a session only; it is never opened as a path. */
function registerBrowserIpc(): void {
  const key = (v: unknown): string | null => (typeof v === 'string' && v && v.length <= 4096 ? v : null)
  ipcMain.handle('browser:navigate', (_e, checkout: unknown, input: unknown) => {
    const k = key(checkout)
    return k ? browsers.navigate(k, input) : false
  })
  ipcMain.handle('browser:pick', (_e, checkout: unknown) => {
    const k = key(checkout)
    return k ? browsers.pick(k) : null
  })
  ipcMain.handle('browser:cancelPick', (_e, checkout: unknown) => {
    const k = key(checkout)
    if (k) browsers.cancelPick(k)
  })
  // Answers only "does 127.0.0.1:<port> accept a connection?"; the port is validated in the probe.
  ipcMain.handle('browser:probe', (_e, port: unknown) => probeLocalPort(port))
  for (const action of ['back', 'forward', 'reload', 'dispose'] as const) {
    ipcMain.handle(`browser:${action}`, (_e, checkout: unknown) => {
      const k = key(checkout)
      if (k) browsers[action](k)
    })
  }
}

function projectPathOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null
}

/** Memory of agent sessions. The renderer names a session; the pids come from Farol's own snapshot. */
function registerProcIpc(): void {
  ipcMain.handle('proc:snapshot', () => withLimits(procSampler.latest))
  ipcMain.handle('proc:ports', async (_e, sessionId: unknown) => {
    const usage = procSampler.latest.worktrees.flatMap((w) => w.sessions).find((s) => s.sessionId === sessionId)
    return usage ? Object.fromEntries(await listPorts(usage.procs.map((p) => p.pid), procSampler.signal)) : {}
  })
  ipcMain.handle('proc:kill', (_e, sessionId: unknown, pid: unknown) =>
    typeof sessionId === 'string' && (pid === undefined || Number.isInteger(pid))
      ? procCleanup.kill(sessionId, pid as number | undefined)
      : { ok: false, message: 'Bad request.', terminated: 0, killed: 0 }
  )
}

function registerVoiceIpc(): void {
  ipcMain.handle('voice:start', () => voice.start())
  ipcMain.handle('voice:stop', (_e, session: unknown) => {
    if (typeof session === 'number') voice.stop(session)
  })
}

function registerAppIpc(): void {
  ipcMain.handle('settings:load', loadSettings)
  ipcMain.handle('settings:save', (_e, settings: AppSettings) => {
    rememberMemoryLimits(sanitizeSettings(settings))
    return saveSettings(settings)
  })
  ipcMain.handle('prompts:load', (_e, projectPath: unknown) => prompts.load(projectPathOrNull(projectPath)))
  ipcMain.handle('prompts:saveGlobal', (_e, projectPath: unknown, value: unknown) =>
    prompts.saveGlobal(projectPathOrNull(projectPath), value)
  )
  ipcMain.handle('prompts:saveProject', (_e, projectPath: unknown, value: unknown) =>
    prompts.saveProject(projectPathOrNull(projectPath) ?? '', value)
  )
  ipcMain.handle('prompts:setProjectActive', (_e, projectPath: unknown, ids: unknown) =>
    prompts.setProjectActive(projectPathOrNull(projectPath) ?? '', ids)
  )
  ipcMain.handle('agents:scan', scanAgents)
  ipcMain.handle('agentModels:refresh', (_e, force?: boolean) =>
    refreshAgentCatalogs({ forceRefresh: force === true })
  )
  ipcMain.handle('update:check', () => updater.check())
  ipcMain.on('update:install', () => updater.install())
}

function registerIpc(): void {
  registerProjectIpc({ openProjectDir, chooseProject: openProjectDialog, openProject: openProjectAt, pipelineFiles, syncProjectGitHooks })
  registerSessionIpc()
  registerTodosIpc()
  registerBoardIpc()
  registerIssuesIpc()
  registerShellIpc()
  const gitHost = { head, watchTrees, openProjectCwd, openProjectDir, installMcpConfig, syncProjectGitHooks, quiesce }
  registerGitIpc(gitHost)
  registerBabysitIpc(gitHost)
  registerWorktreeIpc(gitHost)
  registerTaskIpc({ agents, runner, watchTrees, openProjectDir, savedPipelines: namedPipelines })
  registerRemoteIpc()
  registerAppIpc()
  registerVoiceIpc()
  registerProcIpc()
  registerBrowserIpc()
  registerKeyIpc()
}

function applyBrandIcon(): void {
  const image = loadBrandIcon()
  if (!image) return

  // Dock tiles look sharpest around 128; a raw 1024 PNG sometimes fails to paint
  // and leaves the stock Electron atom in place (especially under `electron-vite` / unsigned installs).
  const dockTile = image.resize({ width: 128, height: 128 })
  if (process.platform === 'darwin') {
    app.dock?.setIcon(dockTile.isEmpty() ? image : dockTile)
  }

  const aboutPath = brandIconCandidates().find((p) => fs.existsSync(p))
  app.setAboutPanelOptions({
    applicationName: 'Farol',
    applicationVersion: app.getVersion(),
    copyright: 'Farol',
    ...(aboutPath ? { iconPath: aboutPath } : {})
  })
}

// Must run before the app is ready. `stream` lets a video play while it loads.
protocol.registerSchemesAsPrivileged([{ scheme: MEDIA_SCHEME, privileges: { standard: true, secure: true, stream: true } }])

app.whenReady().then(() => {
  // The app window's session only: pages in the in-app browser have their own and cannot reach it.
  protocol.handle(MEDIA_SCHEME, serveMedia)
  developerMcp.clearStale()
  const userData = () => app.getPath('userData')
  configureJevLogs(userData)
  configureAgentFailureLogs(userData)
  applyBrandIcon()
  registerIpc()
  startManagedBridge()
  void sweepSubagentWorktrees().catch(() => undefined)
  // Mirrors the OpenRouter CLI choice before anything spawns an agent.
  void loadSettings().then(rememberMemoryLimits)
  buildMenu()
  createWindow()
  procSampler.start()
  if (app.isPackaged) {
    setTimeout(() => void updater.check(), 2500)
    setInterval(() => void updater.check(), 6 * 60 * 60 * 1000)
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

// Quitting (a plain Cmd+Q, or the in-place updater's `app.quit()`) can race a
// settings/session write that was only just queued — see `flushWorkspace`.
// The renderer's own final write (session flush on beforeunload/pagehide)
// only fires once its window actually closes, so close windows first and let
// that write get queued before draining and letting the quit through.
let quitReady = false
let quitInProgress = false
app.on('before-quit', (event) => {
  if (quitReady) return
  event.preventDefault()
  if (quitInProgress) return
  quitInProgress = true
  void (async () => {
    procCleanup.stop()
    agents.cancelAll()
    shells.disposeAll()
    browsers.disposeAll()
    voice.dispose()
    runner.shutdown()
    procSampler.stop()
    head.stop()
    pipelineFiles.stop()
    developerMcp.stop()
    closeBridges()

    await Promise.all(
      BrowserWindow.getAllWindows().map(
        (w) =>
          new Promise<void>((resolve) => {
            if (w.isDestroyed()) return resolve()
            w.once('closed', () => resolve())
            w.close()
          })
      )
    )
    await flushWorkspace().catch(() => {})
    quitReady = true
    app.quit()
  })()
})
