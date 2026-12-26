import { describe, expect, it } from 'vitest'
import {
  claudeMcpConfig,
  isDelegateToolName,
  managedMcpEntry,
  developerMcpServerOf,
  developerMcpServers,
  managedToolsFor,
  servedTools,
  mergeMcpConfig,
  MCP_CONFIG_REL_PATHS,
  servesPipelineTools,
  mcpLaunchEntry,
  mcpRelativePath,
  mcpServerOutline,
  mcpServerSummary
} from './mcp-config'
import { socketPathFor, takeLines } from './bridge'
import { resolvePipeline } from './graph'
import type { Pipeline } from './types'

const entry = { command: '/Applications/Farol.app/Contents/MacOS/Farol', args: ['/x/mcp.js'] }

describe('mergeMcpConfig', () => {
  it('creates the file when the project has none', () => {
    const out = mergeMcpConfig('', entry)
    expect(JSON.parse(out!)).toEqual({ mcpServers: { farol: entry } })
  })

  it('targets Claude and Cursor project paths', () => {
    expect([...MCP_CONFIG_REL_PATHS]).toEqual(['.mcp.json', '.cursor/mcp.json'])
  })

  it('merges into a Cursor user config that already has URL servers', () => {
    const existing = JSON.stringify({
      mcpServers: { posthog: { url: 'https://mcp.posthog.com/mcp' } }
    })
    const parsed = JSON.parse(mergeMcpConfig(existing, entry)!)
    expect(parsed.mcpServers.posthog).toEqual({ url: 'https://mcp.posthog.com/mcp' })
    expect(parsed.mcpServers.farol).toEqual(entry)
  })

  it('leaves other servers alone', () => {
    const existing = JSON.stringify({ mcpServers: { github: { command: 'gh-mcp', args: [] } } })
    const parsed = JSON.parse(mergeMcpConfig(existing, entry)!)
    expect(parsed.mcpServers.github).toEqual({ command: 'gh-mcp', args: [] })
    expect(parsed.mcpServers.farol).toEqual(entry)
  })

  it('keeps unrelated top-level keys', () => {
    const parsed = JSON.parse(mergeMcpConfig(JSON.stringify({ other: 1 }), entry)!)
    expect(parsed.other).toBe(1)
  })

  it('does not rewrite a file that already matches', () => {
    const current = mergeMcpConfig('', entry)!
    expect(mergeMcpConfig(current, entry)).toBeNull()
  })

  it('updates a stale entry when the app moves', () => {
    const current = mergeMcpConfig('', { ...entry, args: ['/old/mcp.js'] })!
    expect(mergeMcpConfig(current, entry)).not.toBeNull()
  })

  it('drops a leftover buildflow key even when farol already matches', () => {
    const existing = JSON.stringify({
      mcpServers: {
        farol: entry,
        buildflow: { command: '/Applications/BuildFlow.app/Contents/MacOS/BuildFlow', args: ['/x/mcp.js'] },
        github: { command: 'gh-mcp', args: [] }
      }
    })
    const out = mergeMcpConfig(existing, entry)
    expect(out).not.toBeNull()
    const parsed = JSON.parse(out!)
    expect(parsed.mcpServers.farol).toEqual(entry)
    expect(parsed.mcpServers.github).toEqual({ command: 'gh-mcp', args: [] })
    expect(parsed.mcpServers.buildflow).toBeUndefined()
  })

  it('refuses to touch a file it cannot parse', () => {
    expect(mergeMcpConfig('{ not json', entry)).toBeNull()
    expect(mergeMcpConfig('[1,2]', entry)).toBeNull()
  })
})

const pipelines = [
  { id: 'lint', name: 'Lint & Typecheck', nodes: [] },
  { id: 'full', name: 'Full Check', nodes: [] },
  { id: 'pl123', name: 'Ship to GitHub', nodes: [] }
] as unknown as Pipeline[]

const ok = (q: string): string => {
  const r = resolvePipeline(pipelines, q)
  return r.ok ? r.pipeline.id : `ERR:${r.message}`
}

describe('resolvePipeline', () => {
  it('takes an id', () => expect(ok('lint')).toBe('lint'))

  it('takes a name, case-insensitively', () => {
    expect(ok('Lint & Typecheck')).toBe('lint')
    expect(ok('full check')).toBe('full')
  })

  it('takes an unambiguous partial, which is how agents actually ask', () => {
    expect(ok('Ship')).toBe('pl123')
    expect(ok('github')).toBe('pl123')
  })

  it('refuses to guess between candidates', () => {
    const r = resolvePipeline(pipelines, 'ch')
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.candidates.length).toBeGreaterThan(1)
  })

  it('lists what exists when nothing matches', () => {
    const r = resolvePipeline(pipelines, 'deploy')
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.candidates).toHaveLength(3)
  })

  it('prefers an exact id over a partial name match', () => {
    const clash = [
      { id: 'lint', name: 'Something else', nodes: [] },
      { id: 'x', name: 'lint the thing', nodes: [] }
    ] as unknown as Pipeline[]
    const r = resolvePipeline(clash, 'lint')
    expect(r.ok && r.pipeline.id).toBe('lint')
  })
})

