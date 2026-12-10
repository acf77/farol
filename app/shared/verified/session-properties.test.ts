/**
 * canStep and step (shared/agent-session.ts) against the theorems FarolSession.dfy proves for its model.
 * Random event sequences run through the reducer; every reached state is checked.
 */
import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import {
  canStep,
  initialAgentSession,
  step,
  type AgentSessionEvent,
  type AgentSessionState
} from '../agent-session'

const RUNS = 200 * Number(Reflect.get(import.meta.env, 'FAROL_ORACLE_RUNS') ?? 1)

const ids = ['a', 'b', 'c']
const kinds = ['shell', 'edit', 'network']
const sessionIds = ['s1', 's2']

/** Every event over small pools of ids, kinds and session ids, so random walks hit the same ids again. */
const allEvents: AgentSessionEvent[] = [
  { type: 'start' },
  ...sessionIds.map((sessionId): AgentSessionEvent => ({ type: 'started', sessionId })),
  { type: 'turnStart' },
  { type: 'turnStarted' },
  ...ids.flatMap((id) => kinds.map((kind): AgentSessionEvent => ({ type: 'approvalAsked', id, kind }))),
  ...ids.flatMap((id) =>
    (['developer', 'policy'] as const).map((answeredBy): AgentSessionEvent => ({ type: 'approvalAnswered', id, answeredBy }))
  ),
  ...ids.flatMap((id): AgentSessionEvent[] => [
    { type: 'toolStarted', id },
    { type: 'toolSettled', id },
    { type: 'subagentStarted', id },
    { type: 'subagentSettled', id }
  ]),
  { type: 'stopRequested' },
  ...(['completed', 'stopped', 'failed', 'usageLimit'] as const).map((ending): AgentSessionEvent => ({ type: 'turnEnded', ending })),
  { type: 'processExited' },
  ...sessionIds.map((sessionId): AgentSessionEvent => ({ type: 'resume', sessionId }))
]

const autoAnswered = fc.subarray(kinds).map((list) => new Set(list))

const nothingPending = (s: AgentSessionState): boolean => s.approvals.size === 0 && s.tools.size === 0 && s.subagents.size === 0

/** Valid in FarolSession.dfy. */
function valid(s: AgentSessionState): boolean {
  return (
    (s.phase !== 'idle' || s.sessionId === undefined) &&
    (!['ready', 'turnRequested', 'inTurn'].includes(s.phase) || s.sessionId !== undefined) &&
    (s.phase === 'inTurn' || nothingPending(s)) &&
    (!s.stopPending || s.phase === 'turnRequested') &&
    (!s.stopSent || s.phase === 'inTurn')
  )
}

/** Checks theorems 1 to 4 on one allowed step from `s` to `t`. */
function checkStep(s: AgentSessionState, e: AgentSessionEvent, t: AgentSessionState, auto: ReadonlySet<string>): void {
  // 1. StopOnlyAfterTurnStarted
  if (s.phase === 'turnRequested' && e.type === 'stopRequested') {
    expect(t.stopPending).toBe(true)
    expect(t.stopSent).toBe(false)
  }
  if (!s.stopSent && t.stopSent) {
    expect((e.type === 'stopRequested' && s.phase === 'inTurn') || (e.type === 'turnStarted' && s.stopPending)).toBe(true)
  }
  if (e.type === 'turnStarted' && s.stopPending) expect(t.stopSent).toBe(true)
  if (t.stopSent) expect(t.phase).toBe('inTurn')

  // 2. EveryEndingSettles
  if (e.type === 'turnEnded' || e.type === 'processExited') {
    expect(nothingPending(t)).toBe(true)
    expect(t.stopPending || t.stopSent).toBe(false)
    expect(t.phase).toBe(e.type === 'turnEnded' ? 'ready' : 'closed')
  }

  // 3. NoApprovalForTheDeveloper
  if (e.type === 'approvalAnswered' && e.answeredBy === 'policy') {
    expect(auto.has(s.approvals.get(e.id) as string)).toBe(true)
  }
  for (const id of s.approvals.keys()) {
    if (!t.approvals.has(id)) {
      expect((e.type === 'approvalAnswered' && e.id === id) || e.type === 'turnEnded' || e.type === 'processExited').toBe(true)
    }
  }

  // 4. ResumeKeepsSession
  if (s.sessionId !== undefined) expect(t.sessionId).toBe(s.sessionId)
  if (e.type === 'resume') {
    expect(t.sessionId).toBe(e.sessionId)
    expect(t.phase).toBe('starting')
  }
}

