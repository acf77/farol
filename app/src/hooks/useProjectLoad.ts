import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import type { AppSettings, Pipeline, Project } from '@shared/types'
import { sessionSeq } from '@shared/session'
import { leaf } from '../layout'
import type { DetailLog, EditorState, RunsByBranch, Tab } from '../types'
import { scopeSessionPanes, tabsFromSession, toSession } from '../workspace-session'
import { cancelAgents, disposeShells, normPath, shellPane } from '../workspace-tabs'

const api = window.farol

/**
 * Bring a project in when its workspace mounts (settings, the saved session, Git state and
 * pipelines), keep the session saved as the tabs change, and follow pipelines edited on disk.
 */
export function useProjectLoad({
  project,
  visible,
  tabs,
  activeTab,
  selId,
  tabsRef,
  seq,
  nextPaneId,
  setTabs,
  setActiveTab,
  setSettings,
  setPipelines,
  setSelId,
  setEditor,
  setRuns,
  setDetailLogs,
  setNewTabOpen,
  loadGit
}: {
  project: Project
  visible: boolean
  tabs: Tab[]
  activeTab: string
  selId: string | null
  tabsRef: { current: Tab[] }
  seq: { current: { shell: number; pane: number; split: number } }
  nextPaneId: () => string
  setTabs: Dispatch<SetStateAction<Tab[]>>
  setActiveTab: (id: SetStateAction<string>) => void
  setSettings: Dispatch<SetStateAction<AppSettings>>
  setPipelines: Dispatch<SetStateAction<Pipeline[]>>
  setSelId: Dispatch<SetStateAction<string | null>>
  setEditor: Dispatch<SetStateAction<EditorState | null>>
  setRuns: Dispatch<SetStateAction<RunsByBranch>>
  setDetailLogs: Dispatch<SetStateAction<DetailLog[]>>
  setNewTabOpen: Dispatch<SetStateAction<boolean>>
  loadGit: (projectPath: string) => Promise<void>
}) {
  /** Set once the session, git state and pipelines are in, so a handed-over message can start a chat. */
  const [projectLoaded, setProjectLoaded] = useState(false)

  const snapRef = useRef({
    project: null as Project | null,
    tabs: [] as Tab[],
    activeTab: '',
    selId: null as string | null
  })
  const persistEnabled = useRef(false)

  snapRef.current = { project, tabs, activeTab, selId }

  const flushSession = (last: boolean): void => {
    if (last && !persistEnabled.current) return
    const s = snapRef.current
    if (!s.project || !s.tabs.some((t) => t.kind === 'shell' || t.kind === 'agent')) {
      if (!last) void api.session.clearLast()
      return
    }
    void api.session.save(s.project.path, toSession(s.tabs, s.activeTab, s.selId), last)
  }

  /* ------------------------------------------------------------- project */

  const loadProject = useCallback(
    async () => {
      persistEnabled.current = false
      setNewTabOpen(false)
      setEditor(null)
      setRuns({})
      setDetailLogs([])

      const rawSession = await api.session.load(project.path)
      const sess = rawSession ? scopeSessionPanes(rawSession, project.path) : null
      if (sess) {
        const restored = tabsFromSession(sess)
        seq.current = sessionSeq(rawSession?.tabs ?? [])
        setTabs(restored)
        const firstTerm = restored.find((t) => t.kind !== 'agent')
        setActiveTab(
          restored.some((t) => t.id === sess.activeTab && t.kind !== 'agent')
            ? sess.activeTab
            : (firstTerm?.id ?? '')
        )
      } else {
        seq.current = { shell: 1, pane: 0, split: 0 }
        const paneId = nextPaneId()
        setTabs([
          {
            id: 'sh1',
            kind: 'shell',
            title: api.shellName,
            status: null,
            root: leaf(paneId),
            focus: paneId,
            panes: { [paneId]: shellPane(paneId, project.path) }
          }
        ])
        setActiveTab('sh1')
      }

      await loadGit(project.path)
      const loaded = await api.pipelines.load(project.path)
      setPipelines(loaded)
      const keep =
        sess?.selId && loaded.some((x) => x.id === sess.selId) ? sess.selId : (loaded[0]?.id ?? null)
      setSelId(keep)
      persistEnabled.current = true
    },
    [project.path, loadGit]
  )

  useEffect(() => {
    let cancelled = false
    void (async () => {
      setSettings(await api.settings.load())
      if (cancelled) return
      await loadProject()
      persistEnabled.current = true
      if (!cancelled) setProjectLoaded(true)
      // Live CLI catalogs — fail soft so a missing binary never blocks startup.
      void api.agentModels.refresh().then((result) => {
        if (!cancelled && result.settings.catalogs) {
          setSettings((prev) => ({ ...prev, catalogs: result.settings.catalogs }))
        }
      })
    })()
    return () => {
      cancelled = true
    }
  }, [loadProject])

  useEffect(() => {
    if (visible) void api.settings.load().then(setSettings)
  }, [visible])

  useEffect(() => {
    if (!persistEnabled.current || !project) return
    const t = window.setTimeout(() => flushSession(true), 400)
    return () => window.clearTimeout(t)
  }, [project, tabs, activeTab, selId])

  useEffect(() => {
    const onGone = (): void => {
      if (persistEnabled.current && snapRef.current.project) flushSession(true)
    }
    window.addEventListener('beforeunload', onGone)
    window.addEventListener('pagehide', onGone)
    return () => {
      onGone()
      window.removeEventListener('beforeunload', onGone)
      window.removeEventListener('pagehide', onGone)
      cancelAgents(tabsRef.current)
      disposeShells(tabsRef.current)
    }
  }, [])

  // Agents (and other editors) rewrite `.farol/pipelines.json` on disk —
  // pick that up without requiring an app restart.
  useEffect(
    () =>
      api.pipelines.onChanged((changed) => {
        if (normPath(changed.projectPath) !== normPath(project.path)) return
        setPipelines(changed.pipelines)
        setSelId((cur) =>
          cur && changed.pipelines.some((p) => p.id === cur) ? cur : (changed.pipelines[0]?.id ?? null)
        )
      }),
    [project.path]
  )

  return { projectLoaded, snapRef }
}
