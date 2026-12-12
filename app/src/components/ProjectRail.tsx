import { Fragment, useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Pin } from 'lucide-react'
import type { GitInfo, Project } from '@shared/types'
import { groupOpenProjects, trimSlashes } from '@shared/project-groups'
import { primaryWorktreePath } from '@shared/worktree'
import { usageByRow, type ProcSnapshot, type WorktreeUsage } from '@shared/proc'
import { C, MONO, UI, ELLIPSIS, EYEBROW } from '../theme'
import { gitRailLine, type GitRailState } from '../git-rail'
import { CHROME_ROW } from './side-panel'
import CloseProjectDialog, { type RemoveResult } from './CloseProjectDialog'
import { MemoryChip, MemoryPopover, memoryFigure, useMemoryHover, useProcSnapshot } from './AgentMemory'
import { Glyph, Stroke } from './icons'

const api = window.farol

const PANEL_WIDTH = 232
const SLIM_WIDTH = 52
/** The leaving layer fades quickly; the arriving one starts just before it is gone. */
const FADE_OUT_MS = 100
const FADE_IN_MS = 140
const FADE_IN_DELAY_MS = 90
/** Paper's idle-dot colour: the text colour at 20%. */
const IDLE_DOT = '#F0F0EC33'

/** `inert` keeps the hidden layer out of focus order; React 18's types do not know it yet. */
function inertWhen(on: boolean): Record<string, string> {
  return on ? { inert: '' } : {}
}
/** A row with no agent sessions still has an (empty) usage. */
const idleUsage = (worktree: string): WorktreeUsage => ({
  worktree,
  footprint: 0,
  cpu: 0,
  leftoverCount: 0,
  leftoverFootprint: 0,
  leftoverSummary: '',
  sessions: []
})
const noDrag = { WebkitAppRegion: 'no-drag' } as CSSProperties

/* ---------------------------------------------------------------- glyphs (14 × 14, Paper paths) */

const PlusIcon = ({ color }: { color: string }) => (
  <Glyph><Stroke d="M7 3v8M3 7h8" color={color} cap /></Glyph>
)
const CloseIcon = ({ color }: { color: string }) => (
  <Glyph><Stroke d="M3.5 3.5l7 7M10.5 3.5l-7 7" color={color} cap /></Glyph>
)
const EditIcon = ({ color }: { color: string }) => (
  <Glyph>
    <Stroke d="M6.5 2.5H3.5a1 1 0 0 0-1 1v7a1 1 0 0 0 1 1h7a1 1 0 0 0 1-1v-3" color={color} cap />
    <Stroke d="M10.2 2.2l1.6 1.6L7.5 8.1l-2 .4.4-2 4.3-4.3z" color={color} cap={false} join />
  </Glyph>
)
const ChevronIcon = ({ color }: { color: string }) => (
  <Glyph><Stroke d="M5.5 4l3 3-3 3" color={color} cap join /></Glyph>
)
const ToggleIcon = ({ color }: { color: string }) => (
  <Glyph>
    <rect x="2" y="2.5" width="10" height="9" rx="1.5" fill="none" stroke={color} strokeWidth="1.1" />
    <Stroke d="M5.5 2.5v9" color={color} cap={false} />
  </Glyph>
)
/** A 20 × 20 hit area that holds one 14 px glyph. */
function IconSlot({
  title,
  label,
  onClick,
  disabled,
  children
}: {
  title: string
  label: string
  onClick: (e: React.MouseEvent) => void
  disabled?: boolean
  children: ReactNode
}) {
  return (
    <button
      type="button"
      className="bf-focus bf-icon-btn"
      title={title}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      style={{ ...noDrag, width: 20, height: 20, flex: 'none', display: 'grid', placeItems: 'center', border: 0, borderRadius: 5, background: 'transparent', padding: 0, cursor: disabled ? 'default' : 'pointer' }}
    >
      {children}
    </button>
  )
}

/* ---------------------------------------------------------------- rows */

type Activity = 'busy' | 'unread' | 'idle'

function activityOf(busy: boolean, unread: boolean): Activity {
  return busy ? 'busy' : unread ? 'unread' : 'idle'
}

