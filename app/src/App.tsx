import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction
} from 'react'
import { createPortal } from 'react-dom'
import {
  AGENT_LIVE,
  type AgentEffort,
  type AgentMode,
  type AgentTaskEvent,
  type AiProvider,
  type AppSettings,
  type GitInfo,
  type Pipeline,
  type PipelineNode,
  type ProviderUsage,
  type Project,
  type ProjectSession,
  type RunEvent,
  type RunOrigin,
  type StepState,
  type WorktreeRequest
} from '@shared/types'
import { AI_LABELS, aiFixPrompt, normalizeMode } from '@shared/ai'
import { trimSlashes } from '@shared/project-groups'
import { restoredAgentContext } from '@shared/agent-context'
import { isFinishedPlan, sanitizePlan } from '@shared/questions'
import { watchTaskPrefix, watchKey, type RepositoryPr } from '@shared/pr-target'
import PrSidebar from './components/PrSidebar'
import { seedBabysit, extendBabysit, sanitizeBabysitCard, stopBabysit } from '@shared/pr-babysit'
import { babysitCommand, takeWakeCard } from './babysit'
import { cancelAgentTask, watchIdentity, agentPanes, useBabysit, type BabysitPlace, type BabysitStart } from './hooks/useBabysit'
import {
  defaultSettings,
  modeDefault,
  modeFallbacks,
  modeSelectionForPane,
  withAgentModel
} from '@shared/settings'
import { sessionSeq } from '@shared/session'
import { owningWorktree, primaryRepoFolderName } from '@shared/worktree'
import { scopedRuntimeId, unscopedRuntimeId } from '@shared/runtime'
import { parallelAsClashIds, remoteFields, sanitizeAs, topoSort } from '@shared/graph'
import { clearIndent, emptyTerm, ensureNewline, setIndent, trimTo, write, writeLine } from './ansi'
import { agentPaneFor, chatOwnerFor, chatTabFor, trimAgentMessages } from './chat-context'
import { pendingDispatches } from './pending-chat'
import { applyTurnsEvent, fmtDuration, linkRunTurn, pipelineActivityText, projectRunChat, upsertMessage } from './pipeline-chat'
import { applyDelegateActivity, applyDelegateEvent, isDelegateActivity } from './delegate-chat'
import { applyApprovalEvent, autoApproveNotice } from './approval-chat'
import { bindLatestRunId, bindRunStart, runOutcomeLabel, syncAgentPipelineRun } from './run-slot'
import { CHROME_ROW } from './components/side-panel'
import { leaf, leaves, removeLeaf, setSize, splitLeaf } from './layout'
import type { PaneNode } from './layout'
import { C, UI, seg } from './theme'
import type {
  AgentMessage,
  AgentPipelineCard,
  AgentPane,
  AgentToolCard,
  DetailLog,
  EditorState,
  Pane,
  PendingMessage,
  RunPane,
  RunState,
  RunsByBranch,
  Tab
} from './types'
import { fileName } from './code'
import { handleWorkspaceKeyDown } from './workspace-keys'
import { useWorkspaceLayout } from './hooks/useWorkspaceLayout'
import type { Surface } from './workspace-layout'
import Toolbar from './components/Toolbar'
import ErrorBoundary from './ErrorBoundary'
import EmptyState from './components/EmptyState'
import Onboarding from './components/Onboarding'
import { RUN_ONBOARDING_EVENT } from './onboarding-event'
import { REMOTE_ENABLED } from '@shared/features'
import { remoteAccount, useRemoteAccount } from './remote-account'
import { useRemoteBilling } from './remote-billing'
import NewTabDialog from './components/NewTabDialog'
import ChatPane from './components/ChatPane'
import CodePane from './components/CodePane'
import TerminalPane from './components/TerminalPane'
import WorkspaceGrid from './components/WorkspaceGrid'
import BrowserPane from './components/BrowserPane'
import ProjectRail, { remoteRowStatus } from './components/ProjectRail'
import Sidebar from './components/Sidebar'
import { useIssueSync } from './hooks/useIssueSync'
import BoardPane from './components/BoardPane'
import TicketPanel from './components/TicketPanel'
import ImportIssuesPanel from './components/ImportIssuesPanel'
import { useBoard, useLiveChats } from './hooks/useBoard'
import { useBoardFilter } from './hooks/useBoardFilter'
import { ticketPlace } from './board-view'
import { ticketTask, type Ticket } from '@shared/board'
import type { IssueFilter } from '@shared/board-issues'
import GitPane from './components/GitPane'
import type { SidebarTab } from './components/SidebarTabs'
import { gitRailState, withGitState, type GitRailState } from './git-rail'
import { useGitPanel } from './hooks/useGitPanel'
import PipelineCanvas from './components/PipelineCanvas'
import CommandPalette, { type PaletteItem } from './components/CommandPalette'
import SettingsPage from './components/SettingsPage'
import { useCodeWorkspace } from './hooks/useCodeWorkspace'
import { useUsage } from './hooks/useUsage'
import { useQuery } from '@tanstack/react-query'
import { FolderPlusIcon } from './components/icons'

const api = window.farol
const MAX_LINES = 5000
const MAX_DETAIL_LOGS = 40
/**
 * Agents and pipeline runs emit events far faster than the eye reads them, and
 * each one used to re-render the whole workspace. Fold a window's worth into a
 * single pass instead — still well under a frame's worth of latency.
 */
const STREAM_FLUSH_MS = 60
/** Drop oldest run/agent events once a flush window falls this far behind. */
const MAX_STREAM_QUEUE = 400

function coalesceAndFlush<T>(opts: {
  same: (last: T, incoming: T) => boolean
  merge: (last: T, incoming: T) => void
  flush: (batch: T[]) => void
}): { push: (item: T) => void; dispose: () => void } {
  const queue: T[] = []
  let timer: number | null = null
  const run = (): void => {
    timer = null
    if (!queue.length) return
    opts.flush(queue.splice(0))
  }
  return {
    push(item) {
      const last = queue[queue.length - 1]
      if (last && opts.same(last, item)) opts.merge(last, item)
      else queue.push(item)
      if (queue.length > MAX_STREAM_QUEUE) queue.splice(0, queue.length - MAX_STREAM_QUEUE)
      if (timer === null) timer = window.setTimeout(run, STREAM_FLUSH_MS)
    },
    dispose() {
      if (timer !== null) window.clearTimeout(timer)
      timer = null
    }
  }
}
/** Past this a single streamed turn starts a new bubble rather than growing. */
const MAX_MESSAGE_CHARS = 40_000
/** Per-message ceiling on what a restored session carries back. */
const MAX_SAVED_CHARS = 4_000
const NO_GIT: GitInfo = { isRepo: false, branch: '', branches: [] }
const NO_HANDOFF = { text: '', nonce: 0 } as const
/** Stable empty list so palette memoization does not churn before files load. */
const NO_CODE_FILES: string[] = []

function asText(value: unknown): string {
  return typeof value === 'string' ? value : String(value ?? '')
}

function sanitizeAgentMessage(message: AgentMessage): AgentMessage {
  const plan = sanitizePlan(message.plan)
  const { babysit: savedBabysit, ...rest } = message
  const babysit = sanitizeBabysitCard(savedBabysit)
  return {
    ...rest,
    text: asText(message.text),
    ...(message.tool
      ? {
          tool: {
            ...message.tool,
            name: asText(message.tool.name),
            ...(message.tool.detail ? { detail: asText(message.tool.detail) } : {})
          }
        }
      : {}),
    ...(message.pipeline
      ? {
          pipeline: {
            ...message.pipeline,
            pipelineName: asText(message.pipeline.pipelineName),
            tabId: asText(message.pipeline.tabId),
            ...(Array.isArray(message.pipeline.steps)
              ? { steps: message.pipeline.steps.filter((step) => step && typeof step.name === 'string' && typeof step.status === 'string') }
              : {})
          }
        }
      : {}),
    ...(message.question
      ? {
          question: {
            ...message.question,
            requestId: asText(message.question.requestId)
          }
        }
      : {}),
    ...(plan ? { plan } : {}),
    ...(babysit ? { babysit } : {})
  }
}

function planMessage(message: AgentMessage, mode: AgentMode): AgentMessage {
  if (mode !== 'plan' || message.role !== 'assistant') return message
  if (isFinishedPlan(message.text)) return { ...message, plan: { finished: true } }
  return message.plan ? { ...message, plan: undefined } : message
}

/**
 * Mark finished plans as consumed — once a plan is executed or superseded, it can't be replayed.
 * With `onlyIndex`, only that message is touched; otherwise every finished plan is.
 */
function consumePlans(messages: AgentMessage[], onlyIndex?: number): AgentMessage[] {
  return messages.map((message, i) =>
    (onlyIndex === undefined || i === onlyIndex) && message.plan?.finished && !message.plan.consumed
      ? { ...message, plan: { ...message.plan, consumed: true as const } }
      : message
  )
}

/** Managed Chat and MCP runs share agent semantics — not manual UI runs. */
function isAgentRun(origin: RunOrigin): boolean {
  return origin === 'agent' || origin === 'managed-agent'
}

/** Prefix streamed run lines so interleaved parallel output stays readable. */
function nodeLogPrefix(name: string): string {
  const label = name.trim() || 'step'
  return `${label.length > 18 ? `${label.slice(0, 17)}…` : label} │ `
}

function fmtTime(epoch: number): string {
  return new Date(epoch).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
}

const RUNTIME_PIPELINE_PREFIXES = ['pipeline:', 'managed-pipeline:', 'mcp-pipeline:'] as const

/** Unscope a runtime pipeline id back to the bare pipeline id stored in the editor. */
function unscopeLocalPipelineId(projectPath: string, runtimeId: string): string | null {
  const value = unscopedRuntimeId(projectPath, runtimeId)
  if (!value) return null
  for (const prefix of RUNTIME_PIPELINE_PREFIXES) {
    if (value.startsWith(prefix)) return value.slice(prefix.length)
  }
  return null
}

function runLogTab(pipeline: Pipeline, pipelineId: string, branch: string, cwd: string): Tab {
  const paneId = `rp:${pipelineId}:${branch}`
  return {
    id: `run:${pipelineId}:${branch}`,
    kind: 'run',
    title: pipeline.name,
    status: 'running',
    branch,
    root: leaf(paneId),
    focus: paneId,
    panes: {
      [paneId]: { id: paneId, kind: 'run', title: pipeline.name, cwd, term: emptyTerm() }
    }
  }
}

/** `HH:MM:SS`, the stamp the pipelines rail puts beside each log line. */
function clockStamp(): string {
  const d = new Date()
  return [d.getHours(), d.getMinutes(), d.getSeconds()]
    .map((n) => String(n).padStart(2, '0'))
    .join(':')
}

function shellPane(id: string, cwd: string, agent?: AiProvider): Pane {
  // No buffer, no input state: xterm.js and the PTY own everything a shell
  // pane does. Farol only tracks where it is, for the title bar.
  return {
    id,
    kind: 'shell',
    title: agent ? AI_LABELS[agent] : api.shellName,
    cwd,
    ...(agent ? { agent } : {})
  }
}

function tabsFromSession(sess: ProjectSession): Tab[] {
  const tabs = sess.tabs.map((t) => ({
    id: t.id,
    kind: t.kind === 'agent' ? ('agent' as const) : ('shell' as const),
    title: t.title || api.shellName,
    status: null,
    ownerTabId: t.ownerTabId,
    branch: t.branch,
    root: t.root as PaneNode,
    focus: t.focus,
    panes: Object.fromEntries(
      t.panes.map((p) => [
        p.id,
        p.kind === 'agent'
          ? {
              id: p.id,
              kind: 'agent' as const,
              title: p.title || 'Chat',
              cwd: p.cwd,
              taskId: p.taskId,
              status: (p.status === 'idle'
                ? 'idle'
                : p.status === 'completed' || p.status === 'cancelled'
                  ? p.status
                  : 'needs-attention') as AgentPane['status'],
              attempt: p.attempt,
              provider: p.provider,
              mode: normalizeMode(p.mode),
              ...(p.model ? { model: p.model } : {}),
              ...(p.effort ? { effort: p.effort } : {}),
              ...(p.autoApprove === false ? { autoApprove: false } : {}),
              ...(p.context ? { context: p.context } : {}),
              // The session loader checked it, and left out `waking`: no woken turn survives a restart.
              ...(p.babysit ? { babysit: p.babysit } : {}),
              messages: trimAgentMessages(
                [
                  ...p.messages,
                  ...(p.status === 'idle' || p.status === 'completed' || p.status === 'cancelled'
                    ? []
                    : [
                        {
                          role: 'system' as const,
                          text: 'Farol restarted. This managed process stopped; send a message to continue.'
                        }
                      ])
                ].map(sanitizeAgentMessage)
              )
            }
          : { id: p.id, kind: 'shell' as const, title: p.title || api.shellName, cwd: p.cwd }
      ])
    )
  }))
  const shellIds = new Set(tabs.filter((tab) => tab.kind === 'shell').map((tab) => tab.id))
  const fallback =
    (shellIds.has(sess.activeTab) ? sess.activeTab : undefined) ??
    tabs.find((tab) => tab.kind === 'shell')?.id
  return tabs.map((tab) =>
    tab.kind === 'agent' && tab.ownerTabId !== tab.id && (!tab.ownerTabId || !shellIds.has(tab.ownerTabId))
      ? { ...tab, ownerTabId: fallback }
      : tab
  )
}

