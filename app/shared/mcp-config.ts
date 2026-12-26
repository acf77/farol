/** Where agents look for Farol's MCP server. Same JSON shape in each. */
export const MCP_CONFIG_REL_PATHS = ['.mcp.json', '.cursor/mcp.json'] as const

export const MCP_SERVER_KEY = 'farol'
/** Pre-rename MCP key — drop it when writing `farol` so agents stop spawning BuildFlow.app. */
const LEGACY_MCP_SERVER_KEY = 'buildflow'

export interface McpServerEntry {
  command: string
  args: string[]
  env?: Record<string, string>
}

/**
 * Merge Farol's entry into an existing MCP JSON config, touching nothing
 * else — the file may already list other servers (project or `~/.cursor`).
 * Same shape for Claude (`.mcp.json`) and Cursor (`.cursor/mcp.json`).
 * Also removes a leftover `buildflow` key from the rename.
 * Returns null when the file already says exactly this, so it is not rewritten
 * (and so opening a project does not dirty the working tree).
 */
export function mergeMcpConfig(existing: string, entry: McpServerEntry): string | null {
  let root: Record<string, unknown> = {}
  if (existing.trim()) {
    try {
      const parsed = JSON.parse(existing)
      // Anything that is not a JSON object is not ours to rewrite.
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
      root = parsed as Record<string, unknown>
    } catch {
      return null
    }
  }
  const servers =
    root.mcpServers && typeof root.mcpServers === 'object' && !Array.isArray(root.mcpServers)
      ? { ...(root.mcpServers as Record<string, unknown>) }
      : {}
  const hadLegacy = LEGACY_MCP_SERVER_KEY in servers
  delete servers[LEGACY_MCP_SERVER_KEY]
  const current = servers[MCP_SERVER_KEY]
  if (!hadLegacy && current && JSON.stringify(current) === JSON.stringify(entry)) return null
  const next = {
    ...root,
    mcpServers: { ...servers, [MCP_SERVER_KEY]: entry }
  }
  return JSON.stringify(next, null, 2) + '\n'
}

/**
 * Farol's own server inside managed Chat. A key of its own, so the project's
 * `farol` entry (pipeline tools for agents outside Farol) cannot shadow it.
 */
export const MANAGED_MCP_SERVER_KEY = 'farol-chat'
/** Set on the managed server so `mcp.ts` serves Chat's tools, not the pipeline tools. */
export const MANAGED_ENV = 'FAROL_MANAGED'
/** The Chat task a managed server belongs to. */
export const TASK_ENV = 'FAROL_TASK_ID'
/** The secret the managed bridge expects with every request. */
export const TOKEN_ENV = 'FAROL_CHAT_TOKEN'
/** Set when the server belongs to a subagent: it may ask for approval but not delegate. */
export const DELEGATE_ENV = 'FAROL_DELEGATE_ID'
/** The managed tools this server offers, comma-separated. */
export const TOOLS_ENV = 'FAROL_TOOLS'

/**
 * The project `farol` server's tools, as managed Claude names them. Chat must
 * not call them: the agent selects pipelines with FAROL_PIPELINES and the
 * harness runs them, whereas an MCP run (origin `agent`) never hands its
 * failures back for repair.
 */
export const PIPELINE_MCP_TOOLS = [`mcp__${MCP_SERVER_KEY}__list_pipelines`, `mcp__${MCP_SERVER_KEY}__run_pipeline`]

/**
 * The project `farol` server's Git tools, for agents outside Farol. Managed Chat asks for a
 * Git action with a `FAROL_GIT` line, which Farol performs once validation has passed and
 * with the files the turn changed, so Chat must not call these.
 */
export const GIT_MCP_TOOLS = [
  'git_status',
  'git_diff',
  'git_log',
  'git_show',
  'git_commit',
  'git_push',
  'git_create_pr',
  'git_pr_view',
  'git_pr_comments',
  'git_ci_log',
  'git_edit_pr',
  'git_comment_pr'
].map((name) => `mcp__${MCP_SERVER_KEY}__${name}`)

