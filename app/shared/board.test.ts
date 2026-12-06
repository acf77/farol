import { describe, expect, it } from 'vitest'
import { lastControlLine, stripControlMarkerLines } from './control-line'
import {
  BOARD_MARKER,
  applyBoardOps,
  boardOpsFrom,
  boardSummary,
  columnFrom,
  columnTickets,
  emptyBoard,
  formatBoard,
  parseBoardOps,
  sanitizeBoard,
  ticketIdFrom,
  ticketTask,
  type Board,
  type BoardActor,
  type BoardOp
} from './board'

const dev: BoardActor = { kind: 'developer' }
const agent: BoardActor = { kind: 'agent', chat: { chatId: 'c1', title: 'Board work' }, branch: 'feat/board' }

function apply(board: Board, ops: BoardOp[], actor: BoardActor = dev, now = 1000): Board {
  const result = applyBoardOps(board, ops, actor, now)
  if (!result.ok) throw new Error(result.error)
  return result.board
}

const ids = (board: Board, column: Parameters<typeof columnTickets>[1]): string[] =>
  columnTickets(board, column).map((t) => t.id)

describe('ticket ids and columns', () => {
  it('reads ids in the forms agents write', () => {
    expect(ticketIdFrom('T-12')).toBe('T-12')
    expect(ticketIdFrom('t12')).toBe('T-12')
    expect(ticketIdFrom('12')).toBe('T-12')
    expect(ticketIdFrom(12)).toBe('T-12')
    expect(ticketIdFrom('T-012')).toBe('T-12')
    expect(ticketIdFrom('X-1')).toBeUndefined()
    expect(ticketIdFrom('')).toBeUndefined()
  })

  it('reads column names and common aliases', () => {
    expect(columnFrom('in_progress')).toBe('in_progress')
    expect(columnFrom('In progress')).toBe('in_progress')
    expect(columnFrom('in-progress')).toBe('in_progress')
    expect(columnFrom('To do')).toBe('todo')
    expect(columnFrom('doing')).toBe('in_progress')
    expect(columnFrom('review')).toBeUndefined()
  })
})

describe('parseBoardOps', () => {
  it('reads an array of changes after the marker', () => {
    const text = `Done.\n${BOARD_MARKER} [{"op":"add","title":"Ship it","column":"todo","priority":"high"},{"op":"move","id":"T-1","column":"done"}]\nFAROL_PIPELINES: []`
    const parsed = parseBoardOps(lastControlLine(text, BOARD_MARKER) ?? '')
    expect(parsed).toEqual({
      ops: [
        { op: 'add', title: 'Ship it', column: 'todo', priority: 'high' },
        { op: 'move', id: 'T-1', column: 'done' }
      ]
    })
  })

  it('accepts one object as a one-change list', () => {
    expect(parseBoardOps('{"op":"remove","id":"T-4"}')).toEqual({ ops: [{ op: 'remove', id: 'T-4' }] })
  })

  it('reads an update that names a column as an update and a move', () => {
    expect(parseBoardOps('[{"op":"update","id":"T-2","priority":"low","column":"done"}]')).toEqual({
      ops: [
        { op: 'update', id: 'T-2', priority: 'low' },
        { op: 'move', id: 'T-2', column: 'done' }
      ]
    })
  })

  it('rejects the whole line when one change is bad, and says why', () => {
    expect(parseBoardOps('not json')).toEqual({ error: expect.stringContaining('must be JSON') })
    expect(parseBoardOps('[{"op":"add","title":"  "}]')).toEqual({ error: 'A new ticket needs a title.' })
    expect(parseBoardOps('[{"op":"move","id":"T-1","column":"review"}]')).toEqual({
      error: expect.stringContaining('Unknown column "review"')
    })
    expect(parseBoardOps('[{"op":"move","id":"T-1"}]')).toEqual({ error: 'Moving T-1 needs a column.' })
    expect(parseBoardOps('[{"op":"archive","id":"T-1"}]')).toEqual({ error: expect.stringContaining('Unknown board change') })
    expect(parseBoardOps('[{"op":"update","id":"T-1"}]')).toEqual({ error: 'Nothing to update on T-1.' })
    expect(parseBoardOps('[{"op":"add","title":"x","priority":"urgent"}]')).toEqual({
      error: expect.stringContaining('Unknown priority')
    })
  })

  it('caps how many changes one line may carry', () => {
    const many = Array.from({ length: 51 }, () => ({ op: 'add', title: 'x' }))
    expect(boardOpsFrom(many)).toEqual({ error: 'At most 50 board changes at once.' })
  })

  it('is stripped from the visible message like the other control lines', () => {
    expect(stripControlMarkerLines(`Moved it.\n${BOARD_MARKER} [{"op":"remove","id":"T-1"}]`)).toBe('Moved it.')
  })
})