const DOT_COLOR: Record<Activity, string> = { busy: C.accent, unread: C.text, idle: IDLE_DOT }

function Dot({ color, pulse }: { color: string; pulse?: boolean }) {
  return (
    <span
      aria-hidden
      style={{ width: 6, height: 6, flex: 'none', borderRadius: 3, background: color, animation: pulse ? 'bfpulse 1.1s ease-in-out infinite' : 'none' }}
    />
  )
}

const labelStyle: CSSProperties = { ...EYEBROW, fontFamily: UI }

function activityTip(display: string, busy: boolean, unread: boolean): string {
  if (busy) return `${display}: work in progress`
  if (unread) return `${display}: unread chat updates`
  return display
}

/** What the second line of a branch row says, when it has one. */
function statusOf(busy: boolean, unreadCount: number, usage: WorktreeUsage): { text: string; color: string } | null {
  if (busy) return { text: 'Working', color: C.textMuted }
  if (unreadCount > 0) return { text: `${unreadCount} new ${unreadCount === 1 ? 'reply' : 'replies'}`, color: C.textMuted }
  if (usage.leftoverCount > 0) return { text: `${usage.leftoverCount} left running`, color: C.yellow }
  return null
}

/** The branch's git state as a link: "3 changes · 16 ahead" opens that checkout's Changes tab. */
function GitLink({ line, onOpen }: { line: { text: string; conflict: boolean }; onOpen: () => void }) {
  return (
    <button
      type="button"
      className="bf-focus"
      title="Open source control"
      onClick={(e) => {
        e.stopPropagation()
        onOpen()
      }}
      onKeyDown={(e) => e.stopPropagation()}
      style={{
        ...noDrag,
        alignSelf: 'flex-start',
        maxWidth: '100%',
        padding: 0,
        border: 0,
        background: 'transparent',
        font: 'inherit',
        fontSize: 12,
        lineHeight: '16px',
        textAlign: 'left',
        color: line.conflict ? C.red : C.textMuted,
        textDecoration: 'underline',
        textDecorationColor: line.conflict ? '#FF625A66' : C.faint,
        cursor: 'pointer',
        ...ELLIPSIS
      }}
    >
      {line.text}
    </button>
  )
}

/** The activity line of a branch row ("Working", "2 new replies") with the memory chip at its end. */
function StatusLine({
  status,
  usage,
  memory,
  figureColor,
  onOpen,
  onLeave
}: {
  status: { text: string; color: string }
  usage: WorktreeUsage
  memory: ProcSnapshot | null
  figureColor: string
  onOpen: (anchor: HTMLElement) => void
  onLeave: () => void
}) {
  return (
    <span style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', paddingRight: 4 }}>
      <span style={{ fontSize: 12, lineHeight: '16px', color: status.color }}>{status.text}</span>
      {memory && <MemoryChip usage={usage} snapshot={memory} color={figureColor} onOpen={onOpen} onLeave={onLeave} />}
    </span>
  )
}

/** Branch rows with a second line (activity or git) are 8px-padded; single-line ones are 34px tall. */
function branchRowStyle(twoLines: boolean, active: boolean, peek: boolean): CSSProperties {
  const selected = peek ? C.hair : C.sidebar
  return {
    display: 'flex',
    alignItems: twoLines ? 'flex-start' : 'center',
    gap: 12,
    boxSizing: 'border-box',
    width: '100%',
    minWidth: 0,
    borderRadius: 8,
    cursor: 'pointer',
    background: active ? selected : undefined,
    ...(twoLines ? { padding: '8px 8px 8px 12px' } : { height: 34, padding: '0 8px 0 12px' })
  }
}

