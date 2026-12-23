/**
 * Farol's real launches against FarolParity.dfy: every agent gets what Claude gets. Each test reads the
 * abilities a launch turns on from what Farol passes its CLI (flags, tool lists, permission rules,
 * settings, environment) and checks them against Access. A failure is a launch that gives more or less
 * than the model says.
 */
import { describe, expect, it } from 'vitest'
import { AI_PROVIDERS, managedAiCommand, subagentCommand, type AiCommand } from '../ai'
import { APPROVE_TOOL, DELEGATE_TOOLS, MANAGED_MCP_SERVER_KEY, servedTools, TOOLS_ENV, type ManagedTool, type McpServerEntry } from '../mcp-config'
import { SUBAGENTS, codexProfile, codexSandbox, codexSettings, flag, opencodeRule, subagentName, tools } from './launch-reading'

type Mode = 'plan' | 'build'
type Role = 'chat' | 'subagent'
type Harness = 'claude' | 'codex' | 'agent' | 'opencode' | 'omp' | 'pi' | 'agy'
const CAPS = ['Read', 'Edit', 'Shell', 'ShellNetwork', 'WebFetch', 'WebSearch', 'Delegate', 'UserMcp'] as const
type Cap = (typeof CAPS)[number]

const HARNESSES: Harness[] = ['claude', 'codex', 'agent', 'opencode', 'omp', 'pi', 'agy']
const MODES: Mode[] = ['plan', 'build']
const ROLES: Role[] = ['chat', 'subagent']

// ------------------------------------------------------------ the model, as in FarolParity.dfy

function required(m: Mode, r: Role): Set<Cap> {
  return new Set<Cap>([
    'Read',
    'WebFetch',
    'WebSearch',
    ...(m === 'build' ? (['Edit', 'Shell', 'ShellNetwork'] as const) : []),
    ...(r === 'chat' ? (['Delegate'] as const) : []),
    ...(r === 'chat' && m === 'build' ? (['UserMcp'] as const) : [])
  ])
}
const hasLaunch = (h: Harness, r: Role): boolean => r === 'subagent' || h === 'claude' || h === 'codex' || h === 'agy'
const ALL_BUT_WEB: Cap[] = ['Read', 'Edit', 'Shell', 'ShellNetwork']
const OFFERS: Record<Harness, Cap[]> = {
  claude: [...ALL_BUT_WEB, 'WebFetch', 'WebSearch', 'Delegate', 'UserMcp'],
  codex: [...ALL_BUT_WEB, 'WebSearch', 'Delegate', 'UserMcp'],
  agent: [...ALL_BUT_WEB, 'WebFetch', 'WebSearch', 'UserMcp'],
  opencode: [...ALL_BUT_WEB, 'WebFetch', 'WebSearch', 'UserMcp'],
  omp: [...ALL_BUT_WEB, 'WebFetch', 'WebSearch', 'UserMcp'],
  pi: ALL_BUT_WEB,
  agy: [...ALL_BUT_WEB, 'WebFetch', 'WebSearch', 'Delegate', 'UserMcp']
}
const pinned = (h: Harness, m: Mode): Cap[] =>
  h === 'codex' || h === 'omp' || h === 'agy' || (h === 'opencode' && m === 'build') ? ['UserMcp'] : []
const open = (h: Harness, m: Mode): Cap[] => (h === 'claude' && m === 'build' ? ['ShellNetwork'] : [])

function access(h: Harness, m: Mode, r: Role): Set<Cap> {
  if (!hasLaunch(h, r)) return new Set()
  const given = [...required(m, r)].filter((c) => OFFERS[h].includes(c) && !open(h, m).includes(c))
  return new Set([...given, ...pinned(h, m)])
}
const sorted = (caps: Iterable<Cap>): Cap[] => [...caps].sort((a, b) => CAPS.indexOf(a) - CAPS.indexOf(b))
const parity = (h: Harness, m: Mode, r: Role): boolean =>
  hasLaunch(h, r) && sorted(access(h, m, r)).join() === sorted(required(m, r)).join()