describe('applyBoardOps', () => {
  it('numbers new tickets and never reuses a number', () => {
    let board = apply(emptyBoard(), [{ op: 'add', title: 'One' }, { op: 'add', title: 'Two' }])
    board = apply(board, [{ op: 'remove', id: 'T-2' }])
    board = apply(board, [{ op: 'add', title: 'Three' }])
    expect(board.tickets.map((t) => t.id)).toEqual(['T-1', 'T-3'])
    expect(board.next).toBe(4)
  })

  it('adds to To do with medium priority unless told otherwise', () => {
    const board = apply(emptyBoard(), [{ op: 'add', title: 'One', description: 'why' }], dev, 5)
    expect(board.tickets[0]).toEqual({
      id: 'T-1',
      title: 'One',
      description: 'why',
      column: 'todo',
      priority: 'medium',
      createdAt: 5,
      changedAt: 5
    })
  })

  it('records the chat that added a ticket, and the agent that took it into In progress', () => {
    const board = apply(emptyBoard(), [
      { op: 'add', title: 'A', column: 'backlog' },
      { op: 'add', title: 'B', column: 'in_progress' }
    ], agent)
    expect(board.tickets[0]?.source).toEqual({ chatId: 'c1', title: 'Board work' })
    expect(board.tickets[0]?.claim).toBeUndefined()
    expect(board.tickets[1]?.claim).toEqual({ chatId: 'c1', title: 'Board work', branch: 'feat/board' })
  })

  it('clears the claim when the ticket leaves In progress, and a developer move does not claim', () => {
    let board = apply(emptyBoard(), [{ op: 'add', title: 'A', column: 'in_progress' }], agent)
    board = apply(board, [{ op: 'move', id: 'T-1', column: 'done' }], agent)
    expect(board.tickets[0]?.claim).toBeUndefined()
    board = apply(board, [{ op: 'move', id: 'T-1', column: 'in_progress' }], dev)
    expect(board.tickets[0]?.claim).toBeUndefined()
  })

  it('keeps the claim when a ticket is reordered inside In progress', () => {
    let board = apply(emptyBoard(), [
      { op: 'add', title: 'A', column: 'in_progress' },
      { op: 'add', title: 'B', column: 'in_progress' }
    ], agent)
    board = apply(board, [{ op: 'move', id: 'T-2', column: 'in_progress', before: 'T-1' }], dev)
    expect(ids(board, 'in_progress')).toEqual(['T-2', 'T-1'])
    expect(board.tickets.find((t) => t.id === 'T-2')?.claim?.chatId).toBe('c1')
  })

  it('places a moved ticket before another, or last in its column', () => {
    let board = apply(emptyBoard(), [
      { op: 'add', title: 'A' },
      { op: 'add', title: 'B' },
      { op: 'add', title: 'C', column: 'done' }
    ])
    board = apply(board, [{ op: 'move', id: 'T-2', column: 'todo', before: 'T-1' }])
    expect(ids(board, 'todo')).toEqual(['T-2', 'T-1'])
    board = apply(board, [{ op: 'move', id: 'T-2', column: 'done' }])
    expect(ids(board, 'todo')).toEqual(['T-1'])
    expect(ids(board, 'done')).toEqual(['T-3', 'T-2'])
    board = apply(board, [{ op: 'move', id: 'T-1', column: 'backlog' }])
    expect(board.tickets.map((t) => t.id)).toEqual(['T-1', 'T-3', 'T-2'])
  })

  it('updates only what changed, and stamps the time only on a real change', () => {
    let board = apply(emptyBoard(), [{ op: 'add', title: 'A' }], dev, 1)
    const same = applyBoardOps(board, [{ op: 'update', id: 'T-1', title: 'A' }], dev, 2)
    expect(same.ok && same.changes).toEqual([])
    board = apply(board, [{ op: 'update', id: 'T-1', priority: 'high' }], dev, 3)
    expect(board.tickets[0]).toMatchObject({ title: 'A', priority: 'high', changedAt: 3 })
  })

  it('changes nothing when one operation cannot apply', () => {
    const board = apply(emptyBoard(), [{ op: 'add', title: 'A' }])
    const result = applyBoardOps(board, [{ op: 'remove', id: 'T-1' }, { op: 'move', id: 'T-9', column: 'done' }], dev, 2)
    expect(result).toEqual({ ok: false, error: 'No ticket T-9.' })
    expect(board.tickets).toHaveLength(1)
  })

  it('lets later operations in a line refer to a ticket added earlier in it', () => {
    const board = apply(emptyBoard(), [{ op: 'add', title: 'A' }, { op: 'move', id: 'T-1', column: 'in_progress' }], agent)
    expect(board.tickets[0]).toMatchObject({ column: 'in_progress', claim: { chatId: 'c1' } })
  })
})

