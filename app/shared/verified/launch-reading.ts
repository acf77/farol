/**
 * Reading what a launch passes its CLI, for the property tests that hold launches to the Dafny models
 * (capabilities-properties.test.ts, parity-properties.test.ts).
 */
import { AI_PROVIDERS, OPENROUTER_AGENTS, type AiCommand, type OpenRouterAgent } from '../ai'

/** Every subagent harness: each provider, and OpenRouter on each CLI it rides. */
export const SUBAGENTS = [
  ...AI_PROVIDERS.filter((p) => p !== 'openrouter').map((provider) => ({ provider, via: undefined as OpenRouterAgent | undefined })),
  ...OPENROUTER_AGENTS.map((via) => ({ provider: 'openrouter' as const, via }))
]
export type Subagent = (typeof SUBAGENTS)[number]
export const subagentName = (s: Subagent): string => (s.via ? `${s.provider} on ${s.via}` : s.provider)

export const MODES = [
  { mode: 'build' as const, plan: false },
  { mode: 'plan' as const, plan: true }
]

/** The value after `key`, or '' when the flag is absent. */
export function flag(cmd: AiCommand, key: string): string {
  const at = cmd.args.indexOf(key)
  return at < 0 ? '' : (cmd.args[at + 1] ?? '')
}

/** The `--tools` list. */
export const tools = (cmd: AiCommand): string[] => flag(cmd, '--tools').split(',').filter(Boolean)
export const listed = (cmd: AiCommand, tool: string): boolean => tools(cmd).includes(tool)

/** Codex's `-c` settings. */
export const codexSettings = (cmd: AiCommand): string[] => cmd.args.filter((_, i) => cmd.args[i - 1] === '-c')

/** OpenCode's rule for a tool in a run's config: the agent's own rules first, then the run's, then `*`. */
export function opencodeRule(cmd: AiCommand, tool: string): unknown {
  const config = (cmd.opencodeConfig ?? {}) as { permission?: Record<string, unknown>; agent?: Record<string, { permission?: Record<string, unknown> }> }
  const agent = flag(cmd, '--agent') ? (config.agent?.[flag(cmd, '--agent')]?.permission ?? {}) : {}
  const run = config.permission ?? {}
  return agent[tool] ?? run[tool] ?? agent['*'] ?? run['*']
}