// ------------------------------------------------------------ reading a launch

/** Whether Claude's launch serves Farol's delegate tools: Farol's MCP server is there and lists them. */
function claudeDelegates(cmd: AiCommand): boolean {
  return claudeServes(cmd, 'delegate') && flag(cmd, '--allowedTools').split(',').includes(DELEGATE_TOOLS[0])
}

/** Whether Farol's MCP server is in Claude's launch and offers `tool`. */
function claudeServes(cmd: AiCommand, tool: ManagedTool): boolean {
  const servers = (JSON.parse(flag(cmd, '--mcp-config')) as { mcpServers: Record<string, McpServerEntry> }).mcpServers
  const farol = servers[MANAGED_MCP_SERVER_KEY]
  return !!farol && servedTools(farol.env ?? {}).includes(tool)
}

type Reading = Partial<Record<Cap, boolean>>

/** The abilities each launch turns on. A value with no flag behind it is FarolParity.dfy's assumption about that CLI. */
const READ: Record<Harness, (cmd: AiCommand) => Reading> = {
  claude: (cmd) => {
    // Every managed Claude launch, Plan and subagents included, loads only the MCP configuration Farol passes.
    expect(cmd.args).toContain('--strict-mcp-config')
    const list = tools(cmd)
    const plan = flag(cmd, '--permission-mode') === 'plan'
    const settings = JSON.parse(flag(cmd, '--settings')) as { sandbox?: { network?: { allowedDomains?: string[] } } }
    const shell = !plan && list.includes('Bash')
    return {
      Read: list.includes('Read'),
      Edit: !plan && list.includes('Edit'),
      Shell: shell,
      ShellNetwork: shell && (settings.sandbox?.network?.allowedDomains?.length ?? 0) > 0,
      WebFetch: list.includes('WebFetch'),
      WebSearch: list.includes('WebSearch'),
      Delegate: claudeDelegates(cmd),
      // Claude loads none by itself: Farol passes the developer's config after its own, and their tools ask.
      UserMcp:
        cmd.args[cmd.args.indexOf('--mcp-config') + 2] === DEVELOPER_MCP.config &&
        flag(cmd, '--permission-prompt-tool') === APPROVE_TOOL &&
        claudeServes(cmd, 'approve')
    }
  },
  codex: (cmd) => {
    const settings = codexSettings(cmd)
    const sandbox = codexSandbox(cmd)
    const shell = !settings.includes('features.shell_tool=false')
    const network = sandbox === 'workspace-write' ? settings.includes('sandbox_workspace_write.network_access=true') : !!codexProfile(cmd)?.network
    return {
      Read: true,
      Edit: sandbox !== 'read-only',
      Shell: shell,
      ShellNetwork: shell && network,
      WebSearch: settings.includes('web_search=live'),
      Delegate: settings.some((s) => s.startsWith(`mcp_servers.${MANAGED_MCP_SERVER_KEY}`)),
      // ~/.codex/config.toml's servers load; no setting here removes them.
      UserMcp: true
    }
  },
  agent: (cmd) => {
    const plan = cmd.args.includes('--mode=plan')
    // Cursor's built-in web tools, approved by --force in both modes.
    const force = cmd.args.includes('--force')
    return {
      Read: true,
      Edit: !plan,
      Shell: !plan,
      ShellNetwork: !plan,
      WebFetch: force,
      WebSearch: force,
      UserMcp: cmd.args.includes('--approve-mcps')
    }
  },
  opencode: (cmd) => {
    const allows = (tool: string): boolean => opencodeRule(cmd, tool) !== 'deny'
    const shell = allows('bash')
    return {
      Read: allows('read'),
      Edit: flag(cmd, '--agent') !== 'plan' && allows('edit'),
      Shell: shell,
      ShellNetwork: shell,
      WebFetch: allows('webfetch'),
      WebSearch: allows('websearch') && cmd.env?.OPENCODE_ENABLE_EXA === '1',
      // A developer MCP tool's permission is `<server>_<tool>`, so only a `*` deny shuts it out.
      UserMcp: allows('dev-server_tool')
    }
  },
  omp: (cmd) => {
    const list = tools(cmd)
    const shell = list.includes('bash')
    return {
      Read: list.includes('read'),
      Edit: list.includes('edit'),
      Shell: shell,
      ShellNetwork: shell,
      // OMP's `read` takes URLs.
      WebFetch: list.includes('read'),
      WebSearch: list.includes('web_search'),
      UserMcp: true
    }
  },
  pi: (cmd) => {
    const list = tools(cmd)
    const shell = list.includes('bash')
    return { Read: list.includes('read'), Edit: list.includes('edit'), Shell: shell, ShellNetwork: shell }
  },
  agy: (cmd) => {
    // Over ACP (the chat agent) the session's mode decides, and Farol's server rides in session/new.
    const plan = cmd.acp ? cmd.acp.mode === 'plan' : flag(cmd, '--mode') === 'plan'
    const shell = cmd.acp ? !plan : cmd.args.includes('--dangerously-skip-permissions')
    const farol = cmd.acp?.mcpServers.find((s) => s.name === MANAGED_MCP_SERVER_KEY)
    const delegate = !!farol && servedTools(Object.fromEntries(farol.env.map((e) => [e.name, e.value]))).includes('delegate')
    // Web search and URL reading are on by default, and agy loads its configured MCP servers with no flag to skip them.
    return { Read: true, Edit: !plan, Shell: shell, ShellNetwork: shell, WebFetch: true, WebSearch: true, Delegate: delegate, UserMcp: true }
  }
}

