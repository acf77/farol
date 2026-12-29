import { useCallback, useEffect, useRef, type Dispatch, type SetStateAction } from 'react'
import { AGENT_LIVE, type AgentEffort, type AgentMode, type AppSettings } from '@shared/types'
import { normalizeMode } from '@shared/ai'
import { modeSelectionForPane, withAgentModel } from '@shared/settings'
import { appendAgentMessages, consumePlans } from '../agent-events'
import { autoApproveNotice } from '../approval-chat'
import { agentPaneFor, trimAgentMessages } from '../chat-context'
import { pendingDispatches } from '../pending-chat'
import type { AgentPane, Pane, Tab } from '../types'
import { cancelAgentTask } from './useBabysit'
import type { PatchPane } from './useWorkspaceTabs'

const api = window.farol

/**
 * What the composer and the transcript do to the chat on screen: choose its provider, mode,
 * effort and approvals, run a finished plan, stop a turn, send what was queued, start afresh.
 */
export function useChatControls({
  chatPane,
  tabs,
  termTabs,
  ensureChat,
  patchPane,
  sendAgentMessage,
  setSettings,
  settingsRef
}: {
  chatPane: AgentPane | null
  tabs: Tab[]
  termTabs: Tab[]
  ensureChat: (owner?: Tab) => { pane: AgentPane; owner: Tab } | null
  patchPane: PatchPane
  sendAgentMessage: (
    text: string,
    providerOverride?: AppSettings['agent'],
    ownerOverride?: Tab,
    cwdOverride?: string,
    modelOverride?: string | null,
    modeOverride?: AgentMode,
    immediate?: boolean
  ) => void
  setSettings: Dispatch<SetStateAction<AppSettings>>
  settingsRef: { current: AppSettings }
}) {
  const setAgentProvider = useCallback(
    (provider: AppSettings['agent'], model?: string) => {
      setSettings((prev) => {
        const next = { ...withAgentModel(prev, provider, model), agent: provider }
        void api.settings.save(next)
        return next
      })
      const pane = chatPane ?? ensureChat()?.pane
      if (!pane) return
      // Always record the choice on the pane so the next start/message uses it,
      // including when the user switches after a usage/session limit mid-chat.
      const mode = normalizeMode(pane.mode)
      patchPane(pane.id, (current) =>
        current.kind === 'agent' ? { ...current, provider, model, mode } : current
      )
      void api.agent.setProvider(pane.taskId, provider, model, mode)
    },
    [chatPane, ensureChat, patchPane]
  )

  const setAgentMode = useCallback(
    (mode: AgentMode) => {
      const pane = chatPane ?? ensureChat()?.pane
      if (!pane) return
      const { mode: next, provider, model } = modeSelectionForPane(settingsRef.current, mode, pane)
      patchPane(pane.id, (current) =>
        current.kind === 'agent' ? { ...current, mode: next, provider, model } : current
      )
      void api.agent.setProvider(pane.taskId, provider, model, next)
    },
    [chatPane, ensureChat, patchPane]
  )

  const setAgentEffort = useCallback(
    (effort: AgentEffort | undefined) => {
      const pane = chatPane ?? ensureChat()?.pane
      if (!pane) return
      patchPane(pane.id, (current) => (current.kind === 'agent' ? { ...current, effort } : current))
    },
    [chatPane, ensureChat, patchPane]
  )

  const setAgentAutoApprove = useCallback(
    (on: boolean) => {
      const pane = chatPane ?? ensureChat()?.pane
      if (!pane) return
      patchPane(pane.id, (current) =>
        current.kind === 'agent'
          ? {
              ...current,
              autoApprove: on,
              messages: current.messages.length
                ? trimAgentMessages([...current.messages, autoApproveNotice(on)])
                : current.messages
            }
          : current
      )
      void api.agent.setAutoApprove(pane.taskId, on)
    },
    [chatPane, ensureChat, patchPane]
  )

  const executePlan = useCallback(
    (index: number) => {
      if (!chatPane) return
      const target = chatPane.messages[index]
      if (!target?.plan?.finished || target.plan.consumed) return
      // Same handoff as switching Plan→Build manually: apply Build modeDefaults,
      // then send the fixed Execute message (plan stays in chat history).
      const { mode, provider, model } = modeSelectionForPane(settingsRef.current, 'build', chatPane)
      patchPane(chatPane.id, (pane) =>
        pane.kind === 'agent'
          ? {
              ...pane,
              mode,
              provider,
              model,
              messages: consumePlans(pane.messages, index)
            }
          : pane
      )
      void api.agent.setProvider(chatPane.taskId, provider, model, mode)
      sendAgentMessage('Execute the plan', provider, undefined, undefined, model ?? null, mode)
    },
    [chatPane, patchPane, sendAgentMessage]
  )

  const cancelAgent = useCallback(() => {
    if (chatPane) cancelAgentTask(chatPane.taskId)
  }, [chatPane])

  const removePending = useCallback(
    (id: string) => {
      if (!chatPane) return
      patchPane(chatPane.id, (current) =>
        current.kind === 'agent' ? { ...current, pending: current.pending?.filter((p) => p.id !== id) } : current
      )
    },
    [chatPane, patchPane]
  )

  /** Stop the running turn and send this queued message in its place. */
  const sendPendingNow = useCallback(
    (id: string) => {
      const item = chatPane?.pending?.find((p) => p.id === id)
      if (!item) return
      removePending(id)
      sendAgentMessage(item.text, item.provider, undefined, undefined, item.model ?? null, item.mode, true)
      cancelAgent()
    },
    [chatPane, removePending, sendAgentMessage, cancelAgent]
  )

  // A finished run sends the first queued message, in every chat, shown or not.
  const prevStatuses = useRef(new Map<string, string>())
  useEffect(() => {
    const panes = tabs.flatMap((tab) => {
      const pane = agentPaneFor(tab)
      return pane ? [{ tab, pane }] : []
    })
    const due = pendingDispatches(prevStatuses.current, panes.map((p) => p.pane), AGENT_LIVE)
    prevStatuses.current = new Map(panes.map(({ pane }) => [pane.id, pane.status]))
    for (const { paneId, message } of due) {
      const owner = termTabs.find((t) => t.id === panes.find((p) => p.pane.id === paneId)?.tab.ownerTabId)
      if (!owner) continue
      patchPane(paneId, (current) =>
        current.kind === 'agent' ? { ...current, pending: current.pending?.filter((p) => p.id !== message.id) } : current
      )
      sendAgentMessage(message.text, message.provider, owner, undefined, message.model ?? null, message.mode)
    }
  }, [tabs, termTabs, patchPane, sendAgentMessage])

  /** Continue this chat in a new CLI session, seeded with the agent's handoff note. */
  const freshStartChat = useCallback(() => {
    if (!chatPane) return
    const paneId = chatPane.id
    const note = (text: string) => (current: Pane): Pane =>
      current.kind === 'agent'
        ? appendAgentMessages(current, [...current.messages, { role: 'system', text }])
        : current
    void api.agent.freshStart(chatPane.taskId).then((result) => {
      if (result.ok) {
        patchPane(
          paneId,
          note('Fresh start: the next message starts a new session from the task, the latest requests and the handoff note.')
        )
        return
      }
      if (result.missing) {
        // Farol restarted: nothing can write a new note, but dropping the saved
        // session makes the next message start fresh from the last one.
        patchPane(paneId, (current) =>
          current.kind === 'agent'
            ? note('Fresh start: the next message starts a new session from this chat and its last handoff note.')({
                ...current,
                usage: undefined,
                ...(current.context?.handoff ? { context: { handoff: current.context.handoff } } : { context: undefined })
              })
            : current
        )
        return
      }
      if (result.message) patchPane(paneId, note(result.message))
    })
  }, [chatPane, patchPane])

  return {
    setAgentProvider,
    setAgentMode,
    setAgentEffort,
    setAgentAutoApprove,
    executePlan,
    cancelAgent,
    removePending,
    sendPendingNow,
    freshStartChat
  }
}
