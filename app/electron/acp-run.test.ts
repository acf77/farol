import { PassThrough } from 'stream'
import { describe, expect, it } from 'vitest'
import type { AcpShown } from '../shared/acp'
import { runAcpTurn, type AcpTurn } from './acp-run'

type Message = { id?: number; method?: string; params?: Record<string, unknown>; result?: unknown; error?: unknown }

/**
 * A scripted ACP agent on a pair of streams. `onRequest` answers each request Farol sends; the agent can send
 * notifications and its own requests through `send`, and sees Farol's answers to them in `answers`.
 */
function fakeAgent(onRequest: (msg: Message, agent: { send(msg: Message): void }) => unknown) {
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  const received: Message[] = []
  const answers: Message[] = []
  let exit: (code: number) => void = () => {}
  const exited = new Promise<number>((resolve) => (exit = resolve))
  const agent = { send: (msg: Message) => stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`) }
  let rest = ''
  stdin.on('data', (chunk: Buffer) => {
    const lines = (rest + chunk.toString()).split('\n')
    rest = lines.pop() ?? ''
    for (const line of lines.filter(Boolean)) {
      const msg = JSON.parse(line) as Message
      if (!msg.method) {
        answers.push(msg)
        continue
      }
      received.push(msg)
      if (msg.id === undefined) continue
      // An Error answers with a JSON-RPC error.
      void Promise.resolve(onRequest(msg, agent)).then((result) =>
        agent.send(result instanceof Error ? { id: msg.id, error: { code: -32601, message: result.message } } : { id: msg.id, result })
      )
    }
  })
  return { io: { stdin, stdout }, received, answers, exited, exit, agent }
}

const turn = (over: Partial<AcpTurn> = {}): AcpTurn => ({ cwd: '/repo', mode: 'build', asks: false, mcpServers: [], prompt: 'Do it', ...over })

function hooks(answer = true) {
  const shown: AcpShown[] = []
  return {
    shown,
    refused: [] as string[],
    sessions: [] as string[],
    asked: [] as string[],
    noise: '',
    get value() {
      return {
        show: (s: AcpShown) => shown.push(s),
        noise: (t: string) => (this.noise += t),
        refuse: (r: string) => this.refused.push(r),
        onSession: (id: string) => this.sessions.push(id),
        askDeveloper: async (tool: string) => {
          this.asked.push(tool)
          return answer
        }
      }
    }
  }
}

const MODES = { currentModeId: 'default', availableModes: [{ id: 'default' }, { id: 'plan' }] }

describe('runAcpTurn', () => {
  it('opens a session with Farol’s MCP server, sends the prompt, shows updates and ends with the stop reason', async () => {
    const mcpServers = [{ name: 'farol-chat', command: 'node', args: ['mcp.js'], env: [] }]
    const fake = fakeAgent((msg, agent) => {
      if (msg.method === 'initialize') return { protocolVersion: 1, agentCapabilities: {} }
      if (msg.method === 'session/new') return { sessionId: 's1', modes: MODES }
      if (msg.method === 'session/prompt') {
        agent.send({ method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Working.' } } } })
        agent.send({ method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'tool_call', toolCallId: 't1', title: 'ls', kind: 'execute', status: 'in_progress' } } })
        agent.send({ method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed' } } })
        return { stopReason: 'end_turn' }
      }
      return {}
    })
    const h = hooks()
    expect(await runAcpTurn(fake.io, turn({ mcpServers }), h.value, fake.exited)).toBe(0)
    expect(fake.received.find((m) => m.method === 'session/new')?.params).toEqual({ cwd: '/repo', mcpServers })
    expect(fake.received.find((m) => m.method === 'session/prompt')?.params).toEqual({ sessionId: 's1', prompt: [{ type: 'text', text: 'Do it' }] })
    // Build stays in the agent's default mode.
    expect(fake.received.some((m) => m.method === 'session/set_mode')).toBe(false)
    expect(h.sessions).toEqual(['s1'])
    expect(h.shown).toEqual([
      { kind: 'text', text: 'Working.' },
      { kind: 'tool', toolId: 't1', name: 'execute', detail: 'ls', state: 'running' },
      { kind: 'tool', toolId: 't1', name: 'other', state: 'done' }
    ])
  })

  it('switches Plan to the agent’s plan mode and answers every permission request no', async () => {
    const fake = fakeAgent((msg, agent) => {
      if (msg.method === 'initialize') return { protocolVersion: 1 }
      if (msg.method === 'session/new') return { sessionId: 's1', modes: MODES }
      if (msg.method === 'session/prompt') {
        agent.send({ id: 900, method: 'session/request_permission', params: { sessionId: 's1', toolCall: { kind: 'edit' }, options: [{ optionId: 'ok', kind: 'allow_once' }, { optionId: 'no', kind: 'reject_once' }] } })
        return new Promise((resolve) => setTimeout(() => resolve({ stopReason: 'end_turn' }), 20))
      }
      return {}
    })
    const h = hooks()
    expect(await runAcpTurn(fake.io, turn({ mode: 'plan', asks: true }), h.value, fake.exited)).toBe(0)
    expect(fake.received.find((m) => m.method === 'session/set_mode')?.params).toEqual({ sessionId: 's1', modeId: 'plan' })
    expect(fake.answers).toEqual([{ jsonrpc: '2.0', id: 900, result: { outcome: { outcome: 'selected', optionId: 'no' } } }])
    expect(h.asked).toEqual([])
  })

  it('asks the developer in Build with Ask first, and allows in Build without it', async () => {
    for (const asks of [true, false]) {
      const fake = fakeAgent((msg, agent) => {
        if (msg.method === 'initialize') return { protocolVersion: 1 }
        if (msg.method === 'session/new') return { sessionId: 's1', modes: MODES }
        if (msg.method === 'session/prompt') {
          agent.send({ id: 900, method: 'session/request_permission', params: { sessionId: 's1', toolCall: { kind: 'execute', rawInput: { command: 'npm test' } }, options: [{ optionId: 'ok', kind: 'allow_once' }, { optionId: 'no', kind: 'reject_once' }] } })
          return new Promise((resolve) => setTimeout(() => resolve({ stopReason: 'end_turn' }), 20))
        }
        return {}
      })
      const h = hooks(false)
      await runAcpTurn(fake.io, turn({ asks }), h.value, fake.exited)
      expect(h.asked).toEqual(asks ? ['execute'] : [])
      expect(fake.answers[0]?.result).toEqual({ outcome: { outcome: 'selected', optionId: asks ? 'no' : 'ok' } })
    }
  })

  it('refuses Plan when the session has no plan mode, before any prompt', async () => {
    const fake = fakeAgent((msg) => (msg.method === 'session/new' ? { sessionId: 's1', modes: { currentModeId: 'default', availableModes: [{ id: 'default' }] } } : {}))
    const h = hooks()
    expect(await runAcpTurn(fake.io, turn({ mode: 'plan' }), h.value, fake.exited)).toBe(1)
    expect(h.refused[0]).toContain('no plan mode')
    expect(fake.received.some((m) => m.method === 'session/prompt')).toBe(false)
  })

  it('resumes the chat’s session, and shows nothing the agent replays before the turn starts', async () => {
    const fake = fakeAgent((msg, agent) => {
      if (msg.method === 'session/resume') {
        agent.send({ method: 'session/update', params: { sessionId: 'old', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'old reply' } } } })
        return { modes: MODES }
      }
      if (msg.method === 'session/prompt') return { stopReason: 'end_turn' }
      return {}
    })
    const h = hooks()
    expect(await runAcpTurn(fake.io, turn({ resume: 'old' }), h.value, fake.exited)).toBe(0)
    expect(fake.received.map((m) => m.method)).toEqual(['initialize', 'session/resume', 'session/prompt'])
    expect(h.sessions).toEqual(['old'])
    expect(h.shown).toEqual([])
  })

  it('starts a new session when the agent cannot resume', async () => {
    const fake = fakeAgent((msg) => {
      if (msg.method === 'session/resume') return new Error('Method not found')
      if (msg.method === 'session/new') return { sessionId: 'fresh' }
      if (msg.method === 'session/prompt') return { stopReason: 'end_turn' }
      return {}
    })
    const h = hooks()
    expect(await runAcpTurn(fake.io, turn({ resume: 'old' }), h.value, fake.exited)).toBe(0)
    expect(h.sessions).toEqual(['fresh'])
    expect(h.noise).toContain('could not resume')
  })

  it('ends with the process’s failure when the agent exits mid-turn', async () => {
    const fake = fakeAgent((msg) => {
      if (msg.method === 'session/new') return { sessionId: 's1' }
      if (msg.method === 'session/prompt') {
        setTimeout(() => {
          fake.io.stdout.end()
          fake.exit(3)
        }, 10)
        return new Promise(() => {})
      }
      return {}
    })
    const h = hooks()
    const code = await runAcpTurn(fake.io, turn(), h.value, fake.exited)
    expect(code).not.toBe(0)
    expect(h.noise).toMatch(/closed its output|exited/)
  })

  it('fails the turn, without throwing, when a pipe to the agent breaks', async () => {
    const fake = fakeAgent((msg) => {
      if (msg.method === 'session/new') return { sessionId: 's1' }
      if (msg.method === 'session/prompt') {
        setTimeout(() => fake.io.stdin.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' })), 10)
        return new Promise(() => {})
      }
      return {}
    })
    const h = hooks()
    const code = await runAcpTurn(fake.io, turn(), h.value, fake.exited)
    expect(code).toBe(1)
    expect(h.noise).toContain('EPIPE')
  })

  it('counts a cancelled turn as stopped', async () => {
    const fake = fakeAgent((msg) => (msg.method === 'session/new' ? { sessionId: 's1' } : msg.method === 'session/prompt' ? { stopReason: 'cancelled' } : {}))
    expect(await runAcpTurn(fake.io, turn(), hooks().value, fake.exited)).toBe(130)
  })
})
