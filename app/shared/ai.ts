/** Which coding CLI an AI pipeline step invokes. */

import { acpMcpServer, type AcpMcpServer } from './acp'
import { FAILURE_REPORT_REL } from './failure'
import { opencodeRunConfig } from './opencode-config'
import { openCodeModel } from './openrouter'
import {
  APPROVE_TOOL,
  claudeMcpConfig,
  DELEGATE_TOOLS,
  GIT_MCP_TOOLS,
  developerMcpServerOf,
  MANAGED_MCP_SERVER_KEY,
  MANAGED_TOOL_TIMEOUT_SEC,
  PIPELINE_MCP_TOOLS,
  type DeveloperMcp,
  type McpServerEntry
} from './mcp-config'

export const AI_PROVIDERS = [
  'claude',
  'codex',
  'cursor',
  'opencode',
  'omp',
  'antigravity',
  'openrouter'
] as const
export type AiProvider = (typeof AI_PROVIDERS)[number]
export type AgentMode = 'plan' | 'build'
/**
 * The binary Farol actually spawns. OpenRouter rides OpenCode or upstream pi
 * (`@mariozechner/pi-coding-agent`), which is not a provider of its own.
 */
export type AiCli = Exclude<AiProvider, 'openrouter'> | 'pi'

/** CLIs that can carry OpenRouter; both read `OPENROUTER_API_KEY` and take `openrouter/<slug>`. */
export const OPENROUTER_AGENTS = ['opencode', 'pi'] as const
export type OpenRouterAgent = (typeof OPENROUTER_AGENTS)[number]

export const OPENROUTER_AGENT_LABELS: Record<OpenRouterAgent, string> = {
  opencode: 'OpenCode',
  pi: 'Pi'
}

/** Older settings have no choice stored; they keep running OpenCode. */
export function normalizeOpenRouterAgent(value: unknown): OpenRouterAgent {
  return value === 'pi' ? 'pi' : 'opencode'
}

export const AI_LABELS: Record<AiProvider, string> = {
  claude: 'Claude',
  codex: 'Codex',
  cursor: 'Cursor',
  opencode: 'OpenCode',
  omp: 'OMP',
  antigravity: 'Antigravity',
  openrouter: 'OpenRouter'
}

/** Models each CLI accepts via `--model`. Ids are what the binary takes. */
export interface AiModel {
  id: string
  label: string
  /** Input context window in tokens, when the provider reports one. */
  contextWindow?: number
}

/**
 * Built-in fallback lists used when a live catalog has not been discovered yet
 * (CLI missing, empty cache, or Claude — which has no machine-readable list).
 */
export const AI_MODELS: Record<AiProvider, readonly AiModel[]> = {
  claude: [
    { id: 'sonnet', label: 'Sonnet 5.5' },
    { id: 'opus', label: 'Opus 5.5' },
    { id: 'fable', label: 'Fable 5.1' },
    { id: 'haiku', label: 'Haiku 5.5' }
  ],
  codex: [
    { id: 'gpt-5.6-terra', label: 'GPT-5.6 Terra' },
    { id: 'gpt-5.6-sol', label: 'GPT-5.6 Sol' },
    { id: 'gpt-5.6-luna', label: 'GPT-5.6 Luna' },
    { id: 'gpt-5.6', label: 'GPT-5.6' },
    { id: 'gpt-5.5', label: 'GPT-5.5' }
  ],
  cursor: [
    { id: 'auto', label: 'Auto' },
    { id: 'composer-2.5', label: 'Composer 2.5' },
    { id: 'gpt-5.6', label: 'GPT-5.6' },
    { id: 'claude-sonnet-5', label: 'Sonnet 5' },
    { id: 'claude-opus-5', label: 'Opus 5' },
    { id: 'gemini-3.7-flash', label: 'Gemini 3.7 Flash' },
    { id: 'gemini-3-pro', label: 'Gemini 3 Pro' },
    { id: 'grok-4.7', label: 'Grok 4.7' },
    { id: 'grok-4.6', label: 'Grok 4.6' },
    { id: 'gpt-5.5', label: 'GPT-5.5' }
  ],
  opencode: [
    { id: 'anthropic/claude-sonnet-5', label: 'Claude Sonnet 5' },
    { id: 'anthropic/claude-opus-5', label: 'Claude Opus 5' },
    { id: 'openai/gpt-5.6', label: 'GPT-5.6' },
    { id: 'openai/gpt-5.5', label: 'GPT-5.5' },
    { id: 'google/gemini-3-pro', label: 'Gemini 3 Pro' },
    { id: 'google/gemini-3-flash', label: 'Gemini 3 Flash' },
    { id: 'x-ai/grok-4.6', label: 'Grok 4.6' }
  ],
  /** `--model` fuzzy-matches, but exact catalog ids avoid an ambiguous pick. */
  omp: [
    { id: 'claude-opus-5-medium', label: 'Claude Opus 5' },
    { id: 'claude-sonnet-5-medium', label: 'Claude Sonnet 5' },
    { id: 'gpt-5.6-terra', label: 'GPT-5.6 Terra' },
    { id: 'gpt-5.6-sol', label: 'GPT-5.6 Sol' },
    { id: 'gpt-5.6-luna', label: 'GPT-5.6 Luna' },
    { id: 'gemini-3-pro', label: 'Gemini 3 Pro' },
    { id: 'gemini-3.7-flash', label: 'Gemini 3.7 Flash' },
    { id: 'composer-2.5', label: 'Composer 2.5' },
    { id: 'grok-4.6', label: 'Grok 4.6' }
  ],
  /** `agy models` gives the live list; `--model` rejects an unknown slug. */
  antigravity: [
    { id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)' },
    { id: 'gemini-4-neon-xhigh', label: 'Gemini 4 Neon (XHigh)' },
    { id: 'gemini-4-neon-medium', label: 'Gemini 4 Neon (Medium)' },
    { id: 'gemini-4-neon-low', label: 'Gemini 4 Neon (Low)' },
    { id: 'gemini-4-argon-medium', label: 'Gemini 4 Argon (Medium)' },
    { id: 'gemini-4-argon-high', label: 'Gemini 4 Argon (High)' },
    { id: 'gemini-4-argon-low', label: 'Gemini 4 Argon (Low)' },
    { id: 'gemini-4-hydrogen-high', label: 'Gemini 4 Hydrogen (High)' },
    { id: 'gemini-4-hydrogen-xhigh', label: 'Gemini 4 Hydrogen (XHigh)' },
    { id: 'gemini-4-hydrogen-medium', label: 'Gemini 4 Hydrogen (Medium)' },
    { id: 'gemini-4-hydrogen-low', label: 'Gemini 4 Hydrogen (Low)' },
    { id: 'gemini-pro-orchestrator-neon', label: 'Orchestrator (Neon)' },
    { id: 'gemini-pro-orchestrator-g1-pro', label: 'Orchestrator (Argon)' },
    { id: 'gemini-3.8-flash-high', label: 'Gemini 3.8 Flash (High)' },
    { id: 'gemini-3.8-flash-medium', label: 'Gemini 3.8 Flash (Medium)' },
    { id: 'gemini-3.8-flash-low', label: 'Gemini 3.8 Flash (Low)' },
    { id: 'claude-opus-5-5-low', label: 'Claude Opus 5.5 (Low)' },
    { id: 'claude-opus-5-5-medium', label: 'Claude Opus 5.5 (Medium)' },
    { id: 'claude-opus-5-5-high', label: 'Claude Opus 5.5 (High)' },
    { id: 'claude-sonnet-5-5-low', label: 'Claude Sonnet 5.5 (Low)' },
    { id: 'claude-sonnet-5-5-medium', label: 'Claude Sonnet 5.5 (Medium)' },
    { id: 'claude-sonnet-5-5-high', label: 'Claude Sonnet 5.5 (High)' },
    { id: 'gpt-oss-120b-medium', label: 'GPT-OSS 120B (Medium)' }
  ],
  /** Filled from the user's OpenRouter pins (or its whole catalog, unpinned). */
  openrouter: []
}

