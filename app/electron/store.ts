import { app } from 'electron'
import fsSync, { type FSWatcher } from 'fs'
import fs from 'fs/promises'
import path from 'path'
import os from 'os'
import { randomUUID } from 'crypto'
import type { OpenProjects, Pipeline, Project } from '../shared/types'
import { sanitizePipelines } from '../shared/graph'
import {
  sanitizeOpenProjects,
  sanitizeProjectRoots,
  sanitizeSession,
  type ProjectRoot,
  type ProjectSession,
  type Workspace
} from '../shared/session'
import { mergeCatalogs, setClaudeCatalog, type AgentCatalogs } from '../shared/agent-models'
import {
  retainCatalogs,
  sanitizeSettings,
  withJevKeyFlag,
  withOpenRouterKeyFlag,
  withProviderKeyFlags,
  type AppSettings
} from '../shared/settings'
import { normalizeOpenRouterAgent } from '../shared/ai'
import { hasSecret } from './secrets'
import { setOpenRouterAgent } from './openrouter-agent'
import { setProviderKeysOff } from './provider-keys-off'
import { pipelineStoreRootFor } from './git'
import { migrateUserDataFiles } from './user-data-migrate'
import { ensureRealDir, isLink } from './real-dir'

/**
 * Pipelines live with the repo at `.farol/pipelines.json` on the primary
 * checkout, so every linked worktree shares one file and it can be committed.
 * Recent projects and the last workspace are per-machine, in userData.
 */

export function toProject(dir: string): Project {
  const abs = path.resolve(dir)
  const home = os.homedir()
  return {
    name: path.basename(abs) || abs,
    path: abs,
    display: abs === home ? '~' : abs.startsWith(home + path.sep) ? '~' + abs.slice(home.length) : abs
  }
}

const CONFIG_DIR = '.farol'
/** Pre-rename config dir — read once, then rewrite under `.farol`. */
const LEGACY_CONFIG_DIR = '.buildflow'
const CONFIG_FILE = 'pipelines.json'

/** The starter set — the pipelines the app ships with for a fresh project. */
export function defaultPipelines(): Pipeline[] {
  return [
    {
      id: 'code-review',
      name: 'Code Review',
      nodes: [
        {
          id: 'n1',
          name: 'Collect diff',
          type: 'shell',
          cmd: 'git diff main...HEAD --stat',
          after: [],
          gate: true,
          x: 186,
          y: 48
        },
        {
          id: 'n2',
          name: 'Claude review',
          type: 'ai',
          ai: 'claude',
          cmd: 'Review the diff for bugs, risks, and style',
          after: ['n1'],
          gate: false,
          x: 72,
          y: 160
        },
        {
          id: 'n3',
          name: 'Cursor review',
          type: 'ai',
          ai: 'cursor',
          cmd: 'Review the same diff independently; flag anything Claude might miss',
          after: ['n1'],
          gate: false,
          x: 300,
          y: 160
        },
        {
          id: 'n4',
          name: 'Summarize',
          type: 'ai',
          ai: 'claude',
          cmd: 'Combine both reviews into a one-paragraph summary on the run log',
          after: ['n2', 'n3'],
          gate: false,
          x: 186,
          y: 272
        }
      ]
    },
    {
      id: 'lint',
      name: 'Lint & Typecheck',
      nodes: [
        {
          id: 'n1',
          name: 'ESLint',
          type: 'shell',
          cmd: 'npx eslint . --max-warnings 0',
          after: [],
          gate: true,
          x: 72,
          y: 48
        },
        {
          id: 'n2',
          name: 'TypeScript',
          type: 'shell',
          cmd: 'npx tsc --noEmit',
          after: [],
          gate: true,
          x: 300,
          y: 48
        }
      ]
    },
    {
      id: 'full',
      name: 'Full Check',
      nodes: [
        {
          id: 'n1',
          name: 'ESLint',
          type: 'shell',
          cmd: 'npx eslint . --max-warnings 0',
          after: [],
          gate: true,
          x: 72,
          y: 48
        },
        {
          id: 'n2',
          name: 'TypeScript',
          type: 'shell',
          cmd: 'npx tsc --noEmit',
          after: [],
          gate: true,
          x: 300,
          y: 48
        },
        {
          id: 'n3',
          name: 'AI Review',
          type: 'ai',
          ai: 'cursor',
          cmd: 'Review lint/type output and the diff; flag risks',
          after: ['n1', 'n2'],
          gate: false,
          x: 186,
          y: 160
        },
        {
          id: 'n4',
          name: 'Summarize',
          type: 'ai',
          ai: 'cursor',
          cmd: 'Post a one-paragraph summary to the run log',
          after: ['n3'],
          gate: false,
          x: 186,
          y: 272
        }
      ]
    },
    {
      id: 'ship',
      name: 'Ship to GitHub',
      nodes: [
        {
          id: 'n1',
          name: 'Run tests',
          type: 'shell',
          cmd: 'npm test',
          after: [],
          gate: true,
          x: 72,
          y: 48
        },
        {
          id: 'n2',
          name: 'Build',
          type: 'shell',
          cmd: 'npm run build',
          after: ['n1'],
          gate: true,
          x: 72,
          y: 160
        },
        {
          id: 'n3',
          name: 'Push & open PR',
          type: 'shell',
          cmd: 'git push && gh pr create --fill',
          after: ['n2'],
          gate: true,
          x: 72,
          y: 272
        }
      ]
    }
  ]
}

