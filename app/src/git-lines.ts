/**
 * How Chat words Farol's own actions as tool lines (chat/farol-lines.tsx): a Git action says what
 * it found or made rather than its raw output, Git reads fold into one group, and the todo line
 * shows the list's progress only when it changed.
 */

import type { AgentMessage, AgentPipelineCard, AgentToolCard } from './types'
import type { TodoSnapshot } from '@shared/types'

export type GitAction =
  | 'status'
  | 'diff'
  | 'log'
  | 'show'
  | 'pr_list'
  | 'pr_view'
  | 'pr_comments'
  | 'ci_log'
  | 'commit'
  | 'push'
  | 'create_pr'
  | 'edit_pr'
  | 'comment_pr'
  | 'issue_list'
  | 'issue_view'

const READS = new Set<string>(['status', 'diff', 'log', 'show', 'pr_list', 'pr_view', 'pr_comments', 'ci_log', 'issue_list', 'issue_view'])

/** `git:diff` → `diff`; anything else Farol does not know reads as undefined. */
export function gitActionOf(pc: AgentPipelineCard): GitAction | undefined {
  const action = pc.pipelineId.startsWith('git:') ? pc.pipelineId.slice(4) : ''
  return READS.has(action) || WRITE_WORDS[action as WriteAction] ? (action as GitAction) : undefined
}

export const isGitRead = (pc: AgentPipelineCard | undefined): boolean => !!pc?.git && READS.has(pc.pipelineId.slice(4))

/** A read's name in its group's rows: at most seven characters, so the rows line up. */
export const GIT_READ_SHORT: Record<string, string> = {
  status: 'status',
  diff: 'diff',
  log: 'log',
  show: 'show',
  pr_list: 'prs',
  pr_view: 'pr view',
  pr_comments: 'reviews',
  ci_log: 'ci log',
  issue_list: 'issues',
  issue_view: 'issue'
}

/** A read's title when it stands alone. */
const READ_TITLES: Record<string, string> = {
  status: 'Git status',
  diff: 'Git diff',
  log: 'Git log',
  show: 'Git show',
  pr_list: 'Pull requests',
  pr_view: 'Pull request',
  pr_comments: 'Pull request comments',
  ci_log: 'CI log',
  issue_list: 'Issues',
  issue_view: 'Issue'
}

type WriteAction = 'commit' | 'push' | 'create_pr' | 'edit_pr' | 'comment_pr'

const WRITE_WORDS: Record<WriteAction, { running: string; done: string; failed: string }> = {
  commit: { running: 'Committing', done: 'Committed', failed: 'Not committed' },
  push: { running: 'Pushing', done: 'Pushed', failed: 'Not pushed' },
  create_pr: { running: 'Opening pull request', done: 'Opened pull request', failed: 'Pull request not opened' },
  edit_pr: { running: 'Updating pull request', done: 'Updated pull request', failed: 'Pull request not updated' },
  comment_pr: { running: 'Commenting', done: 'Commented', failed: 'Not commented' }
}

/** What a diff added and removed, per file and in all. */
export interface DiffStat {
  files: { path: string; added: number; removed: number }[]
  added: number
  removed: number
}

