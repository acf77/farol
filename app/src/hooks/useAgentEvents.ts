import { useCallback, useEffect, type Dispatch, type SetStateAction } from 'react'
import type { AgentTaskEvent, GitInfo, Pipeline, Project } from '@shared/types'
import { applyAgentEvent } from '../agent-events'
import { coalesceAndFlush } from '../event-queue'
import { fmtTime } from '../run-events'
import { syncAgentPipelineRun } from '../run-slot'
import type { AgentPane, Pane, RunsByBranch, Tab } from '../types'
import { branchForTab, unscopeLocalPipelineId } from '../workspace-tabs'

const api = window.farol

/** Fold the agents' event stream into the chats' transcripts, and into the runs their pipelines failed to start. */
export function useAgentEvents({
  project,
  snapRef,
  tabsRef,
  gitRef,
  pipelinesRef,
  setRuns,
  setTabs
}: {
  project: Project
  snapRef: { current: { project: Project | null } }
  tabsRef: { current: Tab[] }
  gitRef: { current: GitInfo }
  pipelinesRef: { current: Pipeline[] }
  setRuns: Dispatch<SetStateAction<RunsByBranch>>
  setTabs: Dispatch<SetStateAction<Tab[]>>
}): void {
  const applyAgentEventToPane = useCallback((pane: AgentPane, event: AgentTaskEvent): AgentPane => {
    const projectPath = snapRef.current.project?.path ?? project.path
    return applyAgentEvent(
      pane,
      event,
      (runtimeId) => unscopeLocalPipelineId(projectPath, runtimeId),
      tabsRef.current,
      snapRef.current.project,
      gitRef.current
    )
  }, [project.path])

  /** Agent panes are keyed `ap:${taskId}`; scan when ids drift after restore. */
  const agentPaneByTaskId = useCallback(
    (panes: Record<string, Pane>, taskId: string): AgentPane | null => {
      const direct = panes[`ap:${taskId}`]
      if (direct?.kind === 'agent') return direct
      for (const pane of Object.values(panes)) {
        if (pane.kind === 'agent' && pane.taskId === taskId) return pane
      }
      return null
    },
    []
  )

  /**
   * An agent at work emits events far faster than a person reads them, and one
   * state update each re-rendered the entire workspace — which is what used to
   * lock the window up mid-run. Queue them and fold each window into one pass.
   */
  useEffect(() => {
    const queue = coalesceAndFlush<AgentTaskEvent>({
      same: (last, incoming) =>
        incoming.kind === 'output' && last.kind === 'output' && last.taskId === incoming.taskId,
      merge: (last, incoming) => {
        if (last.kind === 'output' && incoming.kind === 'output') last.chunk += incoming.chunk
      },
      flush: (queued) => {
        try {
          const pipelineEvents = queued.filter(
            (event): event is Extract<AgentTaskEvent, { kind: 'pipeline' }> =>
              event.kind === 'pipeline' && !!event.runId?.startsWith('error:')
          )
          if (pipelineEvents.length) {
            const proj = snapRef.current.project
            setRuns((prev) => {
              let next = prev
              for (const event of pipelineEvents) {
                const pipelineId = proj ? unscopeLocalPipelineId(proj.path, event.pipelineId) : null
                if (!pipelineId) continue
                const p = pipelinesRef.current.find((x) => x.id === pipelineId)
                if (!p) continue
                const owner = tabsRef.current.find((t) =>
                  Object.values(t.panes).some((pane) => pane.kind === 'agent' && pane.taskId === event.taskId)
                )
                const branch = owner && proj ? branchForTab(owner, proj.path, gitRef.current) : ''
                if (!branch) continue
                next = syncAgentPipelineRun(next, event, pipelineId, branch, p.nodes, fmtTime(event.startedAt))
              }
              return next === prev ? prev : next
            })
          }
          setTabs((prev) => {
            let touched = false
            const next = prev.map((tab) => {
              let panes = tab.panes
              for (const event of queued) {
                const pane = agentPaneByTaskId(panes, event.taskId)
                if (!pane) continue
                const updated = applyAgentEventToPane(pane, event)
                if (updated !== pane) panes = { ...panes, [pane.id]: updated }
              }
              if (panes === tab.panes) return tab
              touched = true
              return { ...tab, panes }
            })
            return touched ? next : prev
          })
        } catch (error) {
          console.error('[farol] agent event flush failed', error)
        }
      }
    })
    const off = api.agent.onEvent(queue.push)
    return () => {
      off()
      queue.dispose()
    }
  }, [applyAgentEventToPane, agentPaneByTaskId])

}