function scopeSessionPanes(sess: ProjectSession, projectPath: string): ProjectSession {
  const paneIds = new Map<string, string>()
  for (const tab of sess.tabs) {
    for (const pane of tab.panes) paneIds.set(pane.id, scopedRuntimeId(projectPath, pane.id))
  }
  const scopeNode = (node: ProjectSession['tabs'][number]['root']): typeof node =>
    node.t === 'leaf'
      ? { ...node, id: paneIds.get(node.id) ?? scopedRuntimeId(projectPath, node.id) }
      : { ...node, a: scopeNode(node.a), b: scopeNode(node.b) }
  return {
    ...sess,
    tabs: sess.tabs.map((tab) => ({
      ...tab,
      root: scopeNode(tab.root),
      focus: paneIds.get(tab.focus) ?? scopedRuntimeId(projectPath, tab.focus),
      panes: tab.panes.map((pane) => ({
        ...pane,
        id: paneIds.get(pane.id) ?? scopedRuntimeId(projectPath, pane.id),
        ...(pane.kind === 'agent'
          ? { taskId: scopedRuntimeId(projectPath, pane.taskId) }
          : {})
      }))
    }))
  }
}

function toSession(tabs: Tab[], activeTab: string, selId: string | null): ProjectSession {
  const savedTabs = tabs.filter((t) => t.kind === 'shell' || t.kind === 'agent')
  return {
    sidebarW: 300,
    selId,
    activeTab: savedTabs.some((t) => t.id === activeTab) ? activeTab : (savedTabs[0]?.id ?? ''),
    tabs: savedTabs.map((t) => ({
      id: t.id,
      title: t.title,
      ...(t.kind === 'agent' ? { kind: 'agent' as const } : {}),
      ...(t.kind === 'agent' && t.ownerTabId ? { ownerTabId: t.ownerTabId } : {}),
      ...(t.branch ? { branch: t.branch } : {}),
      root: t.root,
      focus: t.focus,
      panes: Object.values(t.panes)
        .filter((p) => p.kind === 'shell' || p.kind === 'agent')
        .map((p) =>
          p.kind === 'agent'
            ? {
                id: p.id,
                title: p.title,
                cwd: p.cwd,
                kind: 'agent' as const,
                taskId: p.taskId,
                status: p.status,
                attempt: p.attempt,
                provider: p.provider,
                mode: p.mode,
                ...(p.model ? { model: p.model } : {}),
                ...(p.effort ? { effort: p.effort } : {}),
                ...(p.context ? { context: p.context } : {}),
                ...(p.babysit ? { babysit: p.babysit } : {}),
                // A restored transcript is for reading, not for replaying a
                // whole run's output — the workspace file is rewritten often.
                messages: p.messages.map((m) => ({
                  role: m.role,
                  text: m.text.length > MAX_SAVED_CHARS ? m.text.slice(-MAX_SAVED_CHARS) : m.text,
                  ...(m.plan ? { plan: m.plan } : {}),
                  ...(m.babysit ? { babysit: m.babysit } : {})
                }))
              }
            : { id: p.id, title: p.title, cwd: p.cwd }
        )
    }))
  }
}

function blankNode(): PipelineNode {
  return { id: 'n1', name: '', type: 'shell', cmd: '', after: [], gate: true, x: 72, y: 48 }
}

function disposeShells(tabList: Tab[]): void {
  tabList.forEach((t) =>
    leaves(t.root).forEach((id) => {
      if (t.panes[id]?.kind === 'shell') void api.shell.dispose(id)
    })
  )
}

function cancelAgents(tabList: Tab[]): void {
  for (const tab of tabList) {
    for (const pane of Object.values(tab.panes)) {
      if (pane.kind === 'agent') void api.agent.dispose(pane.taskId)
    }
  }
}

const normPath = trimSlashes

/**
 * Absolute path shown the way the spec shows it — home-relative. The home
 * prefix is recovered by subtracting the project's display path from its real
 * one, which only holds when the project is itself under home.
 */
function displayPath(p: string, project: Project | null): string {
  if (!p) return ''
  if (!project) return p
  if (normPath(p) === normPath(project.path)) return project.display
  if (!project.display.startsWith('~')) return p
  const rel = project.display.replace(/^~[/\\]?/, '')
  const home = rel ? project.path.slice(0, project.path.length - rel.length) : project.path
  return home && p.startsWith(home) ? `~/${p.slice(home.length).replace(/^[/\\]+/, '')}` : p
}

/**
 * Branch the active tab is working on. Prefer the tab's pinned branch, then
 * the worktree that owns the focused pane's cwd, then the main checkout.
 */
/** The checkout a shell or worktree tab's chat works in: its worktree, or the project. */
function checkoutOfOwner(owner: Tab, projectPath: string, git: GitInfo): string {
  const pane = owner.panes[owner.focus]
  const cwd = pane && (pane.kind === 'shell' || pane.kind === 'run') ? pane.cwd : projectPath
  return owningWorktree(cwd || projectPath, git.worktrees ?? [])?.path ?? projectPath
}

function branchForTab(tab: Tab | undefined, projectPath: string, git: GitInfo): string {
  if (tab?.branch) return tab.branch
  const cwd = tab?.panes[tab.focus]?.cwd ?? projectPath
  return owningWorktree(cwd, git.worktrees ?? [])?.branch || git.branch || '—'
}

function agentChatTab(owner: Tab | undefined, project: Project, branch: string, settings: AppSettings): Tab {
  const cwd = owner?.panes[owner.focus]?.cwd || project.path
  const prefix = owner ? 'agent:' + owner.id : watchTaskPrefix + crypto.randomUUID()
  const { agent, model } = modeDefault(settings, 'build')
  const taskId = scopedRuntimeId(project.path, `${prefix}:${Date.now()}`)
  const paneId = `ap:${taskId}`
  return {
    id: taskId,
    kind: 'agent',
    title: 'Chat',
    status: null,
    // A repository watch owns its chat independently of terminal tabs.
    ownerTabId: owner?.id ?? taskId,
    branch,
    root: leaf(paneId),
    focus: paneId,
    panes: {
      [paneId]: {
        id: paneId,
        kind: 'agent',
        title: 'Chat',
        cwd,
        taskId,
        status: 'idle',
        attempt: 0,
        provider: agent,
        mode: 'build',
        ...(model ? { model } : {}),
        messages: []
      }
    }
  }
}

function appendAgentMessages(pane: AgentPane, messages: AgentMessage[]): AgentPane {
  return { ...pane, messages: trimAgentMessages(messages) }
}

function applyAgentOutputEvent(
  pane: AgentPane,
  event: Extract<AgentTaskEvent, { kind: 'output' }>
): AgentPane {
  const chunk = event.chunk
  const messages = [...pane.messages]
  const last = messages[messages.length - 1]
  // Only plain prose keeps growing; a card or an oversized turn is closed.
  if (
    last?.role === 'assistant' &&
    !last.tool &&
    !last.pipeline &&
    !last.question &&
    last.text.length < MAX_MESSAGE_CHARS
  ) {
    messages[messages.length - 1] = planMessage({ ...last, text: last.text + chunk }, pane.mode)
  } else {
    messages.push(planMessage({ role: 'assistant', text: chunk }, pane.mode))
  }
  return appendAgentMessages(pane, messages)
}

function applyAgentQuestionEvent(
  pane: AgentPane,
  event: Extract<AgentTaskEvent, { kind: 'question' }>
): AgentPane {
  const card = {
    requestId: event.requestId,
    questions: event.questions,
    ...(event.answers ? { answers: event.answers } : {}),
    ...(event.dismissed ? { dismissed: true } : {})
  }
  const message = {
    role: 'system' as const,
    text: event.dismissed
      ? 'Questions dismissed'
      : event.answers
        ? event.questions
            .map((q, i) => `${q.header}: ${(event.answers?.[i] ?? []).join(', ')}`)
            .join('; ')
        : event.questions.map((q) => q.header).join(', '),
    question: card
  }
  return appendAgentMessages(
    pane,
    upsertMessage(pane.messages, (item) => item.question?.requestId === event.requestId, message)
  )
}

function applyAgentToolEvent(
  pane: AgentPane,
  event: Extract<AgentTaskEvent, { kind: 'tool' }>
): AgentPane {
  const existing = [...pane.messages]
    .reverse()
    .find((item) => item.tool?.toolId === event.toolId)
  // The finishing event names the tool but repeats none of its input,
  // so the card it closes keeps the detail it was opened with.
  const card: AgentToolCard = existing?.tool ?? { toolId: event.toolId, name: event.name, state: event.state }
  const now = Date.now()
  const tool: AgentToolCard = {
    ...card,
    name: event.name || card.name,
    ...(event.detail ? { detail: event.detail } : {}),
    ...(event.auto ? { auto: true } : {}),
    // The card times the call from its first event; a call first seen finished has no duration.
    ...(event.state === 'running' && !card.startedAt ? { startedAt: now } : {}),
    ...(event.state !== 'running' && card.startedAt && !card.endedAt ? { endedAt: now } : {}),
    ...(event.output ? { output: event.output, ...(event.outputLines ? { outputLines: event.outputLines } : {}) } : {}),
    ...(event.todos ? { todos: event.todos } : {}),
    state: event.state
  }
  const message = {
    role: 'system' as const,
    text: `${tool.name}${tool.detail ? ` — ${tool.detail}` : ''}`,
    tool
  }
  return appendAgentMessages(
    pane,
    upsertMessage(pane.messages, (item) => item.tool?.toolId === event.toolId, message)
  )
}

function applyAgentPipelineEvent(
  pane: AgentPane,
  event: Extract<AgentTaskEvent, { kind: 'pipeline' }>,
  localPipelineId: (runtimeId: string) => string | null,
  tabs: Tab[],
  project: Project | null,
  git: GitInfo
): AgentPane {
  // The tab a pipeline run streams to is addressed the same way
  // runPipeline() addresses one it started directly — by pipeline
  // and the branch the owning tab is on.
  const owner = tabs.find((t) =>
    Object.values(t.panes).some((p) => p.kind === 'agent' && p.taskId === event.taskId)
  )
  const branch = owner && project ? branchForTab(owner, project.path, git) : ''
  const pipelineId = localPipelineId(event.pipelineId) ?? event.pipelineId
  const sameCard = (item: AgentMessage): boolean =>
    item.pipeline?.pipelineId === pipelineId && item.pipeline.startedAt === event.startedAt
  // Step results come from the runner's own events; keep what the card already has.
  const steps = pane.messages.find(sameCard)?.pipeline?.steps
  const pipeline: AgentPipelineCard = {
    runId: event.runId,
    pipelineId,
    pipelineName: event.pipelineName,
    status: event.status,
    startedAt: event.startedAt,
    finishedAt: event.finishedAt,
    durationMs: event.durationMs,
    tabId: `run:${pipelineId}:${branch}`,
    ...(event.git ? { git: event.git } : {}),
    ...(steps ? { steps } : {})
  }
  const message = {
    role: 'system' as const,
    text: event.git?.detail || pipelineActivityText(pipeline),
    pipeline
  }
  return appendAgentMessages(
    pane,
    upsertMessage(pane.messages, sameCard, message)
  )
}