describe('socket path', () => {
  it('is stable for a project, so .mcp.json does not churn on restart', () => {
    expect(socketPathFor('/repos/app', '/tmp')).toBe(socketPathFor('/repos/app', '/tmp'))
  })

  it('differs per project, so two windows do not collide', () => {
    expect(socketPathFor('/repos/app', '/tmp')).not.toBe(socketPathFor('/repos/other', '/tmp'))
  })

  it('produces one path segment with no separators from the project', () => {
    const p = socketPathFor('/a/b/c', '/tmp')
    expect(p.startsWith('/tmp/farol-')).toBe(true)
    expect(p.slice('/tmp/'.length)).not.toContain('/')
  })
})

describe('takeLines', () => {
  it('holds back a partial frame until its newline arrives', () => {
    const first = takeLines('{"a":1}\n{"b":2')
    expect(first.lines).toEqual(['{"a":1}'])
    expect(takeLines(first.rest + '}\n').lines).toEqual(['{"b":2}'])
  })

  it('ignores blank frames', () => {
    expect(takeLines('\n\n{"a":1}\n').lines).toEqual(['{"a":1}'])
  })
})

describe('managed MCP server', () => {
  const script = { command: '/app/Farol', args: ['/app/mcp.js'], env: { ELECTRON_RUN_AS_NODE: '1' } }

  it('marks the entry as managed and names its task', () => {
    expect(managedMcpEntry(script, 't1')).toEqual({
      ...script,
      env: { ELECTRON_RUN_AS_NODE: '1', FAROL_MANAGED: '1', FAROL_TASK_ID: 't1' }
    })
    expect(script.env).toEqual({ ELECTRON_RUN_AS_NODE: '1' })
  })

  it('uses its own key so the project farol entry cannot shadow it', () => {
    expect(Object.keys(JSON.parse(claudeMcpConfig(script)).mcpServers)).toEqual(['farol-chat'])
  })

  it('recognises both managed Claude delegate calls', () => {
    expect(isDelegateToolName('mcp__farol-chat__delegate')).toBe(true)
    expect(isDelegateToolName('mcp__farol-chat__delegate_many')).toBe(true)
    expect(isDelegateToolName('farol-chat.delegate')).toBe(false)
    expect(isDelegateToolName('mcp__farol__run_pipeline')).toBe(false)
  })

  it("names the developer's servers in a Claude config, less Farol's own", () => {
    const paper = { command: 'paper', args: ['mcp'] }
    expect(developerMcpServers({ mcpServers: { paper, farol: {}, 'farol-chat': {}, farol__x: {} }, other: 1 })).toEqual({ paper })
    // Names Claude would give the same tool prefix, or one prefix inside another, are all left out.
    expect(developerMcpServers({ mcpServers: { paper, 'my.server': {}, my_server: {}, notes: {}, notes__v2: {} } })).toEqual({ paper })
    for (const none of [null, {}, { mcpServers: 'x' }]) expect(developerMcpServers(none)).toEqual({})
    expect(developerMcpServerOf('mcp__my_server__draw', ['paper', 'my.server'])).toBe('my.server')
    expect(developerMcpServerOf('mcp__farol-chat__delegate', ['paper'])).toBeUndefined()
  })

  it('offers both delegate tools to the chat’s own agent and approve only where Claude asks', () => {
    expect(managedToolsFor({ subagent: false, claudeAsks: false })).toEqual(['delegate', 'delegate_many'])
    expect(managedToolsFor({ subagent: false, claudeAsks: true })).toEqual(['delegate', 'delegate_many', 'approve'])
    expect(managedToolsFor({ subagent: true, claudeAsks: true })).toEqual(['approve'])
    expect(managedToolsFor({ subagent: true, claudeAsks: false })).toEqual([])
  })

  it('serves the tools the entry names, all of them when it names none', () => {
    expect(managedMcpEntry({ command: 'x', args: [] }, 't1', undefined, ['delegate']).env?.FAROL_TOOLS).toBe('delegate')
    expect(servedTools({ FAROL_TOOLS: 'delegate' })).toEqual(['delegate'])
    expect(servedTools({ FAROL_TOOLS: 'delegate_many' })).toEqual(['delegate_many'])
    expect(servedTools({ FAROL_TOOLS: '' })).toEqual([])
    expect(servedTools({})).toEqual(['delegate', 'delegate_many', 'approve'])
  })

  it('offers pipeline tools only outside managed Chat', () => {
    expect(servesPipelineTools({})).toBe(true)
    expect(servesPipelineTools({ FAROL_MANAGED: '1' })).toBe(false)
  })
})