/**
 * Tools the managed server offers. Until there is one, managed Chat does not
 * start the server at all: a server with no tools fails the client's tool
 * listing and shows up as a broken server.
 */
export const MANAGED_MCP_TOOLS = ['delegate', 'delegate_many', 'approve'] as const
export type ManagedTool = (typeof MANAGED_MCP_TOOLS)[number]

/** Most subagents one `delegate_many` call runs at the same time. */
export const MAX_PARALLEL_SUBAGENTS = 3

/** The longest one delegate call may run its subagents before Farol stops them. */
export const SUBAGENT_DEADLINE_HOURS = 2

/**
 * The tools one run's server offers: `delegate` and `delegate_many` for the
 * chat's own agent (never a subagent's), and `approve` only where Claude asks
 * through it (Ask first, or a run with the developer's MCP servers, whose tools
 * always ask) — no other CLI needs it, and a model that sees it might call it.
 */
export function managedToolsFor(run: { subagent: boolean; claudeAsks: boolean }): ManagedTool[] {
  return [
    ...(run.subagent ? [] : (['delegate', 'delegate_many'] as const)),
    ...(run.claudeAsks ? (['approve'] as const) : [])
  ]
}

/** The tools `env` names; absent means all of them, as before `FAROL_TOOLS` existed. */
export function servedTools(env: Record<string, string | undefined>): ManagedTool[] {
  const listed = env[TOOLS_ENV]
  if (listed === undefined) return [...MANAGED_MCP_TOOLS]
  return MANAGED_MCP_TOOLS.filter((tool) => listed.split(',').includes(tool))
}

/**
 * The managed tool Claude's `--permission-prompt-tool` points at: it asks the
 * developer in Chat whether a tool call may run.
 */
export const APPROVE_TOOL = `mcp__${MANAGED_MCP_SERVER_KEY}__approve`
/** Farol's own tools for handing work to subagents, which never need the developer's approval. */
export const DELEGATE_TOOLS = (['delegate', 'delegate_many'] as const).map(
  (tool) => `mcp__${MANAGED_MCP_SERVER_KEY}__${tool}`
)

/** The supported managed CLI's name for one of those tools. */
export function isDelegateToolName(name: string): boolean {
  return DELEGATE_TOOLS.includes(name)
}

/**
 * The developer's own MCP servers for the Claude chat agent in Build: a config file holding exactly those
 * (a path, never the entries themselves on the command line, since an entry can hold keys) and their names.
 */
export interface DeveloperMcp {
  config: string
  servers: string[]
}

/** Claude's name prefix for a server's tools: characters outside its tool-name set become `_`. */
const developerToolPrefix = (server: string): string => `mcp__${server.replace(/[^a-zA-Z0-9_-]/g, '_')}__`

/**
 * The servers of a Claude MCP config (`{ mcpServers }`) the chat agent may load, by name. Left out: Farol's
 * own two, and any server whose tools could be taken for another's or for Farol's (the same prefix once
 * Claude rewrites the name, or one prefix inside the other), so an approval always names the right server.
 */
export function developerMcpServers(config: unknown): Record<string, unknown> {
  const servers = (config as { mcpServers?: unknown } | null)?.mcpServers
  if (!servers || typeof servers !== 'object') return {}
  const names = Object.keys(servers)
  const apart = (a: string, b: string): boolean => !a.startsWith(b) && !b.startsWith(a)
  const clear = (name: string): boolean =>
    [MCP_SERVER_KEY, MANAGED_MCP_SERVER_KEY, ...names.filter((other) => other !== name)].every((other) =>
      apart(developerToolPrefix(name), developerToolPrefix(other))
    )
  return Object.fromEntries(Object.entries(servers).filter(([name]) => clear(name)))
}