/** Theorem 4's guards, checked on every reached state. */
function checkGuards(s: AgentSessionState, auto: ReadonlySet<string>): void {
  for (const sessionId of sessionIds) {
    expect(canStep(s, { type: 'resume', sessionId }, auto)).toBe(s.phase === 'closed' && s.sessionId === sessionId)
    if (s.sessionId !== undefined && s.sessionId !== sessionId) {
      expect(canStep(s, { type: 'started', sessionId }, auto)).toBe(false)
    }
  }
}

describe('agent session against FarolSession.dfy', () => {
  it('keeps every theorem on random walks through allowed events', () => {
    fc.assert(
      fc.property(autoAnswered, fc.array(fc.noBias(fc.nat()), { minLength: 20, maxLength: 80 }), (auto, picks) => {
        let s = initialAgentSession
        expect(valid(s)).toBe(true)
        for (const pick of picks) {
          const allowed = allEvents.filter((e) => canStep(s, e, auto))
          // ProcessExited is always allowed while a process runs, and Closed with an id can resume.
          if (allowed.length === 0) break
          const e = allowed[pick % allowed.length]
          const t = step(s, e, auto)
          expect(valid(t)).toBe(true)
          checkStep(s, e, t, auto)
          checkGuards(t, auto)
          s = t
        }
      }),
      { numRuns: RUNS }
    )
  })

  it('throws exactly when canStep is false, and never changes the state it is given (StepKeepsValid)', () => {
    fc.assert(
      fc.property(autoAnswered, fc.array(fc.constantFrom(...allEvents), { maxLength: 80 }), (auto, events) => {
        let s = initialAgentSession
        for (const e of events) {
          const before = JSON.stringify([s, [...s.approvals], [...s.tools], [...s.subagents]])
          if (!canStep(s, e, auto)) {
            expect(() => step(s, e, auto)).toThrow()
            continue
          }
          const t = step(s, e, auto)
          expect(JSON.stringify([s, [...s.approvals], [...s.tools], [...s.subagents]])).toBe(before)
          expect(valid(t)).toBe(true)
          checkStep(s, e, t, auto)
          s = t
        }
      }),
      { numRuns: RUNS }
    )
  })

  it('holds a stop asked before TurnStarted and sends it when the turn starts (StopOnlyAfterTurnStarted)', () => {
    const auto = new Set<string>()
    let s = initialAgentSession
    for (const e of [
      { type: 'start' },
      { type: 'started', sessionId: 's1' },
      { type: 'turnStart' },
      { type: 'stopRequested' }
    ] as AgentSessionEvent[]) {
      s = step(s, e, auto)
    }
    expect(s).toMatchObject({ phase: 'turnRequested', stopPending: true, stopSent: false })
    s = step(s, { type: 'turnStarted' }, auto)
    expect(s).toMatchObject({ phase: 'inTurn', stopPending: false, stopSent: true })
  })

  it('refuses a policy answer for a kind the mode does not auto-answer (NoApprovalForTheDeveloper)', () => {
    const auto = new Set(['shell'])
    let s = initialAgentSession
    for (const e of [
      { type: 'start' },
      { type: 'started', sessionId: 's1' },
      { type: 'turnStart' },
      { type: 'turnStarted' },
      { type: 'approvalAsked', id: 'a', kind: 'edit' },
      { type: 'approvalAsked', id: 'b', kind: 'shell' }
    ] as AgentSessionEvent[]) {
      s = step(s, e, auto)
    }
    expect(canStep(s, { type: 'approvalAnswered', id: 'a', answeredBy: 'policy' }, auto)).toBe(false)
    expect(canStep(s, { type: 'approvalAnswered', id: 'a', answeredBy: 'developer' }, auto)).toBe(true)
    expect(canStep(s, { type: 'approvalAnswered', id: 'b', answeredBy: 'policy' }, auto)).toBe(true)
  })

  it('resumes only the session it had (ResumeKeepsSession)', () => {
    const auto = new Set<string>()
    let s = initialAgentSession
    for (const e of [
      { type: 'start' },
      { type: 'started', sessionId: 's1' },
      { type: 'processExited' }
    ] as AgentSessionEvent[]) {
      s = step(s, e, auto)
    }
    expect(() => step(s, { type: 'resume', sessionId: 's2' }, auto)).toThrow()
    s = step(s, { type: 'resume', sessionId: 's1' }, auto)
    expect(canStep(s, { type: 'started', sessionId: 's2' }, auto)).toBe(false)
    expect(step(s, { type: 'started', sessionId: 's1' }, auto)).toMatchObject({ phase: 'ready', sessionId: 's1' })
  })
})
