import { AGENT_LIVE, type AiProvider, type AppSettings, type GitInfo, type Pipeline, type Project } from '@shared/types'
import { AI_LABELS } from '@shared/ai'
import { trimSlashes } from '@shared/project-groups'
import { watchTaskPrefix } from '@shared/pr-target'
import { modeDefault } from '@shared/settings'
import { owningWorktree } from '@shared/worktree'
import { scopedRuntimeId, unscopedRuntimeId } from '@shared/runtime'
import { emptyTerm } from './ansi'
import { agentPaneFor } from './chat-context'
import { agentPanes } from './hooks/useBabysit'
import { leaf, leaves } from './layout'
import type { AgentPane, Pane, Tab } from './types'

const api = window.farol

export const NO_GIT: GitInfo = { isRepo: false, branch: '', branches: [] }

export const RUNTIME_PIPELINE_PREFIXES = ['pipeline:', 'managed-pipeline:', 'mcp-pipeline:'] as const

/** Unscope a runtime pipeline id back to the bare pipeline id stored in the editor. */
export function unscopeLocalPipelineId(projectPath: string, runtimeId: string): string | null {
  const value = unscopedRuntimeId(projectPath, runtimeId)
  if (!value) return null
  for (const prefix of RUNTIME_PIPELINE_PREFIXES) {
    if (value.startsWith(prefix)) return value.slice(prefix.length)
  }
  return null
}

export function runLogTab(pipeline: Pipeline, pipelineId: string, branch: string, cwd: string): Tab {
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

export function shellPane(id: string, cwd: string, agent?: AiProvider): Pane {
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

export function agentChatTab(owner: Tab | undefined, project: Project, branch: string, settings: AppSettings): Tab {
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

export function disposeShells(tabList: Tab[]): void {
  tabList.forEach((t) =>
    leaves(t.root).forEach((id) => {
      if (t.panes[id]?.kind === 'shell') void api.shell.dispose(id)
    })
  )
}

/** Stop what a closing tab owns: its chat's agent, the chats of the tabs it owns, and its shells. */
export function disposeTab(tab: Tab, tabs: Tab[]): void {
  if (tab.kind === 'agent') {
    const pane = agentPaneFor(tab)
    if (pane) void api.agent.dispose(pane.taskId)
  }
  const linkedAgents = tabs.filter((t) => t.kind === 'agent' && t.ownerTabId === tab.id)
  for (const linked of linkedAgents) {
    const pane = agentPaneFor(linked)
    if (pane) void api.agent.dispose(pane.taskId)
  }
  // Closing a run tab stops watching it; the run itself keeps going.
  leaves(tab.root).forEach((paneId) => {
    if (tab.panes[paneId]?.kind === 'shell') void api.shell.dispose(paneId)
  })
}

export function cancelAgents(tabList: Tab[]): void {
  for (const pane of agentPanes(tabList)) void api.agent.dispose(pane.taskId)
}

export const normPath = trimSlashes

/**
 * Absolute path shown the way the spec shows it — home-relative. The home
 * prefix is recovered by subtracting the project's display path from its real
 * one, which only holds when the project is itself under home.
 */
export function displayPath(p: string, project: Project | null): string {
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
export function checkoutOfOwner(owner: Tab, projectPath: string, git: GitInfo): string {
  const pane = owner.panes[owner.focus]
  const cwd = pane && (pane.kind === 'shell' || pane.kind === 'run') ? pane.cwd : projectPath
  return owningWorktree(cwd || projectPath, git.worktrees ?? [])?.path ?? projectPath
}

export function branchForTab(tab: Tab | undefined, projectPath: string, git: GitInfo): string {
  if (tab?.branch) return tab.branch
  const cwd = tab?.panes[tab.focus]?.cwd ?? projectPath
  return owningWorktree(cwd, git.worktrees ?? [])?.branch || git.branch || '—'
}

export function resolveRunBranch(project: Project | null, active: Tab | undefined, git: GitInfo): string {
  if (project) return branchForTab(active, project.path, git)
  return git.branch || '—'
}

/** The chat whose turn checkpoints the sidebar lists. */
export function turnsOf(pane: AgentPane | null) {
  return pane && { taskId: pane.taskId, cwd: pane.cwd, busy: AGENT_LIVE.has(pane.status) }
}
