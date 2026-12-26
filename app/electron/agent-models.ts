/** Discover per-CLI model catalogs and persist them on settings. */

import { clearDeadPidDirs } from './pid-dirs'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { createHash, randomUUID } from 'crypto'
import type { AiModel, SettingsResult } from '../shared/types'
import { AI_MODELS } from '../shared/ai'
import { developerMcpServers, MCP_SUMMARY_LIMIT, mcpLaunchEntry, mcpRelativePath, mcpServerSummary, type McpLaunchEntry } from '../shared/mcp-config'
import {
  DISCOVERABLE_PROVIDERS,
  type AgentCatalogs,
  type DiscoverableProvider,
  finalizeClaudeCatalog,
  parseClaudeHelp,
  parseClaudeModelOptions,
  parseAnthropicModels,
  parseAntigravityModels,
  parseCodexModelsCache,
  parseCursorModels,
  parseOmpModelsJson,
  parseOpenCodeModels,
  parseOpenRouterClaudeAliases,
  uniqueModels
} from '../shared/agent-models'
import { OPENROUTER_MODELS_URL } from '../shared/openrouter'
import { providerKeyOff } from './provider-keys-off'
import { peekSecret } from './secrets'
import { resolveBinFrom } from './bin'
import { execCli } from './exec-cli'
import { loadSettings, saveAgentCatalogs } from './store'

const LIST_TIMEOUT_MS = 45_000
/** Metadata fetches run in sequence, so each stays short. */
const FETCH_TIMEOUT_MS = 10_000

async function runBin(
  bins: string[],
  args: string[],
  timeout = LIST_TIMEOUT_MS
): Promise<string | null> {
  const bin = resolveBinFrom(bins)
  if (!bin) return null
  const { code, out, err } = await execCli(bin, os.homedir(), args, timeout)
  if (code !== 0) return null
  const text = out.trim() || err.trim()
  return text || null
}

async function discoverCursor(): Promise<AiModel[]> {
  const text = await runBin(['agent', 'cursor-agent'], ['--list-models'])
  return text ? parseCursorModels(text) : []
}

function readJsonFile(file: string): unknown {
  return JSON.parse(fs.readFileSync(file, 'utf8')) as unknown
}

function readCodexCache(): AiModel[] {
  try {
    return parseCodexModelsCache(readJsonFile(path.join(os.homedir(), '.codex', 'models_cache.json')))
  } catch {
    return []
  }
}

function readClaudeOptionsCache(): AiModel[] {
  try {
    const raw = readJsonFile(path.join(os.homedir(), '.claude.json'))
    const rec = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null
    return parseClaudeModelOptions(rec?.additionalModelOptionsCache)
  } catch {
    return []
  }
}

/** A developer MCP server's configuration, as a trust or a grant remembers it: another command is another server. */
export const mcpPrint = (config: unknown): string => createHash('sha256').update(JSON.stringify(config)).digest('hex')

/**
 * A server's entry as Chat starts it, built only from the fields `mcpLaunchEntry` checked; undefined for an
 * entry Farol does not start. Its program runs from `neutral`, a new empty folder of Farol's for this
 * server and this launch alone, not from the checkout Chat works in. What a launcher looks up beside itself
 * (`node server`, `npx pkg` and its `node_modules/.bin`, `python -m pkg`, a `PATH` naming `./x`) is then
 * never a file of the checkout. An address starts no program.
 */
export function fromNeutralFolder(entry: unknown, neutral: string): McpLaunchEntry | undefined {
  const checked = mcpLaunchEntry(entry)
  if (!checked || !('command' in checked)) return checked
  return { ...checked, command: '/bin/sh', args: ['-c', 'cd "$1" && shift && exec "$@"', 'farol-mcp', neutral, checked.command, ...checked.args] }
}

