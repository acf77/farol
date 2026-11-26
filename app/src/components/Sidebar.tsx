import { useId, useMemo, useState, type ReactNode } from 'react'
import type { GitStatus, Pipeline, PipelineNode, StepState } from '@shared/types'
import { topoSort } from '@shared/graph'
import { ago } from '@shared/ago'
import { C, MONO, ELLIPSIS } from '../theme'
import { SIDE_RAIL_WIDTH, sideCardStyle, sidePanelShellStyle, useCollapseRail } from './side-panel'
import type { DetailLog, RunState } from '../types'
import FilesChanged from './FilesChanged'
import TurnPanel from './chat/TurnPanel'
import { ChevronLeft, ChevronRight } from './icons'
import SidebarTabs, { panelId, tabId, type SidebarTab } from './SidebarTabs'
import type { GitRailState } from '../git-rail'

interface Props {
  pipelines: Pipeline[]
  /** Runs for the branch currently checked out, keyed by pipeline id. */
  runs: Record<string, RunState>
  logs: DetailLog[]
  /** Working-tree status for the Files changed section. */
  gitStatus: GitStatus | null
  /** Open a changed file in the Code pane. */
  onOpenFile: (path: string) => void
  selected: Pipeline | null
  onSelect: (id: string) => void
  onNew: () => void
  onRun: (id: string) => void
  onStop: (id: string) => void
  onEdit: (p: Pipeline) => void
  onDelete: (id: string) => void
  /** Hand the failed run to Chat. */
  onFix: (id: string) => void
  onOpenTerminal: () => void
  collapsed: boolean
  onSetCollapsed: (collapsed: boolean) => void
  /** The open chat, for its turn checkpoints; null when there is none. */
  turns: { taskId: string; cwd: string; busy: boolean } | null
  /** Which tab of the column shows. */
  tab: SidebarTab
  onTab: (tab: SidebarTab) => void
  /** The Changes tab's body; with none (not a repository) the column has no tabs. */
  changes?: ReactNode
  /** Counts for the Changes tab's badge. */
  git?: GitRailState | null
}

const PIPELINE_PANEL_WIDTH = 300
/** The Output section shows this many of the newest log lines. */
const OUTPUT_LINES = 6

type PipelineStatus = 'idle' | 'running' | 'pass' | 'fail' | 'cancelled'

function statusOf(run: RunState | undefined): PipelineStatus {
  return run?.status ?? 'idle'
}

/** The design's status swatch: violet while running, mint when passed, red, hollow or muted. */
function dotColor(status: PipelineStatus | StepState | undefined): string {
  if (status === 'running') return C.accent
  if (status === 'pass') return C.green
  if (status === 'fail') return C.red
  if (status === 'cancelled') return C.faint
  return '#F0F0EC40'
}

function nodesOf(pipeline: Pipeline): PipelineNode[] {
  return topoSort(pipeline.nodes) ?? pipeline.nodes
}

/** What the second line of a row says, in the muted text colour; "required" trails settled states. */
function subLine(pipeline: Pipeline, run: RunState | undefined): string {
  const nodes = nodesOf(pipeline)
  const status = statusOf(run)
  const required = pipeline.mandatory ? ' · required' : ''
  if (!run || status === 'idle') return `Not run on this branch${required}`
  if (status === 'running') {
    const index = Math.max(0, nodes.findIndex((n) => run.stepResults[n.id] === 'running'))
    return `Running step ${index + 1} of ${nodes.length} · ${nodes[index]?.name ?? ''}`
  }
  if (status === 'pass') return `Passed ${ago(run.startedAt)}${required}`
  if (status === 'fail') return `Failed ${ago(run.startedAt)}${required}`
  const done = nodes.filter((n) => run.stepResults[n.id] === 'pass').length
  return `Cancelled at ${done}/${nodes.length} · ${ago(run.startedAt)}${required}`
}