function sanitize(raw: unknown): Pipeline[] | null {
  return sanitizePipelines(raw)
}

async function readPipelineFile(file: string): Promise<Pipeline[] | null> {
  try {
    const parsed = sanitize(JSON.parse(await fs.readFile(file, 'utf8')))
    if (parsed !== null) return parsed
  } catch {
    /* no config yet, or unreadable */
  }
  return null
}

/** Replaces the file in one step, so nobody reads half of it, and never writes through a link out of the project. */
async function writePipelineFile(root: string, pipelines: Pipeline[]): Promise<void> {
  const dir = ensureRealDir(root, CONFIG_DIR)
  const file = path.join(dir, CONFIG_FILE)
  if (isLink(file)) throw new Error(`${CONFIG_DIR}/${CONFIG_FILE} must be a real file, not a link`)
  const clean = sanitize(pipelines) ?? []
  const next = path.join(dir, `.${CONFIG_FILE}.${randomUUID()}`)
  try {
    await fs.writeFile(next, JSON.stringify(clean, null, 2) + '\n', { encoding: 'utf8', flag: 'wx' })
    await fs.rename(next, file)
  } catch (error) {
    await fs.rm(next, { force: true })
    throw error
  }
}

let pipelineSaves: Promise<unknown> = Promise.resolve()

/** Run `save` after the saves already asked for. A load asked for later waits for it, so a run never uses the version before an edit. */
export function queuePipelineSave(save: () => Promise<void>): Promise<void> {
  const done = pipelineSaves.then(save)
  pipelineSaves = done.catch(() => undefined)
  return done
}

export async function loadPipelines(projectPath: string): Promise<Pipeline[]> {
  await pipelineSaves
  const root = await pipelineStoreRootFor(projectPath)
  const file = path.join(root, CONFIG_DIR, CONFIG_FILE)
  const loaded = await readPipelineFile(file)
  // File present (even `[]`) wins — do not reseed over an intentional empty list.
  // Only fall through when the Farol config is missing / unreadable.
  if (loaded !== null) return loaded

  // One-time migration: an older worktree may have seeded its own copy.
  const local = path.resolve(projectPath)
  if (root !== local) {
    const localPipelines = await readPipelineFile(path.join(local, CONFIG_DIR, CONFIG_FILE))
    if (localPipelines?.length) {
      await writePipelineFile(root, localPipelines).catch(() => {})
      return localPipelines
    }
  }

  // BuildFlow → Farol: adopt `.buildflow/pipelines.json` before seeding defaults.
  for (const base of root === local ? [root] : [root, local]) {
    const legacy = await readPipelineFile(path.join(base, LEGACY_CONFIG_DIR, CONFIG_FILE))
    if (legacy?.length) {
      await writePipelineFile(root, legacy).catch(() => {})
      return legacy
    }
  }

  const seeded = defaultPipelines()
  await writePipelineFile(root, seeded).catch(() => {})
  return seeded
}

