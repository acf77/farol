/**
 * mergeTodos and needsClosingTurn in shared/todos.ts against the theorems FarolTodos.dfy proves
 * for its model.
 */
import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import { mergeTodos, needsClosingTurn, TODO_PRIORITIES, TODO_STATUSES, type Todo, type TodoSource } from '../todos'

// Few texts and chats, so lists often share items.
const source: fc.Arbitrary<TodoSource | undefined> = fc.option(
  fc.constantFrom('c1', 'c2').map((chatId) => ({ chatId, title: chatId })),
  { nil: undefined }
)
const todo: fc.Arbitrary<Todo> = fc
  .record({
    content: fc.constantFrom('a', 'b', 'c', 'd'),
    status: fc.constantFrom(...TODO_STATUSES),
    priority: fc.constantFrom(...TODO_PRIORITIES),
    source,
    changedAt: fc.option(fc.integer({ min: 0, max: 9 }), { nil: undefined })
  })
  .map(({ source, changedAt, ...rest }) => ({ ...rest, ...(source ? { source } : {}), ...(changedAt === undefined ? {} : { changedAt }) }))
const todos = fc.array(todo, { maxLength: 6 })
const chat = source
const now = fc.integer({ min: 10, max: 20 })
const agentFields = ({ content, status, priority }: Todo) => ({ content, status, priority })
const lookup = (list: Todo[], content: string): Todo | undefined => list.filter((t) => t.content === content).at(-1)

describe('mergeTodos and needsClosingTurn against FarolTodos.dfy', () => {
  it("keeps the agent's items and fields (MergeKeepsAgentFields)", () => {
    fc.assert(
      fc.property(todos, todos, chat, now, (prev, next, c, n) => {
        expect(mergeTodos(prev, next, c, n).map(agentFields)).toEqual(next.map(agentFields))
      })
    )
  })

  it("ignores the agent's stamps (MergeIgnoresAgentStamps)", () => {
    fc.assert(
      fc.property(todos, todos, chat, now, (prev, next, c, n) => {
        const bare = next.map(agentFields)
        expect(mergeTodos(prev, next, c, n)).toEqual(mergeTodos(prev, bare, c, n))
      })
    )
  })

  it('stamps source and change time by the rules (MergeStamps)', () => {
    fc.assert(
      fc.property(todos, todos, chat, now, (prev, next, c, n) => {
        mergeTodos(prev, next, c, n).forEach((merged, i) => {
          const old = lookup(prev, next[i].content)
          expect(merged.source).toEqual(old ? old.source : c)
          const same = old !== undefined && old.status === next[i].status && old.priority === next[i].priority
          expect(merged.changedAt).toBe(same ? old.changedAt : n)
        })
      })
    )
  })

  it('changes nothing when the same list comes again (RepeatChangesNothing)', () => {
    const distinct = fc.uniqueArray(todo, { selector: (t) => t.content, maxLength: 4 })
    fc.assert(
      fc.property(todos, distinct, chat, now, chat, now, (prev, next, c, n, c2, n2) => {
        const once = mergeTodos(prev, next, c, n)
        expect(mergeTodos(once, next, c2, n2)).toEqual(once)
      })
    )
  })

  it("asks for a closing turn exactly when the list is stale for this chat (NeedsClosingTurn)", () => {
    fc.assert(
      fc.property(todos, fc.constantFrom('c1', 'c2'), fc.boolean(), (list, chatId, endOk) => {
        const own = list.some((t) => t.status === 'in_progress' && t.source?.chatId === chatId)
        expect(needsClosingTurn(list, chatId, endOk)).toBe(list.length > 0 && (!endOk || own))
      })
    )
  })
})