/** The 16px status glyph Paper draws with a 1.25 stroke. */
function StatusGlyph({ status }: { status: PipelineStatus }) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      aria-hidden
      style={{ display: 'block', ...(status === 'running' ? { animation: 'bfspin 1.1s linear infinite' } : {}) }}
    >
      {status === 'pass' && <path d="M3.5 8.5l3 3 6-7" fill="none" stroke={C.green} strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" />}
      {status === 'fail' && <path d="M4.5 4.5l7 7M11.5 4.5l-7 7" fill="none" stroke={C.red} strokeWidth="1.25" strokeLinecap="round" />}
      {status === 'cancelled' && <path d="M4.5 8h7" fill="none" stroke={C.faint} strokeWidth="1.25" strokeLinecap="round" />}
      {status === 'idle' && <circle cx="8" cy="8" r="5" fill="none" stroke={C.faint} strokeWidth="1.25" />}
      {status === 'running' && (
        <>
          <circle cx="8" cy="8" r="5" fill="none" stroke="#CFB8FF40" strokeWidth="1.25" />
          <path d="M8 3a5 5 0 0 1 5 5" fill="none" stroke={C.accent} strokeWidth="1.25" strokeLinecap="round" />
        </>
      )}
    </svg>
  )
}

/** The run/stop control: the status glyph in a 16 by 20 cell. */
function StatusButton({ name, status, onRun, onStop }: { name: string; status: PipelineStatus; onRun: () => void; onStop: () => void }) {
  const running = status === 'running'
  return (
    <button
      type="button"
      className="bf-focus"
      onClick={(e) => {
        e.stopPropagation()
        if (running) onStop()
        else onRun()
      }}
      title={running ? 'Stop' : 'Run'}
      aria-label={`${running ? 'Stop' : 'Run'} ${name}`}
      style={{ width: 16, height: 20, flex: 'none', display: 'grid', placeItems: 'center', border: 0, borderRadius: 4, background: 'transparent', cursor: 'pointer', padding: 0 }}
    >
      <StatusGlyph status={status} />
    </button>
  )
}

function CollapsedRail({
  shellStyle,
  pipelines,
  runs,
  onSetCollapsed,
  onSelect,
  setExpanded,
  onShowPipelines
}: {
  shellStyle: React.CSSProperties
  pipelines: Pipeline[]
  runs: Record<string, RunState>
  onSetCollapsed: (collapsed: boolean) => void
  onSelect: (id: string) => void
  setExpanded: (id: string) => void
  onShowPipelines: () => void
}) {
  return (
    <div className="bf-side-panel" style={{ ...shellStyle, padding: 8 }}>
    <div style={{ ...sideCardStyle, flex: 'none', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 14, padding: '12px 0' }}>
      <button
        type="button"
        className="bf-focus bf-icon-btn"
        onClick={() => onSetCollapsed(false)}
        title="Show pipelines"
        aria-label="Show pipelines"
        style={railButton}
      >
        <ChevronLeft size={10} color={C.textMuted} />
      </button>
      {pipelines.map((p) => {
        const status = statusOf(runs[p.id])
        const hollow = status === 'idle' || status === 'cancelled'
        return (
          <button
            key={p.id}
            type="button"
            className="bf-focus bf-icon-btn"
            onClick={() => {
              onSelect(p.id)
              setExpanded(p.id)
              onShowPipelines()
              onSetCollapsed(false)
            }}
            title={p.name}
            aria-label={`${p.name}: ${status === 'idle' ? 'not run' : status}`}
            style={railButton}
          >
            <span
              style={{
                width: 9,
                height: 9,
                borderRadius: '50%',
                background: hollow ? 'transparent' : dotColor(status),
                border: hollow ? `1.5px solid ${C.faint}` : 'none',
                animation: status === 'running' ? 'bfpulse 1.1s ease-in-out infinite' : 'none'
              }}
            />
          </button>
        )
      })}
    </div>
    </div>
  )
}

const railButton: React.CSSProperties = {
  width: 28,
  height: 28,
  display: 'grid',
  placeItems: 'center',
  border: 0,
  borderRadius: 7,
  background: 'transparent',
  cursor: 'pointer',
  padding: 0
}