/** Count a patch's lines: `diff --git a/x b/x` opens a file, `+`/`-` lines inside its hunks count. */
export function diffStat(patch: string): DiffStat {
  const files: DiffStat['files'] = []
  let current: DiffStat['files'][number] | undefined
  let inHunk = false
  for (const line of patch.split('\n')) {
    const head = /^diff --git a\/(.+?) b\/(.+)$/.exec(line)
    if (head) {
      current = { path: head[2]!, added: 0, removed: 0 }
      files.push(current)
      inHunk = false
      continue
    }
    if (!current) continue
    if (line.startsWith('@@')) inHunk = true
    else if (inHunk && line.startsWith('+')) current.added++
    else if (inHunk && line.startsWith('-')) current.removed++
  }
  return {
    files,
    added: files.reduce((n, f) => n + f.added, 0),
    removed: files.reduce((n, f) => n + f.removed, 0)
  }
}

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`

/** The widest a stat's bar gets. */
const BAR = 12

/** `git diff --stat`, drawn from a patch: a row per file, then the totals. */
export function formatDiffStat(stat: DiffStat): string {
  const width = Math.max(...stat.files.map((f) => f.path.length))
  const most = Math.max(...stat.files.map((f) => f.added + f.removed), 1)
  const digits = String(most).length
  const rows = stat.files.map((f) => {
    const total = f.added + f.removed
    // The bar is at most 12 marks wide, so a stat fits the output box; a file that changed shows at least one.
    const scale = Math.min(1, BAR / most)
    const plus = f.added ? Math.max(1, Math.round(f.added * scale)) : 0
    const minus = f.removed ? Math.max(1, Math.round(f.removed * scale)) : 0
    return `${f.path.padEnd(width)} | ${String(total).padStart(digits)} ${'+'.repeat(plus)}${'-'.repeat(minus)}`
  })
  const totals = [
    plural(stat.files.length, 'file') + ' changed',
    ...(stat.added ? [`${plural(stat.added, 'insertion')}(+)`] : []),
    ...(stat.removed ? [`${plural(stat.removed, 'deletion')}(-)`] : [])
  ].join(', ')
  return [...rows, totals].join('\n')
}

/** A preview with parts in colour: the diff's `+48 −12`. */
export type PreviewPart = string | { text: string; tone: 'pass' | 'fail' }

/** One Git action, as its line says it. */
export interface GitLineText {
  action: GitAction
  /** The line's title when it stands alone: `Git diff`, `Pushed`, `Not pushed`. */
  title: string
  /** Set when the action failed or was refused: the title reads in red. */
  failed: boolean
  /** What it found or made: `2 files · +48 −12`, `a91c0e2 test: … · 2 files`. */
  preview: PreviewPart[]
  /** The gist a group of reads ends with: `2 files changed`, `3 commits`. Absent, the preview stands in. */
  gist?: string
  /** What the line opens to, if anything. */
  output?: string
  /** `First 12 of 50 lines`, when the output was cut. */
  outputNote?: string
  /** What Copy copies: the whole result, even when the output shows a stat. */
  copy?: string
  /** A pull request or comment to open on GitHub. */
  url?: string
  /** The output is a diff stat, so the box offers View diff. */
  diff?: boolean
}

const OUTPUT_LINES = 12

/** The first `OUTPUT_LINES` lines of `text`, and a note when there were more. */
function headOf(text: string): { output: string; outputNote?: string } {
  const lines = text.split('\n')
  if (lines.length <= OUTPUT_LINES) return { output: text }
  return { output: lines.slice(0, OUTPUT_LINES).join('\n'), outputNote: `First ${OUTPUT_LINES} of ${lines.length} lines` }
}

/** The last `OUTPUT_LINES` lines: a job log ends where it failed. */
function tailOf(text: string): { output: string; outputNote?: string } {
  const lines = text.split('\n')
  if (lines.length <= OUTPUT_LINES) return { output: text }
  return { output: lines.slice(-OUTPUT_LINES).join('\n'), outputNote: `Last ${OUTPUT_LINES} of ${lines.length} lines` }
}

/**
 * `Git diff done: <message>` → the outcome and the message; the hook that blocked a write follows
 * on `Blocked by pre-push. Its output:` lines.
 */
export function splitGitDetail(detail: string): { outcome: 'done' | 'refused' | 'failed' | 'running'; message: string; hooks?: string; hookOutput?: string } {
  const head = /^Git .+? (done|refused|failed): /.exec(detail)
  if (!head) return { outcome: detail ? 'done' : 'running', message: detail }
  const rest = detail.slice(head[0].length)
  const blocked = /\nBlocked by (.+?)\. Its output:\n/.exec(rest)
  if (!blocked) return { outcome: head[1] as 'done' | 'refused' | 'failed', message: rest }
  return {
    outcome: head[1] as 'refused' | 'failed',
    message: rest.slice(0, blocked.index),
    hooks: blocked[1]!,
    hookOutput: rest.slice(blocked.index + blocked[0].length)
  }
}

const firstLine = (text: string): string => text.split('\n').find((l) => l.trim())?.trim() ?? ''

type Found = Omit<GitLineText, 'action' | 'title' | 'failed'>

/** `Branch feat/x: …\n2 changed files:\n  modified: a.ts` → `feat/x · 2 files changed`, opening to the files. */
function statusFound(message: string): Found {
  const [head = '', counted = '', ...files] = message.split('\n')
  const branch = /^Branch (.+?): /.exec(head)?.[1]
  const changed = /^(\d+) changed files?:$/.exec(counted)?.[1]
  let summary = firstLine(message)
  if (counted.startsWith('Working tree is clean')) summary = 'clean'
  else if (changed) summary = `${plural(Number(changed), 'file')} changed`
  const list = files.map((line) => line.trim()).join('\n')
  return { preview: [branch ? `${branch} · ${summary}` : summary], gist: summary, ...(list ? { output: list, copy: message } : {}) }
}

const noOutput = (message: string): boolean => !message.trim() || message === 'No output.'

/** A patch → `2 files · +48 −12`, opening to its stat. */
function diffFound(message: string): Found {
  if (noOutput(message)) return { preview: ['no changes'] }
  const stat = diffStat(message)
  if (!stat.files.length) return { preview: [firstLine(message)], ...headOf(message) }
  return {
    preview: [`${plural(stat.files.length, 'file')} · `, { text: `+${stat.added}`, tone: 'pass' }, ' ', { text: `−${stat.removed}`, tone: 'fail' }],
    gist: `${plural(stat.files.length, 'file')} changed`,
    output: formatDiffStat(stat),
    copy: message,
    diff: true
  }
}

/** `--oneline` → `3 commits · 3041311 feat: …`, opening to the first commits. */
function logFound(message: string): Found {
  const lines = message.split('\n').filter((l) => l.trim())
  if (!lines.length || noOutput(message)) return { preview: ['no commits'] }
  return { preview: [`${plural(lines.length, 'commit')} · ${lines[0]}`], gist: plural(lines.length, 'commit'), ...headOf(lines.join('\n')), copy: message }
}

/** `git show` → `a91c0e2 subject · 2 files`, opening to its stat. */
function showFound(message: string): Found {
  const id = /^commit ([0-9a-f]{7})/m.exec(message)?.[1]
  if (!id) return { preview: [firstLine(message)], ...headOf(message), copy: message }
  const subject = /\n\n {4}([^\n]+)/.exec(message)?.[1]?.trim()
  const stat = diffStat(message)
  const files = stat.files.length ? ` · ${plural(stat.files.length, 'file')}` : ''
  const body = stat.files.length ? { output: formatDiffStat(stat), diff: true } : headOf(message)
  return { preview: [`${id}${subject ? ` ${subject}` : ''}${files}`], ...body, copy: message }
}

/** `3 open issues, latest activity first:\n#12 …` → `3 open issues`, opening to the first ones. */
function repoListFound(message: string): Found {
  const [head = '', ...rows] = message.split('\n')
  const items = rows.filter((row) => row.startsWith('#')).join('\n')
  return { preview: [head.split(',')[0]!.replace(/\.$/, '')], ...(items ? { ...headOf(items), copy: message } : {}) }
}