export async function savePipelines(projectPath: string, pipelines: Pipeline[]): Promise<void> {
  const root = await pipelineStoreRootFor(projectPath)
  await writePipelineFile(root, pipelines)
}

/**
 * Watch `.farol/pipelines.json` so edits from an agent, another editor, or git
 * show up in the UI without restarting the app.
 */
export class PipelineWatcher {
  /** One for each watched project. A new one replaces it, so work of an old one can tell that it no longer counts. */
  private watches = new Map<string, { dir: string; watcher?: FSWatcher; timer?: NodeJS.Timeout }>()

  constructor(private onChange: (dir: string, projectPath: string, pipelines: Pipeline[]) => void) {}

  /** Watch the project in `dir`, a folder that was checked. `projectPath` only names it: a link there may lead elsewhere later. */
  async watch(dir: string, projectPath: string): Promise<void> {
    if (this.watches.get(projectPath)?.dir === dir) return
    this.unwatch(projectPath)
    const watch: { dir: string; watcher?: FSWatcher; timer?: NodeJS.Timeout } = { dir }
    this.watches.set(projectPath, watch)
    const current = (): boolean => this.watches.get(projectPath) === watch
    try {
      const root = await pipelineStoreRootFor(dir)
      if (!current()) return
      // Watch the directory: many tools replace the file (unlink + create),
      // which drops a file watcher but not a directory watcher.
      watch.watcher = fsSync.watch(ensureRealDir(root, CONFIG_DIR), (event, filename) => {
        if (filename && filename !== CONFIG_FILE) return
        if (!filename && event !== 'rename' && event !== 'change') return
        clearTimeout(watch.timer)
        watch.timer = setTimeout(() => {
          void loadPipelines(dir).then((pipelines) => {
            // The project may have closed, or moved to another folder, during the load.
            if (current()) this.onChange(dir, projectPath, pipelines)
          })
        }, 120)
      })
    } catch {
      /* not watchable — UI still refreshes on project load, which tries again */
      if (current()) this.watches.delete(projectPath)
    }
  }

  unwatch(projectPath: string): void {
    const watch = this.watches.get(projectPath)
    clearTimeout(watch?.timer)
    watch?.watcher?.close()
    this.watches.delete(projectPath)
  }

  /** What is watched now, by the path it was asked for under. */
  paths(): string[] {
    return [...this.watches.keys()]
  }

  stop(): void {
    for (const projectPath of this.watches.keys()) this.unwatch(projectPath)
  }
}

let userDataMigration: Promise<void> | null = null

function ensureUserDataMigrated(): Promise<void> {
  if (!userDataMigration) {
    userDataMigration = migrateUserDataFiles(app.getPath('userData')).catch(() => {})
  }
  return userDataMigration
}

function recentsFile(): string {
  return path.join(app.getPath('userData'), 'recent-projects.json')
}

export async function readRecents(): Promise<Project[]> {
  await ensureUserDataMigrated()
  try {
    const raw = JSON.parse(await fs.readFile(recentsFile(), 'utf8'))
    if (!Array.isArray(raw)) return []
    const paths = raw
      .filter((p): p is { path: string } => !!p && typeof p.path === 'string')
      .map((p) => p.path)
    // Folders get moved and deleted; don't offer ones that are gone.
    const alive = await Promise.all(
      paths.map(async (p) => ((await fs.stat(p).catch(() => null))?.isDirectory() ? p : null))
    )
    return alive.filter((p): p is string => p !== null).map(toProject).slice(0, 6)
  } catch {
    return []
  }
}

