import { describe, expect, it } from 'vitest'
import { JsonRpcLines, acpExitCode, acpMcpServer, acpModeFor, acpPermissionOutcome, acpPermissionPolicy, acpShown, encodeJsonRpc } from './acp'

describe('JSON-RPC lines', () => {
  it('reads messages split across chunks and keeps other lines as noise', () => {
    const lines = new JsonRpcLines()
    expect(lines.push('{"id":1,"res')).toEqual({ messages: [], noise: [] })
    expect(lines.push('ult":{}}\nstarting agy\n{"method":"x"}\n')).toEqual({ messages: [{ id: 1, result: {} }, { method: 'x' }], noise: ['starting agy'] })
    expect(encodeJsonRpc({ id: 2, method: 'initialize' })).toBe('{"jsonrpc":"2.0","id":2,"method":"initialize"}\n')
  })
})

describe('session updates', () => {
  it('shows message chunks as text and tool calls as cards', () => {
    expect(acpShown({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Hi' } })).toEqual({ kind: 'text', text: 'Hi' })
    expect(acpShown({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'npm test', kind: 'execute', status: 'pending' })).toEqual({
      kind: 'tool',
      toolId: 't1',
      name: 'execute',
      detail: 'npm test',
      state: 'running'
    })
    expect(acpShown({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'failed' })).toMatchObject({ toolId: 't1', state: 'error', name: 'other' })
  })

  it('shows nothing for thoughts, plans, usage, or an update that does not change a tool’s state', () => {
    for (const update of [
      { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'hmm' } },
      { sessionUpdate: 'plan', entries: [] },
      { sessionUpdate: 'usage_update' },
      { sessionUpdate: 'tool_call_update', toolCallId: 't1', content: [] },
      undefined
    ]) {
      expect(acpShown(update)).toBeUndefined()
    }
  })

  it('counts only an ended turn as success', () => {
    expect(acpExitCode('end_turn')).toBe(0)
    expect(acpExitCode('cancelled')).toBe(130)
    for (const reason of ['refusal', 'max_tokens', 'max_turn_requests', undefined]) expect(acpExitCode(reason)).toBe(1)
  })
})

describe('permissions and modes', () => {
  const options = [
    { optionId: 'a1', kind: 'allow_once' as const },
    { optionId: 'a2', kind: 'allow_always' as const },
    { optionId: 'r1', kind: 'reject_once' as const }
  ]

  it('answers no in Plan, asks the developer in Build with Ask first, else yes', () => {
    expect(acpPermissionPolicy('plan', true)).toBe('deny')
    expect(acpPermissionPolicy('build', true)).toBe('developer')
    expect(acpPermissionPolicy('build', false)).toBe('allow')
  })

  it('picks one-time options only, and cancels when none fits', () => {
    expect(acpPermissionOutcome(options, true)).toEqual({ outcome: { outcome: 'selected', optionId: 'a1' } })
    expect(acpPermissionOutcome(options, false)).toEqual({ outcome: { outcome: 'selected', optionId: 'r1' } })
    expect(acpPermissionOutcome([{ optionId: 'a2', kind: 'allow_always' }], true)).toEqual({ outcome: { outcome: 'cancelled' } })
  })

  it('needs the agent’s own plan mode for Plan, and refuses without one', () => {
    expect(acpModeFor('plan', [{ id: 'default' }, { id: 'plan' }])).toEqual({ modeId: 'plan' })
    expect(acpModeFor('plan', [{ id: 'default' }]).refusal).toContain('no plan mode')
    expect(acpModeFor('plan', undefined).refusal).toBeDefined()
    expect(acpModeFor('build', undefined)).toEqual({})
  })

  it('passes an MCP server’s environment as name and value pairs', () => {
    expect(acpMcpServer('farol-chat', { command: 'node', args: ['mcp.js'], env: { A: '1' } })).toEqual({
      name: 'farol-chat',
      command: 'node',
      args: ['mcp.js'],
      env: [{ name: 'A', value: '1' }]
    })
  })
})
