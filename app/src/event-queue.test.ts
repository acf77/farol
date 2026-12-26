import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { coalesceAndFlush } from './event-queue'

type Event = { kind: string; id: number }

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('window', globalThis)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function queue(same: (last: Event, next: Event) => boolean = () => false) {
  const seen: Event[] = []
  const merge = (last: Event, next: Event): void => void (last.id = next.id)
  return { seen, ...coalesceAndFlush<Event>({ same, merge, flush: (batch) => seen.push(...batch) }) }
}

it('drops only the oldest output of a flood, so a run never loses its start or its end', () => {
  const { seen, push } = queue()
  push({ kind: 'start', id: 0 })
  push({ kind: 'step-start', id: 0 })
  for (let id = 0; id < 1000; id++) push({ kind: 'output', id })
  push({ kind: 'end', id: 0 })
  vi.runAllTimers()
  expect(seen.filter((e) => e.kind !== 'output').map((e) => e.kind)).toEqual(['start', 'step-start', 'end'])
  expect(seen).toHaveLength(400)
  expect(seen.at(-2)).toEqual({ kind: 'output', id: 999 })
})

it('keeps every event that is not output, and flushes at once instead of letting them pile up', () => {
  const { seen, push } = queue()
  for (let id = 0; id < 500; id++) push({ kind: 'step-start', id })
  expect(seen).toHaveLength(401)
  vi.runAllTimers()
  expect(seen).toHaveLength(500)
})

it('merges neighbours into one event, and flushes nothing once disposed', () => {
  const { seen, push, dispose } = queue((last, next) => last.kind === next.kind)
  push({ kind: 'output', id: 1 })
  push({ kind: 'output', id: 2 })
  vi.runAllTimers()
  expect(seen).toEqual([{ kind: 'output', id: 2 }])
  push({ kind: 'output', id: 3 })
  dispose()
  vi.runAllTimers()
  expect(seen).toHaveLength(1)
})
