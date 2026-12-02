import { describe, expect, it } from 'vitest'
import type { GitStatus } from '@shared/types'
import { gitBadge, gitRailLine, gitRailState, withGitState, type GitRailState } from './git-rail'

const state = (over: Partial<GitRailState> = {}): GitRailState => ({ changes: 0, conflicts: 0, ahead: 0, behind: 0, ...over })

describe('gitRailLine', () => {
  it('says nothing for a clean, synced checkout', () => {
    expect(gitRailLine(state())).toBeNull()
    expect(gitRailLine(null)).toBeNull()
  })

  it('joins the changes with what is ahead or behind', () => {
    expect(gitRailLine(state({ changes: 3, ahead: 16 }))).toEqual({ text: '3 changes · 16 ahead', conflict: false })
    expect(gitRailLine(state({ changes: 1 }))).toEqual({ text: '1 change', conflict: false })
    expect(gitRailLine(state({ ahead: 2 }))).toEqual({ text: '2 ahead', conflict: false })
  })

  it('leads with conflicts, which are the red variant', () => {
    expect(gitRailLine(state({ changes: 5, conflicts: 2, behind: 4 }))).toEqual({ text: '2 conflicts · 4 behind', conflict: true })
    expect(gitRailLine(state({ conflicts: 1 }))?.text).toBe('1 conflict')
  })
})

describe('gitBadge', () => {
  it('counts changed files, or conflicts when there are any, and is absent when clean', () => {
    expect(gitBadge(state({ changes: 3, ahead: 9 }))).toEqual({ count: 3, conflict: false })
    expect(gitBadge(state({ changes: 3, conflicts: 2 }))).toEqual({ count: 2, conflict: true })
    expect(gitBadge(state({ ahead: 9 }))).toBeNull()
    expect(gitBadge(undefined)).toBeNull()
  })
})

describe('gitRailState', () => {
  it('reads the counts from a status', () => {
    const file = (path: string) => ({ path, kind: 'modified' as const, staged: false })
    const status = { clean: false, staged: [], unstaged: [file('a.ts'), file('b.ts')], untracked: [], conflicts: [], ahead: 1, behind: 0, upstream: true } as GitStatus
    expect(gitRailState(status)).toEqual({ changes: 2, conflicts: 0, ahead: 1, behind: 0 })
    expect(gitRailState(null)).toBeNull()
  })
})

describe('withGitState', () => {
  it('keeps the same map when nothing changed', () => {
    const prev = new Map([['/a', state({ changes: 1 })]])
    expect(withGitState(prev, '/a', state({ changes: 1 }))).toBe(prev)
    expect(withGitState(prev, '/missing', null)).toBe(prev)
  })

  it('sets and drops one checkout without touching the rest', () => {
    const prev = new Map([['/a', state({ changes: 1 })]])
    const next = withGitState(prev, '/b', state({ ahead: 2 }))
    expect([...next.keys()]).toEqual(['/a', '/b'])
    expect([...withGitState(next, '/a', null).keys()]).toEqual(['/b'])
    expect(prev.size).toBe(1)
  })
})