/** `#64 title — Open, main <- feat, url` → `#64 title · Open`; an issue has no branches. */
function prViewFound(message: string): Found {
  const head = /^#(\d+) (.+) — ([^,]+), (?:.+?, )?(https?:\S+)$/m.exec(message)
  if (!head) return { preview: [firstLine(message)] }
  return { preview: [`#${head[1]} ${head[2]} · ${head[3]}`], url: head[4]!, ...headOf(message.split('\n').slice(1).join('\n').trim()), copy: message }
}

/** Each comment, review and thread reply opens on `[comment 12] author (MEMBER), date:`. */
function commentsFound(message: string): Found {
  const count = (message.match(/^\[(?:comment|review|review comment)[ \]]/gm) ?? []).length
  return { preview: [count ? plural(count, 'comment') : 'no comments'], ...headOf(message), copy: message }
}

/** `Log of job 7:\n…` → `job 7 · 340 lines`, opening to where it ended. */
function ciLogFound(message: string): Found {
  const job = /^Log of job (.+?):\n/.exec(message)
  if (!job) return { preview: [firstLine(message)], ...tailOf(message), copy: message }
  const log = message.slice(job[0].length)
  return { preview: [`job ${job[1]} · ${plural(log.split('\n').length, 'line')}`], ...tailOf(log), copy: message }
}