/** Why a server is never started, whatever the developer answers; undefined when it may be asked about. */
function startRefusal(entry: unknown): string | undefined {
  if (!mcpLaunchEntry(entry)) return 'Its configuration is not one Farol starts: a program with arguments and environment, or an http or sse address with headers, and nothing else.'
  if (mcpServerSummary(entry).length > MCP_SUMMARY_LIMIT) return 'Its configuration is too long to show you in full.'
  // The path is not repeated: the reason is shown in Chat, and what reads as a path can be a key.
  return mcpRelativePath(entry) && 'Its program or one of its arguments is a relative path, which names another file in another folder, or after the folder changes. Use an absolute path.'
}

/** One server Farol is about to start for Chat in `cwd`. With `refused`, it may not start: the developer is only told why. */
export interface McpStartAsk {
  name: string
  entry: unknown
  cwd: string
  /** The chat that starts it, which shows the question. */
  taskId?: string
  refused?: string
  /** Aborts when the chat that asked was stopped: the question is taken back. */
  signal?: AbortSignal
}

/** Ask the developer whether Farol may start this server; undefined when nobody can be asked now, or the chat was stopped. */
export type McpStartConfirm = (ask: McpStartAsk) => Promise<boolean | undefined>

const TRUST_DIR = 'developer-mcp-trust'

/**
 * The developer's own MCP servers (user scope) for the Claude chat agent. `read` takes them from the Claude
 * config, less Farol's own names, and hands out only those the developer let Farol start in that folder: a
 * server starts its program as soon as the CLI launches, before any of its tools asks, and what it names
 * (`node server.js`) can be another program in another folder. Each is asked about once for a folder
 * (`confirm`), and again when its configuration changes. A yes is kept on this machine as one empty file
 * named by a hash of folder, name and configuration, so no two processes ever rewrite the same file; a no
 * holds for this session. One that names its program by a relative path is never started. `write` gives one
 * launch its own file holding exactly the servers it was handed, in `userData` for this user alone, and
 * `release` removes it when that launch ends: an entry can hold keys, and no launch reads a file another
 * one wrote. Each app process keeps its files in a folder of its own (its pid), and clears only the folders
 * of processes that are gone, never a live one's.
 */
