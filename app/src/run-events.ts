import type { Dispatch, SetStateAction } from 'react'
import type { AppSettings, Pipeline, PipelineNode, RunEvent, RunOrigin, StepState } from '@shared/types'
import { topoSort } from '@shared/graph'
import { clearIndent, ensureNewline, setIndent, trimTo, write, writeLine } from './ansi'
import { fmtDuration } from './pipeline-chat'
import { bindRunStart, runOutcomeLabel } from './run-slot'
import { C, seg } from './theme'
import type { Pane, RunPane, RunState, RunsByBranch, Tab } from './types'
import { runLogTab } from './workspace-tabs'

const MAX_LINES = 5000

/** Managed Chat and MCP runs share agent semantics — not manual UI runs. */
function isAgentRun(origin: RunOrigin): boolean {
  return origin === 'agent' || origin === 'managed-agent'
}

/** Prefix streamed run lines so interleaved parallel output stays readable. */
function nodeLogPrefix(name: string): string {
  const label = name.trim() || 'step'
  return `${label.length > 18 ? `${label.slice(0, 17)}…` : label} │ `
}

export function fmtTime(epoch: number): string {
  return new Date(epoch).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
}

/** `HH:MM:SS`, the stamp the pipelines rail puts beside each log line. */
export function clockStamp(): string {
  const d = new Date()
  return [d.getHours(), d.getMinutes(), d.getSeconds()]
    .map((n) => String(n).padStart(2, '0'))
    .join(':')
}

type LastRunOut = { paneId: string; nodeId: string } | null

export interface RunEventHandlerDeps {
  localPipelineId: (runtimeId: string) => string | null
  pipelines: Pipeline[]
  lastRunOut: { current: LastRunOut }
  patchPane: (paneId: string, fn: (p: Pane) => Pane) => void
  patchTab: (tabId: string, fn: (t: Tab) => Tab) => void
  pushLog: (text: string, color: string) => void
  setRuns: Dispatch<SetStateAction<RunsByBranch>>
  setTabs: Dispatch<SetStateAction<Tab[]>>
  setSelId: Dispatch<SetStateAction<string | null>>
  settingsRef: { current: AppSettings }
  tabsRef: { current: Tab[] }
  sendToAgentRef: { current: (branch: string, cwd: string) => void }
}

interface RunEventCtx {
  pipelineId: string
  branch: string
  tabId: string
  paneId: string
  pipeline: Pipeline
  nodes: PipelineNode[]
  byId: Map<string, PipelineNode>
  total: number
  deps: RunEventHandlerDeps
  term: (fn: (pane: RunPane) => RunPane) => void
  patchRun: (fn: (r: RunState) => RunState) => void
  stepAt: (nodeId: string, v: StepState) => void
}

function handleRunStart(ctx: RunEventCtx, e: Extract<RunEvent, { kind: 'start' }>): void {
  const { pipelineId, branch, tabId, pipeline: p, nodes, total, deps, term } = ctx
  deps.lastRunOut.current = null
  deps.setTabs((prev) => {
    const fresh = runLogTab(p, pipelineId, branch, e.cwd)
    return prev.some((tab) => tab.id === tabId)
      ? prev.map((tab) => tab.id === tabId ? fresh : tab)
      : [...prev, fresh]
  })
  deps.setSelId(pipelineId)
  deps.setRuns((prev) => bindRunStart(prev, pipelineId, branch, e, nodes))
  deps.patchTab(tabId, (t) => ({ ...t, status: 'running' }))
  term((pane) => ({
    ...pane,
    term: writeLine(
      writeLine(
        writeLine(
          ensureNewline(pane.term),
          `▶ ${p.name} — ${total} step${total === 1 ? '' : 's'}`,
          seg('head')
        ),
        `  branch ${branch} · ${new Date().toLocaleTimeString()}`,
        seg('dim')
      ),
      '',
      {}
    )
  }))
}

function handleRunStepStart(ctx: RunEventCtx, e: Extract<RunEvent, { kind: 'step-start' }>): void {
  const { byId, total, deps, term, stepAt } = ctx
  deps.lastRunOut.current = null
  const name = byId.get(e.nodeId)?.name || e.nodeId
  stepAt(e.nodeId, 'running')
  deps.pushLog(`Starting step: ${name}`, C.textMuted)
  term((pane) => ({
    ...pane,
    term: writeLine(ensureNewline(clearIndent(pane.term)), `[${e.index + 1}/${total}] ${name}`, seg('step'))
  }))
}

function handleRunOutput(ctx: RunEventCtx, e: Extract<RunEvent, { kind: 'output' }>): void {
  const { paneId, byId, deps, term } = ctx
  const name = byId.get(e.nodeId)?.name || e.nodeId
  const prefix = nodeLogPrefix(name)
  const switched =
    deps.lastRunOut.current?.paneId !== paneId || deps.lastRunOut.current?.nodeId !== e.nodeId
  deps.lastRunOut.current = { paneId, nodeId: e.nodeId }
  term((pane) => {
    const t = switched ? setIndent(ensureNewline(clearIndent(pane.term)), prefix) : pane.term
    return { ...pane, term: trimTo(write(t, e.chunk), MAX_LINES) }
  })
}

function stepEndState(e: Extract<RunEvent, { kind: 'step-end' }>): StepState {
  if (e.skipped) return 'skip'
  if (e.ok) return 'pass'
  if (e.cancelled) return 'skip'
  return 'fail'
}

