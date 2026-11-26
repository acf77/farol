import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import type { AppSettings, PipelineNode, StepType } from '@shared/types'
import { aiSelectionLabel, normalizeAi } from '@shared/types'
import { gitSummary } from '@shared/git-step'
import { newPipelineNode, nodeGate, parallelAsClashIds, topoSort } from '@shared/graph'
import { C, MONO, UI, ELLIPSIS } from '../theme'
import { SparkIcon } from './editor-ui'
import type { EditorState } from '../types'
import {
  NodeColumn,
  SettingsPopover,
  TitleBar,
  problemCount
} from './pipeline-editor-panels'

interface Props {
  editor: EditorState
  settings?: AppSettings
  keyboardEnabled: boolean
  onChange: Dispatch<SetStateAction<EditorState | null>>
  onCancel: () => void
  onSave: () => void
}

const NODE_W = 380
/** Card height: header row, code preview, and an optional gate/output chip row. */
const nodeHeight = (n: PipelineNode): number =>
  60 + 42 + (nodeGate(n) || n.as ? 27 : 0)
/**
 * Ports are 10px circles, too small to be found by a tooltip alone, so they
 * grow while their node is hovered (DESIGN.md, Pipeline Editor). Transform
 * only — scaling the width would move the wire anchors.
 */
const PORT_GROW = 1.5
const PORT_MOTION = 'transform 160ms cubic-bezier(0.22,1,0.36,1)'

function wouldCycle(nodes: PipelineNode[], childId: string, parentId: string): boolean {
  if (childId === parentId) return true
  const next = nodes.map((n) =>
    n.id === childId ? { ...n, after: [...new Set([...n.after, parentId])] } : n
  )
  return topoSort(next) === null
}

