import type { AgentMessage, AgentPane, Tab } from './types'
import type { ProjectSession } from '@shared/types'
import { normalizeMode } from '@shared/ai'
import { sanitizePlan } from '@shared/questions'
import { sanitizeBabysitCard } from '@shared/pr-babysit'
import { scopedRuntimeId } from '@shared/runtime'
import { trimAgentMessages } from './chat-context'
import type { PaneNode } from './layout'

const api = window.farol

/** Per-message ceiling on what a restored session carries back. */
const MAX_SAVED_CHARS = 4_000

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

type SavedPane = ProjectSession['tabs'][number]['panes'][number]
type SavedAgentPane = Extract<SavedPane, { kind: 'agent' }>

/** A chat that was idle or finished comes back as it was; one caught mid-turn needs the user. */
function restoredStatus(status: SavedAgentPane['status']): AgentPane['status'] {
  if (status === 'idle') return 'idle'
  return status === 'completed' || status === 'cancelled' ? status : 'needs-attention'
}

function restoredMessages(p: SavedAgentPane): AgentMessage[] {
  const settled = p.status === 'idle' || p.status === 'completed' || p.status === 'cancelled'
  return trimAgentMessages(
    [
      ...p.messages,
      ...(settled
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

function agentPaneFromSession(p: SavedAgentPane): AgentPane {
  return {
    id: p.id,
    kind: 'agent' as const,
    title: p.title || 'Chat',
    cwd: p.cwd,
    taskId: p.taskId,
    status: restoredStatus(p.status),
    attempt: p.attempt,
    provider: p.provider,
    mode: normalizeMode(p.mode),
    ...(p.model ? { model: p.model } : {}),
    ...(p.effort ? { effort: p.effort } : {}),
    ...(p.autoApprove === false ? { autoApprove: false } : {}),
    ...(p.context ? { context: p.context } : {}),
    // The session loader checked it, and left out `waking`: no woken turn survives a restart.
    ...(p.babysit ? { babysit: p.babysit } : {}),
    messages: restoredMessages(p)
  }
}

export function tabsFromSession(sess: ProjectSession): Tab[] {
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
          ? agentPaneFromSession(p)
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

export function scopeSessionPanes(sess: ProjectSession, projectPath: string): ProjectSession {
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

export function toSession(tabs: Tab[], activeTab: string, selId: string | null): ProjectSession {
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