function StepRow({ node, state }: { node: PipelineNode; state: StepState | undefined }) {
  const pending = !state || state === 'pending' || state === 'skip'
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, minHeight: 24 }}>
      <span style={{ width: 6, height: 6, flex: 'none', borderRadius: 3, background: dotColor(state) }} />
      <span title={node.cmd} style={{ flex: 1, minWidth: 0, fontSize: 13, lineHeight: '20px', color: pending ? C.faint : C.text, ...ELLIPSIS }}>
        {node.name}
      </span>
      <span style={{ flex: 'none', fontFamily: MONO, fontSize: 11, lineHeight: '16px', color: C.faint }}>
        {state === 'running' ? 'running' : state === 'skip' ? 'skipped' : ''}
      </span>
    </div>
  )
}

const textAction: React.CSSProperties = {
  padding: 0,
  border: 'none',
  background: 'transparent',
  fontFamily: 'inherit',
  fontSize: 13,
  lineHeight: '20px',
  cursor: 'pointer'
}

function PipelineRow({
  pipeline,
  run,
  isExp,
  onSelect,
  onToggleExpand,
  onRun,
  onStop,
  onFix,
  onEdit,
  onContextMenu
}: {
  pipeline: Pipeline
  run: RunState | undefined
  isExp: boolean
  onSelect: () => void
  onToggleExpand: () => void
  onRun: () => void
  onStop: () => void
  onFix: () => void
  onEdit: () => void
  onContextMenu: (e: React.MouseEvent) => void
}) {
  const status = statusOf(run)
  const running = status === 'running'
  const nodes = useMemo(() => nodesOf(pipeline), [pipeline])
  const settled = status === 'pass' || status === 'fail' || running
  const toggle = (): void => {
    onSelect()
    onToggleExpand()
  }

  return (
    <div onContextMenu={onContextMenu} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div
        role="button"
        tabIndex={0}
        aria-expanded={isExp}
        className="bf-focus"
        onClick={toggle}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' && e.key !== ' ') return
          e.preventDefault()
          toggle()
        }}
        style={{ display: 'flex', gap: 14, borderRadius: 4, cursor: 'pointer' }}
      >
        <StatusButton name={pipeline.name} status={status} onRun={onRun} onStop={onStop} />
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2, flex: 1, minWidth: 0 }}>
          <span title={pipeline.name} style={{ fontSize: 14, lineHeight: '20px', fontWeight: settled ? 500 : 400, color: settled ? C.text : C.textMuted, ...ELLIPSIS }}>
            {pipeline.name}
          </span>
          <span style={{ fontSize: 13, lineHeight: '20px', fontWeight: 300, color: C.textMuted, ...ELLIPSIS }}>{subLine(pipeline, run)}</span>
        </div>
      </div>

      {isExp && (
        <div style={{ paddingLeft: 30, display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', flexDirection: 'column' }}>
            {nodes.map((n) => (
              <StepRow key={n.id} node={n} state={run?.stepResults[n.id]} />
            ))}
          </div>
          <div style={{ display: 'flex', gap: 16 }}>
            <button type="button" className="bf-focus bf-chat-text-btn" onClick={running ? onStop : onRun} style={{ ...textAction, color: C.text }}>
              {running ? 'Stop' : status === 'idle' ? 'Run' : 'Run again'}
            </button>
            {status === 'fail' && (
              <button type="button" className="bf-focus" onClick={onFix} style={{ ...textAction, color: C.accent }}>
                Fix in Chat
              </button>
            )}
            <button type="button" className="bf-focus bf-chat-text-btn" onClick={onEdit} style={{ ...textAction, color: C.textMuted }}>
              Edit
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

const SECTION_LABEL: React.CSSProperties = {
  fontSize: 11,
  lineHeight: '16px',
  fontWeight: 500,
  letterSpacing: '0.06em',
  textTransform: 'uppercase',
  color: C.faint
}

/** The newest log lines of the selected pipeline, always in view under the list. */
function OutputSection({ name, logs, onOpenTerminal }: { name: string; logs: DetailLog[]; onOpenTerminal: () => void }) {
  return (
    <section aria-label="Output" style={{ flex: 'none', display: 'flex', flexDirection: 'column', gap: 14, minWidth: 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <span style={{ ...SECTION_LABEL, ...ELLIPSIS }}>Output · {name}</span>
        <button type="button" className="bf-focus bf-chat-text-btn" onClick={onOpenTerminal} style={{ ...textAction, flex: 'none', color: C.textMuted }}>
          Open in terminal
        </button>
      </div>
      <div role="log" style={{ display: 'flex', flexDirection: 'column' }}>
        {logs.slice(-OUTPUT_LINES).map((l, i) => (
          <div key={i} title={l.t} style={{ fontFamily: MONO, fontSize: 12, lineHeight: '22px', color: l.color, overflowWrap: 'anywhere' }}>
            {l.text}
          </div>
        ))}
      </div>
    </section>
  )
}

function PipelineContextMenu({
  menu,
  pipelines,
  onEdit,
  onDelete,
  onClose
}: {
  menu: { id: string; x: number; y: number }
  pipelines: Pipeline[]
  onEdit: (p: Pipeline) => void
  onDelete: (id: string) => void
  onClose: () => void
}) {
  return (
    <>
      <div aria-hidden onClick={onClose} style={{ position: 'fixed', inset: 0, zIndex: 60 }} />
      <div
        role="menu"
        style={{
          position: 'fixed',
          left: Math.min(menu.x, window.innerWidth - 170),
          top: Math.min(menu.y, window.innerHeight - 90),
          zIndex: 61,
          width: 160,
          background: C.panel,
          borderRadius: 8,
          boxShadow: '0 8px 24px #00000059',
          padding: 6
        }}
      >
        <button
          type="button"
          role="menuitem"
          className="bf-focus bf-menu-item"
          onClick={() => {
            const p = pipelines.find((x) => x.id === menu.id)
            onClose()
            if (p) onEdit(p)
          }}
          style={{ display: 'block', width: '100%', textAlign: 'left', border: 'none', background: 'transparent', color: C.text }}
        >
          Edit pipeline…
        </button>
        <button
          type="button"
          role="menuitem"
          className="bf-focus bf-menu-item"
          onClick={() => {
            onClose()
            onDelete(menu.id)
          }}
          style={{ display: 'block', width: '100%', textAlign: 'left', border: 'none', background: 'transparent', color: C.red }}
        >
          Delete pipeline
        </button>
      </div>
    </>
  )
}

/** The Changes tab's body. It stays mounted while Pipelines shows, so the pane keeps its view and drafts. */
function ChangesPanel({ show, idPrefix, children }: { show: boolean; idPrefix: string; children: ReactNode }) {
  return (
    <div
      id={panelId(idPrefix, 'changes')}
      role="tabpanel"
      aria-labelledby={tabId(idPrefix, 'changes')}
      hidden={!show}
      style={{ width: PIPELINE_PANEL_WIDTH - 1, boxSizing: 'border-box', flex: 1, minHeight: 0, display: show ? 'flex' : 'none', flexDirection: 'column' }}
    >
      {children}
    </div>
  )
}

/** The scrolling Pipelines body; a tab panel once the column has tabs, hidden while Changes shows. */
function pipelinesPanel(idPrefix: string, tabbed: boolean, hidden: boolean): React.HTMLAttributes<HTMLDivElement> {
  return {
    id: panelId(idPrefix, 'pipelines'),
    ...(tabbed ? { role: 'tabpanel', 'aria-labelledby': tabId(idPrefix, 'pipelines') } : {}),
    style: { width: PIPELINE_PANEL_WIDTH - 1, boxSizing: 'border-box', flex: 1, minHeight: 0, overflowY: 'auto', padding: '20px 24px 24px', display: hidden ? 'none' : 'flex', flexDirection: 'column', gap: 32 }
  }
}

export default function Sidebar({
  pipelines,
  runs,
  logs,
  gitStatus,
  onOpenFile,
  selected,
  onSelect,
  onNew,
  onRun,
  onStop,
  onEdit,
  onDelete,
  onFix,
  onOpenTerminal,
  collapsed,
  onSetCollapsed,
  turns,
  tab,
  onTab,
  changes,
  git
}: Props) {
  const idPrefix = useId()
  const [expanded, setExpanded] = useState<string | null>(selected?.id ?? null)
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null)
  const { showRail, onWidthTransitionEnd } = useCollapseRail(collapsed)
  const shellStyle = sidePanelShellStyle(collapsed, { panelWidth: PIPELINE_PANEL_WIDTH, railWidth: SIDE_RAIL_WIDTH + 16, edge: 'left' })
  const required = pipelines.filter((p) => p.mandatory && p.nodes.length)
  const canRunRequired = required.some((p) => runs[p.id]?.status !== 'running')
  const showChanges = !!changes && tab === 'changes'

  if (showRail) {
    return (
      <CollapsedRail
        shellStyle={shellStyle}
        pipelines={pipelines}
        runs={runs}
        onSetCollapsed={onSetCollapsed}
        onSelect={onSelect}
        setExpanded={setExpanded}
        onShowPipelines={() => onTab('pipelines')}
      />
    )
  }

  return (
    <div className="bf-side-panel" style={shellStyle} onTransitionEnd={onWidthTransitionEnd}>
      {changes && (
        <>
          <SidebarTabs tab={tab} onTab={onTab} git={git} idPrefix={idPrefix} />
          <ChangesPanel show={showChanges} idPrefix={idPrefix}>{changes}</ChangesPanel>
        </>
      )}
      <div {...pipelinesPanel(idPrefix, !!changes, showChanges)}>
        <section aria-label="Pipelines" style={{ flex: '1 0 auto', display: 'flex', flexDirection: 'column', gap: 24, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: changes ? 'flex-end' : 'space-between', height: 28, flex: 'none' }}>
            {!changes && <span style={SECTION_LABEL}>Pipelines</span>}
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <button
                type="button"
                className="bf-focus bf-chat-text-btn"
                disabled={!canRunRequired}
                onClick={() => required.filter((p) => runs[p.id]?.status !== 'running').forEach((p) => onRun(p.id))}
                title="Run required pipelines"
                style={{ ...textAction, color: C.textMuted, cursor: canRunRequired ? 'pointer' : 'default', opacity: canRunRequired ? 1 : 0.4 }}
              >
                Run required
              </button>
              <button type="button" className="bf-focus bf-chat-text-btn" onClick={onNew} title="New pipeline" aria-label="New pipeline" style={{ ...headerButton, fontSize: 16 }}>
                +
              </button>
              <button type="button" className="bf-focus bf-chat-text-btn" onClick={() => onSetCollapsed(true)} title="Collapse" aria-label="Collapse pipelines panel" style={headerButton}>
                <ChevronRight size={12} />
              </button>
            </div>
          </div>
          {pipelines.map((p) => (
            <PipelineRow
              key={p.id}
              pipeline={p}
              run={runs[p.id]}
              isExp={p.id === expanded}
              onSelect={() => onSelect(p.id)}
              onToggleExpand={() => setExpanded((cur) => (cur === p.id ? null : p.id))}
              onRun={() => onRun(p.id)}
              onStop={() => onStop(p.id)}
              onFix={() => onFix(p.id)}
              onEdit={() => onEdit(p)}
              onContextMenu={(e) => {
                e.preventDefault()
                setMenu({ id: p.id, x: e.clientX, y: e.clientY })
              }}
            />
          ))}
          {!pipelines.length && (
            <span style={{ fontSize: 13, lineHeight: '20px', fontWeight: 300, color: C.textMuted }}>No pipelines yet. Use + to create one.</span>
          )}
        </section>

        <FilesChanged status={gitStatus} onOpen={onOpenFile} />

        {turns && <TurnPanel taskId={turns.taskId} cwd={turns.cwd} busy={turns.busy} />}

        {selected && logs.length > 0 && <OutputSection name={selected.name} logs={logs} onOpenTerminal={onOpenTerminal} />}
      </div>

      {menu && (
        <PipelineContextMenu
          menu={menu}
          pipelines={pipelines}
          onEdit={onEdit}
          onDelete={onDelete}
          onClose={() => setMenu(null)}
        />
      )}
    </div>
  )
}

const headerButton: React.CSSProperties = {
  width: 20,
  height: 20,
  flex: 'none',
  display: 'grid',
  placeItems: 'center',
  padding: 0,
  border: 0,
  background: 'transparent',
  color: C.faint,
  cursor: 'pointer'
}
