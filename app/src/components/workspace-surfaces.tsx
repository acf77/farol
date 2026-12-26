import { useCallback, type ComponentProps, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { Ticket } from '@shared/board'
import type { IssueFilter } from '@shared/board-issues'
import { AGENT_LIVE, type GitInfo } from '@shared/types'
import type { useBabysit } from '../hooks/useBabysit'
import type { BoardState } from '../hooks/useBoard'
import { remoteAccount } from '../remote-account'
import { ticketPlace } from '../board-view'
import { C } from '../theme'
import type { AgentPane, Tab } from '../types'
import BoardPane from './BoardPane'
import type { BabysitPillProps } from './chat/BabysitPill'
import GitPane, { type GitBabysit } from './GitPane'
import ImportIssuesPanel from './ImportIssuesPanel'
import PipelineCanvas from './PipelineCanvas'
import TerminalPane from './TerminalPane'
import TicketPanel, { type TicketWorktree } from './TicketPanel'
import { CHROME_ROW } from './side-panel'

type Babysit = ReturnType<typeof useBabysit>

/** The branch this checkout has out; null when it has none to narrow the board to. */
function attachedBranch(git: GitInfo): string | null {
  if (!git.isRepo || git.detached || git.bare) return null
  return git.branch || null
}

/** Where `ticket` can be worked on besides here; undefined when this checkout is not a repository. */
export function ticketWorktreeIn(
  git: GitInfo,
  ticket: Ticket | null,
  onStart: TicketWorktree['onStart'],
  onOpen: TicketWorktree['onOpen']
): TicketWorktree | undefined {
  if (!ticket || !git.isRepo) return undefined
  const branch = git.detached ? null : git.branch || null
  return { place: ticketPlace(ticket, branch, git.worktrees ?? []), base: git.branch, onStart, onOpen }
}

type BoardSurfaceProps = Omit<
  ComponentProps<typeof BoardPane>,
  'board' | 'loaded' | 'error' | 'onApply' | 'checkouts' | 'branch' | 'selectedId' | 'onImportIssues'
> & {
  git: GitInfo
  state: BoardState
  openTicket: Ticket | null
  onToggleImport: () => void
}

/** The board as this checkout sees it. */
export function BoardSurface({ git, state, openTicket, onToggleImport, ...pane }: BoardSurfaceProps) {
  return (
    <BoardPane
      {...pane}
      board={state.board}
      loaded={state.loaded}
      error={state.error}
      onApply={state.apply}
      checkouts={git.worktrees?.length ?? 1}
      branch={attachedBranch(git)}
      selectedId={openTicket?.id ?? null}
      onImportIssues={git.isRepo ? onToggleImport : undefined}
    />
  )
}

type TerminalSurfaceProps = Omit<ComponentProps<typeof TerminalPane>, 'activeId' | 'canSplit' | 'busy'> & {
  active: Tab | undefined
  activeShells: ReadonlySet<string>
}

/** The terminal, with what its focused tab allows. */
export function TerminalSurface({ active, activeShells, ...pane }: TerminalSurfaceProps) {
  const shellFocused = active?.kind === 'shell' && active.panes[active.focus]?.kind === 'shell'
  const shellBusy = !!active && Object.keys(active.panes).some((id) => activeShells.has(id))
  return (
    <TerminalPane
      {...pane}
      activeId={active?.id ?? ''}
      canSplit={shellFocused}
      busy={active?.status === 'running' || shellBusy}
    />
  )
}

/** The right column: an open ticket or the import panel, over the sidebar (`children`). */
export function RightColumn({
  projectPath,
  isRepo,
  board,
  ticket,
  worktree,
  onWorkInChat,
  onCloseTicket,
  importing,
  onCloseImport,
  children
}: {
  projectPath: string
  isRepo: boolean
  board: Pick<BoardState, 'board' | 'apply'>
  ticket: Ticket | null
  worktree: TicketWorktree | undefined
  onWorkInChat: (ticket: Ticket) => void
  onCloseTicket: () => void
  importing: boolean
  onCloseImport: () => void
  children: ReactNode
}) {
  const loadIssues = useCallback((filter: IssueFilter) => window.farol.board.issues(projectPath, filter), [projectPath])
  return (
    <>
      {!ticket && importing && (
        <ImportIssuesPanel
          board={board.board}
          load={loadIssues}
          onImport={(numbers) => window.farol.board.importIssues(projectPath, numbers)}
          onSignIn={() => remoteAccount.signIn()}
          onClose={onCloseImport}
        />
      )}
      {ticket && (
        <TicketPanel
          key={ticket.id}
          ticket={ticket}
          onIssue={isRepo ? (action) => window.farol.board.issueAction(projectPath, ticket.id, action) : undefined}
          onApply={board.apply}
          onClose={onCloseTicket}
          onWorkInChat={onWorkInChat}
          worktree={worktree}
        />
      )}
      {/* Kept mounted under an open ticket, so its rows stay as they were left. */}
      <div style={{ display: ticket || importing ? 'none' : 'contents' }}>{children}</div>
    </>
  )
}

/** The babysit pill of the open chat; undefined when the chat watches nothing. */
export function babysitPill(
  pane: AgentPane | null,
  { reads, errors }: Pick<Babysit, 'reads' | 'errors'>,
  on: { stop: (pane: AgentPane) => void; keepGoing: (pane: AgentPane) => void; openChanges: (pane: AgentPane) => void }
): Omit<BabysitPillProps, 'turnRunning'> | undefined {
  if (!pane?.babysit) return undefined
  return {
    watch: pane.babysit,
    read: reads[pane.taskId],
    error: errors[pane.taskId],
    onStop: () => on.stop(pane),
    onKeepGoing: () => on.keepGoing(pane),
    onOpenChanges: () => on.openChanges(pane)
  }
}

type ChangesSurfaceProps = Omit<ComponentProps<typeof GitPane>, 'branch' | 'branches' | 'remotes' | 'babysit'> & {
  git: GitInfo
  /** The chat that babysits the open pull request, or would. */
  pane: AgentPane | null
  reads: Babysit['reads']
  budget: number
  blocked: GitBabysit['blocked']
  onStart: GitBabysit['onStart']
  onStop: (pane: AgentPane) => void
  onKeepGoing: (pane: AgentPane) => void
}

/** The Changes tab, with babysitting tied to the chat that does it. */
export function ChangesSurface({ git, pane, reads, budget, blocked, onStart, onStop, onKeepGoing, ...rest }: ChangesSurfaceProps) {
  return (
    <GitPane
      {...rest}
      branch={git.branch}
      branches={git.branches}
      remotes={git.remotes ?? []}
      babysit={{
        budget,
        watch: pane?.babysit,
        read: pane ? reads[pane.taskId] : undefined,
        turnRunning: !!pane && AGENT_LIVE.has(pane.status),
        blocked,
        onStart,
        onStop: () => {
          if (pane) onStop(pane)
        },
        onKeepGoing: () => {
          if (pane) onKeepGoing(pane)
        }
      }}
    />
  )
}

/** The pipeline editor, over the whole page under the title bar. */
export function PipelineEditorOverlay(props: ComponentProps<typeof PipelineCanvas>) {
  return createPortal(
    <div
      className="bf-page-overlay"
      style={{
        position: 'fixed',
        inset: `${CHROME_ROW}px 0 0`,
        zIndex: 80,
        display: 'flex',
        flexDirection: 'column',
        background: C.app
      }}
    >
      <PipelineCanvas {...props} />
    </div>,
    document.body
  )
}