describe('sanitizeBoard', () => {
  it('drops malformed and repeated tickets and keeps numbers ahead of every id', () => {
    const board = sanitizeBoard(
      {
        next: 2,
        tickets: [
          { id: 'T-5', title: 'Keep', column: 'done', priority: 'low', description: 'd', createdAt: 1, changedAt: 2 },
          { id: 'T-5', title: 'Repeat', column: 'todo' },
          { id: 'nope', title: 'Bad id', column: 'todo' },
          { id: 'T-6', title: '', column: 'todo' },
          { id: 'T-7', title: 'No column' }
        ]
      },
      9
    )
    expect(board).toEqual({
      next: 6,
      tickets: [{ id: 'T-5', title: 'Keep', column: 'done', priority: 'low', description: 'd', createdAt: 1, changedAt: 2 }]
    })
  })

  it('drops a claim on a ticket outside In progress', () => {
    const board = sanitizeBoard({ tickets: [{ id: 'T-1', title: 'A', column: 'todo', claim: { chatId: 'c', title: 't' } }] }, 1)
    expect(board.tickets[0]?.claim).toBeUndefined()
  })

  it('is empty for anything that is not a board', () => {
    expect(sanitizeBoard(null)).toEqual(emptyBoard())
    expect(sanitizeBoard([])).toEqual(emptyBoard())
  })
})

describe('boardSummary', () => {
  it('collapses changes into one line for the chat card', () => {
    expect(
      boardSummary([
        { kind: 'add', id: 'T-8', column: 'todo' },
        { kind: 'add', id: 'T-9', column: 'todo' },
        { kind: 'move', id: 'T-9', column: 'in_progress' },
        { kind: 'update', id: 'T-3' },
        { kind: 'update', id: 'T-8' },
        { kind: 'remove', id: 'T-2' }
      ])
    ).toBe('added T-8, T-9 · moved T-9 to In progress · updated T-3 · removed T-2')
  })
})

