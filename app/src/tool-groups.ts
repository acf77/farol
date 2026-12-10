/**
 * How Chat shows a burst of tool calls: consecutive calls of the same kind fold into one line with
 * a count, a preview and a duration (cards.tsx ToolGroup).
 */

import type { AgentMessage, AgentToolCard } from './types'
import { isToolLine } from './git-lines'

export type ToolKind = 'command' | 'read' | 'edit' | 'search' | 'fetch' | 'web' | 'other'

const KINDS: Record<Exclude<ToolKind, 'other'>, string[]> = {
  command: ['bash', 'shell', 'runcommand', 'runterminalcmd', 'exec', 'command', 'terminal', 'commandexecution'],
  read: ['read', 'readfile', 'viewfile', 'view', 'cat', 'notebookread', 'viewimage', 'ls', 'list', 'listdir', 'listdirectory'],
  edit: ['edit', 'write', 'multiedit', 'applypatch', 'notebookedit', 'strreplace', 'strreplacebasededittool', 'createfile', 'writetofile', 'replacefilecontent', 'editfile', 'delete', 'deletefile'],
  search: ['grep', 'glob', 'search', 'find', 'codebasesearch', 'grepsearch', 'findbyname', 'filesearch'],
  fetch: ['webfetch', 'fetch', 'readurlcontent', 'fetchurl'],
  web: ['websearch', 'searchweb']
}

const BY_NAME = new Map(Object.entries(KINDS).flatMap(([kind, names]) => names.map((name) => [name, kind as ToolKind])))

/** What a tool does, from its name as any provider spells it: `Bash`, `shell`, `run_command` are all commands. */
export function toolKind(name: string): ToolKind {
  return BY_NAME.get(name.toLowerCase().replace(/[^a-z]/g, '')) ?? 'other'
}

/** `mcp__farol__git_status` → `git_status`; `farol.git_status` → `git_status`. */
export function toolLabel(name: string): string {
  return name.replace(/^mcp__.+?__/, '').replace(/^[\w-]+\./, '') || name
}

/** Calls group by kind; tools Farol does not know group only with calls of the same name. */
const groupKey = (tool: AgentToolCard): string => {
  const kind = toolKind(tool.name)
  return kind === 'other' ? `other:${tool.name}` : kind
}

/** The board and the todo list have their own lines and are never grouped. */
const OWN_LINES = new Set(['board', 'todo'])
const groupable = (m: AgentMessage | undefined): m is AgentMessage & { tool: AgentToolCard } => !!m?.tool && !OWN_LINES.has(m.tool.name)

/** Whether the message drawn above `i` (past what `skip` hides) is a tool line, so `i` stacks close under it. */
export function lineAbove(messages: AgentMessage[], i: number, skip: (m: AgentMessage, j: number) => boolean = () => false): boolean {
  let prev = i - 1
  while (prev >= 0 && skip(messages[prev]!, prev)) prev--
  return isToolLine(messages[prev])
}

export interface ToolGroupAt {
  tools: AgentToolCard[]
  /** Another tool line sits just above it, so it stacks close under it. */
  tight: boolean
}

/**
 * The group of tool calls that starts at message `i`, or undefined when `i` is no tool call or
 * belongs to a group that started earlier. Messages `skip` says show nothing (a todo line between
 * two calls) do not break a group.
 */
export function toolGroupAt(messages: AgentMessage[], i: number, skip: (m: AgentMessage, j: number) => boolean = () => false): ToolGroupAt | undefined {
  const first = messages[i]
  if (!groupable(first)) return undefined
  const key = groupKey(first.tool)
  let prev = i - 1
  while (prev >= 0 && skip(messages[prev]!, prev)) prev--
  const before = messages[prev]
  if (groupable(before) && groupKey(before.tool) === key) return undefined
  const tools = [first.tool]
  for (let j = i + 1; j < messages.length; j++) {
    const m = messages[j]!
    if (skip(m, j)) continue
    if (!groupable(m) || groupKey(m.tool) !== key) break
    tools.push(m.tool)
  }
  return { tools, tight: isToolLine(before) }
}

/* ---------------------------------------------------------------- the line */

const VERBS: Record<ToolKind, { running: string; done: string; many?: { running: string; done: string } }> = {
  command: { running: 'Running', done: 'Ran', many: { running: 'Running commands', done: 'Ran commands' } },
  read: { running: 'Reading', done: 'Read' },
  edit: { running: 'Editing', done: 'Edited' },
  search: { running: 'Searching', done: 'Searched' },
  fetch: { running: 'Fetching', done: 'Fetched' },
  web: { running: 'Searching the web', done: 'Searched the web' },
  other: { running: '', done: '' }
}

/** The words that open a group's line: `Ran commands`, `Reading`, `git_status`. */
export function toolTitle(tools: AgentToolCard[]): string {
  const first = tools[0]
  if (!first) return ''
  const kind = toolKind(first.name)
  if (kind === 'other') return toolLabel(first.name)
  const verbs = VERBS[kind]
  const words = tools.length > 1 && verbs.many ? verbs.many : verbs
  return tools.some((tool) => tool.state === 'running') ? words.running : words.done
}

const basename = (path: string): string => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path

const host = (url: string): string => {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}

/** What one call touched, in as few characters as still say it. */
function target(kind: ToolKind, detail: string): string {
  if (kind === 'read' || kind === 'edit') return basename(detail.split(/\s+/)[0] ?? detail)
  if (kind === 'fetch') return host(detail)
  if (kind === 'command') return detail.split(/\s+/).slice(0, 2).join(' ')
  return detail
}

/**
 * The muted words after the count. While a call runs, that call in full; one call, its detail;
 * several, the first few distinct targets and how many more.
 */
export function toolPreview(tools: AgentToolCard[]): string {
  const live = [...tools].reverse().find((tool) => tool.state === 'running')
  if (live) return live.detail ?? ''
  if (tools.length === 1) return tools[0]?.detail ?? ''
  const kind = toolKind(tools[0]?.name ?? '')
  const targets = [...new Set(tools.flatMap((tool) => (tool.detail ? [target(kind, tool.detail)] : [])))]
  if (!targets.length) return ''
  const shown = targets.slice(0, 3).join(', ')
  return targets.length > 3 ? `${shown} +${targets.length - 3}` : shown
}

/** From the first call's start to the last call's end, or to `now` while one runs; undefined if unknown. */
export function toolElapsed(tools: AgentToolCard[], now: number): number | undefined {
  const starts = tools.flatMap((tool) => (tool.startedAt !== undefined ? [tool.startedAt] : []))
  if (!starts.length) return undefined
  const running = tools.some((tool) => tool.state === 'running')
  const ends = tools.flatMap((tool) => (tool.endedAt !== undefined ? [tool.endedAt] : []))
  const end = running ? now : ends.length ? Math.max(...ends) : undefined
  return end === undefined ? undefined : Math.max(0, end - Math.min(...starts))
}

/** `0.4s`, `9.2s`, `14s`, `1m 05s`. */
export function formatElapsed(ms: number): string {
  const s = ms / 1000
  if (s < 10) return `${s.toFixed(1)}s`
  if (s < 60) return `${Math.round(s)}s`
  const m = Math.floor(s / 60)
  return `${m}m ${String(Math.round(s - m * 60)).padStart(2, '0')}s`
}
