import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import type { AppSettings, GitInfo, Project } from '@shared/types'
import type { SidebarTab } from '../components/SidebarTabs'
import { gitRailState, type GitRailState } from '../git-rail'
import { NO_GIT } from '../workspace-tabs'
import { useGitPanel } from './useGitPanel'

const api = window.farol

/**
 * The checkout's Git state: its branch and worktrees, the Changes panel behind the right column,
 * and the line the project rail shows for it.
 */
export function useWorkspaceGit({
  project,
  visible,
  settingsRef,
  askAiRef,
  sourceControlOpen,
  setSidebarTab,
  setPipesCollapsed,
  onGitStateChange
}: {
  project: Project
  visible: boolean
  settingsRef: { current: AppSettings }
  askAiRef: { current: ((prompt: string) => void) | undefined }
  sourceControlOpen: boolean
  setSidebarTab: Dispatch<SetStateAction<SidebarTab>>
  setPipesCollapsed: Dispatch<SetStateAction<boolean>>
  onGitStateChange: (projectPath: string, state: GitRailState | null) => void
}) {
  const [git, setGit] = useState<GitInfo>(NO_GIT)

  const gitRef = useRef<GitInfo>(NO_GIT)

  gitRef.current = git

  const gitPanel = useGitPanel(project.path, () => {
    const { agent, models } = settingsRef.current
    return { agent, model: models[agent] }
  }, {
    enabled: visible && git.isRepo,
    open: visible && sourceControlOpen,
    onHeadChange: setGit,
    onAskAi: (prompt) => askAiRef.current?.(prompt)
  })

  const gitRail = useMemo(() => gitRailState(gitPanel.status), [gitPanel.status])
  // A checkout that is not showing keeps its last report, so the rail still has a line for it.
  useEffect(() => {
    onGitStateChange(project.path, git.isRepo ? gitRail : null)
  }, [project.path, git.isRepo, gitRail, onGitStateChange])
  useEffect(() => () => onGitStateChange(project.path, null), [project.path, onGitStateChange])

  /** ⌘⇧G and the title bar button: open the Changes tab, or step back to Pipelines. */
  const toggleSourceControl = useCallback(() => {
    if (!git.isRepo) return
    if (sourceControlOpen) {
      setSidebarTab('pipelines')
      return
    }
    setSidebarTab('changes')
    setPipesCollapsed(false)
  }, [git.isRepo, sourceControlOpen])

  const loadGit = useCallback(async (projectPath: string) => {
    setGit(await api.git.info(projectPath))
  }, [])

  return { git, setGit, gitRef, gitPanel, gitRail, toggleSourceControl, loadGit }
}
