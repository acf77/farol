import { useEffect, useMemo, useRef, useState } from 'react'
import type { AppSettings, PipelineNode, Project, ProviderUsage } from '@shared/types'
import { remoteFields } from '@shared/graph'
import { defaultSettings, modeDefault } from '@shared/settings'
import { primaryRepoFolderName } from '@shared/worktree'
import { babysitCommand } from './babysit'
import BrowserPane from './components/BrowserPane'
import ChatPane from './components/ChatPane'
import CodePane from './components/CodePane'
import CommandPalette from './components/CommandPalette'
import MediaPane from './components/MediaPane'
import NewTabDialog from './components/NewTabDialog'
import PrSidebar from './components/PrSidebar'
import SettingsPage from './components/SettingsPage'
import Sidebar from './components/Sidebar'
import type { SidebarTab } from './components/SidebarTabs'
import Toolbar from './components/Toolbar'
import WorkspaceGrid from './components/WorkspaceGrid'
import {
  BoardSurface,
  ChangesSurface,
  PipelineEditorOverlay,
  RightColumn,
  TerminalSurface,
  babysitPill
} from './components/workspace-surfaces'
import ErrorBoundary from './ErrorBoundary'
import type { GitRailState } from './git-rail'
import { useAgentEvents } from './hooks/useAgentEvents'
import type { createWatchOwners } from './hooks/useBabysit'
import { useBoard } from './hooks/useBoard'
import { useBoardFilter } from './hooks/useBoardFilter'
import { useChatControls } from './hooks/useChatControls'
import { useChatInsert } from './hooks/useChatInsert'
import { useCodeWorkspace } from './hooks/useCodeWorkspace'
import { useIssueSync } from './hooks/useIssueSync'
import { useMediaPane } from './hooks/useMediaPane'
import { usePipelineRuns } from './hooks/usePipelineRuns'
import { usePipelineStore } from './hooks/usePipelineStore'
import { useProjectLoad } from './hooks/useProjectLoad'
import { useTerminalTabs } from './hooks/useTerminalTabs'
import { useSendAgentMessage } from './hooks/useSendAgentMessage'
import { useTicketColumn } from './hooks/useTicketColumn'
import { useTicketWork } from './hooks/useTicketWork'
import { babysitBlocked, useWorkspaceBabysit } from './hooks/useWorkspaceBabysit'
import { useWorkspaceBusy } from './hooks/useWorkspaceBusy'
import { useWorkspaceChat } from './hooks/useWorkspaceChat'
import { useWorkspaceGit } from './hooks/useWorkspaceGit'
import { useWorkspaceLayout } from './hooks/useWorkspaceLayout'
import { useWorkspacePalette } from './hooks/useWorkspacePalette'
import { useWorkspaceShortcuts } from './hooks/useWorkspaceShortcuts'
import { useWorkspaceTabs } from './hooks/useWorkspaceTabs'
import { useWorktreeDialog } from './hooks/useWorktreeDialog'
import { setSize } from './layout'
import { OpenMediaContext } from './media-link'
import { C, UI } from './theme'
import type { Surface } from './workspace-layout'
import { displayPath, resolveRunBranch, turnsOf } from './workspace-tabs'

const api = window.farol

function blankNode(): PipelineNode {
  return { id: 'n1', name: '', type: 'shell', cmd: '', after: [], gate: true, x: 72, y: 48 }
}

export type WorkspaceActionKind = 'branch' | 'chat' | 'changes'

export interface ProjectWorkspaceProps {
  watchOwners?: ReturnType<typeof createWatchOwners>
  project: Project
  visible: boolean
  /** Rail poke for a keep-mounted workspace — nonce 0 means "not for this path". */
  workspaceAction: { kind: WorkspaceActionKind; nonce: number }
  /** A link the app asked to open in the Browser panel. */
  browserUrl: string | null
  onBrowserUrlHandled: () => void
  /** Report this checkout's git state to the project rail; null when it is not a repository. */
  onGitStateChange: (projectPath: string, state: GitRailState | null) => void
  onOpenProject: () => void
  /** Open or focus a checkout; `chat` is a first message for its chat, sent once it has loaded. */
  onOpenPath: (path: string, chat?: string) => void
  /** A message another checkout handed to this one's chat (a ticket started here); nonce 0 when none. */
  chatHandoff: { text: string; nonce: number }
  onChatHandoffDone: (nonce: number) => void
  usage: ProviderUsage[]
  onRefreshUsage: () => void
  /** Tell the project rail when this checkout's agent is working. */
  onAgentBusyChange?: (projectPath: string, busy: boolean) => void
  /** Tell the project rail when a finished chat still needs to be opened. */
  onAgentUnreadChange?: (projectPath: string, unread: boolean) => void
}