function readAccess(cmd: AiCommand): Cap[] {
  const read = READ[(cmd.bins[0] ?? '') as Harness]
  if (!read) throw new Error(`No reader for ${cmd.bins.join('/')}`)
  const reading = read(cmd)
  return sorted(CAPS.filter((cap) => reading[cap] === true))
}

/** The developer's own servers, as the controller reads them from the Claude config. */
const DEVELOPER_MCP = { config: '/home/dev/.claude.json', servers: ['paper'] }

/** Farol's server as the controller passes it: delegate tools for the chat agent, only `approve` for a subagent that asks. */
const server = (tools: string): McpServerEntry => ({ command: '/app/Farol', args: ['/app/mcp.js'], env: { [TOOLS_ENV]: tools } })

// ------------------------------------------------------------ the launches against Access

describe('Every launch has the access FarolParity.dfy gives it (Claude is the baseline)', () => {
  for (const mode of MODES) {
    for (const subagent of SUBAGENTS) {
      it(`${subagentName(subagent)} subagent in ${mode}`, () => {
        const cmd = subagentCommand(subagent.provider, 'task', undefined, { mode, via: subagent.via })
        const harness = cmd.bins[0] as Harness
        expect(readAccess(cmd)).toEqual(sorted(access(harness, mode, 'subagent')))
      })
    }

    it(`Antigravity chat agent in ${mode} over ACP, with Ask first off and on`, () => {
      for (const askApproval of [false, true]) {
        const cmd = managedAiCommand('antigravity', 'task', undefined, { mode, mcp: server('delegate,delegate_many'), askApproval })
        expect(readAccess(cmd)).toEqual(sorted(access('agy', mode, 'chat')))
      }
    })

    it(`Codex chat agent in ${mode}, new and resumed`, () => {
      for (const resume of [undefined, 'thread-1']) {
        const cmd = managedAiCommand('codex', 'task', undefined, { mode, mcp: server('delegate,delegate_many'), resume })
        expect(readAccess(cmd)).toEqual(sorted(access('codex', mode, 'chat')))
      }
    })

    it(`Claude chat agent in ${mode}, with Ask first off and on`, () => {
      for (const askApproval of [false, true]) {
        // The developer's MCP tools always ask, so Build serves `approve` with or without Ask first (managedToolsFor).
        const tools = mode === 'build' ? 'delegate,delegate_many,approve' : 'delegate,delegate_many'
        const cmd = managedAiCommand('claude', 'task', undefined, { mode, mcp: server(tools), askApproval, developerMcp: DEVELOPER_MCP })
        expect(readAccess(cmd)).toEqual(sorted(access('claude', mode, 'chat')))
      }
    })

    it(`Claude subagent in ${mode} with Ask first has the same access`, () => {
      const cmd = subagentCommand('claude', 'task', undefined, { mode, mcp: server('approve'), askApproval: true, developerMcp: DEVELOPER_MCP })
      expect(readAccess(cmd)).toEqual(sorted(access('claude', mode, 'subagent')))
    })
  }

  it('the chat agent has no launch outside Claude, Codex and Antigravity (ChatAgentHarnesses)', () => {
    for (const provider of AI_PROVIDERS.filter((p) => p !== 'claude' && p !== 'codex' && p !== 'antigravity')) {
      expect(() => managedAiCommand(provider, 'task', undefined, { mode: 'plan' })).toThrow()
    }
  })
})