export default function PipelineCanvas({
  editor,
  settings,
  keyboardEnabled,
  onChange,
  onCancel,
  onSave
}: Props) {
  const [sel, setSel] = useState<string | null>(editor.nodes[0]?.id ?? null)
  const [selEdge, setSelEdge] = useState<{ from: string; to: string } | null>(null)
  const [cam, setCam] = useState({ x: 48, y: 36, z: 1 })
  const [link, setLink] = useState<{ from: string; x: number; y: number } | null>(null)
  const [hover, setHover] = useState<string | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const wrapRef = useRef<HTMLDivElement>(null)
  const titleRef = useRef<HTMLDivElement>(null)
  const space = useRef(false)
  const pan = useRef<{ x: number; y: number; cx: number; cy: number } | null>(null)
  const drag = useRef<{ id: string; dx: number; dy: number } | null>(null)
  const skipClick = useRef(false)
  const pendingInsert = useRef<string | null>(null)

  const updateEditor = useCallback(
    (update: (current: EditorState) => EditorState) =>
      onChange((current) => (current ? update(current) : current)),
    [onChange]
  )

  const patch = (id: string, next: Partial<PipelineNode>): void =>
    updateEditor((current) => ({
      ...current,
      nodes: current.nodes.map((n) => {
        if (n.id !== id) return n
        const merged = { ...n, ...next }
        if (merged.type !== 'shell') return merged
        // Strip AI-only fields when switching to shell.
        const shell: PipelineNode = {
          id: merged.id,
          name: merged.name,
          type: 'shell',
          cmd: merged.cmd,
          after: merged.after,
          gate: merged.gate,
          x: merged.x,
          y: merged.y
        }
        if (merged.as) shell.as = merged.as
        return shell
      })
    }))

  const addNode = (type: StepType): void => {
    updateEditor((current) => {
      const node = newPipelineNode(current.nodes, type)
      pendingInsert.current = node.id
      return { ...current, nodes: [...current.nodes, node] }
    })
    setSelEdge(null)
  }

  const removeNode = useCallback(
    (id: string): void => {
      updateEditor((current) => {
        const nodes = current.nodes
          .filter((n) => n.id !== id)
          .map((n) => ({ ...n, after: n.after.filter((a) => a !== id) }))
        setSel(nodes[0]?.id ?? null)
        return { ...current, nodes }
      })
      setSelEdge(null)
    },
    [updateEditor]
  )

  const connect = (from: string, to: string): void => {
    const child = editor.nodes.find((n) => n.id === to)
    if (!child || wouldCycle(editor.nodes, to, from)) return
    patch(to, { after: [...new Set([...child.after, from])] })
    setSelEdge(null)
  }

  const disconnect = useCallback(
    (from: string, to: string): void => {
      updateEditor((current) => ({
        ...current,
        nodes: current.nodes.map((n) =>
          n.id === to ? { ...n, after: n.after.filter((a) => a !== from) } : n
        )
      }))
      setSelEdge(null)
    },
    [updateEditor]
  )

  useEffect(() => {
    const id = pendingInsert.current
    const node = id ? editor.nodes.find((current) => current.id === id) : undefined
    if (!node || !wrapRef.current) return
    pendingInsert.current = null
    setSel(id)
    setCam((current) => ({
      ...current,
      x: (wrapRef.current!.clientWidth - NODE_W * current.z) / 2 - node.x * current.z,
      y: (wrapRef.current!.clientHeight - nodeHeight(node) * current.z) / 2 - node.y * current.z
    }))
  }, [editor.nodes])

  const toWorld = useCallback(
    (clientX: number, clientY: number): { x: number; y: number } => {
      const box = wrapRef.current?.getBoundingClientRect()
      if (!box) return { x: 0, y: 0 }
      return { x: (clientX - box.left - cam.x) / cam.z, y: (clientY - box.top - cam.y) / cam.z }
    },
    [cam]
  )

  useEffect(() => {
    if (!keyboardEnabled) return
    const typing = (e: KeyboardEvent): boolean => {
      const t = e.target as HTMLElement
      return t.tagName === 'INPUT' || t.tagName === 'TEXTAREA'
    }
    const down = (e: KeyboardEvent): void => {
      if (e.defaultPrevented) return
      if (e.code === 'Space' && !typing(e)) space.current = true
      if (e.key === 'Backspace' || e.key === 'Delete') {
        if (typing(e)) return
        if (selEdge) {
          e.preventDefault()
          disconnect(selEdge.from, selEdge.to)
          return
        }
        if (sel && editor.nodes.length > 1) {
          e.preventDefault()
          removeNode(sel)
        }
      }
      if (e.key === 'Escape') {
        if (typing(e)) return
        if (settingsOpen) {
          setSettingsOpen(false)
          return
        }
        if (selEdge) {
          setSelEdge(null)
          return
        }
        onCancel()
      }
    }
    const up = (e: KeyboardEvent): void => {
      if (e.code === 'Space') space.current = false
    }
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    return () => {
      space.current = false
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
    }
  }, [keyboardEnabled, sel, selEdge, settingsOpen, editor.nodes.length, onCancel, removeNode, disconnect])

  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const onWheel = (e: WheelEvent): void => {
      e.preventDefault()
      setCam((c) => {
        if (e.ctrlKey || e.metaKey) {
          const next = Math.min(1.8, Math.max(0.4, c.z * (e.deltaY > 0 ? 0.92 : 1.08)))
          return { ...c, z: next }
        }
        return { ...c, x: c.x - e.deltaX, y: c.y - e.deltaY }
      })
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  const selected = editor.nodes.find((n) => n.id === sel) ?? null
  const asClashIds = parallelAsClashIds(editor.nodes)
  const saveBlocked = !editor.name.trim() || !editor.nodes.length || asClashIds.size > 0
  const problems = problemCount(editor, asClashIds.size)
  const clashTooltip = asClashIds.size ? 'Resolve duplicate output names before saving' : undefined

  const order = topoSort(editor.nodes) ?? editor.nodes
  const numOf = (id: string): number => order.findIndex((n) => n.id === id) + 1
  const selectedPos = selected ? numOf(selected.id) : 0
  const toggleSettings = (): void => setSettingsOpen((o) => !o)

  return (
    <div
      role="dialog"
      aria-label="Pipeline editor"
      style={{
        flex: 1,
        minHeight: 0,
        width: '100%',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        // Opaque full-page surface.
        background: BG,
        color: C.text,
        fontFamily: UI,
        fontSize: 13,
        overflow: 'hidden',
        userSelect: 'none',
        position: 'relative'
      }}
    >
      <div ref={titleRef}>
        <TitleBar
          editor={editor}
          settingsOpen={settingsOpen}
          onOpenSettings={() => setSettingsOpen(true)}
          onToggleSettings={toggleSettings}
          onNameChange={(name) => updateEditor((current) => ({ ...current, name }))}
        />
      </div>
      <SettingsPopover
        open={settingsOpen}
        editor={editor}
        updateEditor={updateEditor}
        onClose={() => setSettingsOpen(false)}
        anchorRef={titleRef}
      />

      <div style={{ flex: 1, minHeight: 0, display: 'flex' }}>
        <div
          ref={wrapRef}
          onMouseDown={(e) => {
            if (e.button === 1 || space.current) {
              pan.current = { x: e.clientX, y: e.clientY, cx: cam.x, cy: cam.y }
            }
          }}
          onMouseMove={(e) => {
            if (pan.current) {
              skipClick.current = true
              setCam({
                x: pan.current.cx + (e.clientX - pan.current.x),
                y: pan.current.cy + (e.clientY - pan.current.y),
                z: cam.z
              })
            }
            if (drag.current) {
              skipClick.current = true
              const w = toWorld(e.clientX, e.clientY)
              patch(drag.current.id, {
                x: w.x - drag.current.dx,
                y: w.y - drag.current.dy
              })
            }
            if (link) {
              skipClick.current = true
              const w = toWorld(e.clientX, e.clientY)
              setLink({ ...link, x: w.x, y: w.y })
            }
          }}
          onMouseUp={(e) => {
            pan.current = null
            drag.current = null
            if (link) {
              const w = toWorld(e.clientX, e.clientY)
              const hit = editor.nodes.find(
                (n) => w.x >= n.x && w.x <= n.x + NODE_W && w.y >= n.y - 14 && w.y <= n.y + 18
              )
              if (hit && hit.id !== link.from) connect(link.from, hit.id)
              setLink(null)
            }
          }}
          onMouseLeave={() => {
            pan.current = null
            drag.current = null
            setLink(null)
          }}
          onClick={() => {
            if (skipClick.current) {
              skipClick.current = false
              return
            }
            setSel(null)
            setSelEdge(null)
          }}
          style={{
            flex: 1,
            minWidth: 0,
            position: 'relative',
            overflow: 'hidden',
            cursor: space.current ? 'grab' : 'default',
            backgroundColor: C.app,
            backgroundImage: `radial-gradient(${DOT} 1px, transparent 1px)`,
            backgroundSize: `${22 * cam.z}px ${22 * cam.z}px`,
            backgroundPosition: `${cam.x}px ${cam.y}px`,
            // Keep the canvas opaque so the app behind cannot show through.
            isolation: 'isolate'
          }}
        >
          <svg
            style={{
              position: 'absolute',
              inset: 0,
              width: '100%',
              height: '100%',
              overflow: 'visible',
              pointerEvents: 'none'
            }}
          >
            {editor.nodes.flatMap((n) =>
              n.after.map((pid) => {
                const p = editor.nodes.find((x) => x.id === pid)
                if (!p) return null
                const x1 = cam.x + (p.x + NODE_W / 2) * cam.z
                const y1 = cam.y + (p.y + nodeHeight(p)) * cam.z
                const x2 = cam.x + (n.x + NODE_W / 2) * cam.z
                const y2 = cam.y + n.y * cam.z
                const mid = (y1 + y2) / 2
                const d = `M ${x1} ${y1} C ${x1} ${mid}, ${x2} ${mid}, ${x2} ${y2}`
                const on = selEdge?.from === pid && selEdge?.to === n.id
                return (
                  <g key={`${pid}->${n.id}`}>
                    <path
                      d={d}
                      fill="none"
                      stroke="transparent"
                      strokeWidth={Math.max(14, 12 * cam.z)}
                      style={{ cursor: 'pointer', pointerEvents: 'stroke' }}
                      onClick={(e) => {
                        e.stopPropagation()
                        setSel(null)
                        setSelEdge({ from: pid, to: n.id })
                      }}
                    />
                    <path
                      d={d}
                      fill="none"
                      stroke={on ? C.accent : C.border}
                      strokeWidth={on ? 2 : 1}
                      style={{ pointerEvents: 'none' }}
                    />
                  </g>
                )
              })
            )}
            {link &&
              (() => {
                const p = editor.nodes.find((x) => x.id === link.from)
                if (!p) return null
                const x1 = cam.x + (p.x + NODE_W / 2) * cam.z
                const y1 = cam.y + (p.y + nodeHeight(p)) * cam.z
                const x2 = cam.x + link.x * cam.z
                const y2 = cam.y + link.y * cam.z
                return (
                  <path
                    d={`M ${x1} ${y1} L ${x2} ${y2}`}
                    fill="none"
                    stroke={C.accent}
                    strokeWidth={1.5}
                    strokeDasharray="4 3"
                    style={{ pointerEvents: 'none' }}
                  />
                )
              })()}
          </svg>

          {selEdge &&
            (() => {
              const from = editor.nodes.find((x) => x.id === selEdge.from)
              const to = editor.nodes.find((x) => x.id === selEdge.to)
              if (!from || !to) return null
              const mx = cam.x + ((from.x + to.x) / 2 + NODE_W / 2) * cam.z
              const my = cam.y + ((from.y + nodeHeight(from) + to.y) / 2) * cam.z
              return (
                <button
                  type="button"
                  title="Remove connection"
                  onClick={(e) => {
                    e.stopPropagation()
                    disconnect(selEdge.from, selEdge.to)
                  }}
                  style={{
                    position: 'absolute',
                    left: mx - 10,
                    top: my - 10,
                    width: 20,
                    height: 20,
                    padding: 0,
                    borderRadius: '50%',
                    border: `1px solid ${C.border}`,
                    background: C.sidebar,
                    color: C.red,
                    fontSize: 13,
                    lineHeight: '18px',
                    cursor: 'pointer',
                    zIndex: 4
                  }}
                >
                  ×
                </button>
              )
            })()}

          {editor.nodes.map((n) => {
            const on = n.id === sel
            const ai = n.type === 'ai'
            const near = hover === n.id
            const clash = asClashIds.has(n.id)
            const ring = clash ? C.red : on ? C.accent : null
            const gate = nodeGate(n)
            const preview = n.type === 'git' ? gitSummary(n) : n.cmd || (ai ? 'No prompt yet' : 'No command yet')
            return (
              <div
                key={n.id}
                onMouseEnter={() => setHover(n.id)}
                onMouseLeave={() => setHover((h) => (h === n.id ? null : h))}
                onClick={(e) => {
                  e.stopPropagation()
                  setSel(n.id)
                  setSelEdge(null)
                }}
                onMouseDown={(e) => {
                  if (e.button !== 0 || space.current) return
                  e.stopPropagation()
                  const w = toWorld(e.clientX, e.clientY)
                  drag.current = { id: n.id, dx: w.x - n.x, dy: w.y - n.y }
                  setSel(n.id)
                  setSelEdge(null)
                }}
                style={{
                  position: 'absolute',
                  left: cam.x + n.x * cam.z,
                  top: cam.y + n.y * cam.z,
                  width: NODE_W,
                  height: nodeHeight(n),
                  transform: `scale(${cam.z})`,
                  transformOrigin: '0 0',
                  boxSizing: 'border-box',
                  padding: 14,
                  borderRadius: 12,
                  border: `1px solid ${ring ?? 'oklch(1 0 0 / 0.08)'}`,
                  background: C.sidebar,
                  boxShadow: ring
                    ? `0 0 0 3px ${clash ? 'oklch(0.69 0.2 25 / 0.2)' : 'rgba(207, 184, 255, 0.14)'}, 0 8px 24px rgba(0,0,0,.28)`
                    : '0 1px 2px rgba(0,0,0,.25)',
                  transition: 'border-color .12s, box-shadow .12s',
                  cursor: 'grab'
                }}
              >
                <Port edge="top" show={near || on} title="Drop a wire here" onMouseDown={(e) => e.stopPropagation()} />
                <Port
                  edge="bottom"
                  show={near || on}
                  title="Drag to connect"
                  onMouseDown={(e) => {
                    e.stopPropagation()
                    const w = toWorld(e.clientX, e.clientY)
                    setLink({ from: n.id, x: w.x, y: w.y })
                  }}
                />
                <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                  <div
                    style={{
                      width: 30,
                      height: 30,
                      borderRadius: 8,
                      flex: 'none',
                      display: 'grid',
                      placeItems: 'center',
                      background: ai ? AI_TINT : C.panel
                    }}
                  >
                    {ai ? <SparkIcon /> : <ShellIcon />}
                  </div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 13.5, lineHeight: '16px', fontWeight: 600, whiteSpace: 'nowrap', ...ELLIPSIS }}>
                      {n.name || 'Untitled'}
                    </div>
                    <div style={{ fontSize: 11.5, lineHeight: '14px', color: C.faint, marginTop: 2, whiteSpace: 'nowrap', ...ELLIPSIS }}>
                      {ai ? `AI · ${aiSelectionLabel(normalizeAi(n.ai), n.model)}` : 'Shell'}
                    </div>
                  </div>
                  <span style={{ fontFamily: MONO, fontSize: 11, color: C.fainter, flex: 'none' }}>
                    {String(numOf(n.id)).padStart(2, '0')}
                  </span>
                </div>
                <div
                  style={{
                    marginTop: 12,
                    padding: '8px 10px',
                    borderRadius: 7,
                    background: C.app,
                    fontFamily: MONO,
                    fontSize: 11.5,
                    lineHeight: '14px',
                    color: C.textMuted,
                    whiteSpace: 'nowrap',
                    ...ELLIPSIS
                  }}
                >
                  {preview}
                </div>
                {gate || n.as ? (
                  <div style={{ display: 'flex', gap: 6, marginTop: 10, flexWrap: 'wrap' }}>
                    {gate ? (
                      <div style={{ ...chip, display: 'flex', alignItems: 'center', gap: 5, fontSize: 11 }}>
                        <svg width="9" height="9" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden>
                          <rect x="1.5" y="4.5" width="7" height="4.5" rx="1" />
                          <path d="M3 4.5V3a2 2 0 0 1 4 0v1.5" />
                        </svg>
                        <span>Gate</span>
                      </div>
                    ) : null}
                    {n.as ? <div style={{ ...chip, fontFamily: MONO, fontSize: 10.5 }}>{`\${${n.as}}`}</div> : null}
                  </div>
                ) : null}
              </div>
            )
          })}

          <div
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            style={{ position: 'absolute', left: 0, right: 0, bottom: 24, display: 'flex', justifyContent: 'center', gap: 8, zIndex: 5, pointerEvents: 'none' }}
          >
            <button type="button" className="bf-dashed" onClick={() => addNode('shell')} style={addBtn(C.textRow)}>
              <span style={{ fontSize: 14, lineHeight: 1 }}>+</span>
              <span>Shell step</span>
            </button>
            <button type="button" className="bf-dashed" onClick={() => addNode('git')} style={addBtn(C.textRow)}>
              <span style={{ fontSize: 14, lineHeight: 1 }}>+</span>
              <span>Git step</span>
            </button>
            <button type="button" className="bf-dashed" onClick={() => addNode('ai')} style={addBtn(C.purpleSoft)}>
              <span style={{ fontSize: 14, lineHeight: 1 }}>+</span>
              <span>AI step</span>
            </button>
          </div>
        </div>

        <NodeColumn
          editor={editor}
          selected={selected}
          settings={settings}
          position={`Step ${selectedPos} of ${editor.nodes.length}`}
          asClash={selected ? asClashIds.has(selected.id) : false}
          saveBlocked={saveBlocked}
          problems={problems}
          clashTooltip={clashTooltip}
          onPatch={(p) => {
            if (selected) patch(selected.id, p)
          }}
          onDelete={() => {
            if (selected) removeNode(selected.id)
          }}
          onOpenSettings={() => setSettingsOpen(true)}
          onCancel={onCancel}
          onSave={onSave}
        />
      </div>
    </div>
  )
}