function applyAgentStatusEvent(
  pane: AgentPane,
  event: Extract<AgentTaskEvent, { kind: 'status' }>
): AgentPane {
  const announce =
    event.status !== 'validating' && event.status !== 'completed' && event.status !== 'asking'
  const message = event.message
  return {
    ...pane,
    status: event.status,
    attempt: event.attempt,
    messages: announce
      ? trimAgentMessages([...pane.messages, { role: 'system', text: message }])
      : pane.messages
  }
}

/** Fold one agent-stream event into the pane transcript. */
function applyAgentEvent(
  pane: AgentPane,
  event: AgentTaskEvent,
  localPipelineId: (runtimeId: string) => string | null,
  tabs: Tab[],
  project: Project | null,
  git: GitInfo
): AgentPane {
  // A subagent's own activity stays on its card.
  if (isDelegateActivity(event)) return appendAgentMessages(pane, applyDelegateActivity(pane.messages, event))
  if (event.kind === 'delegate') return appendAgentMessages(pane, applyDelegateEvent(pane.messages, event))
  if (event.kind === 'approval') return appendAgentMessages(pane, applyApprovalEvent(pane.messages, event))
  if (event.kind === 'output') return applyAgentOutputEvent(pane, event)
  if (event.kind === 'assistant') {
    return appendAgentMessages(pane, [
      ...pane.messages,
      planMessage({ role: 'assistant', text: event.text }, pane.mode)
    ])
  }
  if (event.kind === 'tool') return applyAgentToolEvent(pane, event)
  if (event.kind === 'question') return applyAgentQuestionEvent(pane, event)
  if (event.kind === 'user') {
    // A turn Farol woke to babysit the pull request shows as its card, not as its long prompt.
    const babysit = takeWakeCard(event.taskId, event.text)
    return appendAgentMessages(pane, [
      ...pane.messages,
      { role: 'user', text: event.text, at: Date.now(), ...(babysit ? { babysit } : {}) }
    ])
  }
  if (event.kind === 'provider') {
    // A new provider starts its own session; the old reading no longer applies.
    return appendAgentMessages(
      { ...pane, provider: event.provider, model: event.model, mode: event.mode, usage: undefined },
      [...pane.messages, { role: 'system', text: event.reason }]
    )
  }
  if (event.kind === 'context') return { ...pane, context: event.context }
  if (event.kind === 'usage') return { ...pane, usage: event.usage ?? undefined }
  // The turn panel listens for this itself; pipeline cards keep their turn's file count and undo state.
  if (event.kind === 'turns') return applyTurnsEvent(pane, event)
  if (event.kind === 'pipeline') {
    // Runner start/end owns the card; the agent's event only names the turn it ran in.
    // Start-failed pipelines (error:) and Git actions never emit a RunEvent.
    if (!event.git && !event.runId?.startsWith('error:')) return linkRunTurn(pane, event.runId, event.turn)
    return applyAgentPipelineEvent(pane, event, localPipelineId, tabs, project, git)
  }
  return applyAgentStatusEvent(pane, event)
}

type LastRunOut = { paneId: string; nodeId: string } | null

