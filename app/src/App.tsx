import { useCallback, useEffect, useLayoutEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import type { AppSettings, Project } from '@shared/types'
import { REMOTE_ENABLED } from '@shared/features'
import EmptyState from './components/EmptyState'
import { FolderPlusIcon } from './components/icons'
import Onboarding from './components/Onboarding'
import ProjectRail, { remoteRowStatus } from './components/ProjectRail'
import { CHROME_ROW } from './components/side-panel'
import { withGitState, type GitRailState } from './git-rail'
import { createWatchOwners } from './hooks/useBabysit'
import { useUsage } from './hooks/useUsage'
import { RUN_ONBOARDING_EVENT } from './onboarding-event'
import { ProjectWorkspace, type WorkspaceActionKind } from './ProjectWorkspace'
import { remoteAccount, useRemoteAccount } from './remote-account'
import { useRemoteBilling } from './remote-billing'
import { C, UI } from './theme'
import { normPath } from './workspace-tabs'

export { ProjectWorkspace }

const api = window.farol

const NO_HANDOFF = { text: '', nonce: 0 } as const

function togglePathFlag(
  set: Dispatch<SetStateAction<ReadonlySet<string>>>,
  projectPath: string,
  on: boolean
): void {
  set((prev) => {
    if (on === prev.has(projectPath)) return prev
    const next = new Set(prev)
    if (on) next.add(projectPath)
    else next.delete(projectPath)
    return next
  })
}

export default function App() {
  const [watchOwners] = useState(createWatchOwners)
  const [browserUrl, setBrowserUrl] = useState<string | null>(null)
  useEffect(() => api.browser.onOpen(setBrowserUrl), [])
  const clearBrowserUrl = useCallback(() => setBrowserUrl(null), [])
  const [projects, setProjects] = useState<Project[]>([])
  const [activePath, setActivePath] = useState<string | null>(null)
  const [projectsCollapsed, setProjectsCollapsed] = useState(false)
  /** Each open checkout's last git report, for the rail's link lines. */
  const [gitStates, setGitStates] = useState<ReadonlyMap<string, GitRailState>>(() => new Map())
  const setGitState = useCallback(
    (projectPath: string, state: GitRailState | null) => setGitStates((prev) => withGitState(prev, projectPath, state)),
    []
  )
  const { account: remoteAcct } = useRemoteAccount()
  const { paymentRequired } = useRemoteBilling()
  useEffect(() => {
    remoteAccount.refresh()
  }, [])
  const [workspaceAction, setWorkspaceAction] = useState<{
    path: string
    kind: WorkspaceActionKind
    nonce: number
  }>({ path: '', kind: 'branch', nonce: 0 })
  const [agentBusyPaths, setAgentBusyPaths] = useState<ReadonlySet<string>>(() => new Set())
  /** Finished runs the user has not looked at yet, per checkout. */
  const [agentUnreadCounts, setAgentUnreadCounts] = useState<ReadonlyMap<string, number>>(() => new Map())
  const hydrated = useRef(false)
  /** Settings to onboard with; null once first-run setup is done or not needed. */
  const [onboarding, setOnboarding] = useState<AppSettings | null>(null)
  const { usage, refresh: refreshUsage } = useUsage()

  const setAgentBusy = useCallback(
    (projectPath: string, busy: boolean) => togglePathFlag(setAgentBusyPaths, projectPath, busy),
    []
  )

  const setAgentUnread = useCallback(
    (projectPath: string, unread: boolean) =>
      setAgentUnreadCounts((prev) => {
        if (!unread && !prev.has(projectPath)) return prev
        const next = new Map(prev)
        if (unread) next.set(projectPath, (prev.get(projectPath) ?? 0) + 1)
        else next.delete(projectPath)
        return next
      }),
    []
  )

  const activateProject = useCallback((project: Project) => {
    setProjects((prev) =>
      prev.some((item) => normPath(item.path) === normPath(project.path)) ? prev : [...prev, project]
    )
    setActivePath(project.path)
  }, [])

  const openProject = useCallback(async () => {
    const project = await api.project.open()
    if (project) activateProject(project)
  }, [activateProject])

  /** A first message for a checkout's chat, delivered by that checkout's workspace once it has loaded. */
  const [chatHandoff, setChatHandoff] = useState<{ path: string; text: string; nonce: number } | null>(null)
  const handoffSeq = useRef(0)
  const clearChatHandoff = useCallback(
    (nonce: number) => setChatHandoff((prev) => (prev?.nonce === nonce ? null : prev)),
    []
  )

  const openPath = useCallback(
    async (projectPath: string, chat?: string) => {
      const existing = projects.find((item) => normPath(item.path) === normPath(projectPath))
      const project = existing ?? (await api.project.openPath(projectPath))
      if (!project) return
      if (chat) setChatHandoff({ path: project.path, text: chat, nonce: ++handoffSeq.current })
      if (existing) setActivePath(existing.path)
      else activateProject(project)
    },
    [projects, activateProject]
  )

  const closeProject = useCallback(
    (projectPath: string) => {
      setAgentBusy(projectPath, false)
      setAgentUnread(projectPath, false)
      setProjects((prev) => {
        const index = prev.findIndex((item) => item.path === projectPath)
        const next = prev.filter((item) => item.path !== projectPath)
        if (activePath === projectPath) {
          setActivePath(next[Math.min(index, next.length - 1)]?.path ?? null)
        }
        return next
      })
    },
    [activePath, setAgentBusy, setAgentUnread]
  )

  const deleteProject = useCallback(
    async (projectPath: string, force: boolean) => {
      const res = await api.git.removeWorktree(projectPath, force)
      if (res.ok) closeProject(projectPath)
      return res
    },
    [closeProject]
  )

  const requestWorkspaceAction = useCallback((projectPath: string, kind: WorkspaceActionKind) => {
    setActivePath(projectPath)
    setWorkspaceAction((prev) => ({ path: projectPath, kind, nonce: prev.nonce + 1 }))
  }, [])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      const workspace = await api.session.openProjects()
      const restored = (
        await Promise.all(workspace.paths.map((projectPath) => api.project.openPath(projectPath)))
      ).filter((project): project is Project => project !== null)
      // First run only: a machine that already has projects open is not new.
      const stored = restored.length ? null : await api.settings.load()
      if (cancelled) return
      if (stored && !stored.onboarded) setOnboarding(stored)
      setProjects(restored)
      setActivePath(
        restored.find((project) => project.path === workspace.activePath)?.path ??
          restored[0]?.path ??
          null
      )
      hydrated.current = true
    })()
    const off = api.project.onOpened(activateProject)
    return () => {
      cancelled = true
      off()
    }
  }, [activateProject])

  useEffect(() => {
    if (!hydrated.current || !projects.length) return
    if (!activePath || !projects.some((project) => normPath(project.path) === normPath(activePath))) {
      setActivePath(projects[0]!.path)
    }
  }, [projects, activePath])

  // A layout effect, so the app knows a new project before its workspace, whose effects run later, asks for its Git state.
  useLayoutEffect(() => {
    if (!hydrated.current) return
    void api.session.saveOpenProjects(
      projects.map((project) => project.path),
      activePath
    )
  }, [projects, activePath])

  useEffect(() => {
    const open = () => void api.settings.load().then(setOnboarding)
    window.addEventListener(RUN_ONBOARDING_EVENT, open)
    return () => window.removeEventListener(RUN_ONBOARDING_EVENT, open)
  }, [])

  if (onboarding) {
    return (
      <Onboarding
        settings={onboarding}
        onFinish={(next) => {
          void api.settings.save(next)
          remoteAccount.setMenuOpen(false)
          setOnboarding(null)
        }}
      />
    )
  }

  if (!projects.length) {
    return (
      <div
        style={{
          width: '100vw',
          height: '100vh',
          display: 'flex',
          flexDirection: 'column',
          boxSizing: 'border-box',
          background: C.app,
          color: C.text,
          fontFamily: UI
        }}
      >
        <div
          style={{
            height: CHROME_ROW,
            flex: 'none',
            WebkitAppRegion: 'drag',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'flex-end',
            padding: '0 16px'
          } as React.CSSProperties}
        >
          <button
            type="button"
            className="bf-focus bf-icon-btn"
            onClick={openProject}
            title="Open repository…"
            aria-label="Open repository"
            style={{
              WebkitAppRegion: 'no-drag',
              width: 28,
              height: 28,
              borderRadius: 6,
              border: `1px solid ${C.border}`,
              background: C.sidebar,
              color: C.text,
              display: 'grid',
              placeItems: 'center',
              cursor: 'pointer'
            } as React.CSSProperties}
          >
            <FolderPlusIcon size={14} />
          </button>
        </div>
        <div style={{ flex: 1, minHeight: 0, display: 'flex' }}>
          <EmptyState onOpenProject={openProject} />
        </div>
      </div>
    )
  }

  return (
    <div
      style={{
        display: 'flex',
        width: '100vw',
        height: '100vh',
        overflow: 'hidden',
        boxSizing: 'border-box',
        background: C.app
      }}
    >
      <ProjectRail
        projects={projects}
        activePath={activePath}
        busyPaths={agentBusyPaths}
        unreadCounts={agentUnreadCounts}
        onSelect={setActivePath}
        onClose={closeProject}
        onDelete={deleteProject}
        onNewBranch={(path) => requestWorkspaceAction(path, 'branch')}
        onNewChat={(path) => requestWorkspaceAction(path, 'chat')}
        collapsed={projectsCollapsed}
        onSetCollapsed={setProjectsCollapsed}
        gitStates={gitStates}
        onOpenChanges={(path) => requestWorkspaceAction(path, 'changes')}
        onOpenProject={openProject}
        remote={
          REMOTE_ENABLED && remoteAcct?.host
            ? { host: remoteAcct.host, status: remoteRowStatus(remoteAcct, !!paymentRequired) }
            : undefined
        }
        onOpenRemote={() => {
          if (!remoteAcct || remoteAcct.state === 'signedOut') void remoteAccount.signIn()
          else remoteAccount.setMenuOpen(true)
        }}
      />
      <div style={{ position: 'relative', flex: 1, minWidth: 0, overflow: 'hidden' }}>
        {projects.map((project) => {
          const visible = normPath(project.path) === normPath(activePath ?? '')
          return (
            <div
              key={project.path}
              aria-hidden={!visible}
              // Keep every repository mounted for instant switches, but park
              // inactive ones off-screen. `visibility: hidden` alone is not
              // enough: xterm canvases can still paint through in Electron.
              style={{
                position: 'absolute',
                inset: 0,
                zIndex: visible ? 1 : 0,
                // Avoid `transform` on the visible workspace so portaled UI
                // (⌘K, menus) is not trapped in a containing block.
                ...(visible
                  ? { visibility: 'visible' as const, pointerEvents: 'auto' as const }
                  : {
                      visibility: 'hidden' as const,
                      pointerEvents: 'none' as const,
                      transform: 'translateX(-120%)'
                    })
              }}
            >
              <ProjectWorkspace
                watchOwners={watchOwners}
                project={project}
                visible={visible}
                browserUrl={browserUrl}
                onBrowserUrlHandled={clearBrowserUrl}
                workspaceAction={
                  workspaceAction.path === project.path
                    ? { kind: workspaceAction.kind, nonce: workspaceAction.nonce }
                    : { kind: workspaceAction.kind, nonce: 0 }
                }
                onGitStateChange={setGitState}
                onOpenProject={openProject}
                onOpenPath={(path, chat) => void openPath(path, chat)}
                chatHandoff={
                  chatHandoff && normPath(chatHandoff.path) === normPath(project.path)
                    ? { text: chatHandoff.text, nonce: chatHandoff.nonce }
                    : NO_HANDOFF
                }
                onChatHandoffDone={clearChatHandoff}
                usage={usage}
                onRefreshUsage={refreshUsage}
                onAgentBusyChange={setAgentBusy}
                onAgentUnreadChange={setAgentUnread}
              />
            </div>
          )
        })}
      </div>
    </div>
  )
}