/** The chat agents that can ask the developer before a tool call: Claude through Farol's permission tool, Antigravity over ACP. */
export function canAskApproval(provider: AiProvider): boolean {
  return provider === 'claude' || provider === 'antigravity'
}

export function isAiProvider(value: unknown): value is AiProvider {
  return typeof value === 'string' && (AI_PROVIDERS as readonly string[]).includes(value)
}

export function cliFor(provider: AiProvider, via: OpenRouterAgent = 'opencode'): AiCli {
  return provider === 'openrouter' ? via : provider
}

/** Direct vendor keys Farol can hold; each feeds the env var its CLI reads. */
export const PROVIDER_KEYS = ['anthropic', 'openai'] as const
export type ProviderKey = (typeof PROVIDER_KEYS)[number]

export function isProviderKey(value: unknown): value is ProviderKey {
  return (PROVIDER_KEYS as readonly unknown[]).includes(value)
}

export const PROVIDER_KEY_ENV: Partial<Record<AiProvider, { key: ProviderKey; env: string[] }>> = {
  claude: { key: 'anthropic', env: ['ANTHROPIC_API_KEY'] },
  codex: { key: 'openai', env: ['OPENAI_API_KEY', 'CODEX_API_KEY'] }
}

export function usesOpenRouterEnv(provider: AiProvider): boolean {
  return provider === 'openrouter' || provider === 'opencode'
}

/** Any value other than `'plan'` normalizes to Build. */
export function normalizeMode(mode: AgentMode | undefined): AgentMode {
  return mode === 'plan' ? 'plan' : 'build'
}

/** Older pipelines omit `ai`; they keep running Claude. */
export function normalizeAi(value: unknown): AiProvider {
  return isAiProvider(value) ? value : 'claude'
}

/** Empty or non-string values mean "use the CLI's own default". */
export function normalizeModel(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const id = value.trim()
  return id || undefined
}

export function aiModelLabel(
  provider: AiProvider,
  model?: string,
  listed?: readonly AiModel[]
): string | undefined {
  const id = normalizeModel(model)
  // Cursor's CLI default is Auto; show it even when the model id was omitted.
  if (!id) return provider === 'cursor' ? 'Auto' : undefined
  return (listed?.length ? listed : AI_MODELS[provider]).find((m) => m.id === id)?.label ?? id
}

/** `Claude` or `Claude · Sonnet 5`. */
export function aiSelectionLabel(
  provider: AiProvider,
  model?: string,
  listed?: readonly AiModel[]
): string {
  const cli = AI_LABELS[provider]
  const label = aiModelLabel(provider, model, listed)
  return label ? `${cli} · ${label}` : cli
}