function BranchRow({
  project,
  branch,
  active,
  peek,
  busy,
  unreadCount,
  usage,
  memory,
  git,
  onSelect,
  onClose,
  onNewChat,
  onOpenMemory,
  onLeaveMemory,
  onOpenChanges
}: {
  project: Project
  branch: string
  active: boolean
  /** The row sits on the floating panel, which is already raised. */
  peek: boolean
  busy: boolean
  /** Replies the user has not seen yet. */
  unreadCount: number
  usage: WorktreeUsage
  memory: ProcSnapshot | null
  /** The git line under the branch name, when the checkout has something to report. */
  git: { text: string; conflict: boolean } | null
  onSelect: () => void
  onClose: () => void
  onNewChat: () => void
  onOpenMemory: (path: string, anchor: HTMLElement) => void
  onLeaveMemory: () => void
  onOpenChanges: () => void
}) {
  const unread = unreadCount > 0
  const activity = activityOf(busy, unread)
  const status = statusOf(busy, unreadCount, usage)
  const twoLines = !!status || !!git
  const leftoverOnly = !busy && !unread && usage.leftoverCount > 0
  const figureColor = leftoverOnly ? C.yellow : busy || active ? C.textMuted : C.faint
  const nameColor = active || busy || unread ? C.text : C.textMuted
  const actions = (
    <span className="bf-rail-actions" style={{ alignItems: 'center', gap: 4, flex: 'none' }}>
      <IconSlot
        title="Clear this branch's chat (does not create a second chat)"
        label="Clear this branch's chat"
        onClick={(e) => {
          e.stopPropagation()
          onNewChat()
        }}
      >
        <EditIcon color={C.textMuted} />
      </IconSlot>
      <IconSlot
        title="Close project"
        label="Close project"
        onClick={(e) => {
          e.stopPropagation()
          onClose()
        }}
      >
        <CloseIcon color={C.textMuted} />
      </IconSlot>
    </span>
  )
  const name = (
    <span className="bf-rail-name" style={{ flex: 1, minWidth: 0, fontSize: 13, lineHeight: '20px', color: nameColor, ...ELLIPSIS }}>
      {branch}
    </span>
  )
  return (
    <div
      role="button"
      tabIndex={0}
      className="bf-focus bf-rail-row"
      data-selected={active}
      title={activityTip(project.display, busy, unread)}
      onClick={onSelect}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onSelect()
        }
      }}
      onAuxClick={(e) => {
        if (e.button === 1) onClose()
      }}
      style={branchRowStyle(twoLines, active, peek)}
    >
      <span style={{ width: 8, flex: 'none', display: 'flex', alignItems: 'center', justifyContent: 'center', ...(twoLines ? { height: 20 } : {}) }}>
        <Dot color={DOT_COLOR[activity]} pulse={busy} />
      </span>
      {twoLines ? (
        <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
          <span style={{ display: 'flex', alignItems: 'center', gap: 4, height: 20 }}>
            {name}
            {actions}
          </span>
          {status && (
            <StatusLine
              status={status}
              usage={usage}
              memory={memory}
              figureColor={figureColor}
              onOpen={(anchor) => onOpenMemory(project.path, anchor)}
              onLeave={onLeaveMemory}
            />
          )}
          {git && <GitLink line={git} onOpen={onOpenChanges} />}
        </span>
      ) : (
        <>
          {name}
          {actions}
        </>
      )}
    </div>
  )
}

function GroupHeader({
  label,
  folded,
  count,
  onToggle,
  onNewBranch
}: {
  label: string
  folded: boolean
  count: number
  onToggle: () => void
  onNewBranch?: () => void
}) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flex: 'none', height: 28, padding: '0 8px 0 12px' }}>
      <button
        type="button"
        className="bf-focus"
        aria-expanded={!folded}
        title={folded ? 'Expand' : 'Collapse'}
        onClick={onToggle}
        style={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', justifyContent: 'space-between', height: '100%', padding: 0, border: 0, background: 'transparent', textAlign: 'left', cursor: 'pointer', ...labelStyle }}
      >
        <span title={label} style={ELLIPSIS}>
          {label}
          {folded && <span style={{ fontWeight: 400, letterSpacing: 0, textTransform: 'none' }}> · {count}</span>}
        </span>
        {folded && <ChevronIcon color={C.faint} />}
      </button>
      {!folded && onNewBranch && (
        <IconSlot title="Open branch as project" label="Open branch as project" onClick={onNewBranch}>
          <PlusIcon color={C.faint} />
        </IconSlot>
      )}
    </div>
  )
}

/* ---------------------------------------------------------------- footer rows */

