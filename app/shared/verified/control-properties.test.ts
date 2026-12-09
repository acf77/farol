/**
 * shared/control-line.ts and isFinishedPlan against the theorems FarolControl.dfy proves for its
 * model. The model works on classified lines; these tests check the TypeScript, which splits and
 * classifies the raw text, has the same properties.
 */
import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import {
  BLOCK_MARKER,
  CONTROL_MARKERS,
  PLAN_MARKER,
  allControlLines,
  appendControlLines,
  blockedReason,
  flushControlLines,
  isControlLine,
  isFenceLine,
  lastControlLine,
  stripControlMarkerLines
} from '../control-line'
import { isFinishedPlan } from '../questions'

const fences = ['```', '~~~', '  ```ts', '````']
const prose = ['hello', '', '   ', ...CONTROL_MARKERS.map((marker) => `see ${marker} here`)]
const controls = CONTROL_MARKERS.flatMap((marker) =>
  ['[]', 'finished', 'stuck', ''].flatMap((value) => [`${marker} ${value}`, `  ${marker} ${value}`])
)
const nonFence = fc.constantFrom(...prose, ...controls)
const line = fc.constantFrom(...fences, ...prose, ...controls)
const lines = fc.array(line, { maxLength: 12 })

const fenceOpenAfter = (ls: string[]): boolean => ls.filter(isFenceLine).length % 2 === 1

describe('control lines against FarolControl.dfy', () => {
  it('keeps the same control lines however the reply streams in (StreamMatchesWhole)', () => {
    fc.assert(
      fc.property(lines, fc.array(fc.nat(), { maxLength: 6 }), (ls, cuts) => {
        const text = ls.join('\n')
        const points = [...new Set(cuts.map((cut) => cut % (text.length + 1)))].sort((a, b) => a - b)
        const state = { control: '', buffer: '', fenced: false }
        let from = 0
        for (const point of [...points, text.length]) {
          appendControlLines(state, text.slice(from, point))
          from = point
        }
        flushControlLines(state)
        for (const marker of CONTROL_MARKERS) {
          expect(allControlLines(state.control, marker)).toEqual(allControlLines(text, marker))
        }
      })
    )
  })

  it('ignores what a line inside a fence says (FencedLineIgnored)', () => {
    fc.assert(
      fc.property(lines, nonFence, nonFence, lines, (a, x, y, b) => {
        const before = fenceOpenAfter(a) ? a : [...a, '```']
        for (const marker of CONTROL_MARKERS) {
          expect(allControlLines([...before, x, ...b].join('\n'), marker)).toEqual(
            allControlLines([...before, y, ...b].join('\n'), marker)
          )
        }
      })
    )
  })

  it('strips every instruction and keeps every other line (StripLeavesNoInstruction)', () => {
    fc.assert(
      fc.property(lines, (ls) => {
        // A last prose line, so a reply of control lines only does not strip to '' (which splits to [''], not []).
        const text = [...ls, 'end'].join('\n')
        const stripped = stripControlMarkerLines(text)
        for (const marker of CONTROL_MARKERS) expect(allControlLines(stripped, marker)).toEqual([])
        const prose = (t: string): string[] => t.split('\n').filter((l) => !isControlLine(l))
        expect(prose(stripped)).toEqual(prose(text))
      })
    )
  })

  it("reads a finished plan's last plan line as finished (FinishedPlanIsLastPlanLine)", () => {
    fc.assert(
      fc.property(lines, (ls) => {
        const text = ls.join('\n')
        if (isFinishedPlan(text)) expect(lastControlLine(text, PLAN_MARKER)).toBe('finished')
      })
    )
  })

  it('stops only on an unfenced blocked line', () => {
    const others = fc.array(fc.constantFrom(...fences, ...prose, ...controls.filter((l) => !l.trimStart().startsWith(BLOCK_MARKER))), {
      maxLength: 12
    })
    fc.assert(
      fc.property(others, (ls) => {
        expect(blockedReason(ls.join('\n'))).toBeNull()
      })
    )
    fc.assert(
      fc.property(lines, (ls) => {
        const text = ls.join('\n')
        const raw = lastControlLine(text, BLOCK_MARKER)
        expect(blockedReason(text)).toBe(raw === undefined ? null : raw || 'The agent reported that it is blocked.')
      })
    )
    expect(blockedReason(`Say \`${BLOCK_MARKER} why\` when stuck.`)).toBeNull()
    expect(blockedReason(`\`\`\`\n${BLOCK_MARKER} example\n\`\`\``)).toBeNull()
    expect(blockedReason(`No way on.\n${BLOCK_MARKER} no access`)).toBe('no access')
  })
})
