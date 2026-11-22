import { Fragment, useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import type { GitInfo, Project } from '@shared/types'
import { groupOpenProjects } from '@shared/project-groups'
import { usageByRow, type ProcSnapshot, type WorktreeUsage } from '@shared/proc'
import { C, MONO, UI, ELLIPSIS } from '../theme'
import { CHROME_ROW } from './side-panel'
import { MemoryChip, MemoryPopover, memoryFigure, useMemoryHover, useProcSnapshot } from './AgentMemory'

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

function Glyph({ children }: { children: ReactNode }) {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden style={{ display: 'block', flex: 'none' }}>
      {children}
    </svg>
  )
}

function Stroke({ d, color, cap, join }: { d: string; color: string; cap?: boolean; join?: boolean }) {
  return <path d={d} fill="none" stroke={color} strokeWidth="1.1" strokeLinecap={cap ? 'round' : undefined} strokeLinejoin={join ? 'round' : undefined} />
}

const PlusIcon = ({ color }: { color: string }) => (
  <Glyph><Stroke d="M7 3v8M3 7h8" color={color} cap /></Glyph>
)
const CloseIcon = ({ color }: { color: string }) => (
  <Glyph><Stroke d="M3.5 3.5l7 7M10.5 3.5l-7 7" color={color} cap /></Glyph>
)
const EditIcon = ({ color }: { color: string }) => (
  <Glyph>
    <Stroke d="M6.5 2.5H3.5a1 1 0 0 0-1 1v7a1 1 0 0 0 1 1h7a1 1 0 0 0 1-1v-3" color={color} cap />
    <Stroke d="M10.2 2.2l1.6 1.6L7.5 8.1l-2 .4.4-2 4.3-4.3z" color={color} join />
  </Glyph>
)
const ChevronIcon = ({ color }: { color: string }) => (
  <Glyph><Stroke d="M5.5 4l3 3-3 3" color={color} cap join /></Glyph>
)
const ToggleIcon = ({ color }: { color: string }) => (
  <Glyph>
    <rect x="2" y="2.5" width="10" height="9" rx="1.5" fill="none" stroke={color} strokeWidth="1.1" />
    <Stroke d="M5.5 2.5v9" color={color} />
  </Glyph>
)
const PullIcon = () => (
  <Glyph>
    <Stroke d="M11.5 7a4.5 4.5 0 1 1-1.4-3.2" color={C.textMuted} cap />
    <Stroke d="M10.5 1.8v2.4H8.1" color={C.textMuted} cap join />
  </Glyph>
)
const PullSpinner = () => (
  <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden style={{ display: 'block', flex: 'none', animation: 'bfspin 0.8s linear infinite' }}>
    <circle cx="7" cy="7" r="4.5" fill="none" stroke="#CFB8FF40" strokeWidth="1.1" />
    <Stroke d="M7 2.5A4.5 4.5 0 0 1 11.5 7" color={C.accent} cap />
  </svg>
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

const labelStyle: CSSProperties = {
  fontFamily: UI,
  fontSize: 11,
  fontWeight: 500,
  letterSpacing: '0.08em',
  lineHeight: '16px',
  textTransform: 'uppercase',
  color: C.faint
}

function activityTip(display: string, busy: boolean, unread: boolean): string {
  if (busy) return `${display}: work in progress`
  if (unread) return `${display}: unread chat updates`
  return display
}

/** What the second line of a branch row says, when it has one. */
function statusOf(busy: boolean, unread: boolean, usage: WorktreeUsage): { text: string; color: string } | null {
  if (busy) return { text: 'Working', color: C.textMuted }
  if (unread) return { text: 'New replies', color: C.textMuted }
  if (usage.leftoverCount > 0) return { text: `${usage.leftoverCount} left running`, color: C.yellow }
  return null
}

function BranchRow({
  project,
  branch,
  active,
  peek,
  busy,
  unread,
  usage,
  memory,
  onSelect,
  onClose,
  onNewChat,
  onOpenMemory,
  onLeaveMemory
}: {
  project: Project
  branch: string
  active: boolean
  /** The row sits on the floating panel, which is already raised. */
  peek: boolean
  busy: boolean
  unread: boolean
  usage: WorktreeUsage
  memory: ProcSnapshot | null
  onSelect: () => void
  onClose: () => void
  onNewChat: () => void
  onOpenMemory: (path: string, anchor: HTMLElement) => void
  onLeaveMemory: () => void
}) {
  const activity = activityOf(busy, unread)
  const status = statusOf(busy, unread, usage)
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
      style={{
        display: 'flex',
        alignItems: status ? 'flex-start' : 'center',
        gap: 12,
        boxSizing: 'border-box',
        width: '100%',
        minWidth: 0,
        borderRadius: 8,
        cursor: 'pointer',
        background: active ? (peek ? '#F0F0EC14' : C.sidebar) : undefined,
        ...(status ? { padding: '8px 8px 8px 12px' } : { height: 34, padding: '0 8px 0 12px' })
      }}
    >
      <span style={{ width: 8, flex: 'none', display: 'flex', alignItems: 'center', justifyContent: 'center', ...(status ? { height: 20 } : {}) }}>
        <Dot color={DOT_COLOR[activity]} pulse={busy} />
      </span>
      {status ? (
        <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
          <span style={{ display: 'flex', alignItems: 'center', gap: 4, height: 20 }}>
            {name}
            {actions}
          </span>
          <span style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', paddingRight: 4 }}>
            <span style={{ fontSize: 12, lineHeight: '16px', color: status.color }}>{status.text}</span>
            {memory && (
              <MemoryChip
                usage={usage}
                snapshot={memory}
                color={figureColor}
                onOpen={(anchor) => onOpenMemory(project.path, anchor)}
                onLeave={onLeaveMemory}
              />
            )}
          </span>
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

interface GitRowProps {
  anchorRef?: React.RefObject<HTMLButtonElement>
  open?: boolean
  dotColor?: string
  /** "3 changes · 16 ahead". */
  summary?: string
  busy?: boolean
  pulling?: boolean
  pullResult?: { ok: boolean; message: string }
  /** The branch a pull brings forward. */
  branch: string
  onToggle: () => void
  onPull?: () => void
}

/** The summary's first part reads as the state; the rest is detail. */
function splitSummary(summary: string | undefined): { head: string; detail: string[] } {
  const [head = '', ...rest] = (summary ?? '').split(' · ')
  return { head, detail: head === 'Clean' && !rest.length ? ['up to date'] : rest }
}

function SourceControlRow({ anchorRef, open, dotColor, summary, busy, pulling, pullResult, branch, onToggle, onPull }: GitRowProps) {
  const { head, detail } = splitSummary(summary)
  const failed = !pulling && pullResult?.ok === false
  const dot = failed ? C.red : dotColor
  const strong = failed || dotColor === C.red
  const title = failed ? 'Pull failed' : pulling ? `Pulling ${branch}`.trim() : null
  return (
    <div
      className="bf-rail-row"
      data-selected={!!open}
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 2,
        boxSizing: 'border-box',
        width: '100%',
        borderRadius: 8,
        background: open ? C.sidebar : undefined,
        ...(failed ? { padding: '7px 8px 7px 12px' } : { height: 34, justifyContent: 'center', padding: '0 8px 0 12px' })
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, minHeight: 20 }}>
        <button
          ref={anchorRef}
          type="button"
          className="bf-focus"
          onClick={onToggle}
          title="Open Source Control"
          aria-expanded={open}
          style={{ ...noDrag, flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: 12, padding: 0, border: 0, background: 'transparent', font: 'inherit', textAlign: 'left', cursor: 'pointer' }}
        >
          <span style={{ width: 8, flex: 'none', display: 'flex', justifyContent: 'center' }}>{dot && <Dot color={dot} />}</span>
          <span className="bf-rail-name" style={{ flex: 1, minWidth: 0, fontSize: 13, lineHeight: '20px', color: strong ? C.text : C.textMuted, ...ELLIPSIS }}>
            {title ?? (
              <>
                {head || 'Source Control'}
                {detail.length > 0 && <span style={{ color: C.faint }}> · {detail.join(' · ')}</span>}
              </>
            )}
          </span>
        </button>
        {onPull && (
          <IconSlot
            title={pulling ? 'Pulling current branch…' : pullResult?.message || 'Pull current branch'}
            label={pulling ? 'Pulling current branch' : 'Pull and refresh current branch'}
            disabled={busy}
            onClick={onPull}
          >
            {pulling ? <PullSpinner /> : <PullIcon />}
          </IconSlot>
        )}
      </div>
      {failed && <span style={{ paddingLeft: 20, fontSize: 12, fontWeight: 300, lineHeight: '16px', color: C.textMuted }}>{pullResult?.message}</span>}
    </div>
  )
}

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

/* ---------------------------------------------------------------- the rail */

interface Props {
  projects: Project[]
  activePath: string | null
  /** Project paths with active agent or pipeline work. */
  busyPaths?: ReadonlySet<string>
  /** Finished chats with updates the user has not opened yet. */
  unreadPaths?: ReadonlySet<string>
  onSelect: (path: string) => void
  onClose: (path: string) => void
  /** Open a repository as a project. */
  onOpenProject?: () => void
  /** Open the branch/worktree dialog for a project in this repo group. */
  onNewBranch: (projectPath: string) => void
  /** Select this checkout and clear its chat to start fresh. */
  onNewChat: (projectPath: string) => void
  collapsed: boolean
  onSetCollapsed: (collapsed: boolean) => void
  /** Source Control trigger for the active checkout. */
  gitAnchorRef?: React.RefObject<HTMLButtonElement>
  showGit?: boolean
  gitOpen?: boolean
  gitDotColor?: string
  /** "3 changes · 16 ahead". */
  gitSummary?: string
  onGitToggle?: () => void
  gitBusy?: boolean
  gitPulling?: boolean
  gitPullResult?: { ok: boolean; message: string }
  onGitPull?: () => void
}

export default function ProjectRail({
  projects,
  activePath,
  busyPaths,
  unreadPaths,
  onSelect,
  onClose,
  onNewBranch,
  onNewChat,
  collapsed,
  onSetCollapsed,
  gitAnchorRef,
  showGit,
  gitOpen,
  gitDotColor,
  gitSummary,
  onOpenProject,
  onGitToggle,
  gitBusy,
  gitPulling,
  gitPullResult,
  onGitPull
}: Props) {
  const agentBusy = (path: string): boolean => !!busyPaths?.has(path)
  const agentUnread = (path: string): boolean => !!unreadPaths?.has(path)
  const [gitByPath, setGitByPath] = useState<Record<string, GitInfo>>({})
  const [groupFolded, setGroupFolded] = useState<Record<string, boolean>>({})
  const [hover, setHover] = useState(false)
  const memory = useProcSnapshot()
  const memoryHover = useMemoryHover()
  const memoryByPath = useMemo(
    () => (memory ? usageByRow(memory, projects.map((p) => p.path)) : null),
    [memory, projects]
  )
  const memoryOpen = memoryHover.view
    ? (memoryByPath?.get(memoryHover.view.path) ?? memory?.worktrees.find((w) => w.worktree === memoryHover.view?.path))
    : undefined
  /** Hovering the collapsed rail floats the full panel over the workspace. */
  const peek = collapsed && hover
  const slim = collapsed && !peek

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
  const activeBranch = activePath ? branchOf(activePath) : ''

  const toggleCollapsed = (): void => {
    setHover(false)
    onSetCollapsed(!collapsed)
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
                  unread={agentUnread(project.path)}
                  usage={memoryByPath?.get(project.path) ?? idleUsage(project.path)}
                  memory={memory}
                  onSelect={() => onSelect(project.path)}
                  onClose={() => onClose(project.path)}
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

  const aside = (
    <aside aria-label="Projects" className="bf-side-panel" style={shellStyle}>
      <div
        aria-hidden={!slim}
        {...inertWhen(!slim)}
        style={{ ...layer(slim), width: SLIM_WIDTH, alignItems: 'center', justifyContent: 'space-between', padding: '16px 0' }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6, minHeight: 0, overflowY: 'auto' }}>
          <button type="button" className="bf-focus bf-icon-btn" onClick={toggleCollapsed} title="Show projects" aria-label="Show projects" style={slimButton(28, false)}>
            <ToggleIcon color={C.textMuted} />
          </button>
          <span style={{ width: 16, height: 1, flex: 'none', background: C.hair }} />
          {groups.map((group, index) => (
            <Fragment key={group.id}>
              {index > 0 && <span style={{ width: 16, height: 1, flex: 'none', background: C.hair }} />}
              {group.projects.map(({ project }) => {
                const busy = agentBusy(project.path)
                const unread = agentUnread(project.path)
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
        {showGit && onGitToggle && (
          <button
            type="button"
            className="bf-focus bf-icon-btn"
            onClick={onGitToggle}
            title="Open Source Control"
            aria-label="Open Source Control"
            aria-expanded={gitOpen}
            style={slimButton(28, !!gitOpen)}
          >
            {gitDotColor && <Dot color={gitDotColor} />}
          </button>
        )}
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
        {projectGroups}
        {!peek && (
          <div style={{ flex: 'none', display: 'flex', flexDirection: 'column', gap: 2, ...noDrag }}>
            {memory && memory.totalFootprint > 0 && <AgentsRow memory={memory} />}
            {showGit && onGitToggle && (
              <SourceControlRow
                anchorRef={gitAnchorRef}
                open={gitOpen}
                dotColor={gitDotColor}
                summary={gitSummary}
                busy={gitBusy}
                pulling={gitPulling}
                pullResult={gitPullResult}
                branch={activeBranch}
                onToggle={onGitToggle}
                onPull={onGitPull}
              />
            )}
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
      <div style={{ position: 'fixed', top: 0, left: 92, height: CHROME_ROW, zIndex: 31, display: 'flex', alignItems: 'center', gap: 8, ...noDrag }}>
        <IconSlot
          title={collapsed ? 'Show projects' : 'Hide projects'}
          label={collapsed ? 'Show projects' : 'Hide projects'}
          onClick={toggleCollapsed}
        >
          <ToggleIcon color={C.faint} />
        </IconSlot>
        {onOpenProject && (
          <IconSlot title="Open project" label="Open project" onClick={onOpenProject}>
            <PlusIcon color={C.faint} />
          </IconSlot>
        )}
      </div>
      {collapsed ? (
        <div
          onMouseEnter={() => setHover(true)}
          onMouseLeave={() => setHover(false)}
          style={{ position: 'relative', flex: 'none', alignSelf: 'stretch', display: 'flex', flexDirection: 'column', width: SLIM_WIDTH, zIndex: peek ? 50 : undefined }}
        >
          {aside}
        </div>
      ) : (
        aside
      )}
    </>
  )
}