/** A server entry Farol knows how to start, holding nothing but the fields it read and checked. */
export type McpLaunchEntry =
  | { command: string; args: string[]; env?: Record<string, string> }
  | { type: 'http' | 'sse'; url: string; headers?: Record<string, string> }

const isStrings = (value: unknown): value is Record<string, string> =>
  !!value && typeof value === 'object' && !Array.isArray(value) && Object.values(value).every((item) => typeof item === 'string')

function stdioEntry(record: Record<string, unknown>): McpLaunchEntry | undefined {
  const { command, args = [], env } = record
  if (typeof command !== 'string' || !command.trim()) return undefined
  if (!Array.isArray(args) || !args.every((arg): arg is string => typeof arg === 'string')) return undefined
  if (env !== undefined && !isStrings(env)) return undefined
  return { command, args, ...(env ? { env } : {}) }
}

function remoteEntry(record: Record<string, unknown>): McpLaunchEntry | undefined {
  const { type, url, headers } = record
  if ((type !== 'http' && type !== 'sse') || typeof url !== 'string' || !/^https?:\/\//.test(url)) return undefined
  if (headers !== undefined && !isStrings(headers)) return undefined
  return { type, url, ...(headers ? { headers } : {}) }
}

const ENTRY_KEYS = { stdio: ['type', 'command', 'args', 'env'], remote: ['type', 'url', 'headers'] }

/**
 * A developer's server entry as Farol starts it, or undefined when it is anything but a program with
 * arguments and environment, or an address with headers. An entry with any other field (a helper command, a
 * working directory, something a later CLI adds) is not started: Farol could neither show it nor confine it.
 */
export function mcpLaunchEntry(entry: unknown): McpLaunchEntry | undefined {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return undefined
  const record = entry as Record<string, unknown>
  const stdio = record.type === undefined || record.type === 'stdio'
  if (!Object.keys(record).every((key) => ENTRY_KEYS[stdio ? 'stdio' : 'remote'].includes(key))) return undefined
  return stdio ? stdioEntry(record) : remoteEntry(record)
}

/** The longest summary a dialog shows whole; a server whose summary is longer is not started. */
export const MCP_SUMMARY_LIMIT = 2000

/**
 * What the developer is shown of a server before Farol starts it: the program and its arguments, or the
 * address, and only the names of what its environment and headers set, whose values can be keys. Each part
 * is quoted, so two different argument lists never read the same, and nothing is cut.
 */
export function mcpServerSummary(entry: unknown): string {
  return describeServer(entry, (command, args) => quoted([command, ...args]), (url) => quoted([url]), quoted)
}

/**
 * The same for the app's window, which never gets a value that can be a key: how many arguments there are
 * and not one of them, and the host alone of an address. A program or a name is shown only when it reads as
 * a plain one: an entry can be set up wrong, as `paper --token=KEY` in place of a program.
 */
export function mcpServerOutline(entry: unknown): string {
  return describeServer(
    entry,
    (command, args) => `${programName(command) ?? 'a program'}${args.length ? ` with ${args.length} argument${args.length === 1 ? '' : 's'}` : ''}`,
    (url) => (URL.canParse(url) ? new URL(url).host : 'an address'),
    (keys) => quoted(keys.map((key) => plainName(key) ?? 'another name'))
  )
}

/** The file a command names, when the whole of it is a bare name or a plain path: no space, `=` or address anywhere in it. */
const programName = (command: string): string | undefined =>
  /^\/?(?:[\w.@+-]+\/)*[\w.-]+$/.test(command) ? plainName(command.split('/').pop()) : undefined

const plainName = (value = ''): string | undefined => (/^[\w.-]{1,64}$/.test(value) ? value : undefined)

const quoted = (parts: string[]): string => parts.map((part) => JSON.stringify(part)).join(' ')

function describeServer(
  entry: unknown,
  program: (command: string, args: string[]) => string,
  address: (url: string) => string,
  setNames: (keys: string[]) => string
): string {
  const record = entry && typeof entry === 'object' && !Array.isArray(entry) ? (entry as Record<string, unknown>) : {}
  const names = (value: unknown): string => (value && typeof value === 'object' ? setNames(Object.keys(value)) : '')
  const args = Array.isArray(record.args) ? record.args.filter((arg) => typeof arg === 'string') : []
  const lines = [
    typeof record.command === 'string' ? `Runs: ${program(record.command, args)}` : '',
    typeof record.url === 'string' ? `Connects to: ${address(record.url)}` : '',
    names(record.env) ? `Sets: ${names(record.env)}` : '',
    names(record.headers) ? `Sends headers: ${names(record.headers)}` : ''
  ].filter(Boolean)
  return (lines.length ? lines : ['Its configuration names no program or address.']).join('\n')
}

/**
 * The part of a server's configuration that names a program or a file relative to the folder Chat runs in,
 * whose content the checkout decides; undefined when there is none. A bare program name is looked up on
 * PATH; a flag, an address and a package (`@scope/pkg`, `pkg@1`) are not files.
 */
export function mcpRelativePath(entry: unknown): string | undefined {
  const record = entry && typeof entry === 'object' && !Array.isArray(entry) ? (entry as Record<string, unknown>) : {}
  const absolute = (value: string): boolean => /^(\/|~|[A-Za-z]:[\\/]|\\\\)/.test(value)
  const command = typeof record.command === 'string' ? record.command : ''
  if (/[\\/]/.test(command) && !absolute(command)) return command
  const args = Array.isArray(record.args) ? record.args.filter((arg): arg is string => typeof arg === 'string') : []
  return args.find((arg) => !absolute(arg) && !/^[-@]|:\/\/|^[\w.-]+@/.test(arg) && /[\\/]|\.\w+$/.test(arg))
}

/** Whether a tool is an MCP server's other than Farol's own: its input is the developer's or a third party's, and may hold a secret. */
export function isOutsideMcpTool(name: string): boolean {
  return name.startsWith('mcp__') && ![MCP_SERVER_KEY, MANAGED_MCP_SERVER_KEY].some((own) => name.startsWith(developerToolPrefix(own)))
}

/** Which of `servers` the tool `name` belongs to, by Claude's name for it. */
export function developerMcpServerOf(name: string, servers: readonly string[]): string | undefined {
  return servers.find((server) => name.startsWith(developerToolPrefix(server)))
}

/**
 * How long the parent CLI may wait on one managed tool call. Subagents have no
 * time cap of their own, so this is only there because the clients insist on
 * one: a day, in each client's unit.
 */
export const MANAGED_TOOL_TIMEOUT_SEC = 24 * 60 * 60

/** Whether this MCP server process should offer `list_pipelines` / `run_pipeline`. */
export function servesPipelineTools(env: Record<string, string | undefined>): boolean {
  return env[MANAGED_ENV] !== '1'
}

/** `base` (the app's `mcp.js` entry, pointed at the managed socket) started for one managed Chat task. */
export function managedMcpEntry(
  base: McpServerEntry,
  taskId: string,
  delegateId?: string,
  tools?: readonly ManagedTool[]
): McpServerEntry {
  return {
    ...base,
    env: {
      ...base.env,
      [MANAGED_ENV]: '1',
      [TASK_ENV]: taskId,
      ...(delegateId ? { [DELEGATE_ENV]: delegateId } : {}),
      ...(tools ? { [TOOLS_ENV]: tools.join(',') } : {})
    }
  }
}

/** Inline value for Claude's `--mcp-config`, which takes a JSON string as well as a path. */
export function claudeMcpConfig(entry: McpServerEntry): string {
  return JSON.stringify({ mcpServers: { [MANAGED_MCP_SERVER_KEY]: entry } })
}
