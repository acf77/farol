/**
 * Farol's own actions as tool lines (Paper: "Chat · Git, todo and board lines"): a Git read says
 * what it found and folds with the reads next to it, a Git write says what it made and ends with
 * where to see it, the todo line shows the list's progress, and the board line says what moved.
 */

import { useState } from 'react'
import type { AgentPipelineCard, AgentToolCard } from '../../types'
import type { TodoSnapshot } from '@shared/types'
import { C, ELLIPSIS } from '../../theme'
import { GIT_READ_SHORT, gitLineText, previewText, todoItems, todoLineText, type GitLineText, type PreviewPart } from '../../git-lines'
import { formatElapsed } from '../../tool-groups'
import { StatusGlyph } from '../icons'
import { CallRow, LineIcon, OutputBox, ToolLine, ToolSpinner, toolMono, useNow, type LineAction } from './tool-line'

/* ------------------------------------------------------------------ icons */

const BranchIcon = () => (
  <LineIcon>
    <circle cx="5" cy="3.75" r="1.5" />
    <circle cx="5" cy="12.25" r="1.5" />
    <circle cx="11" cy="5.75" r="1.5" />
    <path d="M5 5.25v5.5M11 7.25c0 2.5-6 2-6 3.5" />
  </LineIcon>
)

const WRITE_ICONS: Record<string, React.ReactNode> = {
  commit: (
    <LineIcon>
      <circle cx="8" cy="8" r="2.5" />
      <path d="M1.75 8h3.75M10.5 8h3.75" />
    </LineIcon>
  ),
  push: (
    <LineIcon>
      <path d="M8 13V3.5M4.25 7.25L8 3.5l3.75 3.75" />
    </LineIcon>
  ),
  create_pr: (
    <LineIcon>
      <circle cx="4.5" cy="3.75" r="1.5" />
      <circle cx="4.5" cy="12.25" r="1.5" />
      <circle cx="11.5" cy="12.25" r="1.5" />
      <path d="M4.5 5.25v5.5M11.5 10.75V6.5a2 2 0 0 0-2-2H7.5M8.75 3.25L7.5 4.5l1.25 1.25" />
    </LineIcon>
  ),
  comment_pr: (
    <LineIcon>
      <path d="M3 3h10a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H7.5L4.5 13.5V11H3a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z" />
    </LineIcon>
  )
}
WRITE_ICONS.edit_pr = WRITE_ICONS.create_pr

const TodoIcon = () => (
  <LineIcon>
    <path d="M2.5 4.5l1.25 1.25L6 3.5M2.5 10.5l1.25 1.25L6 9.5M8.5 4.75h5M8.5 10.75h5" />
  </LineIcon>
)

const BoardIcon = () => (
  <LineIcon>
    <rect x="2" y="3" width="12" height="10" rx="1.75" />
    <path d="M6 3v10M10 3v10" />
  </LineIcon>
)

/* -------------------------------------------------------------------- git */

/** `+48` in green and `−12` in red; the rest as it is. */
function Preview({ parts }: { parts: PreviewPart[] }) {
  return (
    <>
      {parts.map((part, k) =>
        typeof part === 'string' ? (
          part
        ) : (
          <span key={k} style={{ color: part.tone === 'pass' ? C.green : C.red }}>
            {part.text}
          </span>
        )
      )}
    </>
  )
}

const openUrl = (url: string) => window.open(url, '_blank', 'noopener,noreferrer')

/** How long an action took, or has been running. */
function gitElapsed(pc: AgentPipelineCard, now: number): number | undefined {
  if (pc.status === 'running') return Math.max(0, now - pc.startedAt)
  return pc.durationMs ?? (pc.finishedAt !== undefined ? pc.finishedAt - pc.startedAt : undefined)
}

const timeText = (ms: number | undefined): string => (ms === undefined ? '' : formatElapsed(ms))

/** The box a Git line opens to: what it found, with View diff under a diff. */
function GitOutput({ text, onViewDiff }: { text: GitLineText; onViewDiff?: (() => void) | undefined }) {
  if (!text.output) return null
  const actions: LineAction[] = text.diff && onViewDiff ? [{ label: 'View diff', onClick: onViewDiff, title: 'Open the Code view' }] : []
  return <OutputBox text={text.output} note={text.outputNote} copy={text.copy} actions={actions} />
}

/** Where a write ends: View diff after a commit, GitHub after a pull request, Open Changes when one was refused. */
function writeAction(text: GitLineText, onViewDiff?: () => void): LineAction | undefined {
  if (text.failed) {
    return (text.action === 'commit' || text.action === 'push') && onViewDiff ? { label: 'Open Changes', onClick: onViewDiff } : undefined
  }
  if (text.action === 'commit') return onViewDiff ? { label: 'View diff', onClick: onViewDiff, title: 'Open the Code view' } : undefined
  const url = text.url
  return url && (text.action === 'create_pr' || text.action === 'edit_pr' || text.action === 'comment_pr')
    ? { label: 'GitHub ↗', onClick: () => openUrl(url), title: url }
    : undefined
}

