import { useCallback, useEffect, useRef, type Dispatch, type SetStateAction } from 'react'
import type { AppSettings, Project } from '@shared/types'
import { AI_LABELS } from '@shared/ai'
import { scopedRuntimeId } from '@shared/runtime'
import { agentPaneFor, chatTabFor } from '../chat-context'
import { leaf, leaves, removeLeaf, splitLeaf } from '../layout'
import type { Tab } from '../types'
import type { Surface } from '../workspace-layout'
import { disposeTab, shellPane } from '../workspace-tabs'
import type { PatchTab } from './useWorkspaceTabs'

const api = window.farol

/** Open, split and close the project's terminal tabs and their shell panes, and follow each shell's directory. */
export function useTerminalTabs({
  project,
  reveal,
  settingsRef,
  tabsRef,
  setTabs,
  activeTab,
  setActiveTab,
  patchTab
}: {
  project: Project
  reveal: (surface: Surface) => void
  settingsRef: { current: AppSettings }
  tabsRef: { current: Tab[] }
  setTabs: Dispatch<SetStateAction<Tab[]>>
  activeTab: string
  setActiveTab: (id: SetStateAction<string>) => void
  patchTab: PatchTab
}) {
  const seq = useRef({ shell: 1, pane: 0, split: 0 })

  const nextPaneId = (): string =>
    scopedRuntimeId(project.path, `p${++seq.current.pane}_${Date.now().toString(36).slice(-3)}`)

  /** Bring the terminal on screen beside whatever is already showing. */
  const showTerminal = useCallback((tabId?: string) => {
    if (tabId) setActiveTab(tabId)
    reveal('terminal')
  }, [reveal])

  /** Returns the pane that will take input, so callers can write into it. */
  const openShellTab = useCallback(
    (cwd: string, branch?: string): string | null => {
      if (!project) return null
      if (branch) {
        const existing = tabsRef.current.find((t) => t.kind === 'shell' && t.branch === branch)
        if (existing) {
          setActiveTab(existing.id)
          showTerminal(existing.id)
          return existing.focus
        }
      }
      const id = `sh${++seq.current.shell}`
      const paneId = nextPaneId()
      setTabs((prev) => [
        ...prev,
        {
          id,
          kind: 'shell',
          title: branch || api.shellName,
          status: null,
          branch,
          root: leaf(paneId),
          focus: paneId,
          panes: { [paneId]: shellPane(paneId, cwd) }
        }
      ])
      setActiveTab(id)
      showTerminal(id)
      return paneId
    },
    [project, showTerminal]
  )

  /** Tabs share this project's checkout — no worktree, no branch switch. */
  const newShellTab = useCallback(() => {
    if (!project) return
    openShellTab(project.path)
  }, [project, openShellTab])

  /** Interactive coding CLI in a real PTY — OpenRouter key stays on that process only. */
  const newAgentTerminal = useCallback(() => {
    if (!project) return
    const agent = settingsRef.current.agent
    const id = `sh${++seq.current.shell}`
    const paneId = nextPaneId()
    setTabs((prev) => [
      ...prev,
      {
        id,
        kind: 'shell',
        title: AI_LABELS[agent],
        status: null,
        root: leaf(paneId),
        focus: paneId,
        panes: { [paneId]: shellPane(paneId, project.path, agent) }
      }
    ])
    setActiveTab(id)
    showTerminal(id)
  }, [project, showTerminal])

  const closeTab = useCallback(
    (id: string) => {
      const tab = tabsRef.current.find((t) => t.id === id)
      if (!tab) return
      if (tab.kind === 'shell' && tabsRef.current.filter((t) => t.kind === 'shell').length <= 1) return
      disposeTab(tab, tabsRef.current)
      const list = tabsRef.current.filter((t) => t.kind !== 'agent')
      const idx = list.findIndex((t) => t.id === id)
      const rest = list.filter((t) => t.id !== id)
      setTabs((prev) => prev.filter((t) => t.id !== id && t.ownerTabId !== id))
      if (activeTab === id) setActiveTab(rest[Math.max(0, idx - 1)]?.id ?? '')
    },
    [activeTab]
  )

  /** Split the focused shell pane; new pane starts in the same directory. */
  const splitPane = useCallback(
    (dir: 'row' | 'col') => {
      const tab = tabsRef.current.find((t) => t.id === activeTab)
      if (!tab || tab.kind !== 'shell') return
      const focus = tab.panes[tab.focus]
      if (!focus || focus.kind !== 'shell') return
      const paneId = nextPaneId()
      const splitId = `s${++seq.current.split}`
      patchTab(tab.id, (t) => ({
        ...t,
        root: splitLeaf(t.root, t.focus, dir, paneId, splitId),
        focus: paneId,
        panes: { ...t.panes, [paneId]: shellPane(paneId, focus.cwd) }
      }))
      reveal('terminal')
    },
    [activeTab, patchTab, reveal]
  )

  const closePane = useCallback(
    (tabId: string, paneId: string) => {
      const tab = tabsRef.current.find((t) => t.id === tabId)
      if (!tab) return
      const nextRoot = removeLeaf(tab.root, paneId)
      if (!nextRoot) {
        closeTab(tabId)
        return
      }
      if (tab.panes[paneId]?.kind === 'shell') void api.shell.dispose(paneId)
      const remaining = leaves(nextRoot)
      patchTab(tabId, (t) => {
        const panes = { ...t.panes }
        delete panes[paneId]
        return {
          ...t,
          root: nextRoot,
          focus: remaining.includes(t.focus) ? t.focus : remaining[remaining.length - 1]!,
          panes
        }
      })
    },
    [closeTab, patchTab]
  )

  /* --------------------------------------------------------- shell wiring */

  // xterm panes stream their own data; the app only follows `cd` for titles.
  useEffect(
    () =>
      api.shell.onCwd(({ paneId, cwd }) => {
        setTabs((prev) => {
          const shell = prev.find((tab) => tab.kind === 'shell' && tab.panes[paneId]?.kind === 'shell')
          if (!shell) return prev
          const shellPane = shell.panes[paneId]
          if (shellPane?.kind !== 'shell') return prev
          const nextPanes = {
            ...shell.panes,
            [paneId]: { ...shellPane, cwd }
          }
          const agentTab = chatTabFor(prev, shell.id)
          const agent = agentPaneFor(agentTab)
          const syncAgent = shell.focus === paneId && agent?.cwd !== cwd
          return prev.map((tab) => {
            if (tab.id === shell.id) return { ...shell, panes: nextPanes }
            if (syncAgent && agentTab?.id === tab.id && agent) {
              return {
                ...tab,
                panes: {
                  ...tab.panes,
                  [agent.id]: { ...agent, cwd }
                }
              }
            }
            return tab
          })
        })
      }),
    [setTabs]
  )

  return {
    seq,
    nextPaneId,
    showTerminal,
    openShellTab,
    newShellTab,
    newAgentTerminal,
    closeTab,
    splitPane,
    closePane
  }
}