function AgentsRow({ memory }: { memory: ProcSnapshot }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 12, height: 34, boxSizing: 'border-box', padding: '0 8px 0 12px', borderRadius: 8 }}>
      <span style={{ width: 8, flex: 'none' }} />
      <span style={{ flex: 1, fontSize: 13, lineHeight: '20px', color: C.textMuted }}>Agents</span>
      <span style={{ paddingRight: 4, fontFamily: MONO, fontSize: 11, lineHeight: '16px', color: C.faint }}>
        {memoryFigure(memory.totalFootprint, memory)}
      </span>
    </div>
  )
}

/** Dot colour for the remote service row. */
export type RemoteRowStatus = 'signedIn' | 'signedOut' | 'payment' | 'unknown'

const REMOTE_DOT: Record<RemoteRowStatus, string> = {
  signedIn: C.green,
  signedOut: C.yellow,
  payment: C.yellow,
  unknown: C.faint
}

const REMOTE_STATE_LABEL: Record<RemoteRowStatus, string> = {
  signedIn: 'signed in',
  signedOut: 'signed out',
  payment: 'payment required',
  unknown: 'unknown'
}

/** Map account + billing into the quiet Remote row's status. */
export function remoteRowStatus(
  account: { state: string } | null,
  paymentRequired: boolean
): RemoteRowStatus {
  if (!account) return 'unknown'
  if (paymentRequired) return 'payment'
  if (account.state === 'signedIn') return 'signedIn'
  if (account.state === 'signedOut') return 'signedOut'
  return 'unknown'
}

/** Quiet footer row for the built-in remote service host. */
export function RemoteRow({
  host,
  status,
  onOpen
}: {
  host: string
  status: RemoteRowStatus
  onOpen?: () => void
}) {
  const label = `Remote · ${REMOTE_STATE_LABEL[status]}`
  return (
    <button
      type="button"
      className="bf-focus bf-rail-row"
      title={label}
      aria-label={label}
      onClick={onOpen}
      style={{
        ...noDrag,
        display: 'flex',
        alignItems: 'center',
        gap: 12,
        boxSizing: 'border-box',
        width: '100%',
        height: 32,
        margin: 0,
        padding: '0 8px 0 12px',
        border: 0,
        borderTop: `1px solid ${C.hair}`,
        borderRadius: 0,
        background: 'transparent',
        font: 'inherit',
        textAlign: 'left',
        cursor: onOpen ? 'pointer' : 'default'
      }}
    >
      <span style={{ width: 8, flex: 'none', display: 'flex', justifyContent: 'center' }}>
        <Dot color={REMOTE_DOT[status]} />
      </span>
      <span style={{ flex: 1, minWidth: 0, fontSize: 13, lineHeight: '20px', color: C.textMuted }}>Remote</span>
      <span style={{ flex: 'none', maxWidth: '55%', fontFamily: MONO, fontSize: 12, lineHeight: '16px', color: C.textMuted, ...ELLIPSIS }}>
        {host}
      </span>
    </button>
  )
}

/* ---------------------------------------------------------------- the rail */

interface Props {
  projects: Project[]
  activePath: string | null
  /** Project paths with active agent or pipeline work. */
  busyPaths?: ReadonlySet<string>
  /** Unseen replies per checkout, for finished chats the user has not opened yet. */
  unreadCounts?: ReadonlyMap<string, number>
  onSelect: (path: string) => void
  onClose: (path: string) => void
  /** Delete the checkout's worktree folder, then close it. Resolves with git's result. */
  onDelete: (path: string, force: boolean) => Promise<RemoveResult>
  /** Open a repository as a project. */
  onOpenProject?: () => void
  /** Open the branch/worktree dialog for a project in this repo group. */
  onNewBranch: (projectPath: string) => void
  /** Select this checkout and clear its chat to start fresh. */
  onNewChat: (projectPath: string) => void
  collapsed: boolean
  onSetCollapsed: (collapsed: boolean) => void
  /** Told when the floating panel or a memory popover opens over the workspace, or closes. */
  onFloatingChange?: (floating: boolean) => void
  /** Working-tree state per checkout; a branch with changes or commits to sync gets a link line. */
  gitStates?: ReadonlyMap<string, GitRailState>
  /** The link line was clicked: select this checkout and open the Changes tab. */
  onOpenChanges?: (projectPath: string) => void
  /** When set, show the quiet Remote footer row (caller gates on REMOTE_ENABLED). */
  remote?: { host: string; status: RemoteRowStatus }
  onOpenRemote?: () => void
}