export async function pushRecent(project: Project): Promise<void> {
  const prev = await readRecents()
  const next = [project, ...prev.filter((p) => p.path !== project.path)].slice(0, 6)
  await fs.mkdir(path.dirname(recentsFile()), { recursive: true })
  await fs.writeFile(recentsFile(), JSON.stringify(next, null, 2), 'utf8').catch(() => {})
}

function workspaceFile(): string {
  return path.join(app.getPath('userData'), 'workspace.json')
}

async function readWorkspace(): Promise<Workspace> {
  await ensureUserDataMigrated()
  try {
    const raw = JSON.parse(await fs.readFile(workspaceFile(), 'utf8')) as Record<string, unknown>
    const lastProject = typeof raw.lastProject === 'string' ? raw.lastProject : null
    const sessions: Workspace['sessions'] = {}
    if (raw.sessions && typeof raw.sessions === 'object') {
      for (const [k, v] of Object.entries(raw.sessions as Record<string, unknown>)) {
        const s = sanitizeSession(v)
        if (s) sessions[k] = s
      }
    }
    const { openProjects, activeProject } = sanitizeOpenProjects(
      raw.openProjects,
      raw.activeProject,
      lastProject
    )
    const projectRoots = sanitizeProjectRoots(raw.projectRoots)
    return { lastProject, openProjects, activeProject, projectRoots, sessions, settings: sanitizeSettings(raw.settings) }
  } catch {
    return {
      lastProject: null,
      openProjects: [],
      activeProject: null,
      sessions: {},
      settings: sanitizeSettings(undefined)
    }
  }
}

async function writeWorkspace(ws: Workspace): Promise<void> {
  await fs.mkdir(path.dirname(workspaceFile()), { recursive: true })
  await fs.writeFile(workspaceFile(), JSON.stringify(ws, null, 2) + '\n', 'utf8').catch(() => {})
}

let workspaceMutation: Promise<void> = Promise.resolve()

function updateWorkspace(mutator: (workspace: Workspace) => void): Promise<void> {
  workspaceMutation = workspaceMutation.then(async () => {
    const workspace = await readWorkspace()
    mutator(workspace)
    await writeWorkspace(workspace)
  })
  return workspaceMutation
}

/** Resolves once every workspace write queued so far has hit disk. */
export function flushWorkspace(): Promise<void> {
  return workspaceMutation
}

const existingDirs = async (paths: string[]): Promise<string[]> => {
  const alive = await Promise.all(paths.map(isDir))
  return paths.filter((_, i) => alive[i])
}

async function isDir(p: string): Promise<boolean> {
  return (await fs.stat(p).catch(() => null))?.isDirectory() ?? false
}

export async function lastProjectPath(): Promise<string | null> {
  const ws = await readWorkspace()
  if (!ws.lastProject || !(await isDir(ws.lastProject))) return null
  return ws.lastProject
}

/** Waits for writes already queued, so a project that was just opened counts at once. */
export async function loadOpenProjects(): Promise<OpenProjects> {
  await workspaceMutation.catch(() => undefined)
  const ws = await readWorkspace()
  const paths = await existingDirs(ws.openProjects)
  return {
    paths,
    activePath: ws.activeProject && paths.includes(ws.activeProject) ? ws.activeProject : paths[0] ?? null
  }
}

/** Each open project with what it is held to. For the main process only: the window gets `loadOpenProjects`. */
export async function loadProjectRoots(): Promise<Map<string, ProjectRoot | undefined>> {
  await workspaceMutation.catch(() => undefined)
  // One read for both: a project that closed between two reads would lose what it is held to, and pass any check.
  const ws = await readWorkspace()
  const roots = new Map((ws.projectRoots ?? []).map((root) => [root.path, root]))
  return new Map((await existingDirs(ws.openProjects)).map((p) => [p, roots.get(p)]))
}

