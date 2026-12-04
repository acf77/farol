import { describe, expect, it } from 'vitest'
import { VerifiedRun, verifiedOrder } from './pipeline-core'
import type { PipelineNode } from '../types'

const n = (id: string, after: string[], type: PipelineNode['type'] = 'shell', gate?: boolean): PipelineNode => ({
  id,
  name: id,
  type,
  cmd: '',
  after,
  ...(gate === undefined ? {} : { gate }),
  x: 0,
  y: 0
})

// Shaped like the Full Check pipeline: lint and tests gate, the AI review does not.
const fullCheck = [
  n('diff', [], 'git'),
  n('lint', []),
  n('test', ['lint']),
  n('review', ['diff'], 'ai'),
  n('summary', ['review', 'test'], 'ai')
]

/** Drive a run the way the runner does: start everything ready, then finish running steps one by one. */
function drive(run: VerifiedRun, outcome: (id: string) => boolean): void {
  for (;;) {
    for (const id of run.ready()) run.start(id)
    const running = Object.entries(run.statuses()).find(([, s]) => s === 'running')
    if (!running) return
    run.finish(running[0], outcome(running[0]))
  }
}

describe('verifiedOrder', () => {
  it('orders every step after its parents', () => {
    const result = verifiedOrder(fullCheck)
    expect(result.ok).toBe(true)
    const order = result.ok ? result.order : []
    for (const node of fullCheck) for (const p of node.after) expect(order.indexOf(p)).toBeLessThan(order.indexOf(node.id))
  })

  it('names the steps caught in a cycle', () => {
    expect(verifiedOrder([n('a', []), n('b', ['a', 'c']), n('c', ['b'])])).toEqual({ ok: false, cycle: ['b', 'c'] })
    expect(() => VerifiedRun.create([n('x', ['y']), n('y', ['x'])])).toThrow(/cycle/)
  })

  it('does not take a repeated parent for a cycle', () => {
    expect(verifiedOrder([n('report', ['build', 'build']), n('build', [])])).toEqual({ ok: true, order: ['build', 'report'] })
  })
})

describe('VerifiedRun', () => {
  it('ends green with every step passed when nothing fails', () => {
    const run = VerifiedRun.create(fullCheck)
    expect(run.ready()).toEqual(['diff', 'lint'])
    drive(run, () => true)
    expect([run.settled, run.green, run.allPassed]).toEqual([true, true, true])
  })

  it('skips the whole downstream cone of a gated failure; other branches still run', () => {
    const run = VerifiedRun.create(fullCheck)
    drive(run, (id) => id !== 'lint')
    expect(run.statuses()).toEqual({ diff: 'passed', lint: 'failed', test: 'skipped', review: 'passed', summary: 'skipped' })
    expect([run.settled, run.green]).toEqual([true, false])
  })

  it('lets children of a failed AI step run, but the run is not green', () => {
    const run = VerifiedRun.create(fullCheck)
    drive(run, (id) => id !== 'review')
    expect(run.status('summary')).toBe('passed')
    expect([run.settled, run.green, run.allPassed]).toEqual([true, false, false])
  })

  it('cancel skips what has not started, and a running step ends skipped', () => {
    const run = VerifiedRun.create(fullCheck)
    run.start('diff')
    run.start('lint')
    run.finish('lint', true)
    run.cancel()
    expect(run.ready()).toEqual([])
    run.finish('diff', true)
    expect(run.statuses()).toEqual({ diff: 'skipped', lint: 'passed', test: 'skipped', review: 'skipped', summary: 'skipped' })
    expect([run.settled, run.green]).toEqual([true, false])
  })

  it('refuses transitions the proof does not allow', () => {
    const run = VerifiedRun.create(fullCheck)
    expect(() => run.start('test')).toThrow(/cannot start/)
    expect(() => run.finish('lint', true)).toThrow(/not running/)
    run.start('lint')
    expect(() => run.start('lint')).toThrow(/cannot start/)
  })
})
