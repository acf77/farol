import { useCallback, type Dispatch, type SetStateAction } from 'react'
import { AGENT_LIVE, type AgentMode, type AppSettings, type GitInfo, type Pipeline, type Project } from '@shared/types'
import { normalizeMode } from '@shared/ai'
import { restoredAgentContext } from '@shared/agent-context'
import { modeFallbacks } from '@shared/settings'
import { scopedRuntimeId } from '@shared/runtime'
import { owningWorktree } from '@shared/worktree'
import { appendAgentMessages, consumePlans } from '../agent-events'
import type { AgentPane, Pane, PendingMessage, Tab } from '../types'
import { branchForTab } from '../workspace-tabs'
import { cancelAgentTask } from './useBabysit'
import type { PatchPane } from './useWorkspaceTabs'

const api = window.farol

/** Where a message to `owner`'s chat runs, the checkout that holds it, and its branch. */
function placeOfTurn(pane: AgentPane, owner: Tab, project: Project, git: GitInfo, cwdOverride?: string) {
  const focused = owner.panes[owner.focus]
  const ownerCwd = focused && (focused.kind === 'shell' || focused.kind === 'run') ? focused.cwd : undefined
  const cwd = cwdOverride || ownerCwd || pane.cwd || project.path
  const checkout = pane.babysit?.repo ? cwd : (owningWorktree(cwd, git.worktrees ?? [])?.path ?? project.path)
  return { cwd, checkout, branch: branchForTab(owner, project.path, git) }
}

/** What a chat carries into a new agent session: its effort and approval choice, and its earlier turns. */
function sessionOfPane(pane: AgentPane, settings: AppSettings) {
  // Only used when the main process lost the task (a restart): rebuild the
  // chat from the transcript and what the pane saved.
  const restored = restoredAgentContext(
    pane.messages.flatMap((message) => (message.role === 'user' ? [message.text] : [])),
    pane.context
  )
  return {
    ...(pane.effort ? { effort: pane.effort } : {}),
    autoApprove: pane.autoApprove ?? settings.autoApprove,
    ...(restored ? { context: restored } : {})
  }
}

/** What a dedicated watch chat says when it is sent a manual turn. */
function watchChatNotice(current: Pane): Pane {
  return current.kind === 'agent' ? appendAgentMessages(current,[...current.messages,{role:'system',text:'This is a dedicated watch chat. Open its worktree for a manual turn.'}]) : current
}

/** The provider, model and mode a turn runs with: what the caller chose, else the chat's own. A null model means the provider's default. */
function choiceOfTurn(
  pane: AgentPane,
  providerOverride: AppSettings['agent'] | undefined,
  modelOverride: string | null | undefined,
  modeOverride: AgentMode | undefined
) {
  const provider = providerOverride ?? pane.provider
  const model = modelOverride === null ? undefined : (modelOverride ?? pane.model)
  const requestedMode = modeOverride ?? pane.mode
  const mode = normalizeMode(requestedMode)
  return { provider, model, mode }
}

/** A message held until the running turn finishes or the user sends it now. */
function pendingMessage(text: string, provider: AppSettings['agent'], model: string | undefined, mode: AgentMode): PendingMessage {
  return { id: crypto.randomUUID(), text, provider, ...(model ? { model } : {}), mode }
}

/** Where a turn runs and what it runs with. */
interface TurnChoice {
  cwd: string
  provider: AppSettings['agent']
  model: string | undefined
  mode: AgentMode
}

/** What starts a chat's agent task for this message. */
function startRequestOf(
  pane: AgentPane,
  clean: string,
  { provider, model, mode }: Omit<TurnChoice, 'cwd'>,
  settings: AppSettings,
  fallbacks: ReturnType<typeof modeFallbacks>,
  availablePipelines: Pipeline[],
  { cwd, checkout, branch }: ReturnType<typeof placeOfTurn>
) {
  return {
    id: pane.taskId,
    prompt: clean,
    provider,
    ...(model ? { model } : {}),
    mode,
    ...sessionOfPane(pane, settings),
    ...(fallbacks.length ? { fallbacks } : {}),
    pipelines: availablePipelines,
    cwd,
    checkout,
    branch
  }
}

/** An idle chat as its first turn starts. */
function startingTurn({ cwd, provider, model, mode }: TurnChoice, pipelineCount: number) {
  return (current: Pane): Pane =>
    current.kind === 'agent'
      ? {
          ...current,
          status: 'working',
          cwd,
          attempt: 1,
          provider,
          ...(model ? { model } : { model: undefined }),
          mode,
          messages: [
            ...consumePlans(current.messages),
            {
              role: 'system',
              text:
                mode === 'plan'
                  ? 'Plan mode is read-only.'
                  : `Choosing from ${pipelineCount} validation pipeline${pipelineCount === 1 ? '' : 's'}.`
            }
          ]
        }
      : current
}