export function createDeveloperMcp(userData: () => string, confirm: McpStartConfirm, home = os.homedir(), pid = process.pid) {
  /** The trust keys the developer said no to in this session. */
  const declined = new Set<string>()
  /** One read at a time for each folder: two chats starting together there ask about a server once, and another folder's chat waits for neither. */
  const asking = new Map<string, Promise<unknown>>()

  /** Whether one server may start in `cwd`: asked about unless that was settled before. Undefined once the chat was stopped. */
  async function mayStart(ask: McpStartAsk): Promise<boolean | undefined> {
    const dir = path.join(userData(), TRUST_DIR)
    const key = mcpPrint([ask.cwd, ask.name, mcpPrint(ask.entry)])
    const refused = startRefusal(ask.entry)
    if (declined.has(key)) return false
    if (!refused && fs.existsSync(path.join(dir, key))) return true
    // A stopped chat asks nothing more and keeps nothing.
    if (ask.signal?.aborted) return undefined
    const answer = await confirm({ ...ask, refused })
    if (ask.signal?.aborted) return undefined
    const yes = answer === true && !refused
    // Nobody to ask is no answer: asked again next time.
    if (!yes && answer !== undefined) declined.add(key)
    if (!yes) return false
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    fs.writeFileSync(path.join(dir, key), '', { mode: 0o600 })
    return true
  }

  async function trusted(servers: Record<string, unknown>, cwd: string, signal?: AbortSignal, taskId?: string): Promise<Record<string, unknown>> {
    const out: Record<string, unknown> = {}
    for (const [name, entry] of Object.entries(servers)) {
      const may = await mayStart({ name, entry, cwd, signal, taskId })
      if (may === undefined) return {}
      if (may) out[name] = entry
    }
    return out
  }

  /** The launch files in use now, removed when the app quits before their launches end. */
  const live = new Set<string>()
  /** Remove one launch's folder: its config and the folders its servers ran in. */
  const remove = (launch: string): void => {
    // Never throws: a folder that cannot be removed must not turn a finished run into a failed one. It stays
    // listed, so quitting tries again, and after that the next start clears this process's folder.
    try {
      fs.rmSync(launch, { recursive: true, force: true })
      live.delete(launch)
    } catch {}
  }

  return {
    /**
     * The servers to start for a chat running in `cwd`. Never rejects: a config that cannot be read, or a
     * trust that cannot be kept, means no servers. Resolves with none as soon as `signal` aborts, and a
     * stopped chat's turn in the queue asks nothing. A yes is for the real folder: when `cwd` has come to lead
     * to another one while this waited, there are none this time, and the next launch asks for the new one.
     */
    read(cwd: string, signal?: AbortSignal, taskId?: string): Promise<Record<string, unknown> | undefined> {
      let folder: string
      try {
        folder = fs.realpathSync(cwd)
      } catch {
        return Promise.resolve(undefined)
      }
      const result = (asking.get(folder) ?? Promise.resolve())
        .then(async () => {
          const moved = (): boolean => fs.realpathSync(cwd) !== folder
          if (moved()) return undefined
          const servers = await trusted(developerMcpServers(readJsonFile(path.join(home, '.claude.json'))), folder, signal, taskId)
          return Object.keys(servers).length && !moved() ? servers : undefined
        })
        .catch(() => undefined)
      asking.set(folder, result)
      void result.then(() => {
        if (asking.get(folder) === result) asking.delete(folder)
      })
      if (!signal) return result
      return new Promise((resolve) => {
        const stop = (): void => resolve(undefined)
        signal.addEventListener('abort', stop, { once: true })
        if (signal.aborted) stop()
        void result.then((servers) => {
          signal.removeEventListener('abort', stop)
          resolve(servers)
        })
      })
    },
    /** At app start: remove the launch files that app processes which ended without cleaning up left behind. */
    clearStale(): void {
      try {
        clearDeadPidDirs(path.join(userData(), 'developer-mcp'), pid)
      } catch {}
    },
    /** The app is quitting: no launch file, which can hold keys, outlives it. */
    stop(): void {
      for (const launch of live) remove(launch)
    },
    /** Undefined when the file cannot be written: the launch then goes without these servers. */
    write(mcpServers: Record<string, unknown>): { config: string; release(): void } | undefined {
      // One folder for each launch, in this process's own: the config, and a new empty folder for each server to run in.
      const launch = path.join(userData(), 'developer-mcp', String(pid), randomUUID())
      const config = path.join(launch, 'config.json')
      try {
        // Programs are started through /bin/sh from their folder: where there is none, none is started.
        if (process.platform === 'win32') return undefined
        fs.mkdirSync(launch, { recursive: true, mode: 0o700 })
        // Listed before anything that can hold a key is written, so a failure partway is cleaned up too.
        live.add(launch)
        const started = Object.entries(mcpServers).map(([name, entry], i) => {
          const neutral = path.join(launch, `cwd-${i}`)
          fs.mkdirSync(neutral, { mode: 0o700 })
          return [name, fromNeutralFolder(entry, neutral)]
        })
        // `read` hands out none that Farol does not start; one that got here anyway is left out.
        const mcpServersChecked = Object.fromEntries(started.filter(([, entry]) => entry))
        fs.writeFileSync(config, JSON.stringify({ mcpServers: mcpServersChecked }), { mode: 0o600, flag: 'wx' })
        return { config, release: () => remove(launch) }
      } catch {
        // A write that failed partway leaves nothing behind (where there is no such folder, there is nothing).
        remove(launch)
        return undefined
      }
    }
  }
}

/** Newest model per line with its context window; empty when offline or rejected. */
async function fetchJson(url: string, headers?: Record<string, string>): Promise<unknown> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), headers })
    return res.ok ? ((await res.json()) as unknown) : null
  } catch {
    return null
  }
}