/** Keep terminal scrollback and the live browser guest when the workspace changes layouts. */
const KEEP_MOUNTED: readonly Surface[] = ['terminal', 'browser']

export function ProjectWorkspace({
  watchOwners,
  project,
  visible,
  workspaceAction,
  browserUrl,
  onBrowserUrlHandled,
  onGitStateChange,
  onOpenProject,
  onOpenPath,
  chatHandoff,
  onChatHandoffDone,
  usage,
  onRefreshUsage,
  onAgentBusyChange,
  onAgentUnreadChange
}: ProjectWorkspaceProps) {
  const [settings, setSettings] = useState<AppSettings>(defaultSettings)
  const settingsRef = useRef<AppSettings>(settings)
  settingsRef.current = settings
  const [updateVersion, setUpdateVersion] = useState<string | null>(null)
  const [pipesCollapsed, setPipesCollapsed] = useState(false)
  /** The right column's tab: the Pipelines list, or the checkout's Changes. */
  const [sidebarTab, setSidebarTab] = useState<SidebarTab>('pipelines')
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const askAiRef = useRef<((prompt: string) => void) | undefined>(undefined)
  const composerRef = useRef<HTMLTextAreaElement>(null)

  /** Which surfaces are on screen, and how Chat / Code / Terminal are split. */
  const workspace = useWorkspaceLayout()
  const { reveal, split: splitSurface, surfaces } = workspace

  const {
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
  } = useWorkspaceTabs()
  const { seq, nextPaneId, showTerminal, openShellTab, newShellTab, newAgentTerminal, closeTab, splitPane, closePane } =
    useTerminalTabs({ project, reveal, settingsRef, tabsRef, setTabs, activeTab, setActiveTab, patchTab })

  const { chatInsert, addToChat, chatInserted } = useChatInsert(reveal)

  useEffect(() => {
    if (!visible || !browserUrl) return
    reveal('browser')
    void api.browser.navigate(project.path, browserUrl)
    onBrowserUrlHandled()
  }, [visible, browserUrl, project.path, reveal, onBrowserUrlHandled])
  const code = useCodeWorkspace(project.path)
  // A closed project takes its browser page with it.
  useEffect(() => () => void api.browser.dispose(project.path), [project.path])

  const {
    pipelines,
    setPipelines,
    pipelinesRef,
    runs,
    setRuns,
    detailLogs,
    setDetailLogs,
    selId,
    setSelId,
    editor,
    setEditor,
    pushLog,
    persist
  } = usePipelineStore(project)

  /** The repository's board, and what it has open in the right column while it is on screen. */
  const board = useBoard(project.path)
  const boardOnScreen = surfaces.includes('board')
  /** Whether `surface` is on screen in the project in front. */
  const showing = (surface: Surface): boolean => visible && surfaces.includes(surface)
  const { openTicket, openIssueTicketId, importing, selectTicket, closeTicket, closeImport, toggleImport } = useTicketColumn(board.board, boardOnScreen)
  const [boardFilter, setBoardFilter] = useBoardFilter(project.path)
  const issueStatus = useIssueSync(project.path, board.board, showing('board'), openIssueTicketId)

  /** The right column's tab on screen; null while the column is folded. */
  const openSidebarTab = pipesCollapsed ? null : sidebarTab
  const sourceControlOpen = openSidebarTab === 'changes'

  const { git, setGit, gitRef, gitPanel, gitRail, toggleSourceControl, loadGit } = useWorkspaceGit({
    project,
    visible,
    settingsRef,
    askAiRef,
    sourceControlOpen,
    setSidebarTab,
    setPipesCollapsed,
    onGitStateChange
  })

  const { target: mediaTarget, open: openMedia, close: closeMedia } = useMediaPane(workspace, chatPane?.cwd || project.path)

  const runBranch = resolveRunBranch(project, active, git)

  const { chatState } = useWorkspaceBusy({
    project,
    tabs,
    active,
    git,
    runs,
    terminalBusy,
    chatOpen: showing('chat'),
    onAgentBusyChange,
    onAgentUnreadChange
  })

  const {
    newTabOpen,
    setNewTabOpen,
    newTabError,
    creating,
    setCreating,
    worktreeBusy,
    openBranchDialog,
    createBranchProject,
    openExistingWorktree
  } = useWorktreeDialog({ project, gitRef, setGit, loadGit, onOpenPath })

  const {
    clearChatConfirm,
    setClearChatConfirm,
    chatClearedNotice,
    setChatClearedNotice,
    ensureChat,
    clearChat,
    requestNewChat
  } = useWorkspaceChat({ project, chatOwner, tabsRef, setTabs, gitRef, settingsRef, reveal })

  const actionSeen = useRef(0)
  useEffect(() => {
    if (!visible || !workspaceAction.nonce || workspaceAction.nonce === actionSeen.current) return
    actionSeen.current = workspaceAction.nonce
    if (workspaceAction.kind === 'branch') void openBranchDialog()
    else if (workspaceAction.kind === 'changes') {
      setSidebarTab('changes')
      setPipesCollapsed(false)
    } else {
      requestNewChat()
      reveal('chat')
    }
  }, [visible, workspaceAction, openBranchDialog, requestNewChat, reveal])

  const { projectLoaded, snapRef } = useProjectLoad({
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
  })

  useEffect(() => {
    return api.ui.onSettings(() => setSettingsOpen(true))
  }, [])

  useEffect(
    () => api.update.onStatus((s) => setUpdateVersion(s.state === 'ready' ? s.version : null)),
    []
  )

  useAgentEvents({ project, snapRef, tabsRef, gitRef, pipelinesRef, setRuns, setTabs })

  const sendAgentMessage = useSendAgentMessage({
    project,
    git,
    ensureChat,
    patchPane,
    setChatClearedNotice,
    pipelinesRef,
    settingsRef
  })

  askAiRef.current = (prompt) => {
    reveal('chat')
    sendAgentMessage(prompt)
  }

  const {
    babysit,
    pollBabysitSoon,
    watchedPanes,
    changesPane,
    startRepositoryWatch,
    startBabysit,
    stopBabysitIn,
    keepBabysitting,
    runBabysitCommand
  } = useWorkspaceBabysit({
    project,
    watchOwners,
    tabs,
    tabsRef,
    setTabs,
    patchPane,
    gitRef,
    settings,
    settingsRef,
    github: gitPanel.github,
    branchOwner,
    ensureChat,
    sendAgentMessage,
    setSidebarTab,
    setPipesCollapsed
  })

  const {
    setAgentProvider,
    setAgentMode,
    setAgentEffort,
    setAgentAutoApprove,
    executePlan,
    cancelAgent,
    removePending,
    sendPendingNow,
    freshStartChat
  } = useChatControls({ chatPane, tabs, termTabs, ensureChat, patchPane, sendAgentMessage, setSettings, settingsRef })

  const { runPipeline, stopPipeline, saveEditor, deletePipeline, openRunLogs, branchRuns, sendToAgent } = usePipelineRuns({
    project,
    git,
    active,
    activeTab,
    termTabs,
    tabsRef,
    setTabs,
    setActiveTab,
    patchPane,
    patchTab,
    pipelines,
    pipelinesRef,
    runs,
    setRuns,
    selId,
    setSelId,
    editor,
    setEditor,
    setDetailLogs,
    pushLog,
    persist,
    runBranch,
    settingsRef,
    reveal,
    openShellTab,
    sendAgentMessage
  })

  useWorkspaceShortcuts({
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
  })

  const selected = pipelines.find((p) => p.id === selId) ?? null

  const paletteItems = useWorkspacePalette({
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
  })

  const cwdLabel = displayPath(active?.panes[active.focus]?.cwd ?? project.path, project)

  const defaultChoice = modeDefault(settings, 'build')
  const worktreeRepoName = useMemo(
    () => primaryRepoFolderName(project.path, git.worktrees ?? []),
    [project.path, git.worktrees]
  )

  const { liveChats, workOnTicket, ticketWorktree } = useTicketWork({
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
  })

  // A ticket another checkout started here: its chat takes it once this checkout has loaded.
  const handoffSeen = useRef(0)
  useEffect(() => {
    if (!visible || !projectLoaded || !chatHandoff.nonce || chatHandoff.nonce === handoffSeen.current) return
    handoffSeen.current = chatHandoff.nonce
    sendAgentMessage(chatHandoff.text)
    reveal('chat')
    onChatHandoffDone(chatHandoff.nonce)
  }, [visible, projectLoaded, chatHandoff, sendAgentMessage, reveal, onChatHandoffDone])

  return (
    <div
      style={{
        width: '100%',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        background: C.app,
        color: C.text,
        fontFamily: UI,
        fontSize: 13,
        WebkitFontSmoothing: 'antialiased',
        userSelect: 'none',
        overflow: 'hidden'
      }}
    >
      <Toolbar
        active={visible}
        project={project}
        view={workspace.view}
        onView={workspace.show}
        focus={workspace.layout.focus}
        surfaces={surfaces}
        onSplit={splitSurface}
        onCloseSurface={workspace.close}
        terminalBusy={terminalBusy}
        chatState={chatState}
        updateVersion={updateVersion}
        onInstallUpdate={() => api.update.install()}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenCommands={() => setPaletteOpen(true)}
        git={gitRail}
        sourceControlOpen={sourceControlOpen}
        onToggleSourceControl={git.isRepo ? toggleSourceControl : undefined}
      />

      <div style={{ flex: 1, minHeight: 0, display: 'flex' }}>
        <div style={{ flex: 1, minWidth: 0, display: 'flex' }}>
          <WorkspaceGrid
            layout={workspace.layout}
            keepMounted={KEEP_MOUNTED}
            onFocus={workspace.focus}
            onResize={workspace.resize}
            surfaces={{
              chat: (
                <ErrorBoundary compact>
                  <OpenMediaContext.Provider value={openMedia}>
                  <ChatPane
                    key={`${project.path}:${chatOwner?.id ?? 'chat'}`}
                    pane={chatPane}
                    pipelines={pipelines}
                    projectPath={project.path}
                    defaultProvider={defaultChoice.agent}
                    defaultModel={defaultChoice.model}
                    settings={settings}
                    usage={usage}
                    onRefreshUsage={onRefreshUsage}
                    onMessage={(text, provider, model, mode) => {
                      const command = babysitCommand(text)
                      if (command) runBabysitCommand(command)
                      else sendAgentMessage(text, provider, undefined, undefined, model ?? null, mode)
                    }}
                    babysit={babysitPill(chatPane, babysit, {
                      stop: stopBabysitIn,
                      keepGoing: keepBabysitting,
                      openChanges: (pane) => {
                        setSidebarTab(pane.babysit?.repo ? 'prs' : 'changes')
                        setPipesCollapsed(false)
                      }
                    })}
                    onAnswer={(requestId, answers) => {
                      if (chatPane) void api.agent.answer(chatPane.taskId, requestId, answers)
                    }}
                    onCancel={cancelAgent}
                    onSendPendingNow={sendPendingNow}
                    onRemovePending={removePending}
                    onFreshStart={freshStartChat}
                    onProviderChange={setAgentProvider}
                    onModeChange={setAgentMode}
                    effort={chatPane?.effort}
                    onEffortChange={setAgentEffort}
                    onExecutePlan={executePlan}
                    autoApprove={chatPane?.autoApprove ?? settings.autoApprove}
                    onAutoApproveChange={setAgentAutoApprove}
                    onApprove={(requestId, decision) => {
                      if (chatPane) void api.agent.respondApproval(chatPane.taskId, requestId, decision)
                    }}
                    onUndoDelegate={(delegateId, restore) =>
                      chatPane
                        ? api.agent.undoDelegate(chatPane.taskId, delegateId, restore)
                        : Promise.resolve({ ok: false, message: 'This chat is no longer open.' })
                    }
                    onUndoPipeline={(turn) =>
                      chatPane
                        ? api.agent.undoTurn(chatPane.taskId, turn, chatPane.cwd)
                        : Promise.resolve({ ok: false, message: 'This chat is no longer open.' })
                    }
                    onOpenPipeline={showTerminal}
                    onViewDiff={() => workspace.show('code')}
                    onOpenBoard={() => reveal('board')}
                    onNewChat={requestNewChat}
                    onLeaveWatch={()=>selectChat(undefined)}
                    clearChatConfirm={clearChatConfirm}
                    onConfirmClearChat={() => clearChat(true)}
                    onCancelClearChat={() => setClearChatConfirm(false)}
                    chatClearedNotice={chatClearedNotice}
                    onDismissChatCleared={() => setChatClearedNotice(false)}
                    composerRef={composerRef}
                    insert={chatInsert}
                    onInserted={chatInserted}
                  />
                  </OpenMediaContext.Provider>
                </ErrorBoundary>
              ),
              code: (
                <ErrorBoundary compact>
                  <CodePane
                    projectPath={project.path}
                    tabs={code.tabs}
                    activePath={code.activePath}
                    active={code.active}
                    notice={code.notice}
                    onOpen={(path) => void code.openFile(path)}
                    onSelect={code.setActive}
                    onChange={code.updateContent}
                    onClose={code.requestClose}
                    onSave={() => void code.saveActive()}
                    onRevert={code.revertActive}
                    onDiscard={code.confirmClose}
                    onOverwrite={() => void code.overwriteSave()}
                    onCancelNotice={code.cancelNotice}
                  />
                </ErrorBoundary>
              ),
              browser: (
                <ErrorBoundary compact>
                  <BrowserPane
                    checkout={project.path}
                    branch={runBranch}
                    active={showing('browser')}
                    onAddToChat={addToChat}
                  />
                </ErrorBoundary>
              ),
              board: (
                <ErrorBoundary compact>
                  <BoardSurface
                    git={git}
                    state={board}
                    repoName={worktreeRepoName}
                    openTicket={openTicket}
                    liveChats={liveChats}
                    onSelect={selectTicket}
                    onWorkInChat={workOnTicket}
                    onToggleImport={toggleImport}
                    importing={importing}
                    issueStatus={issueStatus}
                    filter={boardFilter}
                    onFilter={setBoardFilter}
                  />
                </ErrorBoundary>
              ),
              media: (
                <ErrorBoundary compact>
                  <MediaPane target={mediaTarget} active={showing('media')} onClose={closeMedia} />
                </ErrorBoundary>
              ),
              terminal: (
                <TerminalSurface
                  key={project.path}
                  tabs={termTabs}
                  active={active}
                  activeShells={activeShells}
                  workspaceVisible={showing('terminal')}
                  branch={runBranch}
                  cwd={cwdLabel}
                  onSelect={setActiveTab}
                  onClose={closeTab}
                  onNew={newShellTab}
                  onFocusPane={(tabId, paneId) =>
                    patchTab(tabId, (tab) => (tab.focus === paneId ? tab : { ...tab, focus: paneId }))
                  }
                  onClosePane={closePane}
                  onResize={(tabId, nodeId, size) =>
                    patchTab(tabId, (tab) => ({
                      ...tab,
                      root: setSize(tab.root, nodeId, size)
                    }))
                  }
                  onSplitRight={() => splitPane('row')}
                  onSplitDown={() => splitPane('col')}
                />
              )
            }}
          />
        </div>

        <RightColumn
          projectPath={project.path}
          isRepo={git.isRepo}
          board={board}
          ticket={openTicket}
          worktree={ticketWorktree}
          onWorkInChat={workOnTicket}
          onCloseTicket={closeTicket}
          importing={importing}
          onCloseImport={closeImport}
        >
        <Sidebar
          pipelines={pipelines}
          runs={branchRuns}
          logs={detailLogs}
          gitStatus={gitPanel.status}
          onOpenFile={(path) => {
            workspace.show('code')
            void code.openFile(path)
          }}
          selected={selected}
          onSelect={(id) => {
            setSelId(id)
            setEditor(null)
          }}
          onNew={() => setEditor({ id: null, name: '', nodes: [blankNode()] })}
          onRun={runPipeline}
          onStop={(id) => stopPipeline(id, runBranch)}
          onEdit={(p) =>
            setEditor({
              id: p.id,
              name: p.name,
              nodes: p.nodes.map((n) => ({ ...n })),
              ...(p.mandatory === true ? { mandatory: true } : {}),
              ...(p.autoSelectable === true ? { autoSelectable: true } : {}),
              ...remoteFields(p),
              ...(p.gitHooks?.length ? { gitHooks: p.gitHooks } : {})
            })
          }
          onDelete={deletePipeline}
          onFix={() => sendToAgent(runBranch, active?.panes[active.focus]?.cwd ?? project.path)}
          onOpenTerminal={openRunLogs}
          collapsed={pipesCollapsed}
          onSetCollapsed={setPipesCollapsed}
          turns={turnsOf(chatPane)}
          tab={sidebarTab}
          onTab={setSidebarTab}
          git={gitRail}
          attention={watchedPanes.filter(p=>babysit.errors[p.taskId] || p.babysit?.held || p.babysit?.state.reason==='exhausted' || p.status==='asking').length}
          prs={<PrSidebar cwd={project.path} visible={visible && openSidebarTab === 'prs'} panes={watchedPanes}
            reads={babysit.reads} errors={babysit.errors} budget={settings.babysitBudget} gitActions={settings.gitActions}
            merge={settings.babysitMerge} start={startRepositoryWatch} stop={stopBabysitIn} extend={keepBabysitting}
            chat={pane=>{
              const tab=tabs.find(t=>t.panes[pane.id])
              if (tab?.ownerTabId !== tab?.id && tab?.ownerTabId) setActiveTab(tab.ownerTabId)
              else selectChat(tab?.ownerTabId)
              reveal('chat')
            }}
            open={onOpenPath}
            cleaned={pane=>patchPane(pane.id,p=>p.kind==='agent' && p.babysit ? {...p,cwd:project.path,babysit:{...p.babysit,worktree:undefined}} : p)}
            pause={(pane,paused)=>{
              patchPane(pane.id,p=>p.kind==='agent' && p.babysit ? {...p,babysit:{...p.babysit,paused}} : p)
              if (!paused) pollBabysitSoon(pane.taskId)
            }} />}
          changes={
            git.isRepo ? (
              <ChangesSurface
                git={git}
                provider={settings.commitMessage.agent}
                model={settings.commitMessage.model}
                {...gitPanel}
                pane={changesPane}
                reads={babysit.reads}
                budget={settings.babysitBudget}
                blocked={babysitBlocked(changesPane, branchOwner, project.path, git)}
                onStart={(opts) => startBabysit(opts, branchOwner)}
                onStop={stopBabysitIn}
                onKeepGoing={keepBabysitting}
              />
            ) : undefined
          }
        />
        </RightColumn>
      </div>

      <CommandPalette open={paletteOpen} items={paletteItems} onClose={() => setPaletteOpen(false)} />
      {newTabOpen && (
        <NewTabDialog
          git={git}
          projectPath={project.path}
          repoName={worktreeRepoName}
          busy={creating}
          error={newTabError}
          onCancel={() => setNewTabOpen(false)}
          onOpenExisting={openExistingWorktree}
          onCreate={(req) => void createBranchProject(req)}
        />
      )}

      {visible && (
        <>
          {settingsOpen && (
            <SettingsPage
              settings={settings}
              onSettings={(next) => {
                setSettings(next)
                void api.settings.save(next)
              }}
              onAdoptSettings={setSettings}
              onClose={() => setSettingsOpen(false)}
              projectPath={project.path}
              projectName={project.name}
            />
          )}
          {editor && (
            <PipelineEditorOverlay
              editor={editor}
              settings={settings}
              keyboardEnabled={!settingsOpen}
              onChange={setEditor}
              onCancel={() => setEditor(null)}
              onSave={saveEditor}
            />
          )}
        </>
      )}
    </div>
  )
}
