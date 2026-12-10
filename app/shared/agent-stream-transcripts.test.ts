import { describe, expect, it } from 'vitest'
import { AgentStreamParser, type AgentStreamEvent, type AgentStreamTool } from './agent-stream'
import { providerFailure } from './provider-failure'

/**
 * Recorded CLI transcripts replayed through the parser, so a CLI update that changes
 * its stream format fails here instead of in Chat. `*.synthetic.ndjson` files were built
 * from known shapes because the CLI could not run where they were recorded; the others
 * are real, scrubbed output (ids -> placeholders, paths -> /work).
 */
const PREFIX = './__fixtures__/agent-streams/'
const FIXTURES: Record<string, string> = import.meta.glob('./__fixtures__/agent-streams/*/*.ndjson', {
  query: '?raw',
  import: 'default',
  eager: true
})
const ID = '00000000-0000-4000-8000-000000000001'

const text = (value: string): AgentStreamEvent => ({ kind: 'text', text: value })
const raw = (value: string): AgentStreamEvent => ({ kind: 'raw', text: `${value}\n` })
const tool = (toolId: string, name: string, state: AgentStreamTool['state'], detail?: string): AgentStreamEvent => ({
  kind: 'tool',
  toolId,
  name,
  ...(detail ? { detail } : {}),
  state
})
/** A card that opens with `detail` and settles in `end`; `keep` when the settle repeats the detail. */
const card = (toolId: string, name: string, detail: string, end: 'done' | 'error', keep = true) => [
  tool(toolId, name, 'running', detail),
  tool(toolId, name, end, keep ? detail : undefined)
]

interface Case {
  events: AgentStreamEvent[]
  session?: string
  /** What providerFailure() reads from everything the run printed; null = not a provider stop. */
  failure?: string | null
  /** parser.failed, for CLIs that exit 0 on a failed run. */
  failed?: boolean
  context?: [tokens: number, window: number]
}

const REPLY = 'a.txt says "hello from fixture"; the folder holds only a.txt.'
const FAILED_REPLY = 'missing-dir does not exist (exit 1).'

const CASES: Record<string, Case> = {
  // Real: Claude Code 2.1.341, API unreachable — 10 api_retry events (trimmed to 2), then an error result.
  'claude/api-error.ndjson': {
    session: ID,
    events: [
      text(
        "API Error: Couldn't connect through your proxy (ERR_PROXY_TUNNEL) — the proxy refused the tunnel: check its credentials and that it allows this host"
      )
    ],
    failure: null
  },
  'claude/plain-reply.synthetic.ndjson': { session: ID, events: [text('pong')], context: [12_503, 1_000_000] },
  'claude/tool-calls.synthetic.ndjson': {
    session: ID,
    events: [...card('toolu_01', 'Read', '/work/a.txt', 'done', false), ...card('toolu_02', 'Bash', 'ls', 'done', false), text(REPLY)]
  },
  'claude/failed-command.synthetic.ndjson': {
    session: ID,
    events: [...card('toolu_01', 'Bash', 'ls missing-dir', 'error', false), text(FAILED_REPLY)]
  },
  'claude/usage-limit.synthetic.ndjson': {
    session: ID,
    events: [text('Claude AI usage limit reached|1893456000')],
    failure: 'usage limit'
  },
  // Not classified: the run still fails on its exit code, but Farol does not name it a provider stop.
  'claude/auth.synthetic.ndjson': { session: ID, events: [text('Invalid API key · Please run /login')], failure: null },

  'codex/plain-reply.synthetic.ndjson': { session: ID, events: [text('pong')] },
  'codex/tool-calls.synthetic.ndjson': {
    session: ID,
    events: [
      ...card('item_1', 'shell', "/bin/zsh -lc 'cat a.txt'", 'done'),
      ...card('item_2', 'shell', '/bin/zsh -lc ls', 'done'),
      tool('item_3', 'update_plan', 'running'),
      tool('item_3', 'update_plan', 'done'),
      text(REPLY)
    ]
  },
  'codex/failed-command.synthetic.ndjson': {
    session: ID,
    events: [...card('item_1', 'shell', "/bin/zsh -lc 'ls missing-dir'", 'error'), text(FAILED_REPLY)]
  },
  // The reconnect notice is dropped; the turn failure is shown.
  'codex/invalid-model.synthetic.ndjson': {
    session: ID,
    events: [raw("The 'gpt-nope' model is not supported.")],
    failure: null
  },
  'codex/usage-limit.synthetic.ndjson': {
    session: ID,
    events: [raw("You've hit your usage limit. Try again later.")],
    failure: 'usage limit'
  },
  'codex/auth.synthetic.ndjson': { events: [raw('Authentication failed')], failure: 'Authentication failed' },

  'antigravity/plain-reply.synthetic.ndjson': { session: ID, events: [text('pong')], failed: false },
  'antigravity/tool-calls.synthetic.ndjson': {
    session: ID,
    events: [
      ...card('antigravity-1', 'view_file', '/work/a.txt', 'done'),
      ...card('antigravity-2', 'run_command', 'ls', 'done'),
      text(REPLY)
    ],
    failed: false
  },
  // Antigravity steps have no failed state the parser reads: the card settles as done.
  'antigravity/failed-command.synthetic.ndjson': {
    session: ID,
    events: [...card('antigravity-1', 'run_command', 'ls missing-dir', 'done'), text(FAILED_REPLY)],
    failed: false
  },
  'antigravity/usage-limit.synthetic.ndjson': {
    session: ID,
    events: [raw('quota exceeded for this model; try again later')],
    failed: true,
    failure: 'quota exceeded'
  },
  // The session id is read from the result when no init came first.
  'antigravity/auth.synthetic.ndjson': {
    session: ID,
    events: [raw('Error: authentication required. Run agy to sign in.')],
    failed: true,
    failure: 'authentication required. Run'
  }
}

