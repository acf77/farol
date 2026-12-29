import { useMemo, type Dispatch, type RefObject, type SetStateAction } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { AppSettings, GitInfo, Pipeline, Project } from '@shared/types'
import { AI_LABELS } from '@shared/ai'
import { fileName } from '../code'
import type { PaletteItem } from '../components/CommandPalette'
import type { SidebarTab } from '../components/SidebarTabs'
import type { Tab } from '../types'
import type { useCodeWorkspace } from './useCodeWorkspace'
import type { useWorkspaceLayout } from './useWorkspaceLayout'

const api = window.farol

/** Stable empty list so palette memoization does not churn before files load. */
const NO_CODE_FILES: string[] = []

/** The palette's View group: one item for each arrangement of the workspace. */
function viewItems(workspace: ReturnType<typeof useWorkspaceLayout>): PaletteItem[] {
  return [
    {
      id: 'view-chat',
      label: 'Chat view',
      group: 'View',
      run: () => workspace.show('chat')
    },
    {
      id: 'view-code',
      label: 'Code view',
      group: 'View',
      run: () => workspace.show('code')
    },
    {
      id: 'view-terminal',
      label: 'Terminal view',
      group: 'View',
      run: () => workspace.show('terminal')
    },
    {
      id: 'view-board',
      label: 'Board view',
      group: 'View',
      run: () => workspace.show('board')
    },
    {
      id: 'view-chat-browser',
      label: 'Chat · Browser',
      detail: 'view',
      group: 'View',
      run: () => workspace.show('chat-browser')
    },
    {
      id: 'view-split',
      label: 'Split view',
      group: 'View',
      run: () => workspace.show('split')
    }
  ]
}

/** What the command palette offers: the views, the actions, and this project's pipelines, tabs and files. */
export function useWorkspacePalette({
  project,
  workspace,
  code,
  settings,
  git,
  pipelines,
  termTabs,
  composerRef,
  newShellTab,
  newAgentTerminal,
  onOpenProject,
  toggleSourceControl,
  runPipeline,
  setActiveTab,
  setSelId,
  setSettingsOpen,
  setSidebarTab,
  setPipesCollapsed
}: {
  project: Project
  workspace: ReturnType<typeof useWorkspaceLayout>
  code: ReturnType<typeof useCodeWorkspace>
  settings: AppSettings
  git: GitInfo
  pipelines: Pipeline[]
  termTabs: Tab[]
  composerRef: RefObject<HTMLTextAreaElement | null>
  newShellTab: () => void
  newAgentTerminal: () => void
  onOpenProject: () => void
  toggleSourceControl: () => void
  runPipeline: (pipelineId: string) => Promise<void>
  setActiveTab: (id: SetStateAction<string>) => void
  setSelId: Dispatch<SetStateAction<string | null>>
  setSettingsOpen: Dispatch<SetStateAction<boolean>>
  setSidebarTab: Dispatch<SetStateAction<SidebarTab>>
  setPipesCollapsed: Dispatch<SetStateAction<boolean>>
}): PaletteItem[] {
  const { reveal } = workspace

  const { data: codeFiles = NO_CODE_FILES } = useQuery({
    queryKey: ['project-files', project.path],
    queryFn: () => api.project.listFiles(project.path),
    staleTime: 30_000
  })

  const paletteItems = useMemo((): PaletteItem[] => {
    const items: PaletteItem[] = [
      ...viewItems(workspace),
      {
        id: 'new-terminal',
        label: 'New terminal',
        group: 'Actions',
        run: () => newShellTab()
      },
      {
        id: 'new-agent-terminal',
        label: 'New agent terminal',
        group: 'Actions',
        detail: AI_LABELS[settings.agent],
        run: () => newAgentTerminal()
      },
      {
        id: 'open-project',
        label: 'Open project…',
        group: 'Actions',
        run: () => onOpenProject()
      },
      ...(git.isRepo
        ? [
            {
              id: 'source-control',
              label: 'Source control',
              detail: '⌘⇧G',
              group: 'Actions',
              run: toggleSourceControl
            }
          ]
        : []),
      {
        id: 'settings',
        label: 'Settings',
        group: 'Actions',
        run: () => setSettingsOpen(true)
      },
      {
        id: 'focus-composer',
        label: 'Focus chat composer',
        group: 'Actions',
        run: () => {
          reveal('chat')
          window.setTimeout(() => composerRef.current?.focus(), 0)
        }
      }
    ]
    for (const p of pipelines) {
      items.push({
        id: `run:${p.id}`,
        label: `Run ${p.name}`,
        group: 'Pipelines',
        detail: `${p.nodes.length} steps`,
        run: () => void runPipeline(p.id)
      })
      items.push({
        id: `select:${p.id}`,
        label: p.name,
        group: 'Pipelines',
        detail: 'Select pipeline',
        run: () => {
          setSelId(p.id)
          setSidebarTab('pipelines')
          setPipesCollapsed(false)
        }
      })
    }
    for (const tab of termTabs) {
      items.push({
        id: `tab:${tab.id}`,
        label: tab.title,
        group: 'Tabs',
        detail: tab.kind,
        run: () => {
          setActiveTab(tab.id)
          reveal('terminal')
        }
      })
    }
    for (const file of codeFiles) {
      items.push({
        id: `file:${file}`,
        label: fileName(file),
        group: 'Files',
        detail: file,
        run: () => {
          reveal('code')
          void code.openFile(file)
        }
      })
    }
    return items
  }, [pipelines, termTabs, codeFiles, code.openFile, newShellTab, newAgentTerminal, onOpenProject, runPipeline, setSettingsOpen, settings.agent, git.isRepo, toggleSourceControl])

  return paletteItems
}
