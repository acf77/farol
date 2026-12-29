import { useCallback, useEffect, useMemo, useRef, useState, type SetStateAction } from 'react'
import { agentPaneFor, chatOwnerFor, chatTabFor } from '../chat-context'
import type { Pane, Tab } from '../types'

const api = window.farol

export type PatchPane = (paneId: string, fn: (p: Pane) => Pane) => void
export type PatchTab = (tabId: string, fn: (t: Tab) => Tab) => void

/**
 * A project's tabs: its terminal tabs with their panes, and the hidden chat tab each one owns.
 * Says which tab and which chat are in front.
 */
export function useWorkspaceTabs() {
  const [tabs, setTabs] = useState<Tab[]>([])
  const [activeTab, activateTab] = useState<string>('')
  const [selectedChat,selectChat] = useState<string>()
  const setActiveTab = useCallback((id: SetStateAction<string>) => {
    selectChat(undefined)
    activateTab(id)
  },[])

  const [activeShells, setActiveShells] = useState<Set<string>>(() => new Set())

  const tabsRef = useRef<Tab[]>([])

  tabsRef.current = tabs

  /* --------------------------------------------------------------- panes */

  /** Panes are addressed by id alone — ids are unique across every tab. */
  const patchPane = useCallback((paneId: string, fn: (p: Pane) => Pane) => {
    setTabs((prev) =>
      prev.map((t) =>
        t.panes[paneId] ? { ...t, panes: { ...t.panes, [paneId]: fn(t.panes[paneId]) } } : t
      )
    )
  }, [])

  const patchTab = useCallback((tabId: string, fn: (t: Tab) => Tab) => {
    setTabs((prev) => prev.map((t) => (t.id === tabId ? fn(t) : t)))
  }, [])

  /** Terminal tabs stay visible; agent tabs persist one hidden chat per shell/worktree. */
  const termTabs = useMemo(() => tabs.filter((t) => t.kind !== 'agent'), [tabs])
  const active = useMemo(
    () => termTabs.find((t) => t.id === activeTab) ?? termTabs[0],
    [termTabs, activeTab]
  )
  // Any terminal tab with a run in flight or a non-idle shell (a server, an agent session).
  const terminalBusy = useMemo(
    () => termTabs.some((t) => t.status === 'running' || Object.keys(t.panes).some((id) => activeShells.has(id))),
    [termTabs, activeShells]
  )
  const branchOwner = useMemo(() => chatOwnerFor(termTabs, active?.id ?? activeTab), [termTabs, active, activeTab])
  const chatOwner = tabs.find(t => t.id === selectedChat) ?? branchOwner
  const chatTab = useMemo(() => chatTabFor(tabs, chatOwner?.id), [tabs, chatOwner])
  const chatPane = useMemo(() => agentPaneFor(chatTab), [chatTab])

  useEffect(() => api.shell.onActivity(({ paneId, active: shellActive }) => {
    setActiveShells((current) => {
      const next = new Set(current)
      if (shellActive) next.add(paneId)
      else next.delete(paneId)
      return next
    })
  }), [])

  return {
    tabs,
    setTabs,
    tabsRef,
    activeTab,
    setActiveTab,
    selectChat,
    activeShells,
    patchPane,
    patchTab,
    termTabs,
    active,
    terminalBusy,
    branchOwner,
    chatOwner,
    chatPane
  }
}