/** Models offered in the picker, plus a stored custom id so it stays selectable. */
export function modelsFor(
  provider: AiProvider,
  current?: string,
  listed?: readonly AiModel[]
): readonly AiModel[] {
  const base = listed?.length ? listed : AI_MODELS[provider]
  const id = normalizeModel(current)
  if (id && !base.some((m) => m.id === id)) return [...base, { id, label: id }]
  return base
}

/** OpenRouter appears after a key is saved and it has at least one known model. */
export function pickerProviders(openrouter?: {
  hasKey?: boolean
  pinned: string[]
  catalog?: readonly AiModel[]
}): readonly AiProvider[] {
  if (openrouter?.hasKey && (openrouter.pinned.length || openrouter.catalog?.length)) return AI_PROVIDERS
  return AI_PROVIDERS.filter((p) => p !== 'openrouter')
}

/** What the chat agent may be picked as: the picker's providers that have a chat-agent launch (CHAT_AGENT_PROVIDERS). */
export function chatPickerProviders(openrouter?: Parameters<typeof pickerProviders>[0]): readonly AiProvider[] {
  return pickerProviders(openrouter).filter((provider) => CHAT_AGENT_PROVIDERS.includes(provider))
}

/**
 * Pins are the whole OpenRouter list once there is at least one — the catalog
 * runs to hundreds of ids, and pinning is how the user narrows it. With
 * nothing pinned the full catalog shows, so the menu is never empty.
 */
export function openrouterModels(
  catalog: readonly AiModel[],
  pinned: readonly string[],
  current?: string
): readonly AiModel[] {
  const byId = new Map(catalog.map((m) => [m.id, m]))
  const listed = pinned.length ? pinned.map((id) => byId.get(id) ?? { id, label: id }) : catalog
  return modelsFor('openrouter', current, listed)
}

/** Picker options for one provider — live catalogs when present, else built-ins. */
export function providerModels(
  provider: AiProvider,
  current?: string,
  settings?: {
    openrouter?: { catalog: readonly AiModel[]; pinned: readonly string[] }
    catalogs?: Partial<Record<AiProvider, readonly AiModel[]>>
  }
): readonly AiModel[] {
  return provider === 'openrouter'
    ? openrouterModels(
        settings?.openrouter?.catalog ?? [],
        settings?.openrouter?.pinned ?? [],
        current
      )
    : modelsFor(provider, current, settings?.catalogs?.[provider])
}

/** How hard the agent thinks. Omitted means the CLI's own default. */
export const AGENT_EFFORTS = ['low', 'medium', 'high', 'max'] as const
export type AgentEffort = (typeof AGENT_EFFORTS)[number]

export const AGENT_EFFORT_LABELS: Record<AgentEffort, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  max: 'Max'
}

export function normalizeEffort(value: unknown): AgentEffort | undefined {
  return (AGENT_EFFORTS as readonly unknown[]).includes(value) ? (value as AgentEffort) : undefined
}

/**
 * Flags checked with `claude --help` (`--effort`), `codex exec -c` (`model_reasoning_effort`)
 * `omp --help` (`--thinking`) and the Antigravity headless docs (`--effort`). The other CLIs have no flag Farol can rely on.
 */
export function effortSupported(provider: AiProvider, via?: OpenRouterAgent): boolean {
  const cli = cliFor(provider, via)
  return cli === 'claude' || cli === 'codex' || cli === 'omp' || cli === 'antigravity'
}

/** argv fragment that sets the effort, or empty when there is none or the CLI has no such flag. */
export function effortArgv(cli: AiCli, effort: AgentEffort | undefined): string[] {
  if (!effort) return []
  switch (cli) {
    case 'claude':
      return ['--effort', effort]
    case 'codex':
      // Codex's top level is `xhigh`.
      return ['-c', `model_reasoning_effort="${effort === 'max' ? 'xhigh' : effort}"`]
    case 'omp':
      return ['--thinking', effort]
    case 'antigravity':
      return ['--effort', effort]
    default:
      return []
  }
}

/** Insert `--model <id>` before the trailing prompt. */
export function withModel(args: string[], model?: string): string[] {
  const id = normalizeModel(model)
  if (!id) return args
  const prompt = args[args.length - 1]
  if (prompt === undefined) return ['--model', id]
  return [...args.slice(0, -1), '--model', id, prompt]
}

export interface AiCommand {
  /** Binaries to try, in order — Cursor ships as `agent` or `cursor-agent`. */
  bins: string[]
  args: string[]
  /** Shown when none of `bins` is on PATH. */
  hint: string
  /**
   * `ndjson` means stdout is one JSON event per line, parsed by
   * `shared/agent-stream.ts`. Absent means stdout is plain text to show as-is.
   */
  stream?: 'ndjson'
  /** Run over the Agent Client Protocol (electron/acp-run.ts) instead of reading stdout as a stream. */
  acp?: AcpLaunch
  /** OpenCode settings for this run only, merged into `OPENCODE_CONFIG_CONTENT` (see `opencode-config.ts`). */
  opencodeConfig?: Record<string, unknown>
  /** Environment this run adds to the CLI's (a subagent's web search on OpenCode, say). */
  env?: Record<string, string>
}

/** `--flag <id>` to continue the CLI's own saved conversation, or empty for a new one. */
function resumeArgv(flag: string, resume: string | undefined): string[] {
  return resume ? [flag, resume] : []
}