/**
 * Save which of `paths` are open: only those in `admitted` or already saved as open, whatever else is asked for.
 * Queues the write at once, before anything is awaited. Returns the projects open before and after.
 */
export async function saveOpenProjects(
  paths: string[],
  activePath: string | null,
  admitted: ReadonlyMap<string, ProjectRoot | undefined>
): Promise<{ previous: string[]; current: string[] }> {
  let previous: string[] = []
  let current: string[] = []
  await updateWorkspace((ws) => {
    previous = ws.openProjects
    current = [...new Set(paths)].filter((p) => admitted.has(p) || previous.includes(p))
    ws.openProjects = current
    const roots = new Map((ws.projectRoots ?? []).map((root) => [root.path, root]))
    ws.projectRoots = current.flatMap((p) => (admitted.has(p) ? admitted.get(p) : roots.get(p)) ?? [])
    ws.activeProject =
      activePath && ws.openProjects.includes(activePath) ? activePath : ws.openProjects[0] ?? null
    // Keep old builds able to restore the active repository.
    ws.lastProject = ws.activeProject
  })
  return { previous: await existingDirs(previous), current }
}

export async function loadProjectSession(
  projectPath: string,
  fallbackCwd: string
): Promise<ProjectSession | null> {
  const ws = await readWorkspace()
  const s = ws.sessions[projectPath]
  if (!s) return null
  const tabs = []
  for (const t of s.tabs) {
    const panes = await Promise.all(
      t.panes.map(async (p) => ({
        ...p,
        cwd: (await isDir(p.cwd)) ? p.cwd : fallbackCwd
      }))
    )
    tabs.push({ ...t, panes })
  }
  return { ...s, tabs }
}

/** Persist this project's tabs. Pass `last: false` when the user closed the project. */
export async function saveProjectSession(
  projectPath: string,
  session: ProjectSession,
  last: boolean
): Promise<void> {
  await updateWorkspace((ws) => {
    const clean = sanitizeSession(session)
    if (clean) ws.sessions[projectPath] = clean
    // `lastProject` remains a compatibility field; the multi-project restore
    // uses openProjects/activeProject and is updated independently.
    if (!ws.openProjects.length) {
      ws.lastProject = last ? projectPath : ws.lastProject === projectPath ? null : ws.lastProject
    }
  })
}

export async function loadSettings(): Promise<AppSettings> {
  await flushWorkspace()
  const stored = sanitizeSettings((await readWorkspace()).settings)
  setOpenRouterAgent(normalizeOpenRouterAgent(stored.openrouter?.agent))
  setProviderKeysOff(stored.providerKeysOff)
  setClaudeCatalog(stored.catalogs?.claude ?? [])
  const withKeys = withProviderKeyFlags(stored, {
    anthropic: hasSecret('anthropicApiKey'),
    openai: hasSecret('openaiApiKey')
  })
  return withJevKeyFlag(withOpenRouterKeyFlag(withKeys, hasSecret('openrouterApiKey')), hasSecret('aiGatewayApiKey'))
}

export async function saveSettings(settings: AppSettings): Promise<void> {
  setOpenRouterAgent(normalizeOpenRouterAgent(settings.openrouter?.agent))
  setProviderKeysOff(sanitizeSettings(settings).providerKeysOff)
  await updateWorkspace((ws) => {
    ws.settings = retainCatalogs(sanitizeSettings(settings), sanitizeSettings(ws.settings))
  })
}

/** Persist discovered CLI catalogs; merges over whatever is already on disk. */
export async function saveAgentCatalogs(discovered: AgentCatalogs): Promise<void> {
  await updateWorkspace((ws) => {
    const next = sanitizeSettings(ws.settings)
    const catalogs = mergeCatalogs(next.catalogs, discovered)
    ws.settings = Object.keys(catalogs).length ? { ...next, catalogs } : next
  })
}

export async function clearLastProject(): Promise<void> {
  await updateWorkspace((ws) => {
    ws.lastProject = null
  })
}
