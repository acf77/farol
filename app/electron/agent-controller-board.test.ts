import { describe, expect, it, vi } from 'vitest'
import type { AgentTaskEvent, AgentTaskRequest } from '../shared/types'
import { BOARD_MARKER, applyBoardOps, emptyBoard, type Board, type BoardActor, type BoardStore } from '../shared/board'

const { selectPipelines, selectTools } = vi.hoisted(() => ({
  selectPipelines: vi.fn().mockResolvedValue(null),
  selectTools: vi.fn().mockResolvedValue(null)
}))
vi.mock('./jev', () => ({ selectPipelines, selectTools }))
vi.mock('./backoff', () => ({
  backoffDelayMs: () => 0,
  backoffWait: () => Promise.resolve()
}))

import { AgentController, type AgentExecutor } from './agent-controller'

const request: AgentTaskRequest = {
  id: 'task-1',
  prompt: 'Plan the board work',
  provider: 'claude',
  pipelines: [
    {
      id: 'validate',
      name: 'Validate',
      nodes: [{ id: 'test', name: 'Tests', type: 'shell', cmd: 'npm test', after: [], x: 0, y: 0 }]
    }
  ],
  cwd: '/tmp/project',
  checkout: '/tmp/project',
  branch: 'main',
  maxAttempts: 3
}

const isCompleted = (event: AgentTaskEvent): boolean => event.kind === 'status' && event.status === 'completed'
const boardCards = (events: AgentTaskEvent[]) =>
  events.filter((event): event is Extract<AgentTaskEvent, { kind: 'tool' }> => event.kind === 'tool' && event.name === 'board')

/** A board store that applies changes like the real one, in memory. */
function memoryBoard(initial: Board = emptyBoard()): BoardStore & { board: () => Board; actors: BoardActor[] } {
  let board = initial
  const actors: BoardActor[] = []
  return {
    board: () => board,
    actors,
    load: vi.fn(async () => ({ key: '/tmp/project', board })),
    apply: vi.fn(async (_checkout, ops, actor) => {
      actors.push(actor)
      const result = applyBoardOps(board, ops, actor, Date.now())
      if (result.ok) board = result.board
      return { ...result, key: '/tmp/project' }
    })
  }
}

function controllerWith(execute: AgentExecutor, store?: BoardStore) {
  const events: AgentTaskEvent[] = []
  const controller = new AgentController(
    { run: vi.fn() },
    (event) => events.push(event),
    execute,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    store
  )
  return { controller, events }
}

describe('AgentController board', () => {
  it('applies each board line in order for the chat and shows one card for the run', async () => {
    const store = memoryBoard()
    const execute = vi.fn<AgentExecutor>().mockImplementation(async (_request, _prompt, output) => {
      output(`${BOARD_MARKER} [{"op":"add","title":"Board surface"},{"op":"add","title":"Chat card"}]\n`)
      output(`Working on it.\n${BOARD_MARKER} [{"op":"move","id":"T-1","column":"in_progress"}]\nFAROL_PIPELINES: []\n`)
      return 0
    })
    const { controller, events } = controllerWith(execute, store)

    controller.start(request)
    await vi.waitFor(() => expect(events.some(isCompleted)).toBe(true))

    const byId = new Map(store.board().tickets.map((t) => [t.id, t]))
    expect(byId.get('T-1')).toMatchObject({ column: 'in_progress', claim: { chatId: request.id } })
    expect(byId.get('T-2')).toMatchObject({ column: 'todo' })
    expect(byId.get('T-2')?.claim).toBeUndefined()
    expect(store.actors).toEqual([
      { kind: 'agent', chat: { chatId: request.id, title: expect.any(String) } },
      { kind: 'agent', chat: { chatId: request.id, title: expect.any(String) } }
    ])
    expect(boardCards(events)).toEqual([
      expect.objectContaining({ state: 'done', detail: 'added T-1, T-2 · moved T-1 to In progress' })
    ])
  })

  it('shows the board and how to change it in the prompt', async () => {
    const seeded = applyBoardOps(emptyBoard(), [{ op: 'add', title: 'Existing ticket', priority: 'high' }], { kind: 'developer' }, 0)
    const store = memoryBoard(seeded.ok ? seeded.board : emptyBoard())
    const execute = vi.fn<AgentExecutor>().mockImplementation(async (_request, _prompt, output) => {
      output('Nothing to change.\nFAROL_PIPELINES: []\n')
      return 0
    })
    const { controller, events } = controllerWith(execute, store)

    controller.start(request)
    await vi.waitFor(() => expect(events.some(isCompleted)).toBe(true))

    const prompt = execute.mock.calls[0]?.[1] ?? ''
    expect(prompt).toContain(`put one line ${BOARD_MARKER}`)
    expect(prompt).toContain('- T-1 (high) Existing ticket')
    expect(prompt).toContain('next number, T-2')
    expect(boardCards(events)).toEqual([])
  })

  it('changes nothing for a refused line, says why on the card, and tells the agent next turn', async () => {
    const store = memoryBoard()
    const execute = vi
      .fn<AgentExecutor>()
      .mockImplementationOnce(async (_request, _prompt, output) => {
        output(`${BOARD_MARKER} [{"op":"add","title":"A"},{"op":"move","id":"T-9","column":"done"}]\nFAROL_PIPELINES: []\n`)
        return 0
      })
      .mockImplementationOnce(async (_request, _prompt, output) => {
        output('Ok.\nFAROL_PIPELINES: []\n')
        return 0
      })
    const { controller, events } = controllerWith(execute, store)

    controller.start(request)
    await vi.waitFor(() => expect(events.some(isCompleted)).toBe(true))
    expect(store.board().tickets).toEqual([])
    expect(boardCards(events)).toEqual([
      expect.objectContaining({ state: 'error', detail: 'Board not changed: No ticket T-9.' })
    ])

    events.length = 0
    controller.start({ ...request, prompt: 'Try again' })
    await vi.waitFor(() => expect(events.some(isCompleted)).toBe(true))
    expect(execute.mock.calls[1]?.[1]).toContain(`Your last ${BOARD_MARKER} line was refused, so nothing changed: No ticket T-9.`)
  })

  it('ignores a board line inside a code example', async () => {
    const store = memoryBoard()
    const execute = vi.fn<AgentExecutor>().mockImplementation(async (_request, _prompt, output) => {
      output(`Example:\n\`\`\`\n${BOARD_MARKER} [{"op":"add","title":"Not real"}]\n\`\`\`\nFAROL_PIPELINES: []\n`)
      return 0
    })
    const { controller, events } = controllerWith(execute, store)

    controller.start(request)
    await vi.waitFor(() => expect(events.some(isCompleted)).toBe(true))
    expect(store.apply).not.toHaveBeenCalled()
  })

  it('leaves the board out without a store', async () => {
    const execute = vi.fn<AgentExecutor>().mockImplementation(async (_request, _prompt, output) => {
      output(`${BOARD_MARKER} [{"op":"add","title":"A"}]\nFAROL_PIPELINES: []\n`)
      return 0
    })
    const { controller, events } = controllerWith(execute)

    controller.start(request)
    await vi.waitFor(() => expect(events.some(isCompleted)).toBe(true))
    expect(execute.mock.calls[0]?.[1]).not.toContain(BOARD_MARKER)
    expect(boardCards(events)).toEqual([])
  })
})