/** OMP has no read-only sandbox, so this allowlist — inspection only, no bash/edit/write — is the gate. */
const OMP_READONLY_TOOLS = 'read,glob,grep,lsp'
/** Pi has no sandbox or approval prompts either; its gate is the same kind of allowlist. */
const PI_READONLY_TOOLS = 'read,grep,find,ls'
const PI_HINT = 'Install pi (npm i -g @mariozechner/pi-coding-agent) to run OpenRouter through Pi.'
const ANTIGRAVITY_HINT = 'Install the Antigravity CLI (https://antigravity.google/docs/cli) and sign in once with `agy` to run Antigravity.'
/** Some `agy -p` builds print nothing without a TTY; a limit makes such a run end. */
const ANTIGRAVITY_TIMEOUT = '30m'

/** `agy -p` takes the prompt as its value, so `-p <prompt>` goes last, after every other flag. */
function antigravityArgv(flags: string[], prompt: string, model: string | undefined): string[] {
  const id = normalizeModel(model)
  return [...flags, ...(id ? ['--model', id] : []), '-p', prompt]
}

/**
 * Non-interactive argv for each CLI. Cursor runs in ask mode with plain
 * text so a review step returns a string instead of Agent "ACT" chrome.
 * `--force` still auto-approves read tools so it cannot stall on a prompt.
 */
export function aiCommand(
  provider: AiProvider,
  prompt: string,
  model?: string,
  via?: OpenRouterAgent
): AiCommand {
  const cli = cliFor(provider, via)
  const passed = provider === 'openrouter' ? openCodeModel(model) : model
  switch (cli) {
    case 'codex':
      return {
        bins: ['codex'],
        // Force approval_policy=never via -c: --sandbox alone does not override a
        // user config that still asks for approval, which would hang headless reviews.
        args: withModel(
          ['exec', '-c', 'approval_policy=never', '--sandbox', 'read-only', prompt],
          passed
        ),
        hint: "Install the Codex CLI (npm i -g @openai/codex) to run Codex steps."
      }
    case 'cursor':
      return {
        bins: ['agent', 'cursor-agent'],
        args: withModel(['-p', '--force', '--mode=ask', '--output-format', 'text', prompt], passed),
        hint: 'Install the Cursor CLI (https://cursor.com/docs/cli) to run Cursor steps.'
      }
    case 'opencode':
      return {
        bins: ['opencode'],
        // Read-only like every other CLI here: the plan agent has no write
        // tools, and its shell is denied for the run (`--auto` would approve an `ask`).
        args: withModel(['run', '--auto', '--agent', 'plan', prompt], passed),
        hint: 'Install the OpenCode CLI (https://opencode.ai) to run OpenCode steps.',
        opencodeConfig: opencodeRunConfig('plan', false)
      }
    case 'omp':
      return {
        bins: ['omp'],
        // --auto-approve keeps it from waiting on an approval it can never receive.
        args: withModel(['-p', '--auto-approve', '--tools', OMP_READONLY_TOOLS, prompt], passed),
        hint: 'Install oh-my-pi (npm i -g @oh-my-pi/pi-coding-agent) to run OMP steps.'
      }
    case 'antigravity':
      return {
        bins: ['agy'],
        // Plan mode blocks edits. Headless `agy` denies any command it would ask about and then ends with no
        // output, so commands are approved, inside its OS sandbox. The timeout stops a run that prints nothing.
        args: antigravityArgv(
          [
            '--mode',
            'plan',
            '--sandbox',
            '--dangerously-skip-permissions',
            '--output-format',
            'text',
            '--print-timeout',
            ANTIGRAVITY_TIMEOUT
          ],
          prompt,
          passed
        ),
        hint: ANTIGRAVITY_HINT
      }
    case 'pi':
      return {
        bins: ['pi'],
        // Pi never asks for approval, so no auto-approve flag exists or is needed.
        args: withModel(['-p', '--tools', PI_READONLY_TOOLS, prompt], passed),
        hint: PI_HINT
      }
    case 'claude':
      return {
        bins: ['claude'],
        args: withModel(['-p', prompt], passed),
        hint: 'Install the Claude Code CLI (npm i -g @anthropic-ai/claude-code) to run Claude steps.'
      }
  }
}

/**
 * Hooks off, and Bash only inside Claude Code's sandbox: it writes only in the working folder and never in
 * .git or .farol, and a refused command is never retried outside it. When the developer is asked, a
 * sandboxed command goes through Farol's approval like any other tool; otherwise it runs without a prompt.
 */
const managedClaudeSettings = (ask: boolean): string =>
  JSON.stringify({
    disableAllHooks: true,
    sandbox: {
      enabled: true,
      autoAllowBashIfSandboxed: !ask,
      allowUnsandboxedCommands: false,
      filesystem: { denyWrite: ['.git', '.farol'] }
    }
  })