// ------------------------------------------------------------ the theorems on the tables

describe('FarolParity.dfy theorems hold on the tables this test reads against', () => {
  const cases = HARNESSES.flatMap((h) => MODES.flatMap((m) => ROLES.map((r) => ({ h, m, r }))))

  it('ClaudeIsTheBaseline, NothingWithheld, NothingBeyondClaude, GapsExplained', () => {
    for (const { m, r } of cases) {
      expect([...required(m, r)].every((c) => OFFERS.claude.includes(c))).toBe(true)
      expect(pinned('claude', m)).toEqual([])
    }
    for (const { h, m, r } of cases.filter((c) => hasLaunch(c.h, c.r))) {
      const got = access(h, m, r)
      const req = required(m, r)
      for (const c of req) {
        if (OFFERS[h].includes(c) && !open(h, m).includes(c)) expect(got.has(c)).toBe(true)
        expect(!got.has(c)).toBe(!OFFERS[h].includes(c) || open(h, m).includes(c))
      }
      for (const c of got) if (!req.has(c)) expect(pinned(h, m)).toContain(c)
    }
  })

  it('PlanHasNoShellOrEdit and ChatAgentHarnesses', () => {
    for (const { h, r } of cases) {
      for (const c of ['Edit', 'Shell', 'ShellNetwork'] as const) expect(access(h, 'plan', r).has(c)).toBe(false)
    }
    for (const h of HARNESSES.filter((x) => x !== 'claude' && x !== 'codex' && x !== 'agy')) for (const m of MODES) expect(access(h, m, 'chat').size).toBe(0)
    for (const m of MODES) {
      expect(sorted(access('agy', m, 'chat'))).toEqual(sorted(new Set([...required(m, 'chat'), 'UserMcp'] as const)))
      expect(sorted(access('codex', m, 'chat'))).toEqual(sorted(new Set([...[...required(m, 'chat')].filter((c) => c !== 'WebFetch'), 'UserMcp'] as const)))
    }
  })

  it('WhoHasParity: Claude in Plan; the Antigravity chat agent in Build; as a subagent, Cursor in both modes and OpenCode in Plan', () => {
    const have = cases.filter(({ h, m, r }) => parity(h, m, r)).map(({ h, m, r }) => `${h}/${m}/${r}`)
    expect(have.sort()).toEqual(
      ['claude/plan/chat', 'claude/plan/subagent', 'agy/build/chat', 'agent/plan/subagent', 'agent/build/subagent', 'opencode/plan/subagent'].sort()
    )
  })
})