interface RunEventHandlerDeps {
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

function handleRunEnd(ctx: RunEventCtx, e: Extract<RunEvent, { kind: 'end' }>): void {
  const { branch, tabId, paneId, nodes, byId, total, deps, term, patchRun } = ctx
  deps.lastRunOut.current = null
  const failedName = e.failedNodeId
    ? byId.get(e.failedNodeId)?.name || e.failedNodeId
    : nodes[e.failedAt ?? 0]?.name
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

function handleRunEvent(e: RunEvent, deps: RunEventHandlerDeps): void {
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

function resolveRunBranch(project: Project | null, active: Tab | undefined, git: GitInfo): string {
  if (project) return branchForTab(active, project.path, git)
  return git.branch || '—'
}

function togglePathFlag(
  set: Dispatch<SetStateAction<ReadonlySet<string>>>,
  projectPath: string,
  on: boolean
): void {
  set((prev) => {
    if (on === prev.has(projectPath)) return prev
    const next = new Set(prev)
    if (on) next.add(projectPath)
    else next.delete(projectPath)
    return next
  })
}

type WorkspaceActionKind = 'branch' | 'chat' | 'changes'

interface ProjectWorkspaceProps {
  watchOwners?: Map<string,string>
  project: Project
  visible: boolean
  /** Rail poke for a keep-mounted workspace — nonce 0 means "not for this path". */
  workspaceAction: { kind: WorkspaceActionKind; nonce: number }
  /** A link the app asked to open in the Browser panel. */
  browserUrl: string | null
  onBrowserUrlHandled: () => void
  /** Report this checkout's git state to the project rail; null when it is not a repository. */
  onGitStateChange: (projectPath: string, state: GitRailState | null) => void
  onOpenProject: () => void
  /** Open or focus a checkout; `chat` is a first message for its chat, sent once it has loaded. */
  onOpenPath: (path: string, chat?: string) => void
  /** A message another checkout handed to this one's chat (a ticket started here); nonce 0 when none. */
  chatHandoff: { text: string; nonce: number }
  onChatHandoffDone: (nonce: number) => void
  usage: ProviderUsage[]
  onRefreshUsage: () => void
  /** Tell the project rail when this checkout's agent is working. */
  onAgentBusyChange?: (projectPath: string, busy: boolean) => void
  /** Tell the project rail when a finished chat still needs to be opened. */
  onAgentUnreadChange?: (projectPath: string, unread: boolean) => void
}

/** Keep terminal scrollback and the live browser guest when the workspace changes layouts. */
const KEEP_MOUNTED: readonly Surface[] = ['terminal', 'browser']

export function ProjectWorkspace({
  watchOwners,
  project,
  visible,
  workspaceAction,
  browserUrl,
  onBrowserUrlHandled,
  onGitStateChange,
  onOpenProject,
  onOpenPath,
  chatHandoff,
  onChatHandoffDone,
  usage,
  onRefreshUsage,
  onAgentBusyChange,
  onAgentUnreadChange
}: ProjectWorkspaceProps) {

  const [git, setGit] = useState<GitInfo>(NO_GIT)

  const [tabs, setTabs] = useState<Tab[]>([])
  const [activeTab, activateTab] = useState<string>('')
  const [selectedChat,selectChat] = useState<string>()
  const setActiveTab = useCallback((id: SetStateAction<string>) => {
    selectChat(undefined)
    activateTab(id)
  },[])
  const [newTabOpen, setNewTabOpen] = useState(false)
  const [newTabError, setNewTabError] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)

  /** Which surfaces are on screen, and how Chat / Code / Terminal are split. */
  const workspace = useWorkspaceLayout()
  const { reveal, split: splitSurface, surfaces } = workspace

  /** Text waiting to join the chat's draft (an element picked in the Browser), until the composer takes it. */
  const [chatInsert, setChatInsert] = useState<{ text: string; nonce: number } | undefined>(undefined)
  const insertSeq = useRef(0)
  const addToChat = useCallback(
    (text: string) => {
      setChatInsert({ text, nonce: ++insertSeq.current })
      reveal('chat')
    },
    [reveal]
  )
  const chatInserted = useCallback((nonce: number) => setChatInsert((prev) => (prev?.nonce === nonce ? undefined : prev)), [])
  useEffect(() => {
    if (!visible || !browserUrl) return
    reveal('browser')
    void api.browser.navigate(project.path, browserUrl)
    onBrowserUrlHandled()
  }, [visible, browserUrl, project.path, reveal, onBrowserUrlHandled])
  const code = useCodeWorkspace(project.path)
  // A closed project takes its browser page with it.
  useEffect(() => () => void api.browser.dispose(project.path), [project.path])

  const [pipelines, setPipelines] = useState<Pipeline[]>([])
  const [runs, setRuns] = useState<RunsByBranch>({})
  const [detailLogs, setDetailLogs] = useState<DetailLog[]>([])
  const [selId, setSelId] = useState<string | null>(null)
  const [editor, setEditor] = useState<EditorState | null>(null)
  const [updateVersion, setUpdateVersion] = useState<string | null>(null)
  const [settings, setSettings] = useState<AppSettings>(defaultSettings)
  const [pipesCollapsed, setPipesCollapsed] = useState(false)
  /** The right column's tab: the Pipelines list, or the checkout's Changes. */
  const [sidebarTab, setSidebarTab] = useState<SidebarTab>('pipelines')
  /** The repository's board, and the ticket open in the right column while the board is on screen. */
  const board = useBoard(project.path)
  const [ticketId, setTicketId] = useState<string | null>(null)
  /** The import panel, in the right column in place of a ticket. */
  const [importOpen, setImportOpen] = useState(false)
  const boardOnScreen = surfaces.includes('board')
  useEffect(() => {
    if (!boardOnScreen) {
      setTicketId(null)
      setImportOpen(false)
    }
  }, [boardOnScreen])
  const openTicket = ticketId ? (board.board.tickets.find((t) => t.id === ticketId) ?? null) : null
  const selectTicket = useCallback((id: string | null) => {
    setTicketId(id)
    if (id) setImportOpen(false)
  }, [])
  const [boardFilter, setBoardFilter] = useBoardFilter(project.path)
  const issueStatus = useIssueSync(project.path, board.board, visible && boardOnScreen, openTicket?.issue ? openTicket.id : null)
  /** Set once the session, git state and pipelines are in, so a handed-over message can start a chat. */
  const [projectLoaded, setProjectLoaded] = useState(false)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [clearChatConfirm, setClearChatConfirm] = useState(false)
  const [chatClearedNotice, setChatClearedNotice] = useState(false)
  const [activeShells, setActiveShells] = useState<Set<string>>(() => new Set())

  const seq = useRef({ shell: 1, pane: 0, split: 0 })
  const pipelinesRef = useRef<Pipeline[]>([])
  const settingsRef = useRef<AppSettings>(settings)
  const askAiRef = useRef<((prompt: string) => void) | undefined>(undefined)
  const gitPanel = useGitPanel(project.path, () => {
    const { agent, models } = settingsRef.current
    return { agent, model: models[agent] }
  }, {
    enabled: visible && git.isRepo,
    open: visible && !pipesCollapsed && sidebarTab === 'changes',
    onHeadChange: setGit,
    onAskAi: (prompt) => askAiRef.current?.(prompt)
  })

  const gitRail = useMemo(() => gitRailState(gitPanel.status), [gitPanel.status])
  // A checkout that is not showing keeps its last report, so the rail still has a line for it.
  useEffect(() => {
    onGitStateChange(project.path, git.isRepo ? gitRail : null)
  }, [project.path, git.isRepo, gitRail, onGitStateChange])
  useEffect(() => () => onGitStateChange(project.path, null), [project.path, onGitStateChange])

  const sourceControlOpen = !pipesCollapsed && sidebarTab === 'changes'
  /** ⌘⇧G and the title bar button: open the Changes tab, or step back to Pipelines. */
  const toggleSourceControl = useCallback(() => {
    if (!git.isRepo) return
    if (sourceControlOpen) {
      setSidebarTab('pipelines')
      return
    }
    setSidebarTab('changes')
    setPipesCollapsed(false)
  }, [git.isRepo, sourceControlOpen])

  const sendToAgentRef = useRef<(branch: string, cwd: string) => void>(() => {})
  const worktreeBusy = useRef(false)
  const lastRunOut = useRef<{ paneId: string; nodeId: string } | null>(null)
  /**
   * Per-pipeline generation: Stop / newer Start of the *same* pipeline bumps it so an
   * in-flight cancel→start cannot resurrect that run. Other pipelines keep their own
   * counter so concurrent Starts do not strand each other as permanently `running`.
   */
  const runStartGen = useRef<Record<string, number>>({})
  const activeRunSlots = useRef(new Map<string, { pipelineId: string; runtimeId: string; branch: string }>())
  const tabsRef = useRef<Tab[]>([])
  const gitRef = useRef<GitInfo>(NO_GIT)
  const composerRef = useRef<HTMLTextAreaElement>(null)
  const snapRef = useRef({
    project: null as Project | null,
    tabs: [] as Tab[],
    activeTab: '',
    selId: null as string | null
  })
  const persistEnabled = useRef(false)
  pipelinesRef.current = pipelines
  settingsRef.current = settings
  tabsRef.current = tabs
  gitRef.current = git
  snapRef.current = { project, tabs, activeTab, selId }
  const runtimePipelineId = (pipelineId: string): string =>
    scopedRuntimeId(project.path, `pipeline:${pipelineId}`)
  /** Managed Chat validation must not share the UI Run slot for the same pipeline. */
  const managedRuntimePipelineId = (pipelineId: string): string =>
    scopedRuntimeId(project.path, `managed-pipeline:${pipelineId}`)
  const localPipelineId = (runtimeId: string): string | null =>
    unscopeLocalPipelineId(project.path, runtimeId)

  const flushSession = (last: boolean): void => {
    if (last && !persistEnabled.current) return
    const s = snapRef.current
    if (!s.project || !s.tabs.some((t) => t.kind === 'shell' || t.kind === 'agent')) {
      if (!last) void api.session.clearLast()
      return
    }
    void api.session.save(s.project.path, toSession(s.tabs, s.activeTab, s.selId), last)
  }

  const nextPaneId = (): string =>
    scopedRuntimeId(project.path, `p${++seq.current.pane}_${Date.now().toString(36).slice(-3)}`)

  const pushLog = useCallback((text: string, color: string) => {
    setDetailLogs((prev) => [...prev, { t: clockStamp(), text, color }].slice(-MAX_DETAIL_LOGS))
  }, [])

  /* --------------------------------------------------------------- panes */

  /** Panes are addressed by id alone — ids are unique across every tab. */
  const patchPane = useCallback((paneId: string, fn: (p: Pane) => Pane) => {
    setTabs((prev) =>
      prev.map((t) =>
        t.panes[paneId] ? { ...t, panes: { ...t.panes, [paneId]: fn(t.panes[paneId]) } } : t
      )
    )
  }, [])

  const patchTab = useCallback((tabId: string, fn: (t: Tab) => Tab) => {
    setTabs((prev) => prev.map((t) => (t.id === tabId ? fn(t) : t)))
  }, [])

  /** Terminal tabs stay visible; agent tabs persist one hidden chat per shell/worktree. */
  const termTabs = useMemo(() => tabs.filter((t) => t.kind !== 'agent'), [tabs])
  const active = useMemo(
    () => termTabs.find((t) => t.id === activeTab) ?? termTabs[0],
    [termTabs, activeTab]
  )
  // Any terminal tab with a run in flight or a non-idle shell (a server, an agent session).
  const terminalBusy = useMemo(
    () => termTabs.some((t) => t.status === 'running' || Object.keys(t.panes).some((id) => activeShells.has(id))),
    [termTabs, activeShells]
  )
  const branchOwner = useMemo(() => chatOwnerFor(termTabs, active?.id ?? activeTab), [termTabs, active, activeTab])
  const chatOwner = tabs.find(t => t.id === selectedChat) ?? branchOwner
  const chatTab = useMemo(() => chatTabFor(tabs, chatOwner?.id), [tabs, chatOwner])
  const chatPane = useMemo(() => agentPaneFor(chatTab), [chatTab])

  const agentBusy = useMemo(
    () =>
      tabs.some((tab) =>
        Object.values(tab.panes).some((pane) => pane.kind === 'agent' && AGENT_LIVE.has(pane.status))
      ),
    [tabs]
  )

  // What the Chat tab should flag: a question waiting on the user outranks work in flight.
  const chatState = useMemo<'asking' | 'busy' | null>(() => {
    const asking = tabs.some((tab) =>
      Object.values(tab.panes).some((pane) => pane.kind === 'agent' && pane.status === 'asking')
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
  const chatOpen = visible && surfaces.includes('chat')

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

  const loadGit = useCallback(async (projectPath: string) => {
    setGit(await api.git.info(projectPath))
  }, [])

  /** Bring the terminal on screen beside whatever is already showing. */
  const showTerminal = useCallback((tabId?: string) => {
    if (tabId) setActiveTab(tabId)
    reveal('terminal')
  }, [reveal])

  /** Returns the pane that will take input, so callers can write into it. */
  const openShellTab = useCallback(
    (cwd: string, branch?: string): string | null => {
      if (!project) return null
      if (branch) {
        const existing = tabsRef.current.find((t) => t.kind === 'shell' && t.branch === branch)
        if (existing) {
          setActiveTab(existing.id)
          showTerminal(existing.id)
          return existing.focus
        }
      }
      const id = `sh${++seq.current.shell}`
      const paneId = nextPaneId()
      setTabs((prev) => [
        ...prev,
        {
          id,
          kind: 'shell',
          title: branch || api.shellName,
          status: null,
          branch,
          root: leaf(paneId),
          focus: paneId,
          panes: { [paneId]: shellPane(paneId, cwd) }
        }
      ])
      setActiveTab(id)
      showTerminal(id)
      return paneId
    },
    [project, showTerminal]
  )

  /** Make a worktree's independent chat on demand. Pass an owner when the active tab is a run. */
  const ensureChat = useCallback(
    (owner: Tab | undefined = chatOwner): { pane: AgentPane; owner: Tab } | null => {
      if (!project || !owner) return null
      const existing = chatTabFor(tabsRef.current, owner.id)
      const existingPane = agentPaneFor(existing)
      if (existingPane) return { pane: existingPane, owner }

      const tab = agentChatTab(
        owner,
        project,
        branchForTab(owner, project.path, gitRef.current),
        settingsRef.current
      )
      setTabs((prev) => chatTabFor(prev, owner.id) ? prev : [...prev, tab])
      return { pane: tab.panes[tab.focus] as AgentPane, owner }
    },
    [project, chatOwner]
  )

  /** Discard the active worktree's conversation. Other agents continue. */
  const clearChat = useCallback((hadMessages = false) => {
    if (!chatOwner) return
    if (chatOwner.kind === 'agent') {
      selectChat(undefined)
      setClearChatConfirm(false)
      return
    }
    const existing = chatTabFor(tabsRef.current, chatOwner.id)
    if (existing) {
      const pane = existing.panes[existing.focus]
      if (pane && pane.kind === 'agent') void api.agent.dispose(pane.taskId)
      setTabs((prev) => prev.filter((t) => t.id !== existing.id))
    }
    setClearChatConfirm(false)
    if (hadMessages) setChatClearedNotice(true)
    reveal('chat')
  }, [chatOwner, reveal])

  /** One chat per branch — this clears it and shows a blank composer, not a second tab. */
  const requestNewChat = useCallback(() => {
    if (!chatOwner) return
    const existing = chatTabFor(tabsRef.current, chatOwner.id)
    const hasMessages = (agentPaneFor(existing)?.messages.length ?? 0) > 0
    if (hasMessages) {
      setChatClearedNotice(false)
      setClearChatConfirm(true)
      reveal('chat')
      return
    }
    clearChat(false)
  }, [chatOwner, clearChat, reveal])

  /** Tabs share this project's checkout — no worktree, no branch switch. */
  const newShellTab = useCallback(() => {
    if (!project) return
    openShellTab(project.path)
  }, [project, openShellTab])

  /** Interactive coding CLI in a real PTY — OpenRouter key stays on that process only. */
  const newAgentTerminal = useCallback(() => {
    if (!project) return
    const agent = settingsRef.current.agent
    const id = `sh${++seq.current.shell}`
    const paneId = nextPaneId()
    setTabs((prev) => [
      ...prev,
      {
        id,
        kind: 'shell',
        title: AI_LABELS[agent],
        status: null,
        root: leaf(paneId),
        focus: paneId,
        panes: { [paneId]: shellPane(paneId, project.path, agent) }
      }
    ])
    setActiveTab(id)
    showTerminal(id)
  }, [project, showTerminal])

  /** Parallel branch work opens as its own project (separate worktree). */
  const openBranchDialog = useCallback(async () => {
    if (!project) return
    // Refresh at the moment the picker opens. Git state may still be loading
    // after a project switch, and worktrees can be added outside Farol.
    const fresh = await api.git.info(project.path)
    setGit(fresh)
    if (!fresh.isRepo) return
    setNewTabError(null)
    setNewTabOpen(true)
  }, [project])

  const actionSeen = useRef(0)
  useEffect(() => {
    if (!visible || !workspaceAction.nonce || workspaceAction.nonce === actionSeen.current) return
    actionSeen.current = workspaceAction.nonce
    if (workspaceAction.kind === 'branch') void openBranchDialog()
    else if (workspaceAction.kind === 'changes') {
      setSidebarTab('changes')
      setPipesCollapsed(false)
    } else {
      requestNewChat()
      reveal('chat')
    }
  }, [visible, workspaceAction, openBranchDialog, requestNewChat, reveal])

  const openWorktreeProject = useCallback(
    async (req: WorktreeRequest): Promise<{ ok: boolean; message: string }> => {
      if (!project || worktreeBusy.current) return { ok: false, message: '' }
      worktreeBusy.current = true
      setCreating(true)
      try {
        const res = await api.git.worktree(project.path, req)
        if (!res.ok || !res.path) {
          return { ok: false, message: res.message || 'could not open worktree' }
        }
        const same = normPath(res.path) === normPath(project.path)
        // Same checkout: stay put. Otherwise open/focus that worktree as a project.
        if (!same) onOpenPath(res.path)
        void loadGit(project.path)
        return { ok: true, message: '' }
      } finally {
        worktreeBusy.current = false
        setCreating(false)
      }
    },
    [project, onOpenPath, loadGit]
  )

  const createBranchProject = useCallback(
    async (req: WorktreeRequest) => {
      const res = await openWorktreeProject(req)
      if (!res.ok) {
        setNewTabError(res.message)
        return
      }
      setNewTabError(null)
      setNewTabOpen(false)
    },
    [openWorktreeProject]
  )

  const openExistingWorktree = useCallback(
    (branch: string) => {
      if (!project) return
      const tree = gitRef.current.worktrees?.find((worktree) => worktree.branch === branch)
      if (!tree) {
        setNewTabError(`Worktree for ${branch} is no longer available`)
        setNewTabOpen(true)
        void loadGit(project.path)
        return
      }

      if (normPath(tree.path) !== normPath(project.path)) onOpenPath(tree.path)
      setNewTabError(null)
      setNewTabOpen(false)
    },
    [project, loadGit, onOpenPath]
  )

  const closeTab = useCallback(
    (id: string) => {
      const tab = tabsRef.current.find((t) => t.id === id)
      if (!tab) return
      if (tab.kind === 'shell' && tabsRef.current.filter((t) => t.kind === 'shell').length <= 1) return
      if (tab.kind === 'agent') {
        const pane = agentPaneFor(tab)
        if (pane) void api.agent.dispose(pane.taskId)
      }
      const linkedAgents = tabsRef.current.filter((t) => t.kind === 'agent' && t.ownerTabId === id)
      for (const linked of linkedAgents) {
        const pane = agentPaneFor(linked)
        if (pane) void api.agent.dispose(pane.taskId)
      }
      // Closing a run tab stops watching it; the run itself keeps going.
      leaves(tab.root).forEach((paneId) => {
        if (tab.panes[paneId]?.kind === 'shell') void api.shell.dispose(paneId)
      })
      const list = tabsRef.current.filter((t) => t.kind !== 'agent')
      const idx = list.findIndex((t) => t.id === id)
      const rest = list.filter((t) => t.id !== id)
      setTabs((prev) => prev.filter((t) => t.id !== id && t.ownerTabId !== id))
      if (activeTab === id) setActiveTab(rest[Math.max(0, idx - 1)]?.id ?? '')
    },
    [activeTab]
  )

  /** Split the focused shell pane; new pane starts in the same directory. */
  const splitPane = useCallback(
    (dir: 'row' | 'col') => {
      const tab = tabsRef.current.find((t) => t.id === activeTab)
      if (!tab || tab.kind !== 'shell') return
      const focus = tab.panes[tab.focus]
      if (!focus || focus.kind !== 'shell') return
      const paneId = nextPaneId()
      const splitId = `s${++seq.current.split}`
      patchTab(tab.id, (t) => ({
        ...t,
        root: splitLeaf(t.root, t.focus, dir, paneId, splitId),
        focus: paneId,
        panes: { ...t.panes, [paneId]: shellPane(paneId, focus.cwd) }
      }))
      reveal('terminal')
    },
    [activeTab, patchTab, reveal]
  )

  const closePane = useCallback(
    (tabId: string, paneId: string) => {
      const tab = tabsRef.current.find((t) => t.id === tabId)
      if (!tab) return
      const nextRoot = removeLeaf(tab.root, paneId)
      if (!nextRoot) {
        closeTab(tabId)
        return
      }
      if (tab.panes[paneId]?.kind === 'shell') void api.shell.dispose(paneId)
      const remaining = leaves(nextRoot)
      patchTab(tabId, (t) => {
        const panes = { ...t.panes }
        delete panes[paneId]
        return {
          ...t,
          root: nextRoot,
          focus: remaining.includes(t.focus) ? t.focus : remaining[remaining.length - 1]!,
          panes
        }
      })
    },
    [closeTab, patchTab]
  )

  /* ------------------------------------------------------------- project */

  const loadProject = useCallback(
    async () => {
      persistEnabled.current = false
      setNewTabOpen(false)
      setEditor(null)
      setRuns({})
      setDetailLogs([])

      const rawSession = await api.session.load(project.path)
      const sess = rawSession ? scopeSessionPanes(rawSession, project.path) : null
      if (sess) {
        const restored = tabsFromSession(sess)
        seq.current = sessionSeq(rawSession?.tabs ?? [])
        setTabs(restored)
        const firstTerm = restored.find((t) => t.kind !== 'agent')
        setActiveTab(
          restored.some((t) => t.id === sess.activeTab && t.kind !== 'agent')
            ? sess.activeTab
            : (firstTerm?.id ?? '')
        )
      } else {
        seq.current = { shell: 1, pane: 0, split: 0 }
        const paneId = nextPaneId()
        setTabs([
          {
            id: 'sh1',
            kind: 'shell',
            title: api.shellName,
            status: null,
            root: leaf(paneId),
            focus: paneId,
            panes: { [paneId]: shellPane(paneId, project.path) }
          }
        ])
        setActiveTab('sh1')
      }

      await loadGit(project.path)
      const loaded = await api.pipelines.load(project.path)
      setPipelines(loaded)
      const keep =
        sess?.selId && loaded.some((x) => x.id === sess.selId) ? sess.selId : (loaded[0]?.id ?? null)
      setSelId(keep)
      persistEnabled.current = true
    },
    [project.path, loadGit]
  )

  useEffect(() => {
    let cancelled = false
    void (async () => {
      setSettings(await api.settings.load())
      if (cancelled) return
      await loadProject()
      persistEnabled.current = true
      if (!cancelled) setProjectLoaded(true)
      // Live CLI catalogs — fail soft so a missing binary never blocks startup.
      void api.agentModels.refresh().then((result) => {
        if (!cancelled && result.settings.catalogs) {
          setSettings((prev) => ({ ...prev, catalogs: result.settings.catalogs }))
        }
      })
    })()
    return () => {
      cancelled = true
    }
  }, [loadProject])

  useEffect(() => {
    if (visible) void api.settings.load().then(setSettings)
  }, [visible])

  useEffect(() => {
    return api.ui.onSettings(() => setSettingsOpen(true))
  }, [])

  useEffect(() => api.shell.onActivity(({ paneId, active: shellActive }) => {
    setActiveShells((current) => {
      const next = new Set(current)
      if (shellActive) next.add(paneId)
      else next.delete(paneId)
      return next
    })
  }), [])

  useEffect(() => {
    if (!persistEnabled.current || !project) return
    const t = window.setTimeout(() => flushSession(true), 400)
    return () => window.clearTimeout(t)
  }, [project, tabs, activeTab, selId])

  useEffect(() => {
    const onGone = (): void => {
      if (persistEnabled.current && snapRef.current.project) flushSession(true)
    }
    window.addEventListener('beforeunload', onGone)
    window.addEventListener('pagehide', onGone)
    return () => {
      onGone()
      window.removeEventListener('beforeunload', onGone)
      window.removeEventListener('pagehide', onGone)
      cancelAgents(tabsRef.current)
      disposeShells(tabsRef.current)
    }
  }, [])


  // Agents (and other editors) rewrite `.farol/pipelines.json` on disk —
  // pick that up without requiring an app restart.
  useEffect(
    () =>
      api.pipelines.onChanged((changed) => {
        if (normPath(changed.projectPath) !== normPath(project.path)) return
        setPipelines(changed.pipelines)
        setSelId((cur) =>
          cur && changed.pipelines.some((p) => p.id === cur) ? cur : (changed.pipelines[0]?.id ?? null)
        )
      }),
    [project.path]
  )

  useEffect(
    () => api.update.onStatus((s) => setUpdateVersion(s.state === 'ready' ? s.version : null)),
    []
  )

  const persist = useCallback(
    (next: Pipeline[]) => {
      setPipelines(next)
      if (project) void api.pipelines.save(project.path, next)
    },
    [project]
  )

  /* --------------------------------------------------------- shell wiring */

  // xterm panes stream their own data; the app only follows `cd` for titles.
  useEffect(
    () =>
      api.shell.onCwd(({ paneId, cwd }) => {
        setTabs((prev) => {
          const shell = prev.find((tab) => tab.kind === 'shell' && tab.panes[paneId]?.kind === 'shell')
          if (!shell) return prev
          const shellPane = shell.panes[paneId]
          if (shellPane?.kind !== 'shell') return prev
          const nextPanes = {
            ...shell.panes,
            [paneId]: { ...shellPane, cwd }
          }
          const agentTab = chatTabFor(prev, shell.id)
          const agent = agentPaneFor(agentTab)
          const syncAgent = shell.focus === paneId && agent?.cwd !== cwd
          return prev.map((tab) => {
            if (tab.id === shell.id) return { ...shell, panes: nextPanes }
            if (syncAgent && agentTab?.id === tab.id && agent) {
              return {
                ...tab,
                panes: {
                  ...tab.panes,
                  [agent.id]: { ...agent, cwd }
                }
              }
            }
            return tab
          })
        })
      }),
    [setTabs]
  )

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
        patchPane(pane.id, current => current.kind === 'agent' ? appendAgentMessages(current,[...current.messages,{role:'system',text:'This is a dedicated watch chat. Open its worktree for a manual turn.'}]) : current)
        return
      }
      const clean = text.trim()
      if (!clean) return
      const provider = providerOverride ?? pane.provider
      const model = modelOverride === null ? undefined : (modelOverride ?? pane.model)
      const requestedMode = modeOverride ?? pane.mode
      const mode = normalizeMode(requestedMode)
      if (!immediate && AGENT_LIVE.has(pane.status)) {
        // The agent is working: hold the message until it finishes or "Send now".
        const queued: PendingMessage = { id: crypto.randomUUID(), text: clean, provider, ...(model ? { model } : {}), mode }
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
      const availablePipelines = pipelinesRef.current
        .filter((pipeline) => pipeline.nodes.length)
        .map((pipeline) => ({ ...pipeline, id: managedRuntimePipelineId(pipeline.id) }))
      if (!availablePipelines.length && mode === 'build') {
        failStart('No validation pipelines are configured — Chat cannot start until this project has at least one.')
        return
      }

      const ownerPane = owner.panes[owner.focus]
      const ownerCwd =
        ownerPane && (ownerPane.kind === 'shell' || ownerPane.kind === 'run') ? ownerPane.cwd : undefined
      const cwd = cwdOverride || ownerCwd || pane.cwd || project.path
      const checkout = pane.babysit?.repo ? cwd : owningWorktree(cwd, git.worktrees ?? [])?.path ?? project.path
      const branch = branchForTab(owner, project.path, git)
      // Only used when the main process lost the task (a restart): rebuild the
      // chat from the transcript and what the pane saved.
      const restored = restoredAgentContext(
        pane.messages.flatMap((message) => (message.role === 'user' ? [message.text] : [])),
        pane.context
      )
      const startRequest = {
        id: pane.taskId,
        prompt: clean,
        provider,
        ...(model ? { model } : {}),
        ...(pane.effort ? { effort: pane.effort } : {}),
        mode,
        autoApprove: pane.autoApprove ?? settingsRef.current.autoApprove,
        ...(fallbacks.length ? { fallbacks } : {}),
        pipelines: availablePipelines,
        cwd,
        checkout,
        branch,
        ...(restored ? { context: restored } : {})
      }
      const runAgent = async (operation: 'message' | 'start'): Promise<void> => {
        const message = () =>
          api.agent.message(pane.taskId, clean, provider, availablePipelines, model, mode, fallbacks, cwd, checkout, pane.effort)
        try {
          // A restart can remove a chat. A prior Stop can leave it winding down.
          if (operation === 'message' && (await message()).ok) return
          const result = await api.agent.start(startRequest)
          if (result.ok) return
          const queued = await message()
          if (!queued.ok) failStart(result.message || queued.message)
        } catch {
          failStart('Could not connect to the agent.')
        }
      }

      if (pane.status === 'idle') {
        patchPane(pane.id, (current) =>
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
                        : `Choosing from ${availablePipelines.length} validation pipeline${availablePipelines.length === 1 ? '' : 's'}.`
                  }
                ]
              }
            : current
        )
        void runAgent('start')
        return
      }

      patchPane(pane.id, (current) =>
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
      )
      // Resume the same task so history and the selected provider carry forward.
      void runAgent('message')
    },
    [ensureChat, project, git, patchPane]
  )
  askAiRef.current = (prompt) => {
    reveal('chat')
    sendAgentMessage(prompt)
  }