function managedClaudeCommand(
  prompt: string,
  passed: string | undefined,
  plan: boolean,
  tools: string,
  resume?: string,
  mcp?: McpServerEntry,
  askApproval?: boolean,
  effort?: AgentEffort,
  appendSystemPrompt?: string,
  developerMcp?: DeveloperMcp
): AiCommand {
  const ask = !!(askApproval && mcp && !plan)
  // A developer MCP tool is never allowed up front: its call goes to Farol's approval, as in Claude Code.
  const prompts = ask || !!developerMcp
  const free = DELEGATE_TOOLS.join(',')
  return {
    bins: ['claude'],
    // Restricted mode removes every tool `--tools` does not name, confines file access, and protects Git
    // metadata; Build names Bash, which runs sandboxed. Unknown flags fail before the model runs on older
    // CLIs. Hooks stay off, and the only MCP servers are Farol's and, in Build, the developer's own
    // (`developerMcp`): restricted mode loads none by itself.
    args: withModel(
      [
        '-p',
        '--output-format',
        'stream-json',
        '--verbose',
        ...effortArgv('claude', effort),
        // The catalog, mode and checkout context can change between resumed turns.
        ...(appendSystemPrompt ? ['--system-prompt-snapshot', 'off', '--append-system-prompt', appendSystemPrompt] : []),
        '--restricted',
        '--strict-mcp-config',
        '--disable-slash-commands',
        '--no-chrome',
        '--settings',
        managedClaudeSettings(ask),
        '--mcp-config',
        mcp ? claudeMcpConfig(mcp) : JSON.stringify({ mcpServers: {} }),
        ...(developerMcp ? [developerMcp.config] : []),
        '--disallowedTools',
        [...PIPELINE_MCP_TOOLS, ...GIT_MCP_TOOLS, ...PROTECTED_WRITE_DENY].join(','),
        '--allowedTools',
        ask ? free : `${tools},${free}`,
        ...(prompts ? ['--permission-prompt-tool', APPROVE_TOOL] : []),
        // `--tools` takes a list: a single-valued flag must follow it, or it would swallow the prompt.
        '--tools',
        tools,
        '--permission-mode',
        plan ? 'plan' : prompts ? 'default' : 'dontAsk',
        ...resumeArgv('--resume', resume),
        prompt
      ],
      passed
    ),
    hint: 'Install Claude Code (npm i -g @anthropic-ai/claude-code) to use managed Chat.',
    stream: 'ndjson'
  }
}

/**
 * The harnesses the chat agent runs on (FarolCapabilities.dfy's HasChatLaunch). Each holds its writes out of
 * Git metadata and .farol: Claude and Codex by their own sandbox, Antigravity by Farol's (Build needs it, so
 * macOS only; see launchRefusal in electron/agent-controller.ts).
 */
export const CHAT_AGENT_PROVIDERS: readonly AiProvider[] = ['claude', 'codex', 'antigravity']

export function managedGitRefusal(provider: AiProvider): string | undefined {
  if (CHAT_AGENT_PROVIDERS.includes(provider)) return undefined
  return `${AI_LABELS[provider]} has no chat-agent launch yet. Select Claude, Codex or Antigravity.`
}

/**
 * The chat agent's Build on Codex: a permission profile on Codex's `:workspace`, which writes only in the
 * checkout and keeps its `.git` read-only, with `.farol` read-only too, the temp folders (where subagents keep
 * their private copies) read-only, and the network on. Codex ignores a profile when any loaded config sets
 * `sandbox_mode`, so Farol checks that first (electron/codex-config.ts).
 */
const CODEX_CHAT_PROFILE = MANAGED_MCP_SERVER_KEY
const CODEX_CHAT_BUILD = [
  `default_permissions="${CODEX_CHAT_PROFILE}"`,
  `permissions.${CODEX_CHAT_PROFILE}.extends=":workspace"`,
  `permissions.${CODEX_CHAT_PROFILE}.filesystem={":workspace_roots"={"."="write",".farol"="read"},":tmpdir"="read",":slash_tmp"="read"}`,
  `permissions.${CODEX_CHAT_PROFILE}.network.enabled=true`
]

/** `-c` overrides that add Farol's server to one Codex run. Codex parses each value as TOML; JSON strings are TOML. */
function codexMcpOverrides(entry: McpServerEntry): string[] {
  const key = `mcp_servers.${MANAGED_MCP_SERVER_KEY}`
  const env = Object.entries(entry.env ?? {}).map(([name, value]) => `${JSON.stringify(name)}=${JSON.stringify(value)}`)
  return [
    `${key}.command=${JSON.stringify(entry.command)}`,
    `${key}.args=${JSON.stringify(entry.args)}`,
    ...(env.length ? [`${key}.env={${env.join(',')}}`] : []),
    `${key}.tool_timeout_sec=${MANAGED_TOOL_TIMEOUT_SEC}`
  ]
}

/**
 * Codex as the chat agent: `codex exec --json`, resumed by thread id each turn. Plan is the `read-only` sandbox
 * with no shell tool; Build is CODEX_CHAT_BUILD. `approval_policy=never`: exec has no way to ask, so Ask first
 * does not apply (canAskApproval) and nothing outside the sandbox runs. A turn's tool focus does not narrow it.
 */
function managedCodexCommand(prompt: string, model: string | undefined, opts: ManagedAiOptions): AiCommand {
  const plan = opts.mode === 'plan'
  const resume = opts.resume?.trim()
  const settings = [
    'approval_policy=never',
    CODEX_WEB_SEARCH,
    ...(plan ? CODEX_PLAN_LIMITS : CODEX_CHAT_BUILD),
    // `exec resume` takes no `--sandbox`; the config key sets the same mode.
    ...(plan && resume ? ['sandbox_mode="read-only"'] : []),
    ...(opts.mcp ? codexMcpOverrides(opts.mcp) : [])
  ]
  return {
    bins: ['codex'],
    args: withModel(
      [
        'exec',
        ...(resume ? ['resume'] : []),
        '--json',
        ...settings.flatMap((setting) => ['-c', setting]),
        ...effortArgv('codex', opts.effort),
        ...(plan && !resume ? ['--sandbox', 'read-only'] : []),
        ...(resume ? [resume] : []),
        prompt
      ],
      model
    ),
    hint: 'Install the Codex CLI (npm i -g @openai/codex) to use Codex in Chat.',
    stream: 'ndjson'
  }
}

