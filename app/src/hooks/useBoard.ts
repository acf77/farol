import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { emptyBoard, type Board, type BoardOp, type BoardResult } from '@shared/board'
import { AGENT_LIVE, type AgentTaskEvent } from '@shared/types'

const api = window.farol

export interface BoardState {
  /** The repository's key: its primary checkout, shared by every worktree of it. */
  key: string | null
  board: Board
  loaded: boolean
  error: string | null
  /** Change the board as the developer. A refused change leaves it as it was and says why. */
  apply: (ops: BoardOp[]) => Promise<BoardResult>
}

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/** The board of the repository `projectPath` belongs to, kept current as anyone changes it. */
export function useBoard(projectPath: string): BoardState {
  const [state, setState] = useState<Omit<BoardState, 'apply'>>({ key: null, board: emptyBoard(), loaded: false, error: null })
  const keyRef = useRef<string | null>(null)

  useEffect(() => {
    let live = true
    keyRef.current = null
    setState({ key: null, board: emptyBoard(), loaded: false, error: null })
    api.board.load(projectPath).then(
      ({ key, board }) => {
        if (!live) return
        keyRef.current = key
        setState({ key, board, loaded: true, error: null })
      },
      (error: unknown) => {
        if (live) setState((s) => ({ ...s, loaded: true, error: message(error) }))
      }
    )
    const off = api.board.onChanged((event) => {
      if (live && event.key === keyRef.current) setState((s) => ({ ...s, board: event.board, error: null }))
    })
    return () => {
      live = false
      off()
    }
  }, [projectPath])

  const apply = useCallback(
    async (ops: BoardOp[]): Promise<BoardResult> => {
      const result = await api.board.apply(projectPath, ops).catch((error: unknown): BoardResult => ({ ok: false, error: message(error) }))
      if (result.ok) setState((s) => ({ ...s, board: result.board, error: null }))
      return result
    },
    [projectPath]
  )

  return { ...state, apply }
}

/*
 * Which chats have an agent at work, across every open project: a ticket in In progress says
 * "Agent working" only while the chat that took it is live. One IPC listener serves every board: it
 * is attached with the first subscriber and removed with the last.
 */
let liveChats: ReadonlySet<string> = new Set()
const liveListeners = new Set<() => void>()
let stopListening: (() => void) | null = null

function noteStatus(event: AgentTaskEvent): void {
  if (event.kind !== 'status') return
  const now = AGENT_LIVE.has(event.status)
  if (now === liveChats.has(event.taskId)) return
  const next = new Set(liveChats)
  if (now) next.add(event.taskId)
  else next.delete(event.taskId)
  liveChats = next
  liveListeners.forEach((listener) => listener())
}

function subscribeLive(listener: () => void): () => void {
  liveListeners.add(listener)
  stopListening ??= api.agent.onEvent(noteStatus)
  return () => {
    liveListeners.delete(listener)
    if (liveListeners.size || !stopListening) return
    stopListening()
    stopListening = null
    liveChats = new Set()
  }
}

export function useLiveChats(): ReadonlySet<string> {
  return useSyncExternalStore(subscribeLive, () => liveChats)
}