describe('mcpServerSummary', () => {
  it('shows what a server runs or reaches, and only the names of what could be a key', () => {
    const stdio = mcpServerSummary({ command: 'npx', args: ['-y', 'paper-mcp'], env: { PAPER_KEY: 'SECRET' } })
    expect(stdio).toBe('Runs: "npx" "-y" "paper-mcp"\nSets: "PAPER_KEY"')
    // Two argument lists that differ only in where one argument ends never read the same.
    expect(mcpServerSummary({ command: 'x', args: ['a b'] })).not.toBe(mcpServerSummary({ command: 'x', args: ['a', 'b'] }))
    const http = mcpServerSummary({ type: 'http', url: 'https://mcp.test', headers: { Authorization: 'Bearer SECRET' } })
    expect(http).toBe('Connects to: "https://mcp.test"\nSends headers: "Authorization"')
    expect(mcpServerSummary('nonsense')).toMatch(/no program or address/)
  })

  it("gives the app's window no argument, and no part of an address but its host", () => {
    expect(mcpServerOutline({ command: '/opt/bin/npx', args: ['-y', '--key=SECRET'], env: { PAPER_KEY: 'SECRET' } })).toBe(
      'Runs: npx with 2 arguments\nSets: "PAPER_KEY"'
    )
    expect(mcpServerOutline({ command: 'paper' })).toBe('Runs: paper')
    const http = mcpServerOutline({ type: 'http', url: 'https://user:SECRET@mcp.test/SECRET?key=SECRET', headers: { Authorization: 'Bearer SECRET' } })
    expect(http).toBe('Connects to: mcp.test\nSends headers: "Authorization"')
    expect(mcpServerOutline({ type: 'http', url: 'SECRET' })).toBe('Connects to: an address')
    // A key put where a program or a name belongs is not shown either.
    for (const command of ['paper --token=SECRET', '/opt/paper --token=SECRET', 'TOKEN=SECRET paper', '/opt/', '/opt/paper --url=https://example.test/SECRET', '/opt/paper?key=/SECRET', 'https://example.test/SECRET']) {
      expect(mcpServerOutline({ command })).toBe('Runs: a program')
    }
    expect(mcpServerOutline({ command: 'paper', env: { 'TOKEN=SECRET': '', HOME: '/x' } })).toBe('Runs: paper\nSets: "another name" "HOME"')
  })
})

describe('mcpRelativePath', () => {
  it('finds a program or file named relative to the checkout, and nothing in what PATH or an absolute path names', () => {
    expect(mcpRelativePath({ command: './bin/server' })).toBe('./bin/server')
    expect(mcpRelativePath({ command: 'tools/server' })).toBe('tools/server')
    expect(mcpRelativePath({ command: 'node', args: ['--flag', '../mcp.js'] })).toBe('../mcp.js')
    // A script the interpreter is given is a file of the checkout too, with or without a folder or a dot before it.
    expect(mcpRelativePath({ command: 'node', args: ['server.js'] })).toBe('server.js')
    expect(mcpRelativePath({ command: 'python', args: ['-m', 'x', 'tools/server'] })).toBe('tools/server')
    expect(mcpRelativePath({ command: 'npx', args: ['-y', 'mcp-remote@1.2', 'https://mcp.test/sse', '--port=1.5'] })).toBeUndefined()
    for (const entry of [{ command: 'npx', args: ['-y', '@scope/pkg'] }, { command: '/usr/bin/node', args: ['/opt/mcp.js'] }, { command: '~/bin/x' }, { url: 'https://mcp.test' }]) {
      expect(mcpRelativePath(entry)).toBeUndefined()
    }
  })
})

describe('mcpLaunchEntry', () => {
  it('passes on only a program with arguments and environment, or an address with headers', () => {
    expect(mcpLaunchEntry({ type: 'stdio', command: 'npx', args: ['-y', 'paper'], env: { KEY: 'v' } })).toEqual({ command: 'npx', args: ['-y', 'paper'], env: { KEY: 'v' } })
    expect(mcpLaunchEntry({ command: 'paper' })).toEqual({ command: 'paper', args: [] })
    expect(mcpLaunchEntry({ type: 'sse', url: 'https://mcp.test', headers: { Authorization: 'x' } })).toEqual({ type: 'sse', url: 'https://mcp.test', headers: { Authorization: 'x' } })
    const refused = [
      null,
      'paper',
      {},
      { command: '' },
      { command: 'x', args: [1] },
      { command: 'x', env: { A: 1 } },
      { command: 'x', cwd: '/tmp' },
      { command: 'x', url: 'https://mcp.test' },
      { url: 'https://mcp.test' },
      { type: 'http', url: 'file:///etc/passwd' },
      { type: 'http', url: 'https://mcp.test', headersHelper: 'sh' },
      { type: 'ws', url: 'https://mcp.test' }
    ]
    for (const entry of refused) expect(mcpLaunchEntry(entry)).toBeUndefined()
  })
})