const READ_ACTIONS = new Set(['status', 'diff', 'log', 'show', 'pr_view', 'pr_comments', 'ci_log'])

/** One Git action as its own line: a read that stands alone, or any write. */
export function GitLine({ pc, tight, onViewDiff }: { pc: AgentPipelineCard; tight: boolean; onViewDiff?: (() => void) | undefined }) {
  const text = gitLineText(pc)
  const running = pc.status === 'running'
  const now = useNow(running)
  const [open, setOpen] = useState(false)
  if (!text) return null
  const read = READ_ACTIONS.has(text.action)
  const action = read ? undefined : writeAction(text, onViewDiff)
  const preview = previewText(text.preview)
  return (
    <ToolLine
      icon={running ? <ToolSpinner /> : read ? <BranchIcon /> : WRITE_ICONS[text.action]}
      title={text.title}
      failed={!read && text.failed}
      {...(read && text.failed ? { note: 'failed' } : {})}
      preview={preview ? <Preview parts={text.preview} /> : undefined}
      previewTitle={preview}
      {...(text.output ? { onToggle: () => setOpen((o) => !o), open } : {})}
      time={timeText(gitElapsed(pc, now))}
      {...(action ? { action } : {})}
      tight={tight}
    >
      {open && <GitOutput text={text} onViewDiff={onViewDiff} />}
    </ToolLine>
  )
}

/** One read in an opened group: a status mark, its short name, what it found, how long. */
function GitReadRow({ pc, now, onViewDiff }: { pc: AgentPipelineCard; now: number; onViewDiff?: (() => void) | undefined }) {
  const text = gitLineText(pc)
  const [open, setOpen] = useState(!!text?.failed)
  if (!text) return null
  const name = GIT_READ_SHORT[text.action] ?? text.action
  const glyph = pc.status === 'running' ? <ToolSpinner /> : <StatusGlyph status={text.failed ? 'fail' : 'pass'} />
  const row = (
    <>
      {glyph}
      <span style={{ ...toolMono, flex: 'none', width: 56, color: C.text }}>{name}</span>
      <span title={previewText(text.preview)} style={{ ...toolMono, ...ELLIPSIS, flex: 1, minWidth: 0, color: C.textMuted }}>
        <Preview parts={text.preview} />
      </span>
      <span style={{ flex: 'none', width: 48, textAlign: 'right', fontSize: 12, lineHeight: '16px', color: C.faint }}>{timeText(gitElapsed(pc, now))}</span>
    </>
  )
  return (
    <CallRow row={row} open={open} onToggle={text.output ? () => setOpen((o) => !o) : undefined} label={`${open ? 'Hide' : 'Show'} what ${name} found`}>
      {open && <GitOutput text={text} onViewDiff={onViewDiff} />}
    </CallRow>
  )
}

/**
 * Git reads next to each other as one line: `Checked Git 2 status, diff · 2 files changed`. Open,
 * a row per read; a row opens to what it found. A single read is a GitLine.
 */
export function GitReadGroup({ cards, tight, onViewDiff }: { cards: AgentPipelineCard[]; tight: boolean; onViewDiff?: (() => void) | undefined }) {
  const [open, setOpen] = useState(false)
  const running = cards.some((pc) => pc.status === 'running')
  const now = useNow(running)
  const first = cards[0]
  if (!first) return null
  if (cards.length === 1) return <GitLine pc={first} tight={tight} onViewDiff={onViewDiff} />
  const texts = cards.map((pc) => gitLineText(pc))
  const failed = texts.filter((t) => t?.failed).length
  const names = [...new Set(texts.flatMap((t) => (t ? [GIT_READ_SHORT[t.action] ?? t.action] : [])))]
  const found = [...texts].reverse().find((t) => t && !t.failed && t.preview.length)
  const gist = found && (found.gist ?? previewText(found.preview))
  const preview = `${names.join(', ')}${gist ? ` · ${gist}` : ''}`
  const start = Math.min(...cards.map((pc) => pc.startedAt))
  const end = running ? now : Math.max(...cards.map((pc) => pc.finishedAt ?? pc.startedAt + (pc.durationMs ?? 0)))
  return (
    <ToolLine
      icon={running ? <ToolSpinner /> : <BranchIcon />}
      title={running ? 'Checking Git' : 'Checked Git'}
      chip={{ count: cards.length, live: running }}
      {...(failed ? { note: `${failed} failed` } : {})}
      {...(open ? {} : { preview, previewTitle: preview })}
      onToggle={() => setOpen((o) => !o)}
      open={open}
      time={formatElapsed(Math.max(0, end - start))}
      tight={tight}
    >
      {open && (
        <div role="list" aria-label="Git reads" style={{ display: 'flex', flexDirection: 'column', paddingLeft: 26, minWidth: 0 }}>
          {cards.map((pc) => (
            <GitReadRow key={pc.runId ?? `${pc.pipelineId}:${pc.startedAt}`} pc={pc} now={now} onViewDiff={onViewDiff} />
          ))}
        </div>
      )}
    </ToolLine>
  )
}

/* ------------------------------------------------------------------ todos */