/** Feed in uneven chunks that split lines (and multi-byte characters' lines) anywhere. */
function replay(body: string): { parser: AgentStreamParser; events: AgentStreamEvent[] } {
  const parser = new AgentStreamParser()
  const sizes = [1, 17, 3, 211, 64, 2, 997]
  const events: AgentStreamEvent[] = []
  for (let at = 0, i = 0; at < body.length; i++) {
    const size = sizes[i % sizes.length]
    events.push(...parser.push(body.slice(at, at + size)))
    at += size
  }
  events.push(...parser.flush())
  return { parser, events }
}

describe('AgentStreamParser: recorded CLI transcripts', () => {
  it('has a case for every fixture on disk', () => {
    const files = Object.keys(FIXTURES).map((path) => path.slice(PREFIX.length))
    expect(files.sort()).toEqual(Object.keys(CASES).sort())
  })

  it.each(Object.entries(CASES))('%s', (file, expected) => {
    const body = FIXTURES[PREFIX + file]
    const { parser, events } = replay(body)

    expect(events).toEqual(expected.events)
    // Same result whole as in pieces, and no protocol JSON leaks into Chat.
    const whole = new AgentStreamParser()
    expect([...whole.push(body), ...whole.flush()]).toEqual(events)
    for (const event of events) if (event.kind === 'raw' || event.kind === 'text') expect(event.text).not.toMatch(/^\s*\{/)

    // Every tool card that opened also settled.
    const open = new Set<string>()
    for (const event of events) {
      if (event.kind !== 'tool') continue
      if (event.state === 'running') open.add(event.toolId)
      else open.delete(event.toolId)
    }
    expect([...open]).toEqual([])

    expect(parser.sessionId).toBe(expected.session)
    if (expected.failed !== undefined) expect(parser.failed).toBe(expected.failed)
    if (expected.context) expect([parser.contextTokens, parser.contextWindow]).toEqual(expected.context)
    const printed = events.map((event) => (event.kind === 'text' || event.kind === 'raw' ? event.text : '')).join('')
    expect(providerFailure(printed)).toBe(expected.failure ?? null)
  })
})