/** Measurements and colours below are lifted verbatim from the Pipeline Editor design. */
const BG = 'oklch(0.17 0.006 95)'
const DOT = 'oklch(1 0 0 / 0.07)'
const AI_TINT = 'oklch(0.73 0.16 300 / 0.15)'

const chip: React.CSSProperties = {
  padding: '2px 8px',
  borderRadius: 20,
  background: 'oklch(1 0 0 / 0.05)',
  lineHeight: '13px',
  color: C.textRow
}

const addBtn = (color: string): React.CSSProperties => ({
  display: 'flex',
  alignItems: 'center',
  gap: 7,
  padding: '8px 14px',
  borderRadius: 9,
  border: `1px dashed ${C.border}`,
  background: 'transparent',
  color,
  fontSize: 12.5,
  cursor: 'pointer',
  pointerEvents: 'auto'
})

function Port({
  edge,
  show,
  title,
  onMouseDown
}: {
  edge: 'top' | 'bottom'
  show: boolean
  title: string
  onMouseDown: (e: React.MouseEvent) => void
}) {
  return (
    <div
      onMouseDown={onMouseDown}
      title={title}
      style={{
        position: 'absolute',
        left: '50%',
        [edge]: -6,
        width: 10,
        height: 10,
        marginLeft: -5,
        borderRadius: '50%',
        background: C.accent,
        cursor: 'crosshair',
        zIndex: 2,
        opacity: show ? 1 : 0,
        transform: `scale(${show ? PORT_GROW : 1})`,
        transition: `${PORT_MOTION}, opacity 120ms`
      }}
    />
  )
}

function ShellIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke={C.textSoft} strokeWidth="1.5" aria-hidden>
      <path d="M3.5 5 6.5 8 3.5 11" />
      <path d="M8.5 11.5h4" />
    </svg>
  )
}