  /* --------------------------------------------------------------- babysitting */

  /** The shell or worktree tab whose chat `pane` is. */
  const ownerOfPane = useCallback((pane: AgentPane): Tab | undefined => {
    const chat = tabsRef.current.find((tab) => tab.panes[pane.id])
    return tabsRef.current.find((tab) => tab.id === chat?.ownerTabId)
  }, [])

  /** The checkout a chat works in, and its branch; undefined outside a Git repository. */
  const placeOfOwner = useCallback(
    (owner: Tab): BabysitPlace | undefined =>
      project && gitRef.current.isRepo
        ? { checkout: checkoutOfOwner(owner, project.path, gitRef.current), branch: branchForTab(owner, project.path, gitRef.current) }
        : undefined,
    [project]
  )

  const babysit = useBabysit({
    owners:watchOwners,
    tabs,
    patchPane,
    wake: (pane, prompt, worktree) => {
      const owner = ownerOfPane(pane)
      if (owner) sendAgentMessage(prompt, undefined, owner, worktree, undefined, 'build')
    },
    locate: (pane) => {
      if (pane.babysit?.repo) return undefined
      const owner = ownerOfPane(pane)
      return owner && placeOfOwner(owner)
    },
    auto: { on: settings.autoBabysit, push: settings.gitActions, budget: settings.babysitBudget },
    merge: settings.babysitMerge ? settings.babysitMergeStrategy : undefined
  })
  const { pollSoon: pollBabysitSoon, begin: beginBabysit, claimWatch } = babysit

  const watchedPanes = agentPanes(tabs).filter((pane) => pane.babysit)
  const currentPr = gitPanel.github?.available ? gitPanel.github.prs[0] : undefined
  const changesPane =
    watchedPanes.find(p => p.babysit?.url && p.babysit.url === currentPr?.url && p.babysit.state.status === 'watching') ??
    agentPaneFor(chatTabFor(tabs, branchOwner?.id))

  const startRepositoryWatch = useCallback(
    async (pr: RepositoryPr, opts: BabysitStart & { merge: boolean }) => {
      if (!pr.eligible || pr.state !== 'OPEN') return 'This PR is read-only or closed.'
      const key = watchKey(pr)
      const read = await api.git.babysitRead(project.path, pr.number, pr.repo)
      if (!read.ok) return read.message
      if (read.value.snapshot.state !== 'open' || read.value.headRepo !== pr.headRepo || read.value.branch !== pr.headRefName)
        return 'Refresh the PR before starting.'
      const existing = tabsRef.current.find((t) => {
        const w = agentPaneFor(t)?.babysit
        return w?.repo && watchIdentity(w) === key
      })
      const tab = existing ?? agentChatTab(undefined, project, pr.headRefName, settingsRef.current)
      const pane = agentPaneFor(tab)
      if (!pane || AGENT_LIVE.has(pane.status) || pane.status === 'asking') return 'The previous turn is still running.'
      const watch = {
        repo: pr.repo,
        headRepo: pr.headRepo,
        branch: pr.headRefName,
        pr: pr.number,
        url: pr.url,
        checkout: project.path,
        state: seedBabysit(opts.budget, read.value.snapshot),
        own: pane.babysit?.own ?? [],
        push: opts.push && pr.push,
        reply: opts.reply && pr.reply,
        merge: opts.merge && pr.merge,
        worktree: pane.babysit?.worktree
      }
      const next = { ...tab, title: 'PR #' + pr.number, panes: { [pane.id]: { ...pane, babysit: watch } } }
      if (!claimWatch(key,pane.taskId)) return 'Already watching in an open project.'
      setTabs((prev) => (existing ? prev.map((t) => (t.id === tab.id ? next : t)) : [...prev, next]))
      pollBabysitSoon(pane.taskId)
      return undefined
    },
    [project, claimWatch, pollBabysitSoon]
  )