/** A chat-agent turn over ACP: the prompt goes in `session/prompt`, Farol's MCP server in `session/new`. */
export interface AcpLaunch {
  mode: AgentMode
  /** Ask the developer before each tool call the agent asks about (Build only). */
  asks: boolean
  prompt: string
  resume?: string
  model?: string
  mcpServers: AcpMcpServer[]
}

/**
 * Antigravity as the chat agent: `agy acp`, one session per chat, resumed each turn. Plan is agy's own plan
 * mode; in Build Farol answers its permission requests (or asks the developer) and Farol's confinement holds
 * its writes to the checkout, out of .git and .farol. A turn's tool focus does not narrow it.
 */
function managedAntigravityCommand(prompt: string, model: string | undefined, opts: ManagedAiOptions): AiCommand {
  const plan = opts.mode === 'plan'
  const resume = opts.resume?.trim()
  const id = normalizeModel(model)
  return {
    bins: ['agy'],
    args: ['acp'],
    hint: ANTIGRAVITY_HINT,
    acp: {
      mode: plan ? 'plan' : 'build',
      asks: !!opts.askApproval && !plan,
      prompt,
      ...(resume ? { resume } : {}),
      ...(id ? { model: id } : {}),
      mcpServers: opts.mcp ? [acpMcpServer(MANAGED_MCP_SERVER_KEY, opts.mcp)] : []
    }
  }
}

/** Built-ins only: a sandboxed shell, but no code interpreter, browser automation, or native subagents. */
const MANAGED_CLAUDE_TOOLS = {
  inspect: ['Read', 'Glob', 'Grep', 'AskUserQuestion'],
  edit: ['Edit', 'Write', 'NotebookEdit'],
  web: ['WebFetch', 'WebSearch'],
  shell: ['Bash']
}

export type ManagedToolFamily = Exclude<keyof typeof MANAGED_CLAUDE_TOOLS, 'inspect'>

/** What a mode may ever use: Plan reads and searches the web; Build also edits and runs a shell. */
const modeCeiling = (plan: boolean): ManagedToolFamily[] => (plan ? ['web'] : ['edit', 'web', 'shell'])

/** The tool policy and launch ceiling use the same built-ins. */
export function managedClaudeTools(allowed: readonly ManagedToolFamily[]): string[] {
  return [...MANAGED_CLAUDE_TOOLS.inspect, ...allowed.flatMap((family) => MANAGED_CLAUDE_TOOLS[family])]
}

/** Farol runs what `.farol/` holds (pipeline steps, hooks), so a write there is a way to run commands. */
export const FAROL_FILES_REFUSAL = 'Writes to the .farol folder are disabled: Farol runs what it holds. Ask the developer to change pipelines.'

/**
 * Deny rules for the CLI itself, so a run that approves tools without asking (no permission prompt
 * reaches Farol) still cannot write Git metadata or the files Farol executes.
 */
export const PROTECTED_WRITE_DENY = ['Edit', 'Write', 'NotebookEdit'].flatMap((tool) =>
  ['.git', '.farol'].map((dir) => `${tool}(**/${dir}/**)`)
)

/**
 * A permission answer cannot add a tool beyond the mode's ceiling (no shell in Plan, no interpreter or
 * custom tool ever, but for the tools of `developerMcp`, the developer's MCP servers this run loaded) or
 * permit direct Git metadata or Farol file writes. The shell is sandboxed.
 */
export function managedToolRefusal(name: string, input: unknown, mode?: AgentMode, developerMcp: readonly string[] = []): string | undefined {
  const edit = MANAGED_CLAUDE_TOOLS.edit.includes(name)
  if (mode !== 'plan' && developerMcpServerOf(name, developerMcp)) return undefined
  if (!managedClaudeTools(modeCeiling(mode === 'plan')).includes(name)) {
    return 'This tool is disabled. Use Farol actions for Git and pipelines for checks.'
  }
  if (edit) {
    const fields = input && typeof input === 'object' ? input as Record<string, unknown> : {}
    const file = fields.file_path ?? fields.notebook_path
    if (typeof file !== 'string' || /(^|[\\/])\.git([\\/]|$)/i.test(file)) {
      return 'Direct Git metadata writes are disabled. Use Farol Git actions.'
    }
    if (/(^|[\\/])\.farol([\\/]|$)/i.test(file)) return FAROL_FILES_REFUSAL
  }
  return undefined
}

export interface ManagedAiOptions {
  appendSystemPrompt?: string
  mode?: AgentMode
  tools?: string[]
  resume?: string
  /** Farol's own MCP server for this run. */
  mcp?: McpServerEntry
  /** The developer's MCP servers, for the Claude chat agent in Build (FarolParity.dfy's UserMcp). */
  developerMcp?: DeveloperMcp
  /** Ask the developer before tool calls instead of approving them all (Claude, Build, with `mcp`). */
  askApproval?: boolean
  /** Thinking level for the supported managed CLI. */
  effort?: AgentEffort
}