describe('formatBoard', () => {
  it('lists every column with notes on where tickets came from', () => {
    let board = apply(emptyBoard(), [{ op: 'add', title: 'Mine', column: 'in_progress', description: 'Line one\nline two' }], agent, 0)
    board = apply(board, [{ op: 'add', title: 'Dev', column: 'backlog', priority: 'high' }], dev, 0)
    expect(formatBoard(board, { chatId: 'c1', now: 120_000 })).toBe(
      [
        'Backlog (1):',
        '- T-2 (high) Dev ⟨changed 2m ago⟩',
        'To do (0):',
        '- none',
        'In progress (1):',
        '- T-1 (medium) Mine ⟨taken by this chat · branch feat/board · changed 2m ago⟩',
        '  Line one line two',
        'Done (0):',
        '- none'
      ].join('\n')
    )
  })

  it('shows only the newest done tickets', () => {
    const ops: BoardOp[] = Array.from({ length: 12 }, (_, i) => ({ op: 'add', title: `Done ${i + 1}`, column: 'done' }))
    const board = apply(emptyBoard(), ops)
    const text = formatBoard(board, { chatId: 'x', now: 1000 })
    expect(text).toContain('Done (12):')
    expect(text).toContain('(2 older done tickets not shown)')
  })

  it('says so when the board is empty', () => {
    expect(formatBoard(emptyBoard(), { chatId: 'x', now: 0 })).toBe('The board has no tickets.')
  })
})

describe('ticketTask', () => {
  it('names the ticket so the agent can move it', () => {
    const board = apply(emptyBoard(), [{ op: 'add', title: 'Fix login', description: 'It loops.' }])
    expect(ticketTask(board.tickets[0]!)).toBe('Work on T-1: Fix login\n\nIt loops.')
  })
})

describe('reordering', () => {
  it('counts a move inside a column as a change, and a no-op move as none', () => {
    const board = apply(emptyBoard(), [{ op: 'add', title: 'A' }, { op: 'add', title: 'B' }])
    const moved = applyBoardOps(board, [{ op: 'move', id: 'T-2', column: 'todo', before: 'T-1' }], dev, 2)
    expect(moved.ok && moved.changes).toEqual([{ kind: 'reorder', id: 'T-2' }])
    const still = applyBoardOps(board, [{ op: 'move', id: 'T-2', column: 'todo' }], dev, 2)
    expect(still.ok && still.changes).toEqual([])
  })
})

describe('ticket branches', () => {
  it('keeps the branch a ticket is added on or started in, and checks it', () => {
    const board = apply(emptyBoard(), [{ op: 'add', title: 'Here', branch: 'feat/x' }, { op: 'add', title: 'Anywhere' }])
    expect(board.tickets.map((t) => t.branch)).toEqual(['feat/x', undefined])
    const started = apply(board, [{ op: 'update', id: 'T-2', branch: 't-2-anywhere' }])
    expect(started.tickets[1]?.branch).toBe('t-2-anywhere')
    expect(boardOpsFrom({ op: 'update', id: 'T-2', branch: 'has space' })).toEqual({ error: '"has space" is not a branch name.' })
    expect(boardOpsFrom({ op: 'update', id: 'T-2', branch: 'feat/y' })).toEqual({ ops: [{ op: 'update', id: 'T-2', branch: 'feat/y' }] })
  })

  it('moves a ticket to the branch of the agent that takes it, and keeps it once done', () => {
    let board = apply(emptyBoard(), [{ op: 'add', title: 'Shared', branch: 'main' }])
    board = apply(board, [{ op: 'move', id: 'T-1', column: 'in_progress' }], agent)
    expect(board.tickets[0]).toMatchObject({ branch: 'feat/board', claim: { branch: 'feat/board' } })
    board = apply(board, [{ op: 'move', id: 'T-1', column: 'done' }], agent)
    expect(board.tickets[0]?.claim).toBeUndefined()
    expect(board.tickets[0]?.branch).toBe('feat/board')
  })

  it('survives a save and shows in the prompt', () => {
    const board = apply(emptyBoard(), [{ op: 'add', title: 'Here', branch: 'feat/x' }])
    expect(sanitizeBoard(JSON.parse(JSON.stringify(board)))).toEqual(board)
    expect(sanitizeBoard({ next: 2, tickets: [{ ...board.tickets[0], branch: 'bad branch' }] }).tickets[0]?.branch).toBeUndefined()
    expect(formatBoard(board, { chatId: 'c1', now: 1000 })).toContain('- T-1 (medium) Here ⟨branch feat/x · changed just now⟩')
  })
})