  /** A line from Farol in a chat, outside any turn. */
  const sayInChat = useCallback(
    (paneId: string, text: string) =>
      patchPane(paneId, (pane) => (pane.kind === 'agent' ? { ...pane, messages: [...pane.messages, { role: 'system', text }] } : pane)),
    [patchPane]
  )

  /**
   * An explicit number starts a repository watch. The plain command follows the branch chat.
   */
  const startBabysit = useCallback(
    async (opts: BabysitStart, ownerOverride?: Tab): Promise<string | undefined> => {
      if (opts.pr !== undefined) {
        const result = await api.git.repositoryPrs(project.path,opts.pr)
        if (!result.ok) return result.message
        setSidebarTab('prs')
        setPipesCollapsed(false)
        return startRepositoryWatch(result.value[0],{...opts,push:opts.push && settingsRef.current.gitActions,merge:false})
      }
      const context = ensureChat(ownerOverride ?? branchOwner)
      const place = context && placeOfOwner(context.owner)
      if (!context || !place) return 'Open a Git project first.'
      return beginBabysit(context.pane, place, opts)
    },
    [ensureChat, placeOfOwner, beginBabysit,project,branchOwner,startRepositoryWatch]
  )

  const stopBabysitIn = useCallback(
    (pane: AgentPane) => {
      if (pane.babysit?.repo) cancelAgentTask(pane.taskId)
      patchPane(pane.id, (current) =>
        current.kind === 'agent' && current.babysit
          ? { ...current, babysit: { ...current.babysit, state: stopBabysit(current.babysit.state), waking: false, stoppedAt: current.messages.length } }
          : current
      )
    },
    [patchPane]
  )

  /** After the budget ran out: watch again, with as many more fixes as Settings gives a watch. */
  const keepBabysitting = useCallback(
    (pane: AgentPane) => {
      patchPane(pane.id, (current) => {
        if (current.kind !== 'agent' || !current.babysit) return current
        const { held: _held, stoppedAt: _stoppedAt, ...watch } = current.babysit
        return { ...current, babysit: { ...watch, state: extendBabysit(watch.state, settings.babysitBudget) } }
      })
      pollBabysitSoon(pane.taskId)
    },
    [patchPane, pollBabysitSoon, settings.babysitBudget]
  )

  /** `/babysit`, `/babysit #51` or `/babysit stop` in Chat. */
  const runBabysitCommand = useCallback(
    (command: NonNullable<ReturnType<typeof babysitCommand>>) => {
      const context = ensureChat()
      if (!context) return
      const { pane } = context
      if (command.kind === 'stop') {
        if (pane.babysit?.state.status === 'watching') stopBabysitIn(pane)
        else sayInChat(pane.id, 'This chat is not babysitting a pull request.')
        return
      }
      void startBabysit({ budget: settings.babysitBudget, push: true, reply: false, ...(command.pr !== undefined ? { pr: command.pr } : {}) }).then(
        (refused) => {
          if (refused) sayInChat(pane.id, refused)
        }
      )
    },
    [ensureChat, startBabysit, stopBabysitIn, sayInChat, settings.babysitBudget]
  )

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
      const gen = (runStartGen.current[pipelineId] = (runStartGen.current[pipelineId] ?? 0) + 1)
      const settlePending = (status: 'fail' | 'cancelled'): void => {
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
                label: runOutcomeLabel(status, branch, fmtTime(cur.startedAt))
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
        await api.run.start({ ...p, id: runtimeId }, cwd, branch)
      } catch {
        settlePending('fail')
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

  /* ------------------------------------------------------------ shortcuts */

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      handleWorkspaceKeyDown(e, {
        visible,
        newTabOpen,
        editor,
        paletteOpen,
        settingsOpen,
        setSettingsOpen,
        activeTab,
        active,
        focus: workspace.layout.focus,
        surfaces,
        termTabs,
        tabsRef,
        newShellTab,
        splitPane,
        closePane,
        closeTab,
        revealSurface: reveal,
        splitSurface,
        setPaletteOpen,
        setActiveTab,
        saveCodeFile: () => {
          void code.saveActive()
        },
        closeCodeTab: () => {
          if (code.activePath) code.requestClose(code.activePath)
        },
        toggleSourceControl
      })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [
    visible,
    termTabs,
    activeTab,
    active,
    workspace.layout.focus,
    surfaces,
    reveal,
    splitSurface,
    newTabOpen,
    editor,
    paletteOpen,
    settingsOpen,
    newShellTab,
    splitPane,
    closeTab,
    closePane,
    code,
    toggleSourceControl
  ])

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
    runStartGen.current[id] = (runStartGen.current[id] ?? 0) + 1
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

  const selected = pipelines.find((p) => p.id === selId) ?? null
  const runBranch = resolveRunBranch(project, active, git)

  const { data: loadedCodeFiles } = useQuery({
    queryKey: ['project-files', project.path],
    queryFn: () => api.project.listFiles(project.path),
    staleTime: 30_000
  })
  const codeFiles = loadedCodeFiles ?? NO_CODE_FILES

  const openRunLogs = useCallback(() => {
    if (!selId) return
    const tab =
      termTabs.find((t) => t.id === `run:${selId}:${runBranch}`) ??
      termTabs.find((t) => t.id.startsWith(`run:${selId}:`))
    if (tab) setActiveTab(tab.id)
    reveal('terminal')
  }, [selId, runBranch, termTabs, reveal])

  const paletteItems = useMemo((): PaletteItem[] => {
    const items: PaletteItem[] = [
      {
        id: 'view-chat',
        label: 'Chat view',
        group: 'View',
        run: () => workspace.show('chat')
      },
      {
        id: 'view-code',
        label: 'Code view',
        group: 'View',
        run: () => workspace.show('code')
      },
      {
        id: 'view-terminal',
        label: 'Terminal view',
        group: 'View',
        run: () => workspace.show('terminal')
      },
      {
        id: 'view-board',
        label: 'Board view',
        group: 'View',
        run: () => workspace.show('board')
      },
      {
        id: 'view-chat-browser',
        label: 'Chat · Browser',
        detail: 'view',
        group: 'View',
        run: () => workspace.show('chat-browser')
      },
      {
        id: 'view-split',
        label: 'Split view',
        group: 'View',
        run: () => workspace.show('split')
      },
      {
        id: 'new-terminal',
        label: 'New terminal',
        group: 'Actions',
        run: () => newShellTab()
      },
      {
        id: 'new-agent-terminal',
        label: 'New agent terminal',
        group: 'Actions',
        detail: AI_LABELS[settings.agent],
        run: () => newAgentTerminal()
      },
      {
        id: 'open-project',
        label: 'Open project…',
        group: 'Actions',
        run: () => onOpenProject()
      },
      ...(git.isRepo
        ? [
            {
              id: 'source-control',
              label: 'Source control',
              detail: '⌘⇧G',
              group: 'Actions',
              run: toggleSourceControl
            }
          ]
        : []),
      {
        id: 'settings',
        label: 'Settings',
        group: 'Actions',
        run: () => setSettingsOpen(true)
      },
      {
        id: 'focus-composer',
        label: 'Focus chat composer',
        group: 'Actions',
        run: () => {
          reveal('chat')
          window.setTimeout(() => composerRef.current?.focus(), 0)
        }
      }
    ]
    for (const p of pipelines) {
      items.push({
        id: `run:${p.id}`,
        label: `Run ${p.name}`,
        group: 'Pipelines',
        detail: `${p.nodes.length} steps`,
        run: () => void runPipeline(p.id)
      })
      items.push({
        id: `select:${p.id}`,
        label: p.name,
        group: 'Pipelines',
        detail: 'Select pipeline',
        run: () => {
          setSelId(p.id)
          setSidebarTab('pipelines')
          setPipesCollapsed(false)
        }
      })
    }
    for (const tab of termTabs) {
      items.push({
        id: `tab:${tab.id}`,
        label: tab.title,
        group: 'Tabs',
        detail: tab.kind,
        run: () => {
          setActiveTab(tab.id)
          reveal('terminal')
        }
      })
    }
    for (const file of codeFiles) {
      items.push({
        id: `file:${file}`,
        label: fileName(file),
        group: 'Files',
        detail: file,
        run: () => {
          reveal('code')
          void code.openFile(file)
        }
      })
    }
    return items
  }, [pipelines, termTabs, codeFiles, code.openFile, newShellTab, newAgentTerminal, onOpenProject, runPipeline, setSettingsOpen, settings.agent, git.isRepo, toggleSourceControl])

  const branchRuns = useMemo(() => {
    const out: Record<string, RunState> = {}
    for (const [pipelineId, byBranch] of Object.entries(runs)) {
      const r = byBranch[runBranch]
      if (r) out[pipelineId] = r
    }
    return out
  }, [runs, runBranch])

  const cwdLabel = displayPath(active?.panes[active.focus]?.cwd ?? project.path, project)

  const defaultChoice = modeDefault(settings, 'build')
  const worktreeRepoName = useMemo(
    () => primaryRepoFolderName(project.path, git.worktrees ?? []),
    [project.path, git.worktrees]
  )

  /** Chats with an agent at work: any open project's, from events, and this one's own panes. */
  const liveFromEvents = useLiveChats()
  const liveChats = useMemo(() => {
    const live = new Set(liveFromEvents)
    for (const tab of tabs) {
      for (const pane of Object.values(tab.panes)) {
        if (pane.kind === 'agent' && AGENT_LIVE.has(pane.status)) live.add(pane.taskId)
      }
    }
    return live
  }, [liveFromEvents, tabs])

  /** Hand a ticket to this checkout's chat, and put Chat beside the board to watch it move. */
  const workOnTicket = (ticket: Ticket): void => {
    sendAgentMessage(ticketTask(ticket))
    setTicketId(null)
    reveal('chat')
  }

  /**
   * Start a ticket in a worktree of its own: make (or reuse) the branch's worktree from this
   * checkout, mark the ticket with the branch, and hand the ticket to that worktree's chat.
   * Resolves to git's refusal, or null once the ticket is on its way.
   */
  const startTicketWorktree = async (ticket: Ticket, branch: string): Promise<string | null> => {
    if (worktreeBusy.current) return 'Another worktree is still being made.'
    worktreeBusy.current = true
    setCreating(true)
    try {
      const base = git.bare || git.detached || !git.branch ? undefined : git.branch
      const res = await api.git.worktree(project.path, { branch, ...(base ? { base } : {}) })
      if (!res.ok || !res.path) return res.message || 'Could not make the worktree.'
      // Marked even if the ticket changed meanwhile: the agent's claim sets the branch again.
      await board.apply([{ op: 'update', id: ticket.id, branch }])
      void loadGit(project.path)
      const task = ticketTask(ticket)
      setTicketId(null)
      if (normPath(res.path) === normPath(project.path)) {
        sendAgentMessage(task)
        reveal('chat')
      } else {
        onOpenPath(res.path, task)
      }
      return null
    } finally {
      worktreeBusy.current = false
      setCreating(false)
    }
  }

  /** Go to the worktree that has the ticket's branch out. */
  const openTicketWorktree = (ticket: Ticket): void => {
    const tree = git.worktrees?.find((worktree) => worktree.branch === ticket.branch)
    if (tree) onOpenPath(tree.path)
    else void loadGit(project.path)
  }