/** Every launch of the chat's own agent, including resume and fallbacks, applies the same execution barrier. */
export function managedAiCommand(provider: AiProvider, prompt: string, model?: string, opts?: ManagedAiOptions): AiCommand {
  const refusal = managedGitRefusal(provider)
  if (refusal) throw new Error(refusal)
  if (provider === 'antigravity') return managedAntigravityCommand(prompt, model, opts ?? {})
  if (provider === 'codex') return managedCodexCommand(prompt, model, opts ?? {})
  const { resume: resumeId, mode, tools: requested, mcp, askApproval, effort } = opts ?? {}
  const plan = mode === 'plan'
  const ceiling = managedClaudeTools(modeCeiling(plan))
  const tools = requested === undefined ? ceiling : ceiling.filter((tool) => requested.includes(tool))
  // Their tool calls ask through Farol's server, so without it they are not loaded.
  const developerMcp = plan || !mcp || !opts?.developerMcp?.servers.length ? undefined : opts.developerMcp
  return managedClaudeCommand(prompt, model, plan, tools.join(','), resumeId?.trim() || undefined, mcp, askApproval, effort, opts?.appendSystemPrompt, developerMcp)
}

/**
 * OMP and Pi take a tool list. A subagent gets what a Claude one does (FarolParity.dfy): files and search, web
 * search (OMP's `read` also reads URLs) and, in Build, the shell under Farol's confinement; no code or browser.
 * Pi has no web tools.
 */
const OMP_SUBAGENT_PLAN_TOOLS = `${OMP_READONLY_TOOLS},web_search`
const OMP_SUBAGENT_TOOLS = `${OMP_SUBAGENT_PLAN_TOOLS},edit,write,notebook,bash`
const PI_SUBAGENT_TOOLS = `${PI_READONLY_TOOLS},edit,write,bash`

/**
 * What a Build subagent's `workspace-write` sandbox may not widen. A developer's own Codex config can add
 * `writable_roots` (the live checkout, say); clearing them keeps the run in its private copy. Its shell has
 * network, as every Build shell does.
 */
const CODEX_SUBAGENT_WRITE_LIMITS = [
  'sandbox_workspace_write.exclude_slash_tmp=true',
  'sandbox_workspace_write.exclude_tmpdir_env_var=true',
  'sandbox_workspace_write.writable_roots=[]',
  'sandbox_workspace_write.network_access=true'
]

/** Plan has no shell: Codex's `read-only` sandbox would still run commands, so its shell tool is turned off. */
const CODEX_PLAN_LIMITS = ['features.shell_tool=false']

/** Live web search in both modes, as a Claude subagent has; Codex's default answers from a cached index. */
const CODEX_WEB_SEARCH = 'web_search=live'

function subagentCodex(prompt: string, model: string | undefined, plan: boolean): AiCommand {
  return {
    bins: ['codex'],
    // `workspace-write` confines a shell command to the subagent's folder; Plan's `read-only` writes nowhere.
    // Both temp folders are left out of what it may write, because the private copies of the
    // other subagents are in one (checked with a live Codex: without this, it can write into a sibling copy).
    // `approval_policy=never` keeps a headless run from waiting.
    args: withModel(
      [
        'exec',
        '--json',
        '-c',
        'approval_policy=never',
        ...[CODEX_WEB_SEARCH, ...(plan ? CODEX_PLAN_LIMITS : CODEX_SUBAGENT_WRITE_LIMITS)].flatMap((setting) => ['-c', setting]),
        '--sandbox',
        plan ? 'read-only' : 'workspace-write',
        prompt
      ],
      model
    ),
    hint: 'Install the Codex CLI (npm i -g @openai/codex) to run Codex subagents.',
    stream: 'ndjson'
  }
}

function subagentCursor(prompt: string, model: string | undefined, plan: boolean): AiCommand {
  return {
    bins: ['agent', 'cursor-agent'],
    // `--force` approves every call. Build runs under Farol's confinement, so Cursor's own sandbox is turned
    // off: one sandbox cannot start inside another. `plan` is Cursor's own read-only mode.
    args: withModel(
      ['-p', '--force', ...(plan ? ['--mode=plan'] : ['--sandbox', 'disabled']), '--output-format', 'stream-json', prompt],
      model
    ),
    hint: 'Install the Cursor CLI (https://cursor.com/docs/cli) to run Cursor subagents.',
    stream: 'ndjson'
  }
}

function subagentOpencode(prompt: string, model: string | undefined, plan: boolean): AiCommand {
  return {
    bins: ['opencode'],
    args: withModel(
      ['run', '--format', 'json', '--auto', ...(plan ? ['--agent', 'plan'] : []), prompt],
      model
    ),
    hint: 'Install OpenCode (https://opencode.ai) to run OpenCode subagents.',
    stream: 'ndjson',
    // `--auto` approves whatever is not explicitly denied. Build keeps the shell, under Farol's confinement; Plan
    // (which runs in the live checkout, unconfined) denies the shell and every tool but reading files and the
    // web, so no configured MCP tool can write.
    opencodeConfig: opencodeRunConfig(plan ? 'plan' : 'build', false, false, plan, plan),
    // OpenCode offers `websearch` only with this set, unless the model is one of OpenCode Zen's.
    env: { OPENCODE_ENABLE_EXA: '1' }
  }
}

