import { useCallback, useState } from 'react'
import type { BoardFilter } from '../board-view'

const STORAGE_KEY = 'farol.boardFilter'

/** The checkouts whose board is narrowed to their own worktree; every other one shows All. */
function narrowed(): Record<string, true> {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null')
    return stored && typeof stored === 'object' && !Array.isArray(stored) ? (stored as Record<string, true>) : {}
  } catch {
    return {}
  }
}

/**
 * A checkout's board filter: All, or This worktree. It is remembered per checkout, so opening
 * another worktree of the same repository does not reset it.
 */
export function useBoardFilter(checkout: string): [BoardFilter, (filter: BoardFilter) => void] {
  const [filter, setFilterState] = useState<BoardFilter>(() => (narrowed()[checkout] ? 'worktree' : 'all'))
  const setFilter = useCallback(
    (next: BoardFilter) => {
      setFilterState(next)
      try {
        const all = narrowed()
        if (next === 'worktree') all[checkout] = true
        else delete all[checkout]
        localStorage.setItem(STORAGE_KEY, JSON.stringify(all))
      } catch {
        // Storage unavailable: the filter just lasts for this session.
      }
    },
    [checkout]
  )
  return [filter, setFilter]
}