/** More items than this draw one continuous bar instead of a segment each. */
const MAX_SEGMENTS = 12

/** The list's progress: a 14×4 segment per item, green once done. */
function TodoBar({ items }: { items: TodoSnapshot[] }) {
  const kept = items.filter((t) => t.status !== 'cancelled')
  if (!kept.length) return null
  if (kept.length > MAX_SEGMENTS) {
    const done = kept.filter((t) => t.status === 'completed').length
    return (
      <span aria-hidden style={{ flex: 'none', width: 80, height: 4, borderRadius: 2, background: C.hair, overflow: 'hidden' }}>
        <span style={{ display: 'block', height: 4, width: `${(done / kept.length) * 100}%`, background: C.green }} />
      </span>
    )
  }
  return (
    <span aria-hidden style={{ display: 'flex', alignItems: 'center', gap: 3, flex: 'none' }}>
      {kept.map((t, k) => (
        <span key={k} style={{ width: 14, height: 4, borderRadius: 2, flex: 'none', background: t.status === 'completed' ? C.green : C.hair }} />
      ))}
    </span>
  )
}

function TodoMark({ status }: { status: TodoSnapshot['status'] }) {
  const svg = (children: React.ReactNode) => (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden style={{ display: 'block', flex: 'none' }}>
      {children}
    </svg>
  )
  if (status === 'completed') return svg(<path d="M4 8.5l2.5 2.5L12 5.5" fill="none" stroke={C.green} strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" />)
  if (status === 'in_progress')
    return svg(
      <>
        <circle cx="8" cy="8" r="4.5" fill="none" stroke={C.accent} strokeWidth="1.1" />
        <circle cx="8" cy="8" r="1.75" fill={C.accent} />
      </>
    )
  if (status === 'cancelled') return svg(<path d="M5 8h6" fill="none" stroke={C.faint} strokeWidth="1.1" strokeLinecap="round" />)
  return svg(<circle cx="8" cy="8" r="4.5" fill="none" stroke={C.faint} strokeWidth="1.1" />)
}

/** The list a todo line opens to: a row per item, its mark and its words. */
function TodoRows({ items }: { items: TodoSnapshot[] }) {
  return (
    <div role="list" aria-label="Todos" style={{ display: 'flex', flexDirection: 'column', paddingLeft: 26, minWidth: 0 }}>
      {items.map((t, k) => (
        <div key={k} role="listitem" style={{ display: 'flex', alignItems: 'center', gap: 10, height: 28, minWidth: 0 }}>
          <TodoMark status={t.status} />
          <span
            title={t.content}
            style={{
              ...ELLIPSIS,
              flex: 1,
              minWidth: 0,
              fontSize: 13,
              lineHeight: '20px',
              color: t.status === 'in_progress' ? C.text : t.status === 'cancelled' ? C.faint : C.textMuted,
              textDecoration: t.status === 'cancelled' ? 'line-through' : undefined
            }}
          >
            {t.content}
          </span>
        </div>
      ))}
    </div>
  )
}

/**
 * The chat's todo list when it changed: `Todos ▬▬ 1 of 2 done · Move T-4 to Done`. Open, the list.
 * A list that could not be saved says so in red.
 */
export function TodoLine({ tool, tight }: { tool: AgentToolCard; tight: boolean }) {
  const [open, setOpen] = useState(false)
  if (tool.state === 'error') {
    return <ToolLine icon={<TodoIcon />} title="Todos not saved" failed preview={tool.detail} previewTitle={tool.detail} tight={tight} />
  }
  const items = todoItems(tool)
  const checking = tool.detail === 'Checking the list'
  const preview = checking ? 'Checking the list' : items ? todoLineText(items) : tool.detail
  const listed = !!items?.some((t) => t.content)
  return (
    <ToolLine
      icon={tool.state === 'running' ? <ToolSpinner /> : <TodoIcon />}
      title="Todos"
      bar={items ? <TodoBar items={items} /> : undefined}
      preview={preview}
      previewTitle={preview}
      {...(listed ? { onToggle: () => setOpen((o) => !o), open } : {})}
      tight={tight}
    >
      {open && items && <TodoRows items={items} />}
    </ToolLine>
  )
}

/* ------------------------------------------------------------------ board */

const BOARD_REFUSED = 'Board not changed: '

/** What a turn did to the board, with a way to it. A refused change says so in red, and why. */
export function BoardLine({ tool, tight, onOpenBoard }: { tool: AgentToolCard; tight: boolean; onOpenBoard?: (() => void) | undefined }) {
  const failed = tool.state === 'error'
  const detail = tool.detail ?? ''
  const refused = failed && detail.startsWith(BOARD_REFUSED)
  const description = refused ? detail.slice(BOARD_REFUSED.length) : detail
  return (
    <ToolLine
      icon={tool.state === 'running' ? <ToolSpinner /> : <BoardIcon />}
      title={failed ? 'Board not changed' : 'Board'}
      failed={failed}
      preview={description}
      previewTitle={description}
      {...(onOpenBoard ? { action: { label: 'Open board', onClick: onOpenBoard } } : {})}
      tight={tight}
    />
  )
}