/** A chat whose task takes another message. */
function resumingTurn({ cwd, provider, model, mode }: TurnChoice) {
  return (current: Pane): Pane =>
    current.kind === 'agent'
      ? {
          ...current,
          status: 'working',
          cwd,
          provider,
          model,
          mode,
          messages: consumePlans(current.messages)
        }
      : current
}

type AgentReply = { ok: boolean; message?: string }

/** Send the turn to the chat's task, starting the task when the main process does not have it. */
async function runAgentTurn(
  operation: 'message' | 'start',
  message: () => Promise<AgentReply>,
  start: () => Promise<AgentReply>,
  failStart: (message?: string) => void
): Promise<void> {
  try {
    // A restart can remove a chat. A prior Stop can leave it winding down.
    if (operation === 'message' && (await message()).ok) return
    const result = await start()
    if (result.ok) return
    const queued = await message()
    if (!queued.ok) failStart(result.message || queued.message)
  } catch {
    failStart('Could not connect to the agent.')
  }
}

/** Send a message to a chat: start its agent, resume it, or queue the message while a turn runs. */
export function useSendAgentMessage({
  project,
  git,
  ensureChat,
  patchPane,
  setChatClearedNotice,
  pipelinesRef,
  settingsRef
}: {
  project: Project
  git: GitInfo
  ensureChat: (owner?: Tab) => { pane: AgentPane; owner: Tab } | null
  patchPane: PatchPane
  setChatClearedNotice: Dispatch<SetStateAction<boolean>>
  pipelinesRef: { current: Pipeline[] }
  settingsRef: { current: AppSettings }
}) {
  /** Managed Chat validation must not share the UI Run slot for the same pipeline. */
  const managedRuntimePipelineId = (pipelineId: string): string =>
    scopedRuntimeId(project.path, `managed-pipeline:${pipelineId}`)

  /** The pipelines with steps, under the ids a chat's validation runs use. */
  const managedPipelines = (): Pipeline[] =>
    pipelinesRef.current
      .filter((pipeline) => pipeline.nodes.length)
      .map((pipeline) => ({ ...pipeline, id: managedRuntimePipelineId(pipeline.id) }))

  const sendAgentMessage = useCallback(
    (
      text: string,
      providerOverride?: AppSettings['agent'],
      ownerOverride?: Tab,
      cwdOverride?: string,
      modelOverride?: string | null,
      modeOverride?: AgentMode,
      immediate = false
    ) => {
      setChatClearedNotice(false)
      const context = ensureChat(ownerOverride)
      if (!context || !project) return
      const { pane, owner } = context
      if (pane.babysit?.repo && (!ownerOverride || !cwdOverride)) {
        patchPane(pane.id, watchChatNotice)
        return
      }
      const clean = text.trim()
      if (!clean) return
      const { provider, model, mode } = choiceOfTurn(pane, providerOverride, modelOverride, modeOverride)
      if (!immediate && AGENT_LIVE.has(pane.status)) {
        // The agent is working: hold the message until it finishes or "Send now".
        const queued = pendingMessage(clean, provider, model, mode)
        patchPane(pane.id, (current) =>
          current.kind === 'agent' ? { ...current, pending: [...(current.pending ?? []), queued] } : current
        )
        return
      }
      const fallbacks = modeFallbacks(settingsRef.current, mode, provider, model)

      const failStart = (message?: string): void => {
        if (pane.babysit?.repo) cancelAgentTask(pane.taskId)
        patchPane(pane.id, (current) =>
          current.kind === 'agent'
            ? {
                ...current,
                status: 'failed',
                messages: [
                  ...current.messages,
                  { role: 'system', text: message || 'Could not start agent' }
                ]
              }
            : current
        )
      }
      const availablePipelines = managedPipelines()
      if (!availablePipelines.length && mode === 'build') {
        failStart('No validation pipelines are configured — Chat cannot start until this project has at least one.')
        return
      }

      const place = placeOfTurn(pane, owner, project, git, cwdOverride)
      const { cwd, checkout } = place
      const startRequest = startRequestOf(pane, clean, { provider, model, mode }, settingsRef.current, fallbacks, availablePipelines, place)
      const message = () =>
        api.agent.message(pane.taskId, clean, provider, availablePipelines, model, mode, fallbacks, cwd, checkout, pane.effort)
      const runAgent = (operation: 'message' | 'start'): Promise<void> =>
        runAgentTurn(operation, message, () => api.agent.start(startRequest), failStart)

      if (pane.status === 'idle') {
        patchPane(pane.id, startingTurn({ cwd, provider, model, mode }, availablePipelines.length))
        void runAgent('start')
        return
      }

      patchPane(pane.id, resumingTurn({ cwd, provider, model, mode }))
      // Resume the same task so history and the selected provider carry forward.
      void runAgent('message')
    },
    [ensureChat, project, git, patchPane]
  )

  return sendAgentMessage
}