function stepEndText(name: string, e: Extract<RunEvent, { kind: 'step-end' }>): string {
  if (e.skipped) return `– ${name} skipped`
  if (e.ok) return `✓ ${name} (${fmtDuration(e.durationMs)})`
  if (e.cancelled) return `■ ${name} cancelled`
  return `✗ ${name} (${fmtDuration(e.durationMs)}) — exit code ${e.code}`
}

function handleRunStepEnd(ctx: RunEventCtx, e: Extract<RunEvent, { kind: 'step-end' }>): void {
  const { byId, deps, term, stepAt } = ctx
  deps.lastRunOut.current = null
  const st = stepEndState(e)
  stepAt(e.nodeId, st)
  const name = byId.get(e.nodeId)?.name || e.nodeId
  const text = stepEndText(name, e)
  const color = e.ok ? C.green : e.skipped || e.cancelled ? C.textMuted : C.red
  deps.pushLog(text, color)
  term((pane) => ({
    ...pane,
    term: writeLine(
      ensureNewline(clearIndent(pane.term)),
      text,
      seg(e.ok ? 'ok' : e.skipped || e.cancelled ? 'dim' : 'err')
    )
  }))
}

function runEndSummary(
  branch: string,
  total: number,
  failedName: string | undefined,
  e: Extract<RunEvent, { kind: 'end' }>
): string {
  if (e.cancelled) return `■ Cancelled on ${branch}`
  if (e.ok) return `✔ Passed on ${branch} — all ${total} step${total === 1 ? '' : 's'} succeeded`
  return `✖ Failed on ${branch}` + (failedName ? ` — ${failedName} failed` : '')
}

function failedStepName(
  nodes: PipelineNode[],
  byId: Map<string, PipelineNode>,
  e: Extract<RunEvent, { kind: 'end' }>
): string | undefined {
  return e.failedNodeId
    ? byId.get(e.failedNodeId)?.name || e.failedNodeId
    : nodes[e.failedAt ?? 0]?.name
}

function handleRunEnd(ctx: RunEventCtx, e: Extract<RunEvent, { kind: 'end' }>): void {
  const { branch, tabId, paneId, nodes, byId, total, deps, term, patchRun } = ctx
  deps.lastRunOut.current = null
  const failedName = failedStepName(nodes, byId, e)
  patchRun((r) => {
    const time = fmtTime(r.startedAt)
    return {
      ...r,
      status: e.cancelled ? 'cancelled' : e.ok ? 'pass' : 'fail',
      label: runOutcomeLabel(e.cancelled ? 'cancelled' : e.ok ? 'pass' : 'fail', branch, time)
    }
  })
  const summary = runEndSummary(branch, total, failedName, e)
  deps.pushLog(
    e.ok ? 'Pipeline finished — all steps passed' : e.cancelled ? 'Pipeline cancelled' : 'Pipeline failed',
    e.ok ? C.green : e.cancelled ? C.textMuted : C.red
  )
  deps.patchTab(tabId, (t) => ({ ...t, status: e.cancelled ? 'cancelled' : e.ok ? 'pass' : 'fail' }))
  // Only runs a person started hand off; otherwise an agent that runs
  // a pipeline and fails would spawn another agent, and so on.
  if (!isAgentRun(e.origin) && !e.ok && !e.cancelled && e.reportPath && deps.settingsRef.current.autoFix) {
    const runCwd = deps.tabsRef.current.find((t) => t.id === tabId)?.panes[paneId]?.cwd
    if (runCwd) deps.sendToAgentRef.current(branch, runCwd)
  }
  term((pane) => ({
    ...pane,
    term: writeLine(
      writeLine(ensureNewline(clearIndent(pane.term)), '', {}),
      summary,
      seg(e.ok ? 'ok' : e.cancelled ? 'dim' : 'err')
    )
  }))
}

export function handleRunEvent(e: RunEvent, deps: RunEventHandlerDeps): void {
  const pipelineId = deps.localPipelineId(e.pipelineId)
  if (!pipelineId) return
  const p = deps.pipelines.find((x) => x.id === pipelineId)
  if (!p) return
  const { branch } = e
  const tabId = `run:${pipelineId}:${branch}`
  const paneId = `rp:${pipelineId}:${branch}`
  const nodes = topoSort(p.nodes) ?? p.nodes
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const total = nodes.length

  const term = (fn: (pane: RunPane) => RunPane): void =>
    deps.patchPane(paneId, (pane) => (pane.kind === 'run' ? fn(pane) : pane))
  const patchRun = (fn: (r: RunState) => RunState): void =>
    deps.setRuns((prev) => {
      const cur = prev[pipelineId]?.[branch]
      if (!cur) return prev
      // Ignore output from a cancelled predecessor after a newer run was queued.
      if (cur.runId !== e.runId) return prev
      return { ...prev, [pipelineId]: { ...prev[pipelineId], [branch]: fn(cur) } }
    })
  const stepAt = (nodeId: string, v: StepState): void =>
    patchRun((r) => ({ ...r, stepResults: { ...r.stepResults, [nodeId]: v } }))

  const ctx: RunEventCtx = {
    pipelineId,
    branch,
    tabId,
    paneId,
    pipeline: p,
    nodes,
    byId,
    total,
    deps,
    term,
    patchRun,
    stepAt
  }

  switch (e.kind) {
    case 'start':
      handleRunStart(ctx, e)
      break
    case 'step-start':
      handleRunStepStart(ctx, e)
      break
    case 'output':
      handleRunOutput(ctx, e)
      break
    case 'step-end':
      handleRunStepEnd(ctx, e)
      break
    case 'end':
      handleRunEnd(ctx, e)
      break
  }
}
