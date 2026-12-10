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
  const reads: GitAction[] = [{ action: 'status' }, { action: 'diff' }, { action: 'log' }, { action: 'show', ref: 'HEAD' }]
  const writes: GitAction[] = [{ action: 'commit', message: 'm' }, { action: 'push' }, { action: 'create_pr' }]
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
    for (const command of ['git push', 'gh pr create']) expect(managedToolRefusal('Bash', { command }, 'build')).toBeUndefined()
  })
})

// ------------------------------------------------------------ native settings (NativeFor)

type Confiner = 'unconfined' | 'own' | 'farol'
interface Native {
  write: boolean
  shell: boolean
  confine: Confiner
  approval: 'asks' | 'all'
}

/**
 * FarolCapabilities.dfy's NativeFor, by the binary Farol spawns (OpenRouter rides OpenCode or Pi). The chat
 * agent has a launch on Claude only. Kept here, not in production code, so the launches are read against it.
 */
const NATIVE_FOR: Record<string, { plan: Native; build: Native; chatAgent: boolean }> = {
  claude: { chatAgent: true, plan: native(false, 'own'), build: native(true, 'own') },
  codex: { chatAgent: false, plan: native(false, 'own'), build: native(true, 'own') },
  agent: { chatAgent: false, plan: native(false, 'unconfined'), build: native(true, 'unconfined') },
  opencode: { chatAgent: false, plan: native(false, 'unconfined'), build: native(true, 'unconfined') },
  omp: { chatAgent: false, plan: native(false, 'unconfined'), build: native(true, 'unconfined') },
  pi: { chatAgent: false, plan: native(false, 'unconfined'), build: native(true, 'unconfined') },
  agy: { chatAgent: false, plan: { ...native(false, 'unconfined'), approval: 'asks' }, build: native(true, 'unconfined') }
}
function native(build: boolean, confine: Confiner): Native {
  return { write: build, shell: build, confine, approval: 'all' }
}

/** Launch: Farol's confinement added where the native setting writes or has a shell unconfined; undefined is a refusal. */
function launch(n: Native, canConfine: boolean): Native | undefined {
  if ((n.write || n.shell) && n.confine === 'unconfined') return canConfine ? { ...n, confine: 'farol' } : undefined
  return n
}

/** Within: no write or shell the rules withhold, and any write or shell held to the run's folder. */
const within = (n: Native, plan: boolean): boolean =>
  (!n.write || !plan) && (!n.shell || !plan) && (!(n.write || n.shell) || n.confine !== 'unconfined')

const tools = (cmd: AiCommand): string[] => flag(cmd, '--tools').split(',').filter(Boolean)
const CLAUDE_EDIT = ['Edit', 'Write', 'NotebookEdit']
const CLAUDE_TOOLS = ['Read', 'Glob', 'Grep', 'AskUserQuestion', ...CLAUDE_EDIT, 'WebFetch', 'WebSearch', 'Bash']
const OMP_TOOLS = ['read', 'glob', 'grep', 'lsp', 'edit', 'write', 'notebook', 'bash']
const PI_TOOLS = ['read', 'grep', 'find', 'ls', 'edit', 'write', 'bash']

/** OpenCode's rule for a tool in a run's config: the plan agent's own rules first, then the run's, then `*`. */
function opencodeRule(cmd: AiCommand, tool: string): unknown {
  const config = (cmd.opencodeConfig ?? {}) as { permission?: Record<string, unknown>; agent?: Record<string, { permission?: Record<string, unknown> }> }
  const agent = flag(cmd, '--agent') ? (config.agent?.[flag(cmd, '--agent')]?.permission ?? {}) : {}
  const run = config.permission ?? {}
  return agent[tool] ?? run[tool] ?? agent['*'] ?? run['*']
}

