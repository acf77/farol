import { useEffect, type Dispatch, type SetStateAction } from 'react'
import type { EditorState, Tab } from '../types'
import { handleWorkspaceKeyDown } from '../workspace-keys'
import type { useCodeWorkspace } from './useCodeWorkspace'
import type { useWorkspaceLayout } from './useWorkspaceLayout'

/** The workspace's keyboard shortcuts, live while its project is in front. */
export function useWorkspaceShortcuts({
  visible,
  workspace,
  code,
  newTabOpen,
  editor,
  paletteOpen,
  setPaletteOpen,
  settingsOpen,
  setSettingsOpen,
  activeTab,
  setActiveTab,
  active,
  termTabs,
  tabsRef,
  newShellTab,
  splitPane,
  closePane,
  closeTab,
  closeMedia,
  toggleSourceControl
}: {
  visible: boolean
  workspace: ReturnType<typeof useWorkspaceLayout>
  code: ReturnType<typeof useCodeWorkspace>
  newTabOpen: boolean
  editor: EditorState | null
  paletteOpen: boolean
  setPaletteOpen: Dispatch<SetStateAction<boolean>>
  settingsOpen: boolean
  setSettingsOpen: Dispatch<SetStateAction<boolean>>
  activeTab: string
  setActiveTab: Dispatch<SetStateAction<string>>
  active: Tab | undefined
  termTabs: Tab[]
  tabsRef: { current: Tab[] }
  newShellTab: () => void
  splitPane: (dir: 'row' | 'col') => void
  closePane: (tabId: string, paneId: string) => void
  closeTab: (id: string) => void
  closeMedia: () => void
  toggleSourceControl: () => void
}): void {
  const { reveal, split: splitSurface, surfaces } = workspace

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      handleWorkspaceKeyDown(e, {
        visible,
        newTabOpen,
        editor,
        paletteOpen,
        settingsOpen,
        setSettingsOpen,
        activeTab,
        active,
        focus: workspace.layout.focus,
        surfaces,
        termTabs,
        tabsRef,
        newShellTab,
        splitPane,
        closePane,
        closeTab,
        revealSurface: reveal,
        splitSurface,
        setPaletteOpen,
        setActiveTab,
        saveCodeFile: () => {
          void code.saveActive()
        },
        closeCodeTab: () => {
          if (code.activePath) code.requestClose(code.activePath)
        },
        closeMedia,
        toggleSourceControl
      })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [
    visible,
    termTabs,
    activeTab,
    active,
    workspace.layout.focus,
    surfaces,
    reveal,
    splitSurface,
    newTabOpen,
    editor,
    paletteOpen,
    settingsOpen,
    newShellTab,
    splitPane,
    closeTab,
    closePane,
    code,
    closeMedia,
    toggleSourceControl
  ])

}