/** `Committed 2 files as a91c0e2: subject` → `a91c0e2 subject · 2 files`; older lines have no id. */
function commitMade(message: string): Found {
  const made = /^Committed (\d+ files?)(?: as (\w+))?: (.*)$/.exec(firstLine(message))
  if (!made) return { preview: [firstLine(message)] }
  return { preview: [`${made[2] ? `${made[2]} ` : ''}${made[3]} · ${made[1]}`] }
}

/** `Pushed feat/x to origin (1 commit)` → `feat/x → origin · 1 commit`. */
function pushMade(message: string): Found {
  const said = firstLine(message)
  const pushed = /^Pushed (\S+) to (\S+?)(?: \((\d+ commits?)\))?$/.exec(said)
  if (!pushed) return { preview: [said === 'Pushed' ? '' : said] }
  return { preview: [`${pushed[1]} → ${pushed[2]}${pushed[3] ? ` · ${pushed[3]}` : ''}`] }
}

/** `Opened pull request #64: title — url` → `#64 title`; an older `Pull request created: url` → `#64`. */
function prMade(message: string): Found {
  const opened = /^Opened pull request (#\d+)(?:: (.*?))?(?: — (https?:\S+))?$/.exec(firstLine(message))
  if (opened) return { preview: [[opened[1], opened[2]].filter(Boolean).join(' ')], ...(opened[3] ? { url: opened[3] } : {}) }
  const url = /(https?:\/\/\S+)/.exec(message)?.[1]
  if (!url) return { preview: [firstLine(message)] }
  const number = /\/pull\/(\d+)/.exec(url)?.[1]
  return { preview: [number ? `#${number}` : url], url }
}

/** `Pull request #64 updated: url` → `#64`. */
function prEdited(message: string): Found {
  const edited = /^Pull request (#\d+) updated(?:: (https?:\S+))?/.exec(firstLine(message))
  if (!edited) return { preview: [firstLine(message)] }
  return { preview: [edited[1]!], ...(edited[2] ? { url: edited[2] } : {}) }
}

/** `Commented on pull request #64: comment 12, url` → `on #64`; a reply names the comment it answers. */
function commentMade(message: string): Found {
  const said = /^(?:Replied to review comment (\d+) on|Commented on) pull request (#\d+): comment \S+, (https?:\S+)?/.exec(firstLine(message))
  if (!said) return { preview: [firstLine(message)] }
  const where = said[1] ? `reply to ${said[1]} on ${said[2]}` : `on ${said[2]}`
  return { preview: [where], ...(said[3] ? { url: said[3] } : {}) }
}

const FOUND: Record<GitAction, (message: string) => Found> = {
  status: statusFound,
  diff: diffFound,
  log: logFound,
  show: showFound,
  pr_list: repoListFound,
  pr_view: prViewFound,
  pr_comments: commentsFound,
  ci_log: ciLogFound,
  commit: commitMade,
  push: pushMade,
  create_pr: prMade,
  edit_pr: prEdited,
  comment_pr: commentMade,
  issue_list: repoListFound,
  issue_view: prViewFound
}

/** A failed or refused action: why, after the hook that blocked it, opening to the hook's output. */
function refusedText(detail: string, message: string, hooks?: string, hookOutput?: string): Found {
  const reason = firstLine(message)
  const output = hookOutput?.trim() || (message.includes('\n') ? message.trim() : '')
  return { preview: [hooks ? `${hooks}: ${reason}` : reason], ...(output ? { ...tailOf(output), copy: detail } : {}) }
}

function titleOf(action: GitAction, running: boolean, failed: boolean): string {
  const write = WRITE_WORDS[action as WriteAction]
  if (!write) return READ_TITLES[action]!
  if (running) return write.running
  return failed ? write.failed : write.done
}

/** A Git action's line: what it found or made, or why it did not happen. */
export function gitLineText(pc: AgentPipelineCard): GitLineText | undefined {
  const action = gitActionOf(pc)
  if (!action || !pc.git) return undefined
  const { outcome, message, hooks, hookOutput } = splitGitDetail(pc.git.detail)
  const running = pc.status === 'running' || outcome === 'running'
  const failed = !running && (pc.status === 'failed' || outcome !== 'done')
  const title = titleOf(action, running, failed)
  if (running) return { action, title, failed: false, preview: [] }
  const found = failed ? refusedText(pc.git.detail, message, hooks, hookOutput) : FOUND[action](message)
  return { action, title, failed, ...found }
}

/** A preview as plain text, for a title attribute or a group's summary. */
export const previewText = (parts: PreviewPart[]): string => parts.map((p) => (typeof p === 'string' ? p : p.text)).join('')

/* ------------------------------------------------------------- what draws */

/** A line of its own kind sits 2px under another line; anything else keeps the chat's gap. */
export const isToolLine = (m: AgentMessage | undefined): boolean => !!m?.tool || !!m?.pipeline?.git

export interface GitGroupAt {
  cards: { pc: AgentPipelineCard; text: string }[]
  tight: boolean
}

/**
 * The Git reads that start at message `i`, folded like a tool group; undefined when `i` is no Git
 * read or one a group above it already drew.
 */
export function gitGroupAt(messages: AgentMessage[], i: number, skip: (m: AgentMessage, j: number) => boolean = () => false): GitGroupAt | undefined {
  const first = messages[i]
  if (!first?.pipeline || !isGitRead(first.pipeline)) return undefined
  let prev = i - 1
  while (prev >= 0 && skip(messages[prev]!, prev)) prev--
  const before = messages[prev]
  if (isGitRead(before?.pipeline)) return undefined
  const cards = [{ pc: first.pipeline, text: first.text }]
  for (let j = i + 1; j < messages.length; j++) {
    const m = messages[j]!
    if (skip(m, j)) continue
    if (!m.pipeline || !isGitRead(m.pipeline)) break
    cards.push({ pc: m.pipeline, text: m.text })
  }
  return { cards, tight: isToolLine(before) }
}

/* ------------------------------------------------------------------ todos */

/** The list a todo card shows: its snapshot, or one read back from `2 open · 1 done` on cards saved before it. */
export function todoItems(tool: AgentToolCard): TodoSnapshot[] | undefined {
  if (tool.todos) return tool.todos
  const counts = /^(\d+) open · (\d+) done/.exec(tool.detail ?? '')
  if (!counts) return undefined
  return [
    ...Array.from({ length: Number(counts[2]) }, () => ({ content: '', status: 'completed' as const })),
    ...Array.from({ length: Number(counts[1]) }, () => ({ content: '', status: 'pending' as const }))
  ]
}

/** `1 of 2 done · Move T-4 to Done`: the count, then the item in hand. Cancelled items do not count. */
export function todoLineText(items: TodoSnapshot[]): string {
  const kept = items.filter((t) => t.status !== 'cancelled')
  if (!kept.length) return items.length ? 'all cancelled' : 'cleared'
  const done = kept.filter((t) => t.status === 'completed').length
  const next = kept.find((t) => t.status === 'in_progress') ?? kept.find((t) => t.status === 'pending')
  return `${done} of ${kept.length} done${next?.content ? ` · ${next.content}` : ''}`
}

const sameList = (a: TodoSnapshot[], b: TodoSnapshot[]): boolean =>
  a.length === b.length && a.every((t, k) => t.content === b[k]!.content && t.status === b[k]!.status)

/**
 * A todo card that says nothing new draws nothing: the agent saved the same list again. A failure
 * and Farol's `Checking the list` always draw.
 */
export function todoLineHidden(messages: AgentMessage[], i: number): boolean {
  const tool = messages[i]?.tool
  if (tool?.name !== 'todo' || tool.state === 'error' || tool.detail === 'Checking the list') return false
  const items = todoItems(tool)
  if (!items) return false
  for (let j = i - 1; j >= 0; j--) {
    const earlier = messages[j]!.tool
    if (earlier?.name !== 'todo' || earlier.state === 'error') continue
    const before = todoItems(earlier)
    return !!before && sameList(before, items)
  }
  return false
}