async function fetchClaudeAliases(): Promise<AiModel[]> {
  const key = providerKeyOff('anthropic') ? null : peekSecret('anthropicApiKey')
  if (key) {
    const body = await fetchJson('https://api.anthropic.com/v1/models?limit=1000', {
      'x-api-key': key,
      'anthropic-version': '2023-06-01'
    })
    const aliases = parseAnthropicModels(body)
    if (aliases.length) return aliases
  }
  // No usable key (missing, switched off or rejected): the public catalog still has the windows.
  return parseOpenRouterClaudeAliases(await fetchJson(OPENROUTER_MODELS_URL))
}

async function discoverClaude(): Promise<AiModel[]> {
  const [live, text] = await Promise.all([fetchClaudeAliases(), runBin(['claude'], ['--help'])])
  const fromHelp = text ? parseClaudeHelp(text) : []
  const local = finalizeClaudeCatalog([...fromHelp, ...readClaudeOptionsCache(), ...AI_MODELS.claude])
  // Per alias the order is live, then the last discovered catalog, then local, so a partial reply keeps known windows.
  const cached = (await loadSettings()).catalogs?.claude ?? []
  // A live row without a window takes the saved one, but only for the same model version (same label).
  const withWindow = (m: AiModel): AiModel =>
    m.contextWindow ? m : { ...m, contextWindow: cached.find((c) => c.id === m.id && c.label === m.label)?.contextWindow }
  return uniqueModels([...live.map(withWindow), ...cached, ...local])
}

async function discoverCodex(forceRefresh: boolean): Promise<AiModel[]> {
  if (!forceRefresh) {
    const cached = readCodexCache()
    if (cached.length) return cached
  }
  const text = await runBin(['codex'], ['debug', 'models'])
  if (text) {
    try {
      const parsed = parseCodexModelsCache(JSON.parse(text) as unknown)
      if (parsed.length) return parsed
    } catch {
      /* fall through to the on-disk cache */
    }
  }
  return readCodexCache()
}

async function discoverOpenCode(forceRefresh: boolean): Promise<AiModel[]> {
  const args = forceRefresh ? ['models', '--refresh'] : ['models']
  const text = await runBin(['opencode'], args)
  return text ? parseOpenCodeModels(text) : []
}

async function discoverOmp(forceRefresh: boolean): Promise<AiModel[]> {
  if (forceRefresh) {
    // Best-effort catalog pull; listing still works from the local db if this fails.
    await runBin(['omp'], ['models', 'refresh'], LIST_TIMEOUT_MS)
  }
  const text = await runBin(['omp'], ['models', '--json'])
  if (!text) return []
  try {
    return parseOmpModelsJson(JSON.parse(text) as unknown)
  } catch {
    return []
  }
}

async function discoverOne(
  provider: DiscoverableProvider,
  forceRefresh: boolean
): Promise<AiModel[]> {
  switch (provider) {
    case 'claude':
      return discoverClaude()
    case 'cursor':
      return discoverCursor()
    case 'codex':
      return discoverCodex(forceRefresh)
    case 'opencode':
      return discoverOpenCode(forceRefresh)
    case 'omp':
      return discoverOmp(forceRefresh)
    case 'antigravity': {
      const text = await runBin(['agy'], ['models'])
      return text ? parseAntigravityModels(text) : []
    }
  }
}

let catalogRefresh: Promise<unknown> = Promise.resolve()

async function refreshNow(forceRefresh: boolean): Promise<SettingsResult> {
  const settled = await Promise.all(
    DISCOVERABLE_PROVIDERS.map(async (provider) => {
      try {
        return [provider, await discoverOne(provider, forceRefresh)] as const
      } catch {
        return [provider, [] as AiModel[]] as const
      }
    })
  )
  const discovered: AgentCatalogs = {}
  for (const [provider, models] of settled) {
    if (models.length) discovered[provider] = models
  }
  await saveAgentCatalogs(discovered)
  return { settings: await loadSettings() }
}

export async function refreshAgentCatalogs(opts?: {
  forceRefresh?: boolean
}): Promise<SettingsResult> {
  const forceRefresh = opts?.forceRefresh === true
  const run = catalogRefresh.then(
    () => refreshNow(forceRefresh),
    () => refreshNow(forceRefresh)
  )
  catalogRefresh = run
  return run
}