/** The native setting a launch passes, read only from the flags and config that enforce it. */
const READ_NATIVE: Record<string, (cmd: AiCommand) => Native> = {
  claude: (cmd) => {
    const settings = JSON.parse(flag(cmd, '--settings')) as { sandbox?: { enabled?: boolean; allowUnsandboxedCommands?: boolean; filesystem?: { denyWrite?: string[] } } }
    const sandboxed = cmd.args.includes('--restricted') && settings.sandbox?.enabled === true
      && settings.sandbox.allowUnsandboxedCommands === false
      && ['.git', '.farol'].every((dir) => settings.sandbox?.filesystem?.denyWrite?.includes(dir))
    const permission = flag(cmd, '--permission-mode')
    const asks = permission === 'default' && cmd.args.includes('--permission-prompt-tool')
    if (!asks && permission !== 'dontAsk' && permission !== 'plan') throw new Error(`Unexpected permission mode ${permission}`)
    return {
      write: permission !== 'plan' && tools(cmd).some((tool) => CLAUDE_EDIT.includes(tool)),
      shell: permission !== 'plan' && listed(cmd, 'Bash'),
      confine: sandboxed ? 'own' : 'unconfined',
      approval: asks ? 'asks' : 'all'
    }
  },
  codex: (cmd) => {
    const sandbox = flag(cmd, '--sandbox')
    const settings = cmd.args.filter((_, i) => cmd.args[i - 1] === '-c')
    const ownRoots = ['writable_roots=[]', 'exclude_slash_tmp=true', 'exclude_tmpdir_env_var=true']
      .every((setting) => settings.includes(`sandbox_workspace_write.${setting}`))
    return {
      write: sandbox !== 'read-only',
      shell: !settings.includes('features.shell_tool=false'),
      confine: sandbox === 'read-only' || (sandbox === 'workspace-write' && ownRoots) ? 'own' : 'unconfined',
      approval: settings.includes('approval_policy=never') ? 'all' : 'asks'
    }
  },
  agent: (cmd) => {
    const plan = cmd.args.includes('--mode=plan')
    return {
      write: !plan,
      shell: !plan,
      confine: flag(cmd, '--sandbox') === 'enabled' ? 'own' : 'unconfined',
      approval: cmd.args.includes('--force') ? 'all' : 'asks'
    }
  },
  opencode: (cmd) => {
    // OpenCode's plan agent denies edits on its own; only `deny` holds under --auto.
    const plan = flag(cmd, '--agent') === 'plan'
    return {
      write: !plan && opencodeRule(cmd, 'edit') !== 'deny',
      shell: opencodeRule(cmd, 'bash') !== 'deny',
      confine: 'unconfined',
      approval: cmd.args.includes('--auto') ? 'all' : 'asks'
    }
  },
  omp: (cmd) => ({
    write: ['edit', 'write', 'notebook'].some((tool) => listed(cmd, tool)),
    shell: listed(cmd, 'bash'),
    confine: 'unconfined',
    approval: cmd.args.includes('--auto-approve') ? 'all' : 'asks'
  }),
  pi: (cmd) => ({
    write: ['edit', 'write'].some((tool) => listed(cmd, tool)),
    shell: listed(cmd, 'bash'),
    confine: 'unconfined',
    approval: 'all'
  }),
  agy: (cmd) => {
    const plan = flag(cmd, '--mode') === 'plan'
    const skip = cmd.args.includes('--dangerously-skip-permissions')
    return {
      write: !plan,
      shell: skip,
      confine: cmd.args.includes('--sandbox') ? 'own' : 'unconfined',
      approval: skip ? 'all' : 'asks'
    }
  }
}

function readNative(cmd: AiCommand): Native {
  const read = READ_NATIVE[cmd.bins[0] ?? '']
  if (!read) throw new Error(`No reader for ${cmd.bins.join('/')}`)
  return read(cmd)
}

/** What each launch may name beyond its native setting: nothing outside these lists. */
function extraTools(cmd: AiCommand): string[] {
  const known: Record<string, string[]> = { claude: CLAUDE_TOOLS, omp: OMP_TOOLS, pi: PI_TOOLS }
  const allowed = known[cmd.bins[0] ?? '']
  return allowed ? tools(cmd).filter((tool) => !allowed.includes(tool)) : []
}