  // A ticket another checkout started here: its chat takes it once this checkout has loaded.
  const handoffSeen = useRef(0)
  useEffect(() => {
    if (!visible || !projectLoaded || !chatHandoff.nonce || chatHandoff.nonce === handoffSeen.current) return
    handoffSeen.current = chatHandoff.nonce
    sendAgentMessage(chatHandoff.text)
    reveal('chat')
    onChatHandoffDone(chatHandoff.nonce)
  }, [visible, projectLoaded, chatHandoff, sendAgentMessage, reveal, onChatHandoffDone])

  const loadIssues = useCallback((filter: IssueFilter) => api.board.issues(project.path, filter), [project.path])

  const ticketWorktree =
    openTicket && git.isRepo
      ? {
          place: ticketPlace(openTicket, git.detached ? null : git.branch || null, git.worktrees ?? []),
          base: git.branch,
          onStart: startTicketWorktree,
          onOpen: openTicketWorktree
        }
      : undefined

  return (
    <div
      style={{
        width: '100%',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        background: C.app,
        color: C.text,
        fontFamily: UI,
        fontSize: 13,
        WebkitFontSmoothing: 'antialiased',
        userSelect: 'none',
        overflow: 'hidden'
      }}
    >
      <Toolbar
        active={visible}
        project={project}
        view={workspace.view}
        onView={workspace.show}
        focus={workspace.layout.focus}
        surfaces={surfaces}
        onSplit={splitSurface}
        onCloseSurface={workspace.close}
        terminalBusy={terminalBusy}
        chatState={chatState}
        updateVersion={updateVersion}
        onInstallUpdate={() => api.update.install()}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenCommands={() => setPaletteOpen(true)}
        git={gitRail}
        sourceControlOpen={sourceControlOpen}
        onToggleSourceControl={git.isRepo ? toggleSourceControl : undefined}
      />

      <div style={{ flex: 1, minHeight: 0, display: 'flex' }}>
        <div style={{ flex: 1, minWidth: 0, display: 'flex' }}>
          <WorkspaceGrid
            layout={workspace.layout}
            keepMounted={KEEP_MOUNTED}
            onFocus={workspace.focus}
            onResize={workspace.resize}
            surfaces={{
              chat: (
                <ErrorBoundary compact>
                  <ChatPane
                    key={`${project.path}:${chatOwner?.id ?? 'chat'}`}
                    pane={chatPane}
                    pipelines={pipelines}
                    projectPath={project.path}
                    defaultProvider={defaultChoice.agent}
                    defaultModel={defaultChoice.model}
                    settings={settings}
                    usage={usage}
                    onRefreshUsage={onRefreshUsage}
                    onMessage={(text, provider, model, mode) => {
                      const command = babysitCommand(text)
                      if (command) runBabysitCommand(command)
                      else sendAgentMessage(text, provider, undefined, undefined, model ?? null, mode)
                    }}
                    babysit={
                      chatPane?.babysit
                        ? {
                            watch: chatPane.babysit,
                            read: babysit.reads[chatPane.taskId],
                            error: babysit.errors[chatPane.taskId],
                            onStop: () => stopBabysitIn(chatPane),
                            onKeepGoing: () => keepBabysitting(chatPane),
                            onOpenChanges: () => {
                              setSidebarTab(chatPane.babysit?.repo ? 'prs' : 'changes')
                              setPipesCollapsed(false)
                            }
                          }
                        : undefined
                    }
                    onAnswer={(requestId, answers) => {
                      if (chatPane) void api.agent.answer(chatPane.taskId, requestId, answers)
                    }}
                    onCancel={cancelAgent}
                    onSendPendingNow={sendPendingNow}
                    onRemovePending={removePending}
                    onFreshStart={freshStartChat}
                    onProviderChange={setAgentProvider}
                    onModeChange={setAgentMode}
                    effort={chatPane?.effort}
                    onEffortChange={setAgentEffort}
                    onExecutePlan={executePlan}
                    autoApprove={chatPane?.autoApprove ?? settings.autoApprove}
                    onAutoApproveChange={setAgentAutoApprove}
                    onApprove={(requestId, decision) => {
                      if (chatPane) void api.agent.respondApproval(chatPane.taskId, requestId, decision)
                    }}
                    onUndoDelegate={(delegateId, restore) =>
                      chatPane
                        ? api.agent.undoDelegate(chatPane.taskId, delegateId, restore)
                        : Promise.resolve({ ok: false, message: 'This chat is no longer open.' })
                    }
                    onUndoPipeline={(turn) =>
                      chatPane
                        ? api.agent.undoTurn(chatPane.taskId, turn, chatPane.cwd)
                        : Promise.resolve({ ok: false, message: 'This chat is no longer open.' })
                    }
                    onOpenPipeline={showTerminal}
                    onViewDiff={() => workspace.show('code')}
                    onOpenBoard={() => reveal('board')}
                    onNewChat={requestNewChat}
                    onLeaveWatch={()=>selectChat(undefined)}
                    clearChatConfirm={clearChatConfirm}
                    onConfirmClearChat={() => clearChat(true)}
                    onCancelClearChat={() => setClearChatConfirm(false)}
                    chatClearedNotice={chatClearedNotice}
                    onDismissChatCleared={() => setChatClearedNotice(false)}
                    composerRef={composerRef}
                    insert={chatInsert}
                    onInserted={chatInserted}
                  />
                </ErrorBoundary>
              ),
              code: (
                <ErrorBoundary compact>
                  <CodePane
                    projectPath={project.path}
                    tabs={code.tabs}
                    activePath={code.activePath}
                    active={code.active}
                    notice={code.notice}
                    onOpen={(path) => void code.openFile(path)}
                    onSelect={code.setActive}
                    onChange={code.updateContent}
                    onClose={code.requestClose}
                    onSave={() => void code.saveActive()}
                    onRevert={code.revertActive}
                    onDiscard={code.confirmClose}
                    onOverwrite={() => void code.overwriteSave()}
                    onCancelNotice={code.cancelNotice}
                  />
                </ErrorBoundary>
              ),
              browser: (
                <ErrorBoundary compact>
                  <BrowserPane
                    checkout={project.path}
                    branch={runBranch}
                    active={visible && surfaces.includes('browser')}
                    onAddToChat={addToChat}
                  />
                </ErrorBoundary>
              ),
              board: (
                <ErrorBoundary compact>
                  <BoardPane
                    repoName={worktreeRepoName}
                    board={board.board}
                    loaded={board.loaded}
                    error={board.error}
                    checkouts={git.worktrees?.length ?? 1}
                    selectedId={openTicket?.id ?? null}
                    liveChats={liveChats}
                    onSelect={selectTicket}
                    onApply={board.apply}
                    onWorkInChat={workOnTicket}
                    onImportIssues={
                      git.isRepo
                        ? () => {
                            setTicketId(null)
                            setImportOpen((open) => !open)
                          }
                        : undefined
                    }
                    importing={importOpen}
                    issueStatus={issueStatus}
                    branch={git.isRepo && !git.detached && !git.bare ? git.branch || null : null}
                    filter={boardFilter}
                    onFilter={setBoardFilter}
                  />
                </ErrorBoundary>
              ),
              terminal: (
                <TerminalPane
                  key={project.path}
                  tabs={termTabs}
                  activeId={active?.id ?? ''}
                  workspaceVisible={visible && surfaces.includes('terminal')}
                  branch={runBranch}
                  cwd={cwdLabel}
                  onSelect={setActiveTab}
                  onClose={closeTab}
                  onNew={newShellTab}
                  onFocusPane={(tabId, paneId) =>
                    patchTab(tabId, (tab) => (tab.focus === paneId ? tab : { ...tab, focus: paneId }))
                  }
                  onClosePane={closePane}
                  onResize={(tabId, nodeId, size) =>
                    patchTab(tabId, (tab) => ({
                      ...tab,
                      root: setSize(tab.root, nodeId, size)
                    }))
                  }
                  onSplitRight={() => splitPane('row')}
                  onSplitDown={() => splitPane('col')}
                  canSplit={!!active && active.kind === 'shell' && active.panes[active.focus]?.kind === 'shell'}
                  busy={active?.status === 'running' || !!active && Object.keys(active.panes).some((id) => activeShells.has(id))}
                />
              )
            }}
          />
        </div>

        {!openTicket && importOpen && boardOnScreen && (
          <ImportIssuesPanel
            board={board.board}
            load={loadIssues}
            onImport={(numbers) => api.board.importIssues(project.path, numbers)}
            onSignIn={() => remoteAccount.signIn()}
            onClose={() => setImportOpen(false)}
          />
        )}
        {openTicket && (
          <TicketPanel
            key={openTicket.id}
            ticket={openTicket}
            onIssue={git.isRepo ? (action) => api.board.issueAction(project.path, openTicket.id, action) : undefined}
            onApply={board.apply}
            onClose={() => setTicketId(null)}
            onWorkInChat={workOnTicket}
            worktree={ticketWorktree}
          />
        )}
        {/* Kept mounted under an open ticket, so its rows stay as they were left. */}
        <div style={{ display: openTicket || (importOpen && boardOnScreen) ? 'none' : 'contents' }}>
        <Sidebar
          pipelines={pipelines}
          runs={branchRuns}
          logs={detailLogs}
          gitStatus={gitPanel.status}
          onOpenFile={(path) => {
            workspace.show('code')
            void code.openFile(path)
          }}
          selected={selected}
          onSelect={(id) => {
            setSelId(id)
            setEditor(null)
          }}
          onNew={() => setEditor({ id: null, name: '', nodes: [blankNode()] })}
          onRun={runPipeline}
          onStop={(id) => stopPipeline(id, runBranch)}
          onEdit={(p) =>
            setEditor({
              id: p.id,
              name: p.name,
              nodes: p.nodes.map((n) => ({ ...n })),
              ...(p.mandatory === true ? { mandatory: true } : {}),
              ...(p.autoSelectable === true ? { autoSelectable: true } : {}),
              ...remoteFields(p),
              ...(p.gitHooks?.length ? { gitHooks: p.gitHooks } : {})
            })
          }
          onDelete={deletePipeline}
          onFix={() => sendToAgent(runBranch, active?.panes[active.focus]?.cwd ?? project.path)}
          onOpenTerminal={openRunLogs}
          collapsed={pipesCollapsed}
          onSetCollapsed={setPipesCollapsed}
          turns={chatPane ? { taskId: chatPane.taskId, cwd: chatPane.cwd, busy: AGENT_LIVE.has(chatPane.status) } : null}
          tab={sidebarTab}
          onTab={setSidebarTab}
          git={gitRail}
          attention={watchedPanes.filter(p=>babysit.errors[p.taskId] || p.babysit?.held || p.babysit?.state.reason==='exhausted' || p.status==='asking').length}
          prs={<PrSidebar cwd={project.path} visible={visible && !pipesCollapsed && sidebarTab==='prs'} panes={watchedPanes}
            reads={babysit.reads} errors={babysit.errors} budget={settings.babysitBudget} gitActions={settings.gitActions}
            merge={settings.babysitMerge} start={startRepositoryWatch} stop={stopBabysitIn} extend={keepBabysitting}
            chat={pane=>{
              const tab=tabs.find(t=>t.panes[pane.id])
              if (tab?.ownerTabId !== tab?.id && tab?.ownerTabId) setActiveTab(tab.ownerTabId)
              else selectChat(tab?.ownerTabId)
              reveal('chat')
            }}
            open={onOpenPath}
            cleaned={pane=>patchPane(pane.id,p=>p.kind==='agent' && p.babysit ? {...p,cwd:project.path,babysit:{...p.babysit,worktree:undefined}} : p)}
            pause={(pane,paused)=>{
              patchPane(pane.id,p=>p.kind==='agent' && p.babysit ? {...p,babysit:{...p.babysit,paused}} : p)
              if (!paused) pollBabysitSoon(pane.taskId)
            }} />}
          changes={
            git.isRepo ? (
              <GitPane
                branch={git.branch}
                branches={git.branches}
                remotes={git.remotes ?? []}
                provider={settings.commitMessage.agent}
                model={settings.commitMessage.model}
                {...gitPanel}
                babysit={{
                  budget: settings.babysitBudget,
                  watch: changesPane?.babysit,
                  read: changesPane ? babysit.reads[changesPane.taskId] : undefined,
                  turnRunning: !!changesPane && AGENT_LIVE.has(changesPane.status),
                  blocked:
                    !changesPane?.babysit?.repo && branchOwner && trimSlashes(checkoutOfOwner(branchOwner, project.path, git)) !== trimSlashes(project.path)
                      ? 'The chat in view works in another worktree. Run /babysit in its chat.'
                      : undefined,
                  onStart: (opts) => startBabysit(opts,branchOwner),
                  onStop: () => {
                    if (changesPane) stopBabysitIn(changesPane)
                  },
                  onKeepGoing: () => {
                    if (changesPane) keepBabysitting(changesPane)
                  }
                }}
              />
            ) : undefined
          }
        />
        </div>
      </div>

      <CommandPalette open={paletteOpen} items={paletteItems} onClose={() => setPaletteOpen(false)} />
      {settingsOpen && visible && (
        <SettingsPage
          settings={settings}
          onSettings={(next) => {
            setSettings(next)
            void api.settings.save(next)
          }}
          onAdoptSettings={setSettings}
          onClose={() => setSettingsOpen(false)}
          projectPath={project.path}
          projectName={project.name}
        />
      )}

      {newTabOpen && (
        <NewTabDialog
          git={git}
          projectPath={project.path}
          repoName={worktreeRepoName}
          busy={creating}
          error={newTabError}
          onCancel={() => setNewTabOpen(false)}
          onOpenExisting={openExistingWorktree}
          onCreate={(req) => void createBranchProject(req)}
        />
      )}

      {editor && visible && createPortal(
        <div
          className="bf-page-overlay"
          style={{
            position: 'fixed',
            inset: `${CHROME_ROW}px 0 0`,
            zIndex: 80,
            display: 'flex',
            flexDirection: 'column',
            background: C.app
          }}
        >
          <PipelineCanvas
            editor={editor}
            settings={settings}
            keyboardEnabled={!settingsOpen}
            onChange={setEditor}
            onCancel={() => setEditor(null)}
            onSave={saveEditor}
          />
        </div>,
        document.body
      )}

    </div>
  )
}