function subagentOmp(prompt: string, model: string | undefined, plan: boolean): AiCommand {
  return {
    bins: ['omp'],
    args: withModel(
      ['--mode', 'json', '--auto-approve', '--tools', plan ? OMP_SUBAGENT_PLAN_TOOLS : OMP_SUBAGENT_TOOLS, prompt],
      model
    ),
    hint: 'Install oh-my-pi (npm i -g @oh-my-pi/pi-coding-agent) to run OMP subagents.',
    stream: 'ndjson'
  }
}

function subagentPi(prompt: string, model: string | undefined, plan: boolean): AiCommand {
  return {
    bins: ['pi'],
    args: withModel(['--mode', 'json', '--tools', plan ? PI_READONLY_TOOLS : PI_SUBAGENT_TOOLS, prompt], model),
    hint: PI_HINT,
    stream: 'ndjson'
  }
}

function subagentAntigravity(prompt: string, model: string | undefined, plan: boolean): AiCommand {
  const id = normalizeModel(model)
  return {
    bins: ['agy'],
    // stdin is ignored, so Build approves every call, under Farol's confinement; Plan is read-only.
    args: [
      '--output-format',
      'stream-json',
      '--print-timeout',
      ANTIGRAVITY_TIMEOUT,
      ...(plan ? ['--mode', 'plan'] : ['--dangerously-skip-permissions']),
      ...(id ? ['--model', id] : []),
      '-p',
      prompt
    ],
    hint: ANTIGRAVITY_HINT,
    stream: 'ndjson'
  }
}

/**
 * Whether a subagent that writes on this CLI runs under Farol's own confinement (`subagent-sandbox.ts`).
 * Claude has its restricted mode and Codex its own sandbox; every other CLI has neither, or none Farol can
 * check, so its writes are limited by Farol, whatever tools it offers.
 */
export function needsFarolSandbox(provider: AiProvider, via?: OpenRouterAgent): boolean {
  const cli = cliFor(provider, via)
  return cli !== 'claude' && cli !== 'codex'
}

/**
 * Argv for a subagent, on any CLI. Claude keeps managed Chat's restricted mode and Codex runs in its own
 * sandbox. Every other CLI is confined by Farol (see `needsFarolSandbox`). In Build every CLI has a shell
 * with network, the same rule on each (FarolCapabilities.dfy); OMP and Pi still get a tool list with no code
 * interpreter or browser. All of them work in a private copy of the project (the controller sees to that).
 * Plan is each CLI's own read-only mode, with no shell. A subagent never resumes
 * a session, asks for approval, or loads Farol's tools.
 */
export function subagentCommand(
  provider: AiProvider,
  prompt: string,
  model: string | undefined,
  opts: ManagedAiOptions & { via?: OpenRouterAgent } = {}
): AiCommand {
  const cli = cliFor(provider, opts.via)
  // A subagent never loads the developer's MCP servers (FarolParity.dfy).
  if (cli === 'claude') return managedAiCommand(provider, prompt, model, { ...opts, developerMcp: undefined })
  const plan = opts.mode === 'plan'
  const passed = provider === 'openrouter' ? openCodeModel(model) : model
  switch (cli) {
    case 'codex':
      return subagentCodex(prompt, passed, plan)
    case 'cursor':
      return subagentCursor(prompt, passed, plan)
    case 'opencode':
      return subagentOpencode(prompt, passed, plan)
    case 'omp':
      return subagentOmp(prompt, passed, plan)
    case 'pi':
      return subagentPi(prompt, passed, plan)
    case 'antigravity':
      return subagentAntigravity(prompt, passed, plan)
  }
}

/** Prompt that points the UI chat (or a CLI) at the report a failed run left. */
export function aiFixPrompt(reportPath = FAILURE_REPORT_REL): string {
  return `Read ${reportPath} - it describes a pipeline step that just failed. Fix the errors it reports, then follow its Verify section (Farol pipelines / FAROL_PIPELINES catalog ids — do not invent a literal id).`
}

/**
 * Command to type into a real terminal so the agent picks up a failure and
 * fixes it. Unlike `aiCommand` these are the *interactive* forms — the point
 * is to leave a session the user can keep talking to.
 *
 * The prompt only ever names a fixed path, so there is nothing to quote-escape;
 * everything about the failure lives in the report file itself.
 */
export function aiFixCommand(
  provider: AiProvider,
  reportPath = FAILURE_REPORT_REL,
  via?: OpenRouterAgent
): string {
  const ask = aiFixPrompt(reportPath)
  switch (cliFor(provider, via)) {
    case 'codex':
      return `codex "${ask}"`
    case 'cursor':
      // `cursor-agent` rather than the `agent` alias, which is ambiguous on PATH.
      return `cursor-agent "${ask}"`
    case 'opencode':
      // opencode's TUI takes no opening prompt, so this one runs headless.
      return `opencode run "${ask}"`
    case 'omp':
      return `omp "${ask}"`
    case 'antigravity':
      return `agy "${ask}"`
    case 'pi':
      return `pi "${ask}"`
    case 'claude':
      return `claude "${ask}"`
  }
}

/** Interactive CLI entry point for a dedicated Terminal agent session. */
export function interactiveAiCommand(provider: AiProvider, via?: OpenRouterAgent): string {
  switch (cliFor(provider, via)) {
    case 'codex':
      return 'codex'
    case 'cursor':
      return 'cursor-agent'
    case 'opencode':
      return 'opencode'
    case 'omp':
      return 'omp'
    case 'antigravity':
      return 'agy'
    case 'pi':
      return 'pi'
    case 'claude':
      return 'claude'
  }
}
