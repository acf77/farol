import { useCallback, useState, type Dispatch, type SetStateAction } from 'react'
import type { AppSettings, GitInfo, Project } from '@shared/types'
import { agentPaneFor, chatTabFor } from '../chat-context'
import type { AgentPane, Tab } from '../types'
import type { Surface } from '../workspace-layout'
import { agentChatTab, branchForTab } from '../workspace-tabs'

const api = window.farol

/** The chat a terminal tab or worktree owns: made on demand, and cleared to start a new one. */
export function useWorkspaceChat({
  project,
  chatOwner,
  tabsRef,
  setTabs,
  gitRef,
  settingsRef,
  reveal
}: {
  project: Project
  chatOwner: Tab | undefined
  tabsRef: { current: Tab[] }
  setTabs: Dispatch<SetStateAction<Tab[]>>
  gitRef: { current: GitInfo }
  settingsRef: { current: AppSettings }
  reveal: (surface: Surface) => void
}) {
  const [clearChatConfirm, setClearChatConfirm] = useState(false)
  const [chatClearedNotice, setChatClearedNotice] = useState(false)

  /** Make a worktree's independent chat on demand. Pass an owner when the active tab is a run. */
  const ensureChat = useCallback(
    (owner: Tab | undefined = chatOwner): { pane: AgentPane; owner: Tab } | null => {
      if (!project || !owner) return null
      const existing = chatTabFor(tabsRef.current, owner.id)
      const existingPane = agentPaneFor(existing)
      if (existingPane) return { pane: existingPane, owner }

      const tab = agentChatTab(
        owner,
        project,
        branchForTab(owner, project.path, gitRef.current),
        settingsRef.current
      )
      setTabs((prev) => chatTabFor(prev, owner.id) ? prev : [...prev, tab])
      return { pane: tab.panes[tab.focus] as AgentPane, owner }
    },
    [project, chatOwner]
  )

  /** Discard the active worktree's conversation. Other agents continue. */
  const clearChat = useCallback((hadMessages = false) => {
    if (!chatOwner || chatOwner.kind === 'agent') return
    const existing = chatTabFor(tabsRef.current, chatOwner.id)
    if (existing) {
      const pane = existing.panes[existing.focus]
      if (pane && pane.kind === 'agent') void api.agent.dispose(pane.taskId)
      setTabs((prev) => prev.filter((t) => t.id !== existing.id))
    }
    setClearChatConfirm(false)
    if (hadMessages) setChatClearedNotice(true)
    reveal('chat')
  }, [chatOwner, reveal])

  /** One chat per branch — this clears it and shows a blank composer, not a second tab. */
  const requestNewChat = useCallback(() => {
    if (!chatOwner || chatOwner.kind === 'agent') return
    const existing = chatTabFor(tabsRef.current, chatOwner.id)
    const hasMessages = (agentPaneFor(existing)?.messages.length ?? 0) > 0
    if (hasMessages) {
      setChatClearedNotice(false)
      setClearChatConfirm(true)
      reveal('chat')
      return
    }
    clearChat(false)
  }, [chatOwner, clearChat, reveal])

  return {
    clearChatConfirm,
    setClearChatConfirm,
    chatClearedNotice,
    setChatClearedNotice,
    ensureChat,
    clearChat,
    requestNewChat
  }
}
