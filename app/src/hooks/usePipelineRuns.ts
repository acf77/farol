import { useCallback, useEffect, useMemo, useRef, type Dispatch, type SetStateAction } from 'react'
import type { AppSettings, GitInfo, Pipeline, Project, RunEvent, StepState } from '@shared/types'
import { aiFixPrompt } from '@shared/ai'
import { parallelAsClashIds, remoteFields, sanitizeAs } from '@shared/graph'
import { scopedRuntimeId } from '@shared/runtime'
import { coalesceAndFlush } from '../event-queue'
import { projectRunChat } from '../pipeline-chat'
import { fmtTime, handleRunEvent } from '../run-events'
import { bindLatestRunId, runOutcomeLabel } from '../run-slot'
import type { DetailLog, EditorState, RunState, RunsByBranch, Tab } from '../types'
import type { Surface } from '../workspace-layout'
import { branchForTab, runLogTab, unscopeLocalPipelineId } from '../workspace-tabs'
import type { PatchPane, PatchTab } from './useWorkspaceTabs'

const api = window.farol

/**
 * Running the project's pipelines: start and stop a run on the branch in front, follow the
 * runner's events into the run's log tab, and save or delete a pipeline from the editor.
 */
export function usePipelineRuns({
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
}: {
  project: Project
  git: GitInfo
  active: Tab | undefined
  activeTab: string
  termTabs: Tab[]
  tabsRef: { current: Tab[] }
  setTabs: Dispatch<SetStateAction<Tab[]>>
  setActiveTab: (id: SetStateAction<string>) => void
  patchPane: PatchPane
  patchTab: PatchTab
  pipelines: Pipeline[]
  pipelinesRef: { current: Pipeline[] }
  runs: RunsByBranch
  setRuns: Dispatch<SetStateAction<RunsByBranch>>
  selId: string | null
  setSelId: Dispatch<SetStateAction<string | null>>
  editor: EditorState | null
  setEditor: Dispatch<SetStateAction<EditorState | null>>
  setDetailLogs: Dispatch<SetStateAction<DetailLog[]>>
  pushLog: (text: string, color: string) => void
  persist: (next: Pipeline[]) => void
  /** The branch the tab in front is on: the one whose runs the sidebar shows. */
  runBranch: string
  settingsRef: { current: AppSettings }
  reveal: (surface: Surface) => void
  openShellTab: (cwd: string, branch?: string) => string | null
  sendAgentMessage: (text: string, providerOverride?: AppSettings['agent'], ownerOverride?: Tab, cwdOverride?: string) => void
}) {
  const sendToAgentRef = useRef<(branch: string, cwd: string) => void>(() => {})
  const lastRunOut = useRef<{ paneId: string; nodeId: string } | null>(null)
  /**
   * Per-pipeline generation: Stop / newer Start of the *same* pipeline bumps it so an
   * in-flight cancel→start cannot resurrect that run. Other pipelines keep their own
   * counter so concurrent Starts do not strand each other as permanently `running`.
   */
  const runStartGen = useRef<Record<string, number>>({})
  const bumpRunGen = (pipelineId: string): number =>
    (runStartGen.current[pipelineId] = (runStartGen.current[pipelineId] ?? 0) + 1)
  const activeRunSlots = useRef(new Map<string, { pipelineId: string; runtimeId: string; branch: string }>())

  const runtimePipelineId = (pipelineId: string): string =>
    scopedRuntimeId(project.path, `pipeline:${pipelineId}`)

  const localPipelineId = (runtimeId: string): string | null =>
    unscopeLocalPipelineId(project.path, runtimeId)

  /**
   * Hand a failed manual run to the UI chat so the user can keep talking there.
   * Agent-started runs stay out — otherwise a pipeline the chat ran and failed
   * would spawn another agent, and so on.
   */
  const sendToAgent = useCallback(
    (branch: string, cwd: string) => {
      const shells = tabsRef.current.filter((t) => t.kind === 'shell')
      const owner =
        shells.find((t) => t.panes[t.focus]?.cwd === cwd) ??
        shells.find((t) => t.branch === branch) ??
        shells[0]
      if (owner) setActiveTab(owner.id)
      else openShellTab(cwd, branch)
      reveal('chat')
      sendAgentMessage(aiFixPrompt(), undefined, owner, cwd)
    },
    [openShellTab, sendAgentMessage]
  )
  sendToAgentRef.current = sendToAgent

  /* -------------------------------------------------------------- running */

  const runPipeline = useCallback(
    async (pipelineId: string) => {
      const p = pipelinesRef.current.find((x) => x.id === pipelineId)
      if (!p || !project) return
      const paneCwd = active?.panes[active.focus]?.cwd
      const cwd = paneCwd || project.path
      let branch = branchForTab(active, project.path, git)
      if (paneCwd) {
        const info = await api.git.info(paneCwd)
        if (info.isRepo && info.branch) branch = info.branch
      }

      let blocked = false
      const pendingRunId = `pending:${Date.now()}`
      setRuns((prev) => {
        if (prev[pipelineId]?.[branch]?.status === 'running') {
          blocked = true
          return prev
        }
        return {
          ...prev,
          [pipelineId]: {
            ...prev[pipelineId],
            [branch]: {
              runId: pendingRunId,
              status: 'running',
              label: 'Starting…',
              startedAt: Date.now(),
              stepResults: Object.fromEntries(p.nodes.map((n) => [n.id, 'pending' as StepState]))
            }
          }
        }
      })
      if (blocked) return

      const tabId = `run:${pipelineId}:${branch}`
      setEditor((ed) => (ed?.id === pipelineId ? null : ed))
      setDetailLogs([])
      // The log tab is made in the background; the terminal opens only when asked (openRunLogs).
      setTabs((prev) => (prev.some((tab) => tab.id === tabId) ? prev : [...prev, runLogTab(p, pipelineId, branch, cwd)]))

      const runtimeId = runtimePipelineId(pipelineId)
      const gen = bumpRunGen(pipelineId)
      const settlePending = (status: 'fail' | 'cancelled', label?: string): void => {
        setRuns((prev) => {
          const cur = prev[pipelineId]?.[branch]
          if (!cur || cur.runId !== pendingRunId || cur.status !== 'running') return prev
          return {
            ...prev,
            [pipelineId]: {
              ...prev[pipelineId],
              [branch]: {
                ...cur,
                runId: `${status}:${cur.runId}`,
                status,
                label: label ?? runOutcomeLabel(status, branch, fmtTime(cur.startedAt))
              }
            }
          }
        })
        setTabs((prev) =>
          prev.map((t) => (t.id === tabId && t.status === 'running' ? { ...t, status } : t))
        )
      }
      // Wait for cancel so a stopped run cannot race start and keep the old session.
      await api.run.cancel(runtimeId)
      // Stop (or a newer Start of *this* pipeline) during the await bumps the gen — do not start.
      if (gen !== runStartGen.current[pipelineId]) {
        settlePending('cancelled')
        return
      }
      try {
        await api.run.start(runtimeId, cwd, branch)
      } catch {
        // The app refuses a folder outside the open projects, such as one a terminal has moved to, and a pipeline that is not saved.
        settlePending('fail', 'Could not start. Check the folder, and that the pipeline is saved.')
      }
    },
    [project, git, active]
  )

  useEffect(() => {
    const latestRuns = new Map<string, string>()
    const handle = (e: RunEvent): void => {
      const pipelineId = localPipelineId(e.pipelineId)
      const pipeline = pipelinesRef.current.find((p) => p.id === pipelineId)
      if (!pipelineId || !pipeline) return
      const slot = `run:${pipelineId}:${e.branch}`
      if (e.kind === 'start') {
        const bound = latestRuns.get(slot)
        latestRuns.set(slot, bindLatestRunId(bound, e.runId))
        activeRunSlots.current.set(e.runId, { pipelineId, runtimeId: e.pipelineId, branch: e.branch })
        if (bound === e.runId) return
      } else if (e.kind === 'end') {
        activeRunSlots.current.delete(e.runId)
      }
      if (e.kind === 'start' || e.kind === 'end' || e.kind === 'step-start' || e.kind === 'step-end') {
        setTabs((prev) => projectRunChat(prev, e, pipelineId, pipeline.name, pipeline.nodes))
      }
      if (latestRuns.get(slot) !== e.runId) return
      handleRunEvent(e, {
        localPipelineId,
        pipelines: pipelinesRef.current,
        lastRunOut,
        patchPane,
        patchTab,
        pushLog,
        setRuns,
        setTabs,
        setSelId,
        settingsRef,
        tabsRef,
        sendToAgentRef
      })
      if (e.kind === 'end') latestRuns.delete(slot)
    }

    // A talkative test suite emits output line by line, and every line used to
    // be its own render of the whole workspace. Replaying a window's worth in
    // one pass lets React batch them into a single render.
    const queue = coalesceAndFlush<RunEvent>({
      same: (last, incoming) =>
        incoming.kind === 'output' &&
        last.kind === 'output' &&
        last.runId === incoming.runId &&
        last.nodeId === incoming.nodeId,
      merge: (last, incoming) => {
        if (last.kind === 'output' && incoming.kind === 'output') last.chunk += incoming.chunk
      },
      flush: (batch) => {
        for (const event of batch) {
          try {
            handle(event)
          } catch (error) {
            console.error('[farol] run event failed', event, error)
          }
        }
      }
    })
    const off = api.run.onEvent(queue.push)
    return () => {
      off()
      queue.dispose()
    }
  }, [patchPane, patchTab, pushLog])

  const saveEditor = useCallback(() => {
    if (!editor || !editor.name.trim() || !editor.nodes.length) return
    if (parallelAsClashIds(editor.nodes).size) return
    const ids = new Set(editor.nodes.map((n) => n.id))
    const nodes = editor.nodes.map((n) => ({
      ...n,
      name: n.name.trim() || n.cmd.trim() || 'Step',
      after: n.after.filter((a) => ids.has(a)),
      as: sanitizeAs(n.as)
    }))
    const saved = (id: string): Pipeline => ({
      id,
      name: editor.name.trim(),
      nodes,
      ...(editor.mandatory === true ? { mandatory: true } : {}),
      ...(editor.autoSelectable === true ? { autoSelectable: true } : {}),
      ...remoteFields(editor),
      ...(editor.gitHooks?.length ? { gitHooks: editor.gitHooks } : {})
    })
    if (editor.id) {
      persist(pipelines.map((p) => (p.id === editor.id ? saved(p.id) : p)))
      setRuns((prev) => {
        const next = { ...prev }
        delete next[editor.id as string]
        return next
      })
      setSelId(editor.id)
    } else {
      const id = `pl${Date.now()}`
      persist([...pipelines, saved(id)])
      setSelId(id)
    }
    setEditor(null)
  }, [editor, pipelines, persist])

  const stopPipeline = useCallback((id: string, branch?: string) => {
    bumpRunGen(id)
    setRuns((prev) => {
      const byBranch = prev[id]
      if (!byBranch) return prev
      let changed = false
      const next = { ...byBranch }
      for (const [b, r] of Object.entries(next)) {
        if (branch !== undefined && b !== branch) continue
        if (r.status === 'running') {
          next[b] = {
            ...r,
            // Invalidate so late events from this run cannot stick the UI.
            runId: `cancelled:${r.runId}`,
            status: 'cancelled',
            label: runOutcomeLabel('cancelled', b, fmtTime(r.startedAt))
          }
          changed = true
        }
      }
      return changed ? { ...prev, [id]: next } : prev
    })
    setTabs((prev) =>
      prev.map((t) => {
        if (t.kind !== 'run' || t.status !== 'running') return t
        if (!t.id.startsWith(`run:${id}:`)) return t
        if (branch !== undefined && t.branch !== branch) return t
        return { ...t, status: 'cancelled' }
      })
    )
    const runtimeIds = new Set([runtimePipelineId(id)])
    for (const slot of activeRunSlots.current.values()) {
      if (slot.pipelineId === id && (branch === undefined || slot.branch === branch)) {
        runtimeIds.add(slot.runtimeId)
      }
    }
    for (const runtimeId of runtimeIds) void api.run.cancel(runtimeId)
  }, [project.path])

  const deletePipeline = useCallback(
    (id: string) => {
      const next = pipelines.filter((p) => p.id !== id)
      persist(next)
      setSelId(next.length ? next[0].id : null)
      // Run tabs exist per branch, so drop every tab belonging to this pipeline.
      const isRunTab = (tabId: string): boolean => tabId.startsWith(`run:${id}:`)
      setTabs((prev) => prev.filter((t) => !isRunTab(t.id)))
      if (isRunTab(activeTab)) {
        setActiveTab(termTabs.find((t) => !isRunTab(t.id))?.id ?? '')
      }
      stopPipeline(id)
    },
    [pipelines, persist, activeTab, termTabs, stopPipeline]
  )

  const openRunLogs = useCallback(() => {
    if (!selId) return
    const tab =
      termTabs.find((t) => t.id === `run:${selId}:${runBranch}`) ??
      termTabs.find((t) => t.id.startsWith(`run:${selId}:`))
    if (tab) setActiveTab(tab.id)
    reveal('terminal')
  }, [selId, runBranch, termTabs, reveal])

  const branchRuns = useMemo(() => {
    const out: Record<string, RunState> = {}
    for (const [pipelineId, byBranch] of Object.entries(runs)) {
      const r = byBranch[runBranch]
      if (r) out[pipelineId] = r
    }
    return out
  }, [runs, runBranch])

  return { runPipeline, stopPipeline, saveEditor, deletePipeline, openRunLogs, branchRuns, sendToAgent }
}
