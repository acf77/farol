import { useMemo, type Dispatch, type SetStateAction } from 'react'
import { AGENT_LIVE, type GitInfo, type Project } from '@shared/types'
import { ticketTask, type Ticket } from '@shared/board'
import { ticketWorktreeIn } from '../components/workspace-surfaces'
import type { Tab } from '../types'
import type { Surface } from '../workspace-layout'
import { normPath } from '../workspace-tabs'
import { agentPanes } from './useBabysit'
import { useLiveChats, type BoardState } from './useBoard'

const api = window.farol

/** Working on the board's tickets from this checkout: in its chat, or in a worktree of the ticket's own. */
export function useTicketWork({
  project,
  git,
  tabs,
  board,
  openTicket,
  closeTicket,
  worktreeBusy,
  setCreating,
  loadGit,
  sendAgentMessage,
  reveal,
  onOpenPath
}: {
  project: Project
  git: GitInfo
  tabs: Tab[]
  board: BoardState
  openTicket: Ticket | null
  closeTicket: () => void
  /** Set while a worktree is being made, here or from the New branch dialog. */
  worktreeBusy: { current: boolean }
  setCreating: Dispatch<SetStateAction<boolean>>
  loadGit: (projectPath: string) => Promise<void>
  sendAgentMessage: (text: string) => void
  reveal: (surface: Surface) => void
  onOpenPath: (path: string, chat?: string) => void
}) {
  /** Chats with an agent at work: any open project's, from events, and this one's own panes. */
  const liveFromEvents = useLiveChats()
  const liveChats = useMemo(() => {
    const live = new Set(liveFromEvents)
    for (const pane of agentPanes(tabs)) {
      if (AGENT_LIVE.has(pane.status)) live.add(pane.taskId)
    }
    return live
  }, [liveFromEvents, tabs])

  /** Hand a ticket to this checkout's chat, and put Chat beside the board to watch it move. */
  const workOnTicket = (ticket: Ticket): void => {
    sendAgentMessage(ticketTask(ticket))
    closeTicket()
    reveal('chat')
  }

  /**
   * Start a ticket in a worktree of its own: make (or reuse) the branch's worktree from this
   * checkout, mark the ticket with the branch, and hand the ticket to that worktree's chat.
   * Resolves to git's refusal, or null once the ticket is on its way.
   */
  const startTicketWorktree = async (ticket: Ticket, branch: string): Promise<string | null> => {
    if (worktreeBusy.current) return 'Another worktree is still being made.'
    worktreeBusy.current = true
    setCreating(true)
    try {
      const base = git.bare || git.detached || !git.branch ? undefined : git.branch
      const res = await api.git.worktree(project.path, { branch, ...(base ? { base } : {}) })
      if (!res.ok || !res.path) return res.message || 'Could not make the worktree.'
      // Marked even if the ticket changed meanwhile: the agent's claim sets the branch again.
      await board.apply([{ op: 'update', id: ticket.id, branch }])
      void loadGit(project.path)
      const task = ticketTask(ticket)
      closeTicket()
      if (normPath(res.path) === normPath(project.path)) {
        sendAgentMessage(task)
        reveal('chat')
      } else {
        onOpenPath(res.path, task)
      }
      return null
    } finally {
      worktreeBusy.current = false
      setCreating(false)
    }
  }

  /** Go to the worktree that has the ticket's branch out. */
  const openTicketWorktree = (ticket: Ticket): void => {
    const tree = git.worktrees?.find((worktree) => worktree.branch === ticket.branch)
    if (tree) onOpenPath(tree.path)
    else void loadGit(project.path)
  }

  const ticketWorktree = ticketWorktreeIn(git, openTicket, startTicketWorktree, openTicketWorktree)

  return { liveChats, workOnTicket, ticketWorktree }
}