export default function ProjectRail({
  projects,
  activePath,
  busyPaths,
  unreadCounts,
  onSelect,
  onClose,
  onDelete,
  onNewBranch,
  onNewChat,
  collapsed,
  onSetCollapsed,
  onFloatingChange,
  gitStates,
  onOpenChanges,
  onOpenProject,
  remote,
  onOpenRemote
}: Props) {
  const agentBusy = (path: string): boolean => !!busyPaths?.has(path)
  const unreadCount = (path: string): number => unreadCounts?.get(path) ?? 0
  const [gitByPath, setGitByPath] = useState<Record<string, GitInfo>>({})
  const [groupFolded, setGroupFolded] = useState<Record<string, boolean>>({})
  const [hover, setHover] = useState(false)
  /** Pinned: hovering the collapsed rail floats the full panel. Unpinned, only the toggle opens it. */
  const [hoverReveal, setHoverReveal] = useState(false)
  /** The row being closed: asks whether to keep its folder or delete it. */
  const [closing, setClosing] = useState<{ path: string; branch: string } | null>(null)
  const memory = useProcSnapshot()
  const memoryHover = useMemoryHover()
  const memoryByPath = useMemo(
    () => (memory ? usageByRow(memory, projects.map((p) => p.path)) : null),
    [memory, projects]
  )
  const memoryOpen = memoryHover.view
    ? (memoryByPath?.get(memoryHover.view.path) ?? memory?.worktrees.find((w) => w.worktree === memoryHover.view?.path))
    : undefined
  /** Hovering the collapsed rail floats the full panel over the workspace, when pinned. */
  const peek = collapsed && hover && hoverReveal
  const slim = collapsed && !peek
  const floating = peek || !!memoryOpen
  useEffect(() => onFloatingChange?.(floating), [floating, onFloatingChange])

  useEffect(() => {
    let cancelled = false
    const load = async (): Promise<void> => {
      const entries = await Promise.all(
        projects.map(async (project) => {
          const info = await api.git.info(project.path)
          return [project.path, info] as const
        })
      )
      if (cancelled) return
      setGitByPath(Object.fromEntries(entries))
    }
    void load()
    return () => {
      cancelled = true
    }
  }, [projects])

  useEffect(() => {
    return api.git.onChanged((changed) => {
      setGitByPath((prev) => ({ ...prev, [changed.projectPath]: changed.info }))
    })
  }, [])

  const groups = useMemo(() => groupOpenProjects(projects, gitByPath), [projects, gitByPath])
  const branchOf = (path: string): string => groups.flatMap((g) => g.projects).find((p) => p.project.path === path)?.branch ?? ''
  const primary = closing ? primaryWorktreePath(gitByPath[closing.path]?.worktrees ?? []) : null

  // The title-row button goes to the end of <body> once mounted (see below); a server render has no body.
  const [titleRow, setTitleRow] = useState<HTMLElement | null>(null)
  useEffect(() => setTitleRow(document.body), [])

  const toggleCollapsed = (): void => {
    setHover(false)
    onSetCollapsed(!collapsed)
  }

  /** Pinning collapses the rail and shows it on hover; unpinning opens it again. */
  const togglePinned = (): void => {
    setHover(false)
    setHoverReveal(!hoverReveal)
    onSetCollapsed(!hoverReveal)
  }

  /* ------------------------------------------------------------ layers */

  const projectGroups = (
    <div style={{ flex: '0 1 auto', minHeight: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 28, ...noDrag }}>
      {groups.map((group) => {
        const folded = !!groupFolded[group.id]
        const hasRepo = group.projects.some((p) => gitByPath[p.project.path]?.isRepo)
        return (
          <div key={group.id} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <GroupHeader
              label={group.label}
              folded={folded}
              count={group.projects.length}
              onToggle={() => setGroupFolded((prev) => ({ ...prev, [group.id]: !prev[group.id] }))}
              onNewBranch={
                hasRepo
                  ? () => {
                      const preferred =
                        group.projects.find((p) => p.project.path === activePath)?.project.path ?? group.projects[0]?.project.path
                      if (preferred) onNewBranch(preferred)
                    }
                  : undefined
              }
            />
            {!folded &&
              group.projects.map(({ project, branch }) => (
                <BranchRow
                  key={project.path}
                  project={project}
                  branch={branch}
                  active={project.path === activePath}
                  peek={peek}
                  busy={agentBusy(project.path)}
                  unreadCount={unreadCount(project.path)}
                  usage={memoryByPath?.get(project.path) ?? idleUsage(project.path)}
                  memory={memory}
                  git={gitRailLine(gitStates?.get(project.path))}
                  onOpenChanges={() => onOpenChanges?.(project.path)}
                  onSelect={() => onSelect(project.path)}
                  onClose={() => setClosing({ path: project.path, branch })}
                  onNewChat={() => onNewChat(project.path)}
                  onOpenMemory={memoryHover.open}
                  onLeaveMemory={memoryHover.leave}
                />
              ))}
          </div>
        )
      })}
    </div>
  )

  const slimButton = (size: number, selected: boolean): CSSProperties => ({
    ...noDrag,
    width: size,
    height: size,
    flex: 'none',
    display: 'grid',
    placeItems: 'center',
    border: 0,
    borderRadius: 8,
    padding: 0,
    background: selected ? C.sidebar : 'transparent',
    cursor: 'pointer'
  })

  // One aside whose width animates; the slim rail and the full panel sit stacked inside
  // and cross-fade, so collapsing never swaps elements mid-motion.
  const layer = (visible: boolean): CSSProperties => ({
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
    boxSizing: 'border-box',
    display: 'flex',
    flexDirection: 'column',
    opacity: visible ? 1 : 0,
    visibility: visible ? 'visible' : 'hidden',
    pointerEvents: visible ? 'auto' : 'none',
    transition: visible
      ? `opacity ${FADE_IN_MS}ms ease ${FADE_IN_DELAY_MS}ms, visibility 0s linear 0s`
      : `opacity ${FADE_OUT_MS}ms ease 0s, visibility 0s linear ${FADE_OUT_MS}ms`
  })

  const shellStyle: CSSProperties = {
    boxSizing: 'border-box',
    width: collapsed ? SLIM_WIDTH : PANEL_WIDTH,
    flex: 'none',
    minHeight: 0,
    alignSelf: 'stretch',
    position: 'relative',
    marginTop: CHROME_ROW,
    overflow: 'hidden',
    background: C.app,
    color: C.text,
    fontFamily: UI,
    fontSize: 13,
    WebkitFontSmoothing: 'antialiased',
    ...(peek
      ? {
          position: 'absolute',
          inset: `${CHROME_ROW + 8}px auto 8px 8px`,
          width: PANEL_WIDTH,
          marginTop: 0,
          zIndex: 50,
          borderRadius: 12,
          background: C.sidebar,
          boxShadow: '0 12px 32px #00000080'
        }
      : {})
  }

  /** Collapse and pin: stacked in the slim rail, in a row atop the full panel. */
  const railControls = (vertical: boolean) => (
    <div style={{ flex: 'none', display: 'flex', flexDirection: vertical ? 'column' : 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 4, ...noDrag }}>
      <button
        type="button"
        className="bf-focus bf-icon-btn"
        onClick={toggleCollapsed}
        title={collapsed ? 'Show projects' : 'Hide projects'}
        aria-label={collapsed ? 'Show projects' : 'Hide projects'}
        style={slimButton(28, false)}
      >
        <ToggleIcon color={C.textMuted} />
      </button>
      <button
        type="button"
        className="bf-focus bf-icon-btn"
        onClick={togglePinned}
        title={hoverReveal ? 'Unpin: keep projects open' : 'Pin: collapse projects and show them on hover'}
        aria-label="Pin projects"
        aria-pressed={hoverReveal}
        style={slimButton(28, false)}
      >
        <Pin size={13} strokeWidth={hoverReveal ? 1.6 : 1.2} color={hoverReveal ? C.text : C.textMuted} fill={hoverReveal ? C.text : 'none'} aria-hidden />
      </button>
    </div>
  )

  const aside = (
    <aside aria-label="Projects" className="bf-side-panel" style={shellStyle}>
      <div
        aria-hidden={!slim}
        {...inertWhen(!slim)}
        style={{ ...layer(slim), width: SLIM_WIDTH, alignItems: 'center', justifyContent: 'space-between', padding: '16px 0' }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6, minHeight: 0, overflowY: 'auto' }}>
          {railControls(true)}
          <span style={{ width: 16, height: 1, flex: 'none', background: C.hair }} />
          {groups.map((group, index) => (
            <Fragment key={group.id}>
              {index > 0 && <span style={{ width: 16, height: 1, flex: 'none', background: C.hair }} />}
              {group.projects.map(({ project }) => {
                const busy = agentBusy(project.path)
                const unread = unreadCount(project.path) > 0
                return (
                  <button
                    key={project.path}
                    type="button"
                    className="bf-focus bf-icon-btn"
                    onClick={() => onSelect(project.path)}
                    title={activityTip(project.display, busy, unread)}
                    aria-label={activityTip(project.display, busy, unread)}
                    style={slimButton(28, project.path === activePath)}
                  >
                    <Dot color={DOT_COLOR[activityOf(busy, unread)]} pulse={busy} />
                  </button>
                )
              })}
            </Fragment>
          ))}
        </div>
      </div>
      <div
        aria-hidden={slim}
        {...inertWhen(slim)}
        style={{
          ...layer(!slim),
          width: PANEL_WIDTH,
          justifyContent: 'space-between',
          padding: peek ? '16px 12px' : '20px 12px'
        }}
      >
        <div style={{ flex: '0 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column', gap: 12 }}>
          {railControls(false)}
          {projectGroups}
        </div>
        {!peek && (
          <div style={{ flex: 'none', display: 'flex', flexDirection: 'column', gap: 2, ...noDrag }}>
            {memory && memory.totalFootprint > 0 && <AgentsRow memory={memory} />}
            {remote && <RemoteRow host={remote.host} status={remote.status} onOpen={onOpenRemote} />}
          </div>
        )}
      </div>
      {memory && memoryHover.view && memoryOpen && (
        <MemoryPopover
          title={branchOf(memoryHover.view.path) || memoryOpen.worktree}
          usage={memoryOpen}
          snapshot={memory}
          anchor={memoryHover.view.anchor}
          onClose={memoryHover.close}
          onEnter={memoryHover.cancel}
          onLeave={memoryHover.leave}
        />
      )}
    </aside>
  )

  return (
    <>
      {/* In the window's title row, over the workspace toolbar's drag area. Electron reads drag and no-drag
          areas in page order, not by z-index, so this button goes last in the page: before the toolbar, the
          toolbar's drag area took its clicks. */}
      {titleRow && onOpenProject && createPortal(
        <div style={{ position: 'fixed', top: 0, left: 92, height: CHROME_ROW, zIndex: 31, display: 'flex', alignItems: 'center', ...noDrag }}>
          <IconSlot title="Open project" label="Open project" onClick={onOpenProject}>
            <PlusIcon color={C.faint} />
          </IconSlot>
        </div>,
        titleRow
      )}
      {collapsed ? (
        <div
          onMouseEnter={() => setHover(true)}
          onMouseLeave={() => setHover(false)}
          // A row, so the aside stretches to the full height: its layers are absolute and give it none of its own.
          style={{ position: 'relative', flex: 'none', alignSelf: 'stretch', display: 'flex', width: SLIM_WIDTH, zIndex: peek ? 50 : undefined }}
        >
          {aside}
        </div>
      ) : (
        aside
      )}
      {closing && (
        <CloseProjectDialog
          branch={closing.branch}
          path={closing.path}
          canDelete={!!primary && trimSlashes(primary) !== trimSlashes(closing.path)}
          busy={agentBusy(closing.path)}
          onCancel={() => setClosing(null)}
          onClose={() => {
            setClosing(null)
            onClose(closing.path)
          }}
          onDelete={async (force) => {
            const res = await onDelete(closing.path, force)
            if (res.ok) setClosing(null)
            return res
          }}
        />
      )}
    </>
  )
}
