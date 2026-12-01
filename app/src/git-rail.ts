import type { GitStatus } from '@shared/types'
import { committableChanges } from '@shared/git-status'

/** What the project rail, the title bar and the column tab say about one checkout's git state. */
export interface GitRailState {
  /** Files that would be committed. */
  changes: number
  conflicts: number
  ahead: number
  behind: number
}

export function gitRailState(status: GitStatus | null): GitRailState | null {
  if (!status) return null
  return {
    changes: committableChanges(status).length,
    conflicts: status.conflicts.length,
    ahead: status.ahead,
    behind: status.behind
  }
}

const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`

/** "3 changes · 16 ahead", or null when there is nothing to say. */
export function gitRailLine(state: GitRailState | undefined | null): { text: string; conflict: boolean } | null {
  if (!state) return null
  const parts = [
    state.conflicts ? plural(state.conflicts, 'conflict', 'conflicts') : state.changes ? plural(state.changes, 'change', 'changes') : '',
    state.ahead ? `${state.ahead} ahead` : '',
    state.behind ? `${state.behind} behind` : ''
  ].filter(Boolean)
  return parts.length ? { text: parts.join(' · '), conflict: state.conflicts > 0 } : null
}

/** The count on the Changes tab and the title bar toggle: conflicts win; none when clean. */
export function gitBadge(state: GitRailState | undefined | null): { count: number; conflict: boolean } | null {
  if (!state) return null
  if (state.conflicts) return { count: state.conflicts, conflict: true }
  return state.changes ? { count: state.changes, conflict: false } : null
}

const sameState = (a: GitRailState, b: GitRailState): boolean =>
  a.changes === b.changes && a.conflicts === b.conflicts && a.ahead === b.ahead && a.behind === b.behind

/** The map with one checkout's state set, or dropped for null; the same map when nothing changed. */
export function withGitState(
  prev: ReadonlyMap<string, GitRailState>,
  path: string,
  state: GitRailState | null
): ReadonlyMap<string, GitRailState> {
  const before = prev.get(path)
  if (!state) {
    if (!before) return prev
    const next = new Map(prev)
    next.delete(path)
    return next
  }
  if (before && sameState(before, state)) return prev
  return new Map(prev).set(path, state)
}