const mcp = { command: '/app/Farol', args: ['/app/mcp.js'] }

describe('Native settings: each launch passes NativeFor’s setting (PlanNeverWrites, BuildWithinCeiling, NoFakedMode)', () => {
  for (const { mode, plan } of modes) {
    for (const harness of harnesses) {
      it(`${name(harness)} subagent in ${mode}`, () => {
        const cmd = subagentCommand(harness.provider, 'task', undefined, { mode, via: harness.via })
        const bin = cmd.bins[0] ?? ''
        const table = NATIVE_FOR[bin]?.[mode]
        expect(table).toBeDefined()
        const read = readNative(cmd)
        expect(read).toEqual(table)
        // PlanNeverWrites: the flags that enforce Plan are there.
        if (plan) expect(read).toMatchObject({ write: false, shell: false })
        expect(extraTools(cmd)).toEqual([])
        // Launch: the provider's own sandbox, or Farol's where the CLI has none Farol relies on.
        expect(read.confine === 'unconfined').toBe(needsFarolSandbox(harness.provider, harness.via))
        for (const canConfine of [false, true]) {
          const run = launch(read, canConfine)
          if (run) expect(within(run, plan)).toBe(true)
          // BuildWithinCeiling: Launch runs exactly when delegateRefusal lets it start.
          const turn = { running: true, plan, delegating: false, canConfine }
          const refusal = delegateRefusal(turn, [harness.provider], (p) => needsFarolSandbox(p, harness.via))
          expect(run !== undefined).toBe(refusal === undefined)
        }
      })
    }

    it(`Claude chat agent in ${mode}, with Ask first off and on`, () => {
      for (const askApproval of [false, true]) {
        const cmd = managedAiCommand('claude', 'task', undefined, { mode, mcp, askApproval })
        const read = readNative(cmd)
        // Ask first changes only the approval, and only in Build.
        const asks = askApproval && !plan
        expect(read).toEqual({ ...NATIVE_FOR.claude[mode], ...(asks ? { approval: 'asks' } : {}) })
        expect(extraTools(cmd)).toEqual([])
        expect(within(read, plan)).toBe(true)
      }
    })

    it(`Claude subagent in ${mode} with Ask first keeps the same limits`, () => {
      const cmd = subagentCommand('claude', 'task', undefined, { mode, mcp, askApproval: true })
      expect({ ...readNative(cmd), approval: 'all' }).toEqual(NATIVE_FOR.claude[mode])
    })
  }

  it('the chat agent has no launch outside Claude, so NativeFor is None there and the run is refused', () => {
    for (const provider of AI_PROVIDERS) {
      const launches = (): AiCommand => managedAiCommand(provider, 'task', undefined, { mode: 'plan' })
      if (provider === 'claude') expect(NATIVE_FOR.claude.chatAgent).toBe(true)
      else {
        expect(NATIVE_FOR[cliBin(provider)]?.chatAgent).toBe(false)
        expect(launches).toThrow()
      }
    }
  })

  it('a run that approves every call and writes or runs commands is Build inside a sandbox (NoFakedMode)', () => {
    for (const { mode, plan } of modes) {
      for (const harness of harnesses) {
        const read = readNative(subagentCommand(harness.provider, 'task', undefined, { mode, via: harness.via }))
        // Within holds with every call approved: no limit rests on an approval answer.
        const run = launch({ ...read, approval: 'all' }, true)
        expect(run && within(run, plan)).toBe(true)
        if (read.approval === 'all' && (read.write || read.shell)) {
          expect(plan).toBe(false)
          expect(run?.confine).not.toBe('unconfined')
        }
      }
    }
  })
})

function cliBin(provider: (typeof AI_PROVIDERS)[number]): string {
  return subagentCommand(provider, 'task', undefined, { mode: 'plan' }).bins[0] ?? ''
}
