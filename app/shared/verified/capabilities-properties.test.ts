/**
 * Farol's real launches and Git policy against the rules FarolCapabilities.dfy proves. Each test
 * reads what the code actually allows; a failure is a place where the code breaks a rule (see
 * "Managed Chat capabilities" in README.md).
 */
import { describe, expect, it } from 'vitest'
import {
  AI_PROVIDERS,
  OPENROUTER_AGENTS,
  managedAiCommand,
  managedToolRefusal,
  needsFarolSandbox,
  subagentCommand,
  type AiCommand,
  type OpenRouterAgent
} from '../ai'
import { delegateRefusal } from '../delegate-policy'
import { gitActionRefusal, type GitAction } from '../git-action'
import { GIT_MCP_TOOLS } from '../mcp-config'

const harnesses = [
  ...AI_PROVIDERS.filter((p) => p !== 'openrouter').map((provider) => ({ provider, via: undefined as OpenRouterAgent | undefined })),
  ...OPENROUTER_AGENTS.map((via) => ({ provider: 'openrouter' as const, via }))
]
const modes = [
  { mode: 'build' as const, plan: false },
  { mode: 'plan' as const, plan: true }
]
const name = (h: (typeof harnesses)[number]): string => (h.via ? `${h.provider} on ${h.via}` : h.provider)

const flag = (cmd: AiCommand, key: string): string => {
  const at = cmd.args.indexOf(key)
  return at < 0 ? '' : (cmd.args[at + 1] ?? '')
}
const listed = (cmd: AiCommand, tool: string): boolean => flag(cmd, '--tools').split(',').includes(tool)

/** Whether a launch lets its run use a shell, read from the flags each CLI takes. */
const SHELL: Record<string, (cmd: AiCommand) => boolean> = {
  claude: (cmd) => listed(cmd, 'Bash'),
  // Codex runs commands in every sandbox mode (read-only only stops them writing) unless its shell tool is off.
  codex: (cmd) => !cmd.args.includes('features.shell_tool=false'),
  agent: (cmd) => !cmd.args.includes('--mode=plan'),
  opencode: (cmd) => {
    const rules = (cmd.opencodeConfig?.permission ?? {}) as Record<string, unknown>
    return (rules.bash ?? rules['*']) !== 'deny'
  },
  omp: (cmd) => listed(cmd, 'bash'),
  pi: (cmd) => listed(cmd, 'bash'),
  agy: (cmd) => cmd.args.includes('--dangerously-skip-permissions')
}

function granted(cmd: AiCommand): { shell: boolean; network: boolean } {
  const read = SHELL[cmd.bins[0] ?? '']
  if (!read) throw new Error(`No reader for ${cmd.bins.join('/')}`)
  const shell = read(cmd)
  const network = shell && flag(cmd, '--sandbox') !== 'read-only' && !cmd.args.includes('sandbox_workspace_write.network_access=false')
  return { shell, network }
}

/** FarolCapabilities.dfy's Rules for the shell (R1): Build only, with network. */
const shellRule = (plan: boolean) => ({ shell: !plan, network: !plan })

describe('R1 and R3: the shell is the same on every harness (Rules, SameRulesOnEveryHarness)', () => {
  for (const { mode, plan } of modes) {
    it(`chat agent in ${mode}`, () => {
      expect(granted(managedAiCommand('claude', 'task', undefined, { mode }))).toEqual(shellRule(plan))
      expect(managedToolRefusal('Bash', { command: 'ls' }, mode) === undefined).toBe(!plan)
    })
    for (const harness of harnesses) {
      it(`${name(harness)} subagent in ${mode}`, () => {
        const cmd = subagentCommand(harness.provider, 'task', undefined, { mode, via: harness.via })
        expect(granted(cmd)).toEqual(shellRule(plan))
      })
    }
  }
})

describe('R3: a harness that cannot confine refuses Build, and Plan is never refused (BuildFailsClosed, UniformOrRefused)', () => {
  for (const harness of harnesses) {
    it(name(harness), () => {
      const ownSandbox = harness.provider === 'claude' || harness.provider === 'codex'
      for (const { plan } of modes) {
        for (const canConfine of [false, true]) {
          const turn = { running: true, plan, delegating: false, canConfine }
          const refusal = delegateRefusal(turn, [harness.provider], (p) => needsFarolSandbox(p, harness.via))
          expect(refusal === undefined).toBe(plan || canConfine || ownSandbox)
        }
      }
    })
  }
})

describe('R4: Git is the chat agent’s (GitRefused, GitOnlyForChatAgent)', () => {
  const reads: GitAction[] = [
    { action: 'status' },
    { action: 'diff' },
    { action: 'log' },
    { action: 'show', ref: 'HEAD' },
    { action: 'pr_view' },
    { action: 'pr_comments' },
    { action: 'ci_log', job: 1 }
  ]
  const writes: GitAction[] = [
    { action: 'commit', message: 'm' },
    { action: 'push' },
    { action: 'create_pr' },
    { action: 'edit_pr', title: 't' },
    { action: 'comment_pr', body: 'b' }
  ]
  const turn = { enabled: true, running: true, shared: false }

  it('runs every Git action in Build and only reads in Plan', () => {
    for (const request of [...reads, ...writes]) expect(gitActionRefusal(request, { ...turn, plan: false })).toBeUndefined()
    for (const request of reads) expect(gitActionRefusal(request, { ...turn, plan: true })).toBeUndefined()
    for (const request of writes) expect(gitActionRefusal(request, { ...turn, plan: true })).toBeDefined()
  })

  it('gives a Claude subagent no Farol Git tool', () => {
    const denied = flag(subagentCommand('claude', 'task', undefined, { mode: 'build' }), '--disallowedTools').split(',')
    for (const tool of GIT_MCP_TOOLS) expect(denied).toContain(tool)
  })
})

describe('R5: git and gh are the chat agent’s fallback (FallbackAllowed)', () => {
  it('lets the chat agent run git and gh in its Build shell', () => {
    expect(granted(managedAiCommand('claude', 'task', undefined, { mode: 'build' })).shell).toBe(true)
    for (const command of ['git push', 'gh pr create', 'gh pr comment 1 --body b']) expect(managedToolRefusal('Bash', { command }, 'build')).toBeUndefined()
  })
})
