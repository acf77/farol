import { describe, expect, it } from 'vitest'
import { applyBoardOps, emptyBoard, type Board, type Ticket } from '@shared/board'
import { dropBefore, moveFor, ticketBranchName, ticketNote, ticketOrigin, ticketPlace, visibleBoard } from './board-view'

const NOW = 10 * 3_600_000
const chat = { chatId: 'chat-1', title: 'Board' }

function ticket(over: Partial<Ticket> = {}): Ticket {
  return { id: 'T-1', title: 'Fix login', description: '', column: 'todo', priority: 'medium', createdAt: NOW - 2 * 3_600_000, changedAt: NOW - 20 * 60_000, ...over }
}

function boardOf(...titles: [string, Ticket['column']][]): Board {
  const result = applyBoardOps(emptyBoard(), titles.map(([title, column]) => ({ op: 'add' as const, title, column })), { kind: 'developer' }, NOW)
  if (!result.ok) throw new Error(result.error)
  return result.board
}

describe('ticketNote', () => {
  it('says the agent is working only while the chat that took the ticket is live', () => {
    const taken = ticket({ column: 'in_progress', claim: { ...chat, branch: 'feat/board' } })
    expect(ticketNote(taken, new Set(['chat-1']), NOW)).toEqual({ kind: 'working', branch: 'feat/board' })
    expect(ticketNote(taken, new Set(['chat-2']), NOW)).toEqual({ kind: 'claimed', text: 'Picked up by chat “Board”' })
  })

  it('dates done tickets, names the chat that added one, and says nothing for a ticket added here', () => {
    expect(ticketNote(ticket({ column: 'done', changedAt: NOW - 5 * 3_600_000 }), new Set(), NOW)).toEqual({ kind: 'done', text: 'Done 5h ago' })
    expect(ticketNote(ticket({ source: chat }), new Set(), NOW)).toEqual({ kind: 'source', text: 'From chat “Board” · 2h' })
    expect(ticketNote(ticket(), new Set(), NOW)).toBeNull()
  })

  it('shows a linked ticket’s issue, and says when GitHub closed it', () => {
    const issue = { number: 142, url: 'https://github.com/a/b/issues/142', state: 'open' as const, syncedAt: NOW }
    expect(ticketNote(ticket({ issue, source: chat, branch: 'fix/142' }), new Set(), NOW)).toEqual({ kind: 'issue', number: 142 })
    const closed = { ...issue, state: 'closed' as const, closedAt: NOW - 3_600_000 }
    expect(ticketNote(ticket({ column: 'done', issue: closed }), new Set(), NOW)).toEqual({ kind: 'done', issue: 142, text: 'closed on GitHub · 1h' })
    expect(ticketNote(ticket({ column: 'done', issue, changedAt: NOW - 60_000 }), new Set(), NOW)).toEqual({ kind: 'done', text: 'Done 1m ago' })
  })
})

describe('ticketOrigin', () => {
  it('names where the ticket came from and when it changed', () => {
    expect(ticketOrigin(ticket({ source: chat }), NOW)).toBe('From chat “Board” · changed 20m ago')
    expect(ticketOrigin(ticket(), NOW)).toBe('Added here · changed 20m ago')
    expect(ticketOrigin(ticket({ issue: { number: 1, url: 'https://github.com/a/b/issues/1', state: 'open', syncedAt: NOW - 120_000 } }), NOW)).toBe(
      'Imported from GitHub · synced 2m ago'
    )
    expect(ticketOrigin(ticket({ lostIssue: 7 }), NOW)).toBe('#7 is no longer on GitHub · changed 20m ago')
  })
})

describe('dropBefore', () => {
  const cards = [
    { id: 'T-1', middle: 100 },
    { id: 'T-2', middle: 200 }
  ]
  it('lands before the first card whose middle is below the pointer, else last', () => {
    expect(dropBefore(cards, 50)).toBe('T-1')
    expect(dropBefore(cards, 150)).toBe('T-2')
    expect(dropBefore(cards, 250)).toBeUndefined()
    expect(dropBefore([], 10)).toBeUndefined()
  })
})

describe('moveFor', () => {
  const board = boardOf(['A', 'todo'], ['B', 'todo'], ['C', 'todo'], ['D', 'done'])

  it('moves to another column, before a card or last', () => {
    expect(moveFor(board, 'T-1', 'done', undefined)).toEqual({ op: 'move', id: 'T-1', column: 'done' })
    expect(moveFor(board, 'T-1', 'done', 'T-4')).toEqual({ op: 'move', id: 'T-1', column: 'done', before: 'T-4' })
  })

  it('reorders within a column, and does nothing for a drop where the card already is', () => {
    expect(moveFor(board, 'T-3', 'todo', 'T-1')).toEqual({ op: 'move', id: 'T-3', column: 'todo', before: 'T-1' })
    expect(moveFor(board, 'T-1', 'todo', undefined)).toEqual({ op: 'move', id: 'T-1', column: 'todo' })
    expect(moveFor(board, 'T-1', 'todo', 'T-2')).toBeNull()
    expect(moveFor(board, 'T-3', 'todo', undefined)).toBeNull()
    expect(moveFor(board, 'T-2', 'todo', 'T-2')).toBeNull()
    expect(moveFor(board, 'T-9', 'todo', undefined)).toBeNull()
  })
})

describe('ticketBranchName', () => {
  it('names the branch after the ticket, cut at a word', () => {
    expect(ticketBranchName(ticket({ id: 'T-11', title: 'Remember the filter per checkout' }))).toBe('t-11-remember-the-filter')
    expect(ticketBranchName(ticket({ id: 'T-3', title: 'Fix login' }))).toBe('t-3-fix-login')
    expect(ticketBranchName(ticket({ id: 'T-12', title: 'Ask before moving a ticket out of Done' }))).toBe('t-12-ask-before-moving')
  })

  it('keeps only letters and digits, accents dropped', () => {
    expect(ticketBranchName(ticket({ id: 'T-4', title: 'Café: “quick” fix!' }))).toBe('t-4-cafe-quick-fix')
    expect(ticketBranchName(ticket({ id: 'T-5', title: '???' }))).toBe('t-5')
  })
})

describe('ticketPlace', () => {
  const trees = [{ branch: 'main' }, { branch: 't-1-fix-login' }, { branch: null }]

  it('says where the ticket’s branch is out, seen from this checkout', () => {
    expect(ticketPlace(ticket(), 'main', trees)).toBe('none')
    expect(ticketPlace(ticket({ branch: 'main' }), 'main', trees)).toBe('here')
    expect(ticketPlace(ticket({ branch: 't-1-fix-login' }), 'main', trees)).toBe('elsewhere')
    expect(ticketPlace(ticket({ branch: 't-1-old' }), 'main', trees)).toBe('gone')
  })
})

describe('visibleBoard', () => {
  it('narrows to the tickets added, started or taken on this branch', () => {
    const board: Board = {
      next: 4,
      tickets: [
        ticket({ id: 'T-1', branch: 'feat/a' }),
        ticket({ id: 'T-2', column: 'in_progress', claim: { ...chat, branch: 'feat/a' } }),
        ticket({ id: 'T-3', branch: 'feat/b' })
      ]
    }
    expect(visibleBoard(board, 'worktree', 'feat/a').tickets.map((t) => t.id)).toEqual(['T-1', 'T-2'])
    expect(visibleBoard(board, 'all', 'feat/a').tickets).toHaveLength(3)
    expect(visibleBoard(board, 'worktree', null).tickets).toHaveLength(3)
  })
})