export default function App() {
  const watchOwners = useRef(new Map<string,string>())
  const [browserUrl, setBrowserUrl] = useState<string | null>(null)
  useEffect(() => api.browser.onOpen(setBrowserUrl), [])
  const clearBrowserUrl = useCallback(() => setBrowserUrl(null), [])
  const [projects, setProjects] = useState<Project[]>([])
  const [activePath, setActivePath] = useState<string | null>(null)
  const [projectsCollapsed, setProjectsCollapsed] = useState(false)
  /** Each open checkout's last git report, for the rail's link lines. */
  const [gitStates, setGitStates] = useState<ReadonlyMap<string, GitRailState>>(() => new Map())
  const setGitState = useCallback(
    (projectPath: string, state: GitRailState | null) => setGitStates((prev) => withGitState(prev, projectPath, state)),
    []
  )
  const { account: remoteAcct } = useRemoteAccount()
  const { paymentRequired } = useRemoteBilling()
  useEffect(() => {
    remoteAccount.refresh()
  }, [])
  const [workspaceAction, setWorkspaceAction] = useState<{
    path: string
    kind: WorkspaceActionKind
    nonce: number
  }>({ path: '', kind: 'branch', nonce: 0 })
  const [agentBusyPaths, setAgentBusyPaths] = useState<ReadonlySet<string>>(() => new Set())
  /** Finished runs the user has not looked at yet, per checkout. */
  const [agentUnreadCounts, setAgentUnreadCounts] = useState<ReadonlyMap<string, number>>(() => new Map())
  const hydrated = useRef(false)
  /** Settings to onboard with; null once first-run setup is done or not needed. */
  const [onboarding, setOnboarding] = useState<AppSettings | null>(null)
  const { usage, refresh: refreshUsage } = useUsage()

  const setAgentBusy = useCallback(
    (projectPath: string, busy: boolean) => togglePathFlag(setAgentBusyPaths, projectPath, busy),
    []
  )

  const setAgentUnread = useCallback(
    (projectPath: string, unread: boolean) =>
      setAgentUnreadCounts((prev) => {
        if (!unread && !prev.has(projectPath)) return prev
        const next = new Map(prev)
        if (unread) next.set(projectPath, (prev.get(projectPath) ?? 0) + 1)
        else next.delete(projectPath)
        return next
      }),
    []
  )

  const activateProject = useCallback((project: Project) => {
    setProjects((prev) =>
      prev.some((item) => normPath(item.path) === normPath(project.path)) ? prev : [...prev, project]
    )
    setActivePath(project.path)
  }, [])

  const openProject = useCallback(async () => {
    const project = await api.project.open()
    if (project) activateProject(project)
  }, [activateProject])

  /** A first message for a checkout's chat, delivered by that checkout's workspace once it has loaded. */
  const [chatHandoff, setChatHandoff] = useState<{ path: string; text: string; nonce: number } | null>(null)
  const handoffSeq = useRef(0)
  const clearChatHandoff = useCallback(
    (nonce: number) => setChatHandoff((prev) => (prev?.nonce === nonce ? null : prev)),
    []
  )

  const openPath = useCallback(
    async (projectPath: string, chat?: string) => {
      const existing = projects.find((item) => normPath(item.path) === normPath(projectPath))
      const project = existing ?? (await api.project.openPath(projectPath))
      if (!project) return
      if (chat) setChatHandoff({ path: project.path, text: chat, nonce: ++handoffSeq.current })
      if (existing) setActivePath(existing.path)
      else activateProject(project)
    },
    [projects, activateProject]
  )

  const closeProject = useCallback(
    (projectPath: string) => {
      setAgentBusy(projectPath, false)
      setAgentUnread(projectPath, false)
      setProjects((prev) => {
        const index = prev.findIndex((item) => item.path === projectPath)
        const next = prev.filter((item) => item.path !== projectPath)
        if (activePath === projectPath) {
          setActivePath(next[Math.min(index, next.length - 1)]?.path ?? null)
        }
        return next
      })
    },
    [activePath, setAgentBusy, setAgentUnread]
  )

  const deleteProject = useCallback(
    async (projectPath: string, force: boolean) => {
      const res = await api.git.removeWorktree(projectPath, force)
      if (res.ok) closeProject(projectPath)
      return res
    },
    [closeProject]
  )

  const requestWorkspaceAction = useCallback((projectPath: string, kind: WorkspaceActionKind) => {
    setActivePath(projectPath)
    setWorkspaceAction((prev) => ({ path: projectPath, kind, nonce: prev.nonce + 1 }))
  }, [])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      const workspace = await api.session.openProjects()
      const restored = (
        await Promise.all(workspace.paths.map((projectPath) => api.project.openPath(projectPath)))
      ).filter((project): project is Project => project !== null)
      // First run only: a machine that already has projects open is not new.
      const stored = restored.length ? null : await api.settings.load()
      if (cancelled) return
      if (stored && !stored.onboarded) setOnboarding(stored)
      setProjects(restored)
      setActivePath(
        restored.find((project) => project.path === workspace.activePath)?.path ??
          restored[0]?.path ??
          null
      )
      hydrated.current = true
    })()
    const off = api.project.onOpened(activateProject)
    return () => {
      cancelled = true
      off()
    }
  }, [activateProject])

  useEffect(() => {
    if (!hydrated.current || !projects.length) return
    if (!activePath || !projects.some((project) => normPath(project.path) === normPath(activePath))) {
      setActivePath(projects[0]!.path)
    }
  }, [projects, activePath])

  useEffect(() => {
    if (!hydrated.current) return
    void api.session.saveOpenProjects(
      projects.map((project) => project.path),
      activePath
    )
  }, [projects, activePath])

  useEffect(() => {
    const open = () => void api.settings.load().then(setOnboarding)
    window.addEventListener(RUN_ONBOARDING_EVENT, open)
    return () => window.removeEventListener(RUN_ONBOARDING_EVENT, open)
  }, [])

  if (onboarding) {
    return (
      <Onboarding
        settings={onboarding}
        onFinish={(next) => {
          void api.settings.save(next)
          remoteAccount.setMenuOpen(false)
          setOnboarding(null)
        }}
      />
    )
  }

  if (!projects.length) {
    return (
      <div
        style={{
          width: '100vw',
          height: '100vh',
          display: 'flex',
          flexDirection: 'column',
          boxSizing: 'border-box',
          background: C.app,
          color: C.text,
          fontFamily: UI
        }}
      >
        <div
          style={{
            height: CHROME_ROW,
            flex: 'none',
            WebkitAppRegion: 'drag',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'flex-end',
            padding: '0 16px'
          } as React.CSSProperties}
        >
          <button
            type="button"
            className="bf-focus bf-icon-btn"
            onClick={openProject}
            title="Open repository…"
            aria-label="Open repository"
            style={{
              WebkitAppRegion: 'no-drag',
              width: 28,
              height: 28,
              borderRadius: 6,
              border: `1px solid ${C.border}`,
              background: C.sidebar,
              color: C.text,
              display: 'grid',
              placeItems: 'center',
              cursor: 'pointer'
            } as React.CSSProperties}
          >
            <FolderPlusIcon size={14} />
          </button>
        </div>
        <div style={{ flex: 1, minHeight: 0, display: 'flex' }}>
          <EmptyState onOpenProject={openProject} />
        </div>
      </div>
    )
  }

  return (
    <div
      style={{
        display: 'flex',
        width: '100vw',
        height: '100vh',
        overflow: 'hidden',
        boxSizing: 'border-box',
        background: C.app
      }}
    >
      <ProjectRail
        projects={projects}
        activePath={activePath}
        busyPaths={agentBusyPaths}
        unreadCounts={agentUnreadCounts}
        onSelect={setActivePath}
        onClose={closeProject}
        onDelete={deleteProject}
        onNewBranch={(path) => requestWorkspaceAction(path, 'branch')}
        onNewChat={(path) => requestWorkspaceAction(path, 'chat')}
        collapsed={projectsCollapsed}
        onSetCollapsed={setProjectsCollapsed}
        gitStates={gitStates}
        onOpenChanges={(path) => requestWorkspaceAction(path, 'changes')}
        onOpenProject={openProject}
        remote={
          REMOTE_ENABLED && remoteAcct?.host
            ? { host: remoteAcct.host, status: remoteRowStatus(remoteAcct, !!paymentRequired) }
            : undefined
        }
        onOpenRemote={() => {
          if (!remoteAcct || remoteAcct.state === 'signedOut') void remoteAccount.signIn()
          else remoteAccount.setMenuOpen(true)
        }}
      />
      <div style={{ position: 'relative', flex: 1, minWidth: 0, overflow: 'hidden' }}>
        {projects.map((project) => {
          const visible = normPath(project.path) === normPath(activePath ?? '')
          return (
            <div
              key={project.path}
              aria-hidden={!visible}
              // Keep every repository mounted for instant switches, but park
              // inactive ones off-screen. `visibility: hidden` alone is not
              // enough: xterm canvases can still paint through in Electron.
              style={{
                position: 'absolute',
                inset: 0,
                zIndex: visible ? 1 : 0,
                // Avoid `transform` on the visible workspace so portaled UI
                // (⌘K, menus) is not trapped in a containing block.
                ...(visible
                  ? { visibility: 'visible' as const, pointerEvents: 'auto' as const }
                  : {
                      visibility: 'hidden' as const,
                      pointerEvents: 'none' as const,
                      transform: 'translateX(-120%)'
                    })
              }}
            >
              <ProjectWorkspace
                watchOwners={watchOwners.current}
                project={project}
                visible={visible}
                browserUrl={browserUrl}
                onBrowserUrlHandled={clearBrowserUrl}
                workspaceAction={
                  workspaceAction.path === project.path
                    ? { kind: workspaceAction.kind, nonce: workspaceAction.nonce }
                    : { kind: workspaceAction.kind, nonce: 0 }
                }
                onGitStateChange={setGitState}
                onOpenProject={openProject}
                onOpenPath={(path, chat) => void openPath(path, chat)}
                chatHandoff={
                  chatHandoff && normPath(chatHandoff.path) === normPath(project.path)
                    ? { text: chatHandoff.text, nonce: chatHandoff.nonce }
                    : NO_HANDOFF
                }
                onChatHandoffDone={clearChatHandoff}
                usage={usage}
                onRefreshUsage={refreshUsage}
                onAgentBusyChange={setAgentBusy}
                onAgentUnreadChange={setAgentUnread}
              />
            </div>
          )
        })}
      </div>
    </div>
  )
}
