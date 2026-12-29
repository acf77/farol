import { useEffect, useMemo, useRef } from 'react'
import { AGENT_LIVE, type GitInfo, type Project } from '@shared/types'
import { awaitsApproval } from '../approval-chat'
import type { RunsByBranch, Tab } from '../types'
import { resolveRunBranch } from '../workspace-tabs'

/**
 * Whether this checkout has work in flight (an agent, a pipeline run on its branch, a busy
 * terminal), reported to the project rail together with replies that finished unseen.
 */
export function useWorkspaceBusy({
  project,
  tabs,
  active,
  git,
  runs,
  terminalBusy,
  chatOpen,
  onAgentBusyChange,
  onAgentUnreadChange
}: {
  project: Project
  tabs: Tab[]
  active: Tab | undefined
  git: GitInfo
  runs: RunsByBranch
  terminalBusy: boolean
  /** Whether Chat is on screen in the project in front. */
  chatOpen: boolean
  onAgentBusyChange?: (projectPath: string, busy: boolean) => void
  onAgentUnreadChange?: (projectPath: string, unread: boolean) => void
}) {
  const agentBusy = useMemo(
    () =>
      tabs.some((tab) =>
        Object.values(tab.panes).some((pane) => pane.kind === 'agent' && AGENT_LIVE.has(pane.status))
      ),
    [tabs]
  )

  // What the Chat tab should flag: a question or an approval waiting on the user outranks work in flight.
  const chatState = useMemo<'asking' | 'busy' | null>(() => {
    const asking = tabs.some((tab) =>
      Object.values(tab.panes).some((pane) => pane.kind === 'agent' && (pane.status === 'asking' || awaitsApproval(pane.messages)))
    )
    return asking ? 'asking' : agentBusy ? 'busy' : null
  }, [tabs, agentBusy])

  const runBranchForBusy = resolveRunBranch(project, active, git)
  const pipelineBusy = useMemo(() => {
    for (const byBranch of Object.values(runs)) {
      if (byBranch[runBranchForBusy]?.status === 'running') return true
    }
    return false
  }, [runs, runBranchForBusy])

  const worktreeBusyFlag = agentBusy || pipelineBusy || terminalBusy
  const wasWorktreeBusy = useRef(false)

  useEffect(() => {
    onAgentBusyChange?.(project.path, worktreeBusyFlag)
    if (!worktreeBusyFlag && wasWorktreeBusy.current && !chatOpen) {
      // Finished while the user was elsewhere: one more unseen reply (the busy dot wins while
      // work runs; the count survives until the chat is opened).
      onAgentUnreadChange?.(project.path, true)
    }
    wasWorktreeBusy.current = worktreeBusyFlag
    return () => onAgentBusyChange?.(project.path, false)
  }, [worktreeBusyFlag, chatOpen, onAgentBusyChange, onAgentUnreadChange, project.path])

  useEffect(() => {
    if (chatOpen) onAgentUnreadChange?.(project.path, false)
  }, [chatOpen, onAgentUnreadChange, project.path])

  return { chatState }
}
