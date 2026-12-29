import { scanAgents } from './agent-scan'
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, protocol, shell as electronShell } from 'electron'
import path from 'path'
import fs from 'fs'
import type {
  AgentTaskRequest,
  AppSettings,
  GitActionEvent,
  GitHookEvent,
  MergeStrategy,
  Pipeline,
  ProjectWriteOpts,
  RunEvent,
  ShellCwd,
  ShellActivity,
  ShellData,
  ShellExit,
  WorktreeRequest
} from '../shared/types'
import { ShellManager } from './shell'
import { HeadWatcher, addWorktree, bringPrConflicts, checkout, commitAll, currentBranch, draftCommit, draftPullRequest, githubStatus, hooksInfo, info as gitInfo, pipelineStoreRootFor, pull as gitPull, push as gitPush, recentCommits, removeWorktree, status as gitStatus, syncManagedHooks, type GitScope } from './git'
import { isWatchTask, validWatchTarget } from '../shared/pr-target'
import { createPullRequest, mergePullRequest, repositoryPrs } from './github'
import { babysitWake, mergeWatch, readBabysit, WatchWorktrees } from './pr-babysit'
import { confineToProjects, realPath } from './confine'
import { performGitAction } from './git-actions'
import { formatGitResult, parseGitAction, type GitAction, type GitActionResult } from '../shared/git-action'
import { PipelineRunner } from './runner'
import { loadPipelines, pushRecent, readRecents, savePipelines, toProject, lastProjectPath, loadOpenProjects, saveOpenProjects, loadProjectSession, saveProjectSession, clearLastProject, loadSettings, saveSettings, flushWorkspace, PipelineWatcher } from './store'
import {
  clearOpenRouter,
  refreshOpenRouterCatalog,
  saveOpenRouterKey,
  setOpenRouterPinned
} from './openrouter'
import { createDeveloperMcp, refreshAgentCatalogs, type McpStartConfirm } from './agent-models'
import { isApprovalChoice } from '../shared/approval'
import { errorMessage } from '../shared/jev'
import { REPO_URL, feedbackIssueUrl, isFeedbackTemplate, type FeedbackTemplate } from '../shared/feedback'
import { checkJev, clearJev, saveJevKey } from './jev'
import { clearProviderKey, saveProviderKey } from './provider-keys'
import { onPaymentRequired } from './billing-links'
import { openBilling, remoteBilling } from './billing'
import { cancelRemoteSignIn, githubSettingsPage, remoteAccount, signOutRemote, startRemoteSignIn, waitRemoteSignIn } from './remote'
import { configureJevLogs } from './jev-log'
import { configureAgentFailureLogs } from './agent-failure-log'
import { listProjectDir, listProjectFiles, readProjectFile, saveChatAttachment, writeProjectFile } from './files'
import { clearMedia, openProjectMedia, releaseMedia, revokeMedia, serveMedia } from './media'
import { MEDIA_SCHEME } from '../shared/media'
import { listAgentSkills } from './skills'
import { openRouterAgent } from './openrouter-agent'
import { AppUpdater } from './update'
import { VoiceSession } from './voice'
import { providerUsage } from './usage'
import { clearSpendKey, readSpend, saveSpendKey, spendKeyStatus } from './spend'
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
import { BRIDGE_ENV, socketPathFor, takeLines, type BridgeReply, type BridgeRequest } from '../shared/bridge'
import { isAiProvider, normalizeEffort } from '../shared/ai'
import { resolvePipeline, topoSort, validateRunnable } from '../shared/graph'
import { appendTail, plainText } from '../shared/terminal'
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
import { canonical, CHECKOUT_LOCKED, awaitIdle, checkoutLocked, withIdleCheckout } from './checkout-lock'
import { scopedRuntimeId } from '../shared/runtime'
import net from 'net'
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
const runner = new PipelineRunner((e: RunEvent) => {
  send('run:event', e)
  for (const run of agentRuns) run.onEvent(e)
})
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
  loadPipelines,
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
const pipelineFiles = new PipelineWatcher((projectPath, pipelines) => {
  send('pipelines:changed', { projectPath, pipelines })
  void syncProjectGitHooks(projectPath, projectPath, pipelines)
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

async function openProjectDialog() {
  if (!win) return null
  const res = await dialog.showOpenDialog(win, {
    title: 'Open Project',
    properties: ['openDirectory', 'createDirectory'],
    buttonLabel: 'Open'
  })
  if (res.canceled || !res.filePaths.length) return null
  const project = toProject(res.filePaths[0])
  await pushRecent(project)
  installMcpConfig(project.path)
  startBridge(project.path)
  void syncProjectGitHooks(project.path)
  return project
}

/**
 * Point agents at this project's pipelines by declaring Farol's MCP server
 * in each supported client's project config (`.mcp.json`, `.cursor/mcp.json`).
 * Run through Electron with ELECTRON_RUN_AS_NODE so there is no dependency on a
 * `node` binary — `process.execPath` is the same Electron in development and in
 * the packaged app.
 */
/**
 * Runs an agent asked for, tracked until their `end` event so the MCP server
 * can be told what happened. They go through the app's own runner, so the run
 * tab, streaming log, and sidebar status behave as if a person clicked Run.
 */
interface AgentRun {
  onEvent: (e: RunEvent) => void
}
const agentRuns = new Set<AgentRun>()

const AGENT_RUN_TIMEOUT_MS = 15 * 60 * 1000
const AGENT_STEP_OUTPUT_LIMIT = 4000

function agentStepLabel(skipped: boolean | undefined, ok: boolean): string {
  if (skipped) return 'SKIP'
  return ok ? 'PASS' : 'FAIL'
}

function agentRunOutcomeLabel(cancelled: boolean | undefined, ok: boolean): string {
  if (cancelled) return 'CANCELLED'
  return ok ? 'PASSED' : 'FAILED'
}

function formatAgentRunReport(
  pipelineName: string,
  branch: string,
  nodes: { id: string; name: string }[],
  status: Map<string, { label: string; code: number }>,
  output: Map<string, string>,
  cancelled: boolean | undefined,
  ok: boolean
): string {
  const lines = [`${agentRunOutcomeLabel(cancelled, ok)}: ${pipelineName} on ${branch}`, '']
  for (const n of nodes) {
    const st = status.get(n.id) ?? { label: 'SKIP', code: 0 }
    const exit = st.label === 'FAIL' ? ` (exit ${st.code})` : ''
    lines.push(`[${st.label}] ${n.name || n.id}${exit}`)
  }
  for (const n of nodes) {
    if (status.get(n.id)?.label !== 'FAIL') continue
    const text = (output.get(n.id) ?? '').trim().slice(-AGENT_STEP_OUTPUT_LIMIT)
    if (text) lines.push('', `--- output: ${n.name || n.id} ---`, text)
  }
  return lines.join('\n')
}

function runForAgent(
  pipeline: Pipeline,
  cwd: string,
  branch: string,
  projectPath: string
): Promise<{ text: string; failed: boolean }> {
  return new Promise((resolve) => {
    const runtimePipeline = {
      ...pipeline,
      // Keep MCP runs off the UI `pipeline:` slot so a user Run and an agent
      // `run_pipeline` of the same definition cannot join or orphan each other.
      id: scopedRuntimeId(projectPath, `mcp-pipeline:${pipeline.id}`)
    }
    const nodes = topoSort(pipeline.nodes) ?? []
    const invalid = validateRunnable(pipeline.nodes)
    if (invalid || !nodes.length) {
      resolve({
        text: `FAILED: ${pipeline.name} — ${invalid || 'empty pipeline'}`,
        failed: true
      })
      return
    }
    const output = new Map<string, string>()
    const status = new Map<string, { label: string; code: number }>()
    let settled = false

    const finish = (text: string, failed: boolean): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      agentRuns.delete(run)
      resolve({ text, failed })
    }

    const run: AgentRun = {
      onEvent: (e) => {
        if (e.pipelineId !== runtimePipeline.id || e.origin !== 'agent') return
        if (e.kind === 'output') {
          output.set(
            e.nodeId,
            appendTail(output.get(e.nodeId) ?? '', plainText(e.chunk), AGENT_STEP_OUTPUT_LIMIT)
          )
          return
        }
        if (e.kind === 'step-end') {
          status.set(e.nodeId, { label: agentStepLabel(e.skipped, e.ok), code: e.code })
          return
        }
        if (e.kind === 'end') {
          finish(
            formatAgentRunReport(pipeline.name, branch, nodes, status, output, e.cancelled, e.ok),
            !e.ok
          )
        }
      }
    }
    agentRuns.add(run)

    const timer = setTimeout(() => {
      runner.cancel(runtimePipeline.id)
      finish(`TIMED OUT after 15 minutes: ${pipeline.name}`, true)
    }, AGENT_RUN_TIMEOUT_MS)

    runner.start(runtimePipeline, cwd, branch, 'agent')
  })
}

/**
 * Where an agent's `cwd` really is, when that is the open project or one of its linked worktrees
 * (or inside one); undefined otherwise. The answer follows symlinks (see `confineTo`), and a
 * caller that acts on the folder runs in the `dir` it returns, not the `cwd` it was sent.
 */
async function confinedCwd(projectPath: string, cwd: unknown): Promise<{ dir: string; checkout: string } | undefined> {
  return confineToProjects([projectPath], worktreePaths, cwd)
}

/** The folders of a project's linked worktrees, as git lists them. */
async function worktreePaths(project: string): Promise<string[]> {
  return ((await gitInfo(project)).worktrees ?? []).map((wt) => wt.path)
}

/**
 * The same for a managed Chat, whose `cwd` the renderer sends: it must be inside a project the app
 * has open, or a linked worktree of one. The app decides here which repository an action may touch.
 */
async function openProjectDir(cwd: unknown): Promise<{ dir: string; checkout: string } | undefined> {
  return confineToProjects((await loadOpenProjects()).paths, worktreePaths, cwd)
}

/** Commit/push only run in a project the app currently has open. */
async function openProjectCwd(
  projectPath: unknown
): Promise<{ path: string } | { ok: false; error: string }> {
  if (typeof projectPath !== 'string' || !projectPath.trim()) {
    return { ok: false, error: 'Invalid project path' }
  }
  const { paths } = await loadOpenProjects()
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

/** Run every pipeline configured for `event`, stopping at the first failure like a shell `&&` chain. */
async function runHookPipelines(
  req: { id: number; cwd: string },
  event: GitHookEvent,
  pipelines: Pipeline[],
  projectPath: string
): Promise<BridgeReply> {
  const matches = pipelines.filter((p) => p.gitHooks?.includes(event))
  if (!matches.length) return { id: req.id, ok: true, op: 'hook', text: '', failed: false }
  const git = await gitInfo(req.cwd)
  const branch = git.branch || '(no branch)'
  const parts: string[] = []
  let failed = false
  for (const pipeline of matches) {
    const result = await runForAgent(pipeline, req.cwd, branch, projectPath)
    parts.push(result.text)
    failed = result.failed
    if (failed) break
  }
  return { id: req.id, ok: true, op: 'hook', text: parts.join('\n\n'), failed }
}

async function handleBridge(
  req: Exclude<BridgeRequest, { op: 'delegate' | 'approve' }>,
  projectPath: string,
  signal: AbortSignal
): Promise<BridgeReply> {
  const confined = await confinedCwd(projectPath, req.cwd)
  if (!confined) {
    return {
      id: req.id,
      ok: false,
      message: `cwd is outside this project: ${req.cwd}`
    }
  }
  // Everything below runs in the folder that was checked, symlinks resolved, never in `req.cwd`
  // as it was written: a link there could lead elsewhere by the time it is used.
  const cwd = confined.dir
  if (req.op === 'git') {
    // The socket is open to any process of this user, so the action is validated again here,
    // `performGitAction` checks that git's repository belongs to the checkout, and
    // `runGitAction` refuses it while the Git actions switch is off.
    const action = parseGitAction(req.action)
    if ('error' in action) return { id: req.id, ok: false, message: action.error }
    // A requester that hangs up while queued behind another action does not get its action run afterwards.
    const scope: GitScope = { branch: await currentBranch(cwd), tree: undefined, anyTree: true, signal }
    const result = await runGitAction(cwd, action, confined.checkout, scope)
    return { id: req.id, ok: true, op: 'git', text: formatGitResult(action.action, result), failed: !result.ok }
  }
  // The agent's own directory wins, so an agent in a worktree runs that worktree.
  const pipelines = await loadPipelines(cwd)
  if (req.op === 'list') {
    return {
      id: req.id,
      ok: true,
      op: 'list',
      pipelines: pipelines.map((p) => ({
        id: p.id,
        name: p.name,
        steps: (topoSort(p.nodes) ?? p.nodes).map((n) => `${n.name || n.id} (${n.type})`)
      }))
    }
  }
  if (req.op === 'hook') {
    return runHookPipelines({ id: req.id, cwd }, req.event, pipelines, projectPath)
  }
  const found = resolvePipeline(pipelines, req.pipeline)
  if (!found.ok) {
    const detail = found.candidates.length ? `\nAvailable:\n- ${found.candidates.join('\n- ')}` : ''
    return { id: req.id, ok: false, message: found.message + detail }
  }
  const git = await gitInfo(cwd)
  const { text, failed } = await runForAgent(
    found.pipeline,
    cwd,
    git.branch || '(no branch)',
    projectPath
  )
  return { id: req.id, ok: true, op: 'run', text, failed }
}

const bridges = new Map<string, net.Server>()

/**
 * Serve NDJSON bridge requests on `file`. `signal` aborts when the asking
 * socket closes, so a caller that goes away (an agent killed mid-call) does
 * not leave its work running.
 */
function listenBridge(
  file: string,
  handle: (req: BridgeRequest, signal: AbortSignal) => Promise<BridgeReply>
): net.Server {
  bridges.get(file)?.close()
  bridges.delete(file)
  try {
    fs.rmSync(file, { force: true })
  } catch {
    /* nothing to clear */
  }
  const server = net.createServer((socket) => {
    let buffer = ''
    const BRIDGE_BUFFER_LIMIT = 256 * 1024
    const gone = new AbortController()
    socket.on('close', () => gone.abort())
    socket.on('data', (chunk) => {
      buffer += chunk.toString()
      if (buffer.length > BRIDGE_BUFFER_LIMIT) {
        socket.destroy()
        return
      }
      const { lines, rest } = takeLines(buffer)
      buffer = rest
      for (const line of lines) {
        let req: BridgeRequest
        try {
          req = JSON.parse(line) as BridgeRequest
        } catch {
          continue
        }
        void handle(req, gone.signal)
          .then((reply) => socket.write(JSON.stringify(reply) + '\n'))
          .catch((err) =>
            socket.write(
              JSON.stringify({
                id: req.id,
                ok: false,
                message: errorMessage(err)
              }) + '\n'
            )
          )
      }
    })
    socket.on('error', () => socket.destroy())
  })
  // Losing the race for the socket is fine: agents fall back to running headless.
  server.on('error', () => undefined)
  server.on('close', () => {
    if (bridges.get(file) === server) bridges.delete(file)
  })
  // Owner only: another user on this machine cannot reach the bridge. (On Windows a named pipe has no mode; the error is ignored.)
  server.listen(file, () => fs.chmod(file, 0o600, () => undefined))
  bridges.set(file, server)
  return server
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
      : handleBridge(req, projectPath, signal)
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
  const list = pipelines ?? (await loadPipelines(dir))
  await syncManagedHooks(dir, list, {
    execPath: process.execPath,
    scriptPath: path.join(app.getAppPath(), 'out', 'main', 'git-hook.js'),
    socketPath: socketPath(socketFor)
  })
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

function registerProjectIpc(): void {
  ipcMain.handle('project:open', () => openProjectDialog())
  ipcMain.handle('project:openPath', async (_e, dir: string) => {
    if (typeof dir !== 'string' || !fs.existsSync(dir)) return null
    const project = toProject(dir)
    await pushRecent(project)
    installMcpConfig(project.path)
    startBridge(project.path)
    void syncProjectGitHooks(project.path)
    return project
  })
  ipcMain.handle('project:recents', () => readRecents())
  ipcMain.handle('project:listFiles', (_e, projectPath: string, query?: string) =>
    listProjectFiles(projectPath, typeof query === 'string' ? query : '')
  )
  ipcMain.handle('project:listDir', (_e, projectPath: string, relDir?: string) =>
    typeof projectPath === 'string'
      ? listProjectDir(projectPath, typeof relDir === 'string' ? relDir : '')
      : { ok: false, error: 'Path is outside the project.' }
  )
  ipcMain.handle('project:readFile', (_e, projectPath: string, relPath: string) =>
    typeof projectPath === 'string' && typeof relPath === 'string'
      ? readProjectFile(projectPath, relPath)
      : { ok: false, error: 'Path is outside the project.' }
  )
  // `openProjectDir` refuses any folder that is not in a project open in the app or a linked worktree of one.
  ipcMain.handle('project:openMedia', (_e, cwd: unknown, target: unknown) =>
    openProjectMedia(async () => {
      const at = await openProjectDir(cwd)
      const checkout = await realPath(at?.checkout)
      return at && checkout ? { dir: at.dir, checkout } : undefined
    }, typeof target === 'string' ? target : '')
  )
  ipcMain.handle('project:releaseMedia', (_e, url: unknown) => {
    if (typeof url === 'string') releaseMedia(url)
  })
  ipcMain.handle(
    'project:writeFile',
    (_e, projectPath: string, relPath: string, content: string, opts?: ProjectWriteOpts) =>
      typeof projectPath === 'string' && typeof relPath === 'string' && typeof content === 'string'
        ? writeProjectFile(projectPath, relPath, content, opts ?? {})
        : { ok: false, error: 'Path is outside the project.' }
  )
  ipcMain.handle('project:listSkills', (_e, projectPath: string, provider: unknown) =>
    typeof projectPath === 'string' && isAiProvider(provider)
      ? listAgentSkills(projectPath, provider, undefined, openRouterAgent())
      : []
  )
  ipcMain.handle(
    'project:saveAttachment',
    (_e, projectPath: string, name: string, data: ArrayBuffer) => {
      if (typeof projectPath !== 'string' || typeof name !== 'string' || !data) return null
      return saveChatAttachment(projectPath, name, Buffer.from(data))
    }
  )
}

async function checkoutOf(projectPath: string): Promise<string> {
  const resolved = path.resolve(projectPath)
  const info = await gitInfo(resolved)
  return path.resolve(owningWorktree(resolved, info.worktrees ?? [])?.path ?? resolved)
}

/** Save the open projects, and forget the todo lists of checkouts no open project uses any more. */
async function saveOpenProjectList(paths: string[], activePath: string | null): Promise<void> {
  const next = Array.isArray(paths) ? paths : []
  const previous = (await loadOpenProjects()).paths
  await saveOpenProjects(next, activePath)
  const closed = closedProjects(previous, next)
  if (!closed.length) return
  await revokeMedia(async (dir) => (await openProjectDir(dir))?.dir === dir)
  // Todos are keyed by the checkout a chat resolves to, not the opened path —
  // a subdirectory project still shares its repo root's list. Only forget a
  // checkout once no remaining project points at it.
  const openCheckouts = new Set(await Promise.all(next.map(checkoutOf)))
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
  ipcMain.handle('session:saveOpenProjects', (_e, paths: string[], activePath: string | null) =>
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
    const { paths } = await loadOpenProjects()
    const checkouts = await Promise.all(paths.map(checkoutOf))
    if (!checkouts.includes(key)) throw new Error('Not an open checkout')
    await todos.save(key, mergeTodos(previous, next, undefined, Date.now()), previous)
  })
}

/** The checkout an open project is, or a refusal: the board is changed only for open checkouts. */
async function openCheckout(projectPath: unknown): Promise<string> {
  if (typeof projectPath !== 'string' || !projectPath.trim()) throw new Error('Invalid project path')
  const checkout = await checkoutOf(projectPath)
  const { paths } = await loadOpenProjects()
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

function registerPipelinesIpc(): void {
  ipcMain.handle('pipelines:load', async (_e, projectPath: string) => {
    void pipelineFiles.watch(projectPath)
    const pipelines = await loadPipelines(projectPath)
    void syncProjectGitHooks(projectPath, projectPath, pipelines)
    return pipelines
  })
  ipcMain.handle('pipelines:save', (_e, projectPath: string, pipelines: Pipeline[]) =>
    savePipelines(projectPath, pipelines)
  )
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

/** Delete an open project's linked worktree. Everything working in it stops first, so nothing writes during removal. */
function registerWorktreeIpc(): void {
  ipcMain.handle('git:removeWorktree', async (_e, projectPath: unknown, force: unknown) => {
    const cwd = await openProjectCwd(projectPath)
    if ('error' in cwd) return { ok: false, message: cwd.error }
    let restoreWatcher = false
    try {
      return await withIdleCheckout(cwd.path, quiesce, async () => {
        head.unwatch(cwd.path)
        restoreWatcher = true
        const res = await removeWorktree(cwd.path, force === true)
        restoreWatcher = !res.ok
        return res
      })
    } finally {
      // HEAD discovery runs Git, which cannot start until the deletion lock is released.
      if (restoreWatcher) await head.watch(cwd.path)
    }
  })
}

function registerGitIpc(): void {
  ipcMain.handle('git:info', async (_e, projectPath: string) => {
    void head.watch(projectPath)
    return gitInfo(projectPath)
  })
  ipcMain.handle('git:checkout', (_e, projectPath: string, branch: string) =>
    typeof projectPath !== 'string' || watchTrees.reserved(projectPath)
      ? { ok: false, message: 'Invalid or reserved checkout.' }
      : checkout(projectPath, branch)
  )
  ipcMain.handle('git:worktree', async (_e, projectPath: string, req: WorktreeRequest) => {
    const res = await addWorktree(projectPath, req)
    if (res.ok && res.path && res.path !== projectPath) {
      installMcpConfig(res.path, projectPath)
      void syncProjectGitHooks(res.path, projectPath)
    }
    return res
  })
  ipcMain.handle('git:status', (_e, projectPath: string, base?: string) =>
    gitStatus(projectPath, typeof base === 'string' ? base : undefined)
  )
  ipcMain.handle('git:recentCommits', (_e, projectPath: string) => recentCommits(projectPath))
  ipcMain.handle(
    'git:draftCommit',
    async (
      _e,
      projectPath: string,
      provider: AgentTaskRequest['provider'],
      model?: string,
      files?: string[]
    ) => {
      const cwd = await openProjectCwd(projectPath)
      if ('error' in cwd) return cwd
      return draftCommit(
        cwd.path,
        provider,
        typeof model === 'string' ? model : undefined,
        Array.isArray(files) ? files.filter((file) => typeof file === 'string') : undefined
      )
    }
  )
  ipcMain.handle(
    'git:commit',
    async (_e, projectPath: string, message: string, files?: string[]) => {
      const cwd = await openProjectCwd(projectPath)
      if ('error' in cwd) return cwd
      return commitAll(
        cwd.path,
        typeof message === 'string' ? message : '',
        Array.isArray(files) ? files.filter((f) => typeof f === 'string') : undefined
      )
    }
  )
  ipcMain.handle('git:push', async (_e, projectPath: string) => {
    const cwd = await openProjectCwd(projectPath)
    if ('error' in cwd) return { ok: false, message: cwd.error }
    return gitPush(cwd.path)
  })
  ipcMain.handle('git:pull', async (_e, projectPath: string) => {
    const cwd = await openProjectCwd(projectPath)
    if ('error' in cwd) return { ok: false, message: cwd.error }
    return gitPull(cwd.path)
  })
  ipcMain.handle('git:hooks', (_e, projectPath: string) => hooksInfo(projectPath))
  ipcMain.handle('git:github', (_e, projectPath: string) => githubStatus(projectPath))
  ipcMain.handle(
    'git:createPr',
    async (_e, projectPath: string, base?: string, title?: string, body?: string) => {
      const cwd = await openProjectCwd(projectPath)
      if ('error' in cwd) return { ok: false, message: cwd.error }
      return createPullRequest(
        cwd.path,
        typeof base === 'string' ? base : undefined,
        typeof title === 'string' ? title : undefined,
        typeof body === 'string' ? body : undefined
      )
    }
  )
  ipcMain.handle(
    'git:draftPr',
    async (
      _e,
      projectPath: string,
      provider: AgentTaskRequest['provider'],
      model?: string,
      base?: string
    ) => {
      const cwd = await openProjectCwd(projectPath)
      if ('error' in cwd) return cwd
      return draftPullRequest(
        cwd.path,
        provider,
        typeof model === 'string' ? model : undefined,
        typeof base === 'string' ? base : undefined
      )
    }
  )
  ipcMain.handle('git:mergePr', async (_e, projectPath: string, strategy: MergeStrategy) => {
    const cwd = await openProjectCwd(projectPath)
    if ('error' in cwd) return { ok: false, message: cwd.error }
    return mergePullRequest(cwd.path, strategy)
  })
  ipcMain.handle('git:bringConflicts', async (_e, projectPath: string, base?: string) => {
    const cwd = await openProjectCwd(projectPath)
    if ('error' in cwd) return { ok: false, message: cwd.error }
    return bringPrConflicts(cwd.path, typeof base === 'string' ? base : undefined)
  })
}

/** Where babysitting reads pull request `number`: an open project or one of its worktrees, and a real number. */
async function babysitTarget(cwd: unknown, number: unknown): Promise<{ dir: string; number: number } | { ok: false; message: string }> {
  const at = await openProjectDir(cwd)
  if (!at) return { ok: false, message: 'Not an open project.' }
  if (typeof number !== 'number' || !Number.isSafeInteger(number) || number < 1) return { ok: false, message: 'Not a pull request number.' }
  return { dir: at.dir, number }
}

/** Babysitting a pull request; the folder must be an open project or one of its worktrees. */
function registerBabysitIpc(): void {
  ipcMain.handle('git:cleanupWatch', async (_e, cwd: unknown, number: unknown, task: unknown) => {
    const target = await babysitTarget(cwd, number)
    if (!('dir' in target)) return target
    if (!isWatchTask(task)) return {ok:false,message:'Invalid watch.'}
    return watchTrees.cleanup(target.dir,target.number,task,async ()=>(await loadOpenProjects()).paths,quiesce)
  })
  ipcMain.handle('git:repositoryPrs', async (_e, cwd: unknown, number?: unknown) => {
    if (number === undefined) {
      const at = await openProjectDir(cwd)
      return at ? repositoryPrs(at.dir) : {ok:false,message:'Not an open project.'}
    }
    const target = await babysitTarget(cwd,number)
    return 'dir' in target ? repositoryPrs(target.dir,target.number) : target
  })
  ipcMain.handle('git:babysitRead', async (_e, cwd: unknown, number: unknown, repo?: unknown) => {
    const target = await babysitTarget(cwd, number)
    return 'dir' in target ? readBabysit(target.dir, target.number, typeof repo === 'string' ? repo : undefined) : target
  })
  ipcMain.handle(
    'git:babysitWake',
    async (_e, cwd: unknown, number: unknown, wake: unknown, allow: unknown, selected?: { task?: unknown; target?: unknown }) => {
      const target = await babysitTarget(cwd, number)
      if (!('dir' in target)) return target
      const raw = (wake ?? {}) as { failed?: unknown; comments?: unknown }
      const failed = Array.isArray(raw.failed) ? raw.failed.filter((name): name is string => typeof name === 'string') : []
      const comments = Array.isArray(raw.comments) ? raw.comments.filter((id): id is number => typeof id === 'number') : []
      const perms = (allow ?? {}) as { push?: unknown; reply?: unknown }
      if (selected) {
        const { task, target: pr } = selected
        if (!isWatchTask(task) || !validWatchTarget(pr, target.number))
          return { ok: false, message: 'Invalid watch.' }
        const enabled = (await loadSettings()).gitActions
        return watchTrees.prepare(
          target.dir,
          task,
          pr,
          { failed, comments },
          { push: enabled && perms.push === true, reply: enabled && perms.reply === true }
        )
      }
      return babysitWake(target.dir, target.number, { failed, comments }, { push: perms.push === true, reply: perms.reply === true })
    }
  )
  // mergePullRequest checks the strategy, and merges only while `number` is the branch's open pull request.
  ipcMain.handle('git:babysitMerge', async (_e, cwd: unknown, number: unknown, strategy: unknown, pr?: unknown) => {
    const target = await babysitTarget(cwd, number)
    if ('dir' in target && pr !== undefined) {
      if (!validWatchTarget(pr, target.number)) return { ok: false, message: 'Invalid watch.' }
      return mergeWatch(target.dir, pr, strategy, await loadSettings())
    }
    return 'dir' in target ? mergePullRequest(target.dir, strategy as MergeStrategy, target.number) : target
  })
}

async function launchAgent(
  task: string,
  cwd: unknown,
  checkout: unknown,
  launch: (dir: string, root: string) => { ok: boolean; message?: string }
) {
  const at = await openProjectDir(cwd)
  if (
    !at ||
    typeof checkout !== 'string' ||
    !checkout ||
    canonical(at.checkout) !== canonical(checkout) ||
    !watchTrees.permits(task, at.dir, at.checkout)
  ) {
    return { ok: false, message: 'This checkout is reserved or outside the open project.' }
  }
  const result = launch(at.dir, canonical(at.checkout))
  if (result.ok) watchTrees.claim(task)
  return result
}

function registerTaskIpc(): void {
  ipcMain.handle('run:start', (_e, pipeline: Pipeline, cwd: string, branch: string) => {
    if (typeof cwd !== 'string' || watchTrees.reserved(cwd)) throw new Error('Invalid or reserved checkout.')
    return runner.start(pipeline, cwd, branch)
  })
  ipcMain.handle('run:cancel', (_e, pipelineId: string) => runner.cancelAndWait(pipelineId))
  ipcMain.handle('agent:start', (_e, request: AgentTaskRequest) =>
    launchAgent(request?.id, request?.cwd, request?.checkout, (cwd, checkout) => agents.start({ ...request, cwd, checkout }))
  )
  ipcMain.handle('agent:freshStart', (_e, taskId: string) => agents.freshStart(taskId))
  ipcMain.handle(
    'agent:message',
    (
      _e,
      taskId: string,
      text: string,
      provider?: AgentTaskRequest['provider'],
      pipelines?: AgentTaskRequest['pipelines'],
      model?: string,
      mode?: AgentTaskRequest['mode'],
      fallbacks?: AgentTaskRequest['fallbacks'],
      cwd?: string,
      checkout?: string,
      effort?: unknown
    ) =>
      launchAgent(taskId, cwd, checkout, (dir, root) =>
        agents.message(taskId, text, provider, pipelines, model, mode, fallbacks, dir, root, normalizeEffort(effort))
      )
  )
  ipcMain.handle(
    'agent:setProvider',
    (_e, taskId: string, provider: AgentTaskRequest['provider'], model?: string, mode?: AgentTaskRequest['mode']) =>
      agents.setProvider(taskId, provider, model, mode)
  )
  ipcMain.handle('agent:cancel', (_e, taskId: string) => {
    watchTrees.release(taskId)
    return agents.cancel(taskId)
  })
  ipcMain.handle('agent:dispose', (_e, taskId: string) => {
    watchTrees.release(taskId)
    return agents.dispose(taskId)
  })
  ipcMain.handle('agent:respondApproval', (_e, taskId: string, requestId: string, decision: unknown) =>
    isApprovalChoice(decision)
      ? agents.respondApproval(taskId, requestId, decision)
      : { ok: false, message: 'Unknown decision.' }
  )
  ipcMain.handle('agent:setAutoApprove', (_e, taskId: string, on: unknown) => agents.setAutoApprove(taskId, on !== false))
  ipcMain.handle('agent:undoDelegate', (_e, taskId: string, delegateId: string, restore?: boolean) =>
    agents.undoDelegate(taskId, delegateId, restore === true)
  )
  ipcMain.handle('agent:answer', (_e, taskId: string, requestId: string, answers: string[][] | null) =>
    agents.answer(taskId, requestId, answers)
  )
  registerTurnIpc()
}

/**
 * Per-turn checkpoints: list, preview a revert, revert, undo. Input comes from the renderer, so it is
 * checked. A `cwd` it names (a chat the app no longer runs) must be inside an open project or one of
 * its linked worktrees, and the action runs in the folder that check resolved.
 */
function registerTurnIpc(): void {
  const turnArgs = (taskId: unknown, turn: unknown) => typeof taskId === 'string' && Number.isInteger(turn) && (turn as number) > 0
  /** `{}` when no cwd was named, the resolved folder when it is inside an open project, undefined otherwise. */
  const turnDir = async (cwd: unknown): Promise<{ dir?: string } | undefined> => {
    if (cwd === undefined) return {}
    const hit = await openProjectDir(cwd)
    return hit && { dir: hit.dir }
  }
  ipcMain.handle('agent:turns', async (_e, taskId: unknown, cwd?: unknown) => {
    const where = await turnDir(cwd)
    return typeof taskId === 'string' && where ? agents.turns(taskId, where.dir) : []
  })
  ipcMain.handle('agent:revertPreview', async (_e, taskId: unknown, turn: unknown, cwd?: unknown) => {
    const where = await turnDir(cwd)
    return turnArgs(taskId, turn) && where ? agents.revertPreview(taskId as string, turn as number, where.dir) : { message: 'Invalid request.' }
  })
  ipcMain.handle('agent:revertTurn', async (_e, taskId: unknown, turn: unknown, cwd?: unknown) => {
    const where = await turnDir(cwd)
    return turnArgs(taskId, turn) && where ? agents.revertTurn(taskId as string, turn as number, where.dir) : { ok: false, message: 'Invalid request.' }
  })
  ipcMain.handle('agent:undoTurn', async (_e, taskId: unknown, turn: unknown, cwd?: unknown) => {
    const where = await turnDir(cwd)
    return turnArgs(taskId, turn) && where ? agents.undoTurn(taskId as string, turn as number, where.dir) : { ok: false, message: 'Invalid request.' }
  })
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

/** Provider keys, their catalogs, and the usage and spend they unlock. */
function registerKeyIpc(): void {
  ipcMain.handle('openrouter:saveKey', (_e, key: string) => saveOpenRouterKey(key))
  ipcMain.handle('openrouter:clearKey', clearOpenRouter)
  ipcMain.handle('openrouter:refresh', refreshOpenRouterCatalog)
  ipcMain.handle('openrouter:setPinned', (_e, ids: string[]) => setOpenRouterPinned(ids))
  ipcMain.handle('providerKey:save', (_e, name: unknown, key: unknown) => saveProviderKey(name, key))
  ipcMain.handle('providerKey:clear', (_e, name: unknown) => clearProviderKey(name))
  ipcMain.handle('jev:saveKey', (_e, key: string) => saveJevKey(key))
  ipcMain.handle('jev:clearKey', clearJev)
  ipcMain.handle('jev:check', checkJev)
  ipcMain.handle('usage:read', providerUsage)
  ipcMain.handle('spend:read', (_e, force: unknown) => readSpend(force))
  ipcMain.handle('spend:keys', spendKeyStatus)
  ipcMain.handle('spend:saveKey', (_e, name: unknown, key: unknown) => saveSpendKey(name, key))
  ipcMain.handle('spend:clearKey', (_e, name: unknown) => clearSpendKey(name))
}

function registerIpc(): void {
  registerProjectIpc()
  registerSessionIpc()
  registerTodosIpc()
  registerBoardIpc()
  registerIssuesIpc()
  registerPipelinesIpc()
  registerShellIpc()
  registerGitIpc()
  registerBabysitIpc()
  registerWorktreeIpc()
  registerTaskIpc()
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
    runner.cancelAll()
    procSampler.stop()
    head.stop()
    pipelineFiles.stop()
    developerMcp.stop()
    for (const server of bridges.values()) server.close()
    bridges.clear()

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
