import { describe, expect, it } from 'vitest'
import type { AgentMessage, AgentToolCard } from './types'
import { formatElapsed, toolElapsed, toolGroupAt, toolKind, toolLabel, toolPreview, toolTitle } from './tool-groups'

const tool = (name: string, detail?: string, state: AgentToolCard['state'] = 'done', extra: Partial<AgentToolCard> = {}): AgentToolCard => ({
  toolId: `${name}:${detail}`,
  name,
  state,
  ...(detail ? { detail } : {}),
  ...extra
})
const msg = (card: AgentToolCard): AgentMessage => ({ role: 'system', text: card.name, tool: card })
const say = (text: string): AgentMessage => ({ role: 'assistant', text })

describe('toolKind', () => {
  it('knows a kind however a provider spells it', () => {
    expect(['Bash', 'shell', 'run_command', 'run_terminal_cmd'].map(toolKind)).toEqual(['command', 'command', 'command', 'command'])
    expect(['Read', 'view_file', 'Edit', 'apply_patch', 'MultiEdit'].map(toolKind)).toEqual(['read', 'read', 'edit', 'edit', 'edit'])
    expect(['WebFetch', 'web_fetch', 'WebSearch', 'web_search', 'Grep', 'Glob'].map(toolKind)).toEqual(['fetch', 'fetch', 'web', 'web', 'search', 'search'])
    expect(toolKind('mcp__farol__git_status')).toBe('other')
  })

  it('drops the server from an MCP tool name', () => {
    expect(toolLabel('mcp__claude_ai_Gmail__send_message')).toBe('send_message')
    expect(toolLabel('farol.git_status')).toBe('git_status')
    expect(toolLabel('Bash')).toBe('Bash')
  })
})

describe('toolGroupAt', () => {
  it('folds consecutive calls of one kind, through quiet lines, into the first', () => {
    const messages = [say('Reading first.'), msg(tool('Read', 'a.ts')), say(''), msg(tool('view_file', 'b.ts')), msg(tool('Bash', 'ls')), msg(tool('Bash', 'pwd')), say('Done.')]
    const quiet = (m: AgentMessage) => m.role === 'assistant' && !m.text
    expect(toolGroupAt(messages, 1, quiet)?.tools.map((t) => t.detail)).toEqual(['a.ts', 'b.ts'])
    expect(toolGroupAt(messages, 1, quiet)?.tight).toBe(false)
    expect(toolGroupAt(messages, 3, quiet)).toBeUndefined()
    expect(toolGroupAt(messages, 4, quiet)).toEqual({ tools: [messages[4]!.tool, messages[5]!.tool], tight: true })
    expect(toolGroupAt(messages, 5, quiet)).toBeUndefined()
    expect(toolGroupAt(messages, 6, quiet)).toBeUndefined()
  })

  it('groups unknown tools only by their name, and never the board', () => {
    const messages = [msg(tool('mcp__a__x')), msg(tool('mcp__a__y')), msg(tool('board', 'added T-1')), msg(tool('board', 'moved T-1'))]
    expect(toolGroupAt(messages, 0)?.tools).toHaveLength(1)
    expect(toolGroupAt(messages, 1)?.tools).toHaveLength(1)
    expect(toolGroupAt(messages, 2)).toBeUndefined()
  })
})

describe('the line', () => {
  it('names a group by what it did, and what it is doing', () => {
    expect(toolTitle([tool('Bash', 'ls')])).toBe('Ran')
    expect(toolTitle([tool('Bash', 'ls'), tool('Bash', 'pwd')])).toBe('Ran commands')
    expect(toolTitle([tool('Bash', 'ls'), tool('Bash', 'pwd', 'running')])).toBe('Running commands')
    expect(toolTitle([tool('WebFetch', 'https://x.dev', 'running')])).toBe('Fetching')
    expect(toolTitle([tool('mcp__farol__git_status')])).toBe('git_status')
  })

  it('previews the live call, one call, or the first targets of many', () => {
    expect(toolPreview([tool('Bash', 'ls'), tool('Bash', 'npx oxlint src', 'running')])).toBe('npx oxlint src')
    expect(toolPreview([tool('Read', 'src/components/chat/cards.tsx')])).toBe('src/components/chat/cards.tsx')
    expect(toolPreview(['a/cards.tsx', 'b/Turn.tsx', 'c/trace.tsx', 'd/x.ts', 'e/y.ts', 'a/cards.tsx'].map((d) => tool('Read', d)))).toBe('cards.tsx, Turn.tsx, trace.tsx +2')
    expect(toolPreview([tool('WebFetch', 'https://www.vitest.dev/guide'), tool('WebFetch', 'https://react.dev/learn')])).toBe('vitest.dev, react.dev')
    expect(toolPreview([tool('Bash', 'npm run typecheck --silent'), tool('Bash', 'git diff --stat')])).toBe('npm run, git diff')
  })

  it('times a group from its first start to its last end, or to now while it runs', () => {
    expect(toolElapsed([tool('Bash', 'a', 'done', { startedAt: 1_000, endedAt: 2_000 }), tool('Bash', 'b', 'done', { startedAt: 2_100, endedAt: 15_000 })], 0)).toBe(14_000)
    expect(toolElapsed([tool('Bash', 'a', 'running', { startedAt: 1_000 })], 4_000)).toBe(3_000)
    expect(toolElapsed([tool('Bash', 'a')], 4_000)).toBeUndefined()
    expect([400, 9_200, 14_400, 65_000].map(formatElapsed)).toEqual(['0.4s', '9.2s', '14s', '1m 05s'])
  })
})
