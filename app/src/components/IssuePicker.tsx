import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ago } from '@shared/ago'
import type { IssueDetail, IssuePage, IssueState, IssueSummary } from '@shared/types'
import { useModalDialog } from '../hooks/useModalDialog'
import { MarkdownBody } from '../markdown'
import { remoteAccount } from '../remote-account'
import { C, ELLIPSIS, MONO, UI } from '../theme'
import { Button, Checkbox, SegmentedControl } from './controls'
import { IssueIcon } from './icons'

interface Props {
  projectPath: string
  onClose: () => void
  /** Add the issue to this chat's composer. */
  onAdd: (issue: IssueDetail) => void
  /** Start a chat about the issue in a new worktree: an error message, or null when it opened. */
  onStartWorktree: (issue: IssueDetail) => Promise<string | null>
}

const SEARCH_DELAY = 250
const PREVIEW_DELAY = 150
const STATES = [
  { value: 'open', label: 'OPEN' },
  { value: 'closed', label: 'CLOSED' },
  { value: 'all', label: 'ALL' }
] as const satisfies readonly { value: IssueState; label: string }[]
const UNREACHABLE = { ok: false as const, message: 'Could not ask GitHub.' }

type Failure = Extract<IssuePage, { ok: false }>

const hidden: React.CSSProperties = { position: 'absolute', width: 1, height: 1, overflow: 'hidden', clipPath: 'inset(50%)' }

function IssueRow({ issue, on }: { issue: IssueSummary; on: boolean }) {
  const meta = [issue.labels.join(' '), issue.author && `@${issue.author}`, issue.updatedAt && ago(Date.parse(issue.updatedAt))]
  if (issue.comments) meta.push(`${issue.comments} comments`)
  return (
    <span style={{ display: 'flex', gap: 8, minWidth: 0, color: on ? C.text : C.textSoft }}>
      <IssueIcon size={13} color={issue.state === 'open' ? C.green : C.purpleSoft} style={{ flex: 'none', marginTop: 2 }} />
      <span style={{ flex: 1, minWidth: 0 }}>
        <span style={{ display: 'block', fontSize: 12.5, fontWeight: 600, ...ELLIPSIS }}>
          <span style={{ fontFamily: MONO, color: C.faint, fontWeight: 400 }}>#{issue.number}</span> {issue.title}
        </span>
        <span style={{ display: 'block', fontSize: 11, color: C.textMuted, marginTop: 2, ...ELLIPSIS }}>
          {meta.filter(Boolean).join(' · ')}
        </span>
      </span>
    </span>
  )
}

function Preview({ summary, detail }: { summary?: IssueSummary; detail?: IssueDetail }) {
  if (!summary) return null
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0 }}>
      <div style={{ fontSize: 14, fontWeight: 600, color: C.text, overflowWrap: 'anywhere' }}>
        <span style={{ fontFamily: MONO, color: C.faint, fontWeight: 400 }}>#{summary.number}</span> {summary.title}
      </div>
      <div style={{ fontSize: 11, color: C.textMuted }}>
        {[summary.state, ...summary.labels, summary.author && `@${summary.author}`].filter(Boolean).join(' · ')}
      </div>
      <div style={{ height: 1, background: C.hair }} />
      {detail ? (
        detail.body.trim() ? <MarkdownBody text={detail.body} /> : <span style={{ fontSize: 12, color: C.faint }}>No description.</span>
      ) : (
        <span role="status" style={{ fontSize: 12, color: C.faint }}>Loading…</span>
      )}
      <a href={summary.url} target="_blank" rel="noreferrer" className="bf-focus" style={{ fontSize: 12, color: C.accent }}>
        ↗ Open on GitHub
      </a>
    </div>
  )
}

/** What the list shows when there is nothing to pick: loading, an error with a way on, or no match. */
function ListState({ failure, loading, onSignIn }: { failure: Failure | null; loading: boolean; onSignIn: () => void }) {
  if (failure) {
    return (
      <div role="alert" style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: 12, fontSize: 12, color: C.textSoft }}>
        <span style={{ overflowWrap: 'anywhere' }}>{failure.message}</span>
        {failure.signInRequired && (
          <Button variant="primary" onClick={onSignIn} style={{ alignSelf: 'flex-start' }}>Sign in with GitHub</Button>
        )}
      </div>
    )
  }
  return <div role="status" style={{ padding: 12, fontSize: 12, color: C.textMuted }}>{loading ? 'Searching…' : 'No issues match.'}</div>
}

/** Search the project's GitHub issues, read one, and take it into a chat. */
export default function IssuePicker({ projectPath, onClose, onAdd, onStartWorktree }: Props) {
  const [text, setText] = useState('')
  const [state, setState] = useState<IssueState>('open')
  const [mine, setMine] = useState(false)
  const [page, setPage] = useState(1)
  const [issues, setIssues] = useState<IssueSummary[]>([])
  const [more, setMore] = useState(false)
  const [loading, setLoading] = useState(true)
  const [failure, setFailure] = useState<Failure | null>(null)
  const [index, setIndex] = useState(0)
  const [details, setDetails] = useState<Record<number, IssueDetail>>({})
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const activeRef = useRef<HTMLDivElement>(null)
  const dialogRef = useModalDialog(true, inputRef)
  const listId = useId()
  const activeIndex = Math.min(index, Math.max(issues.length - 1, 0))
  const active = issues[activeIndex]

  /** A new search starts again at its first page and its first issue. */
  const search = (change: () => void): void => {
    change()
    setPage(1)
    setIndex(0)
  }

  useEffect(() => {
    let live = true
    setLoading(true)
    const apply = (res: IssuePage): void => {
      if (!live) return
      setLoading(false)
      setFailure(res.ok ? null : res)
      if (!res.ok) return
      setIssues((prev) => (page === 1 ? res.issues : [...prev, ...res.issues]))
      setMore(res.more)
    }
    const timer = window.setTimeout(() => {
      window.farol.git.issues(projectPath, { text, state, mine, page }).then(apply, () => apply(UNREACHABLE))
    }, page === 1 ? SEARCH_DELAY : 0)
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [projectPath, text, state, mine, page])

  const loadDetail = async (number: number): Promise<IssueDetail | null> => {
    const res = await window.farol.git.issue(projectPath, number).catch(() => UNREACHABLE)
    if (!res.ok) {
      setNotice(res.message)
      return null
    }
    setDetails((prev) => ({ ...prev, [number]: res.issue }))
    return res.issue
  }

  const activeNumber = active?.number
  useEffect(() => {
    if (activeNumber === undefined || details[activeNumber]) return
    const timer = window.setTimeout(() => void loadDetail(activeNumber), PREVIEW_DELAY)
    return () => window.clearTimeout(timer)
    // loadDetail reads only projectPath, which a mounted picker keeps.
  }, [activeNumber, details])

  useLayoutEffect(() => {
    activeRef.current?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex])

  const pick = async (worktree: boolean): Promise<void> => {
    if (!active || busy) return
    setBusy(true)
    setNotice(null)
    const issue = details[active.number] ?? (await loadDetail(active.number))
    if (issue && !worktree) onAdd(issue)
    const error = issue && worktree ? await onStartWorktree(issue) : null
    if (error) setNotice(error)
    setBusy(false)
  }

  return createPortal(
    <dialog
      ref={dialogRef}
      className="bf-issue-picker bf-page-overlay"
      aria-label="GitHub issues"
      onCancel={(e) => {
        e.preventDefault()
        e.stopPropagation()
        onClose()
      }}
      onKeyDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
      style={{
        position: 'fixed',
        inset: 0,
        width: '100%',
        height: '100%',
        maxWidth: 'none',
        maxHeight: 'none',
        margin: 0,
        border: 'none',
        boxSizing: 'border-box',
        display: 'flex',
        alignItems: 'flex-start',
        justifyContent: 'center',
        padding: '10vh 16px 16px',
        background: 'rgba(4, 6, 10, 0.55)',
        color: C.text,
        fontFamily: UI
      }}
    >
      <style>{`
        .bf-issue-picker:not([open]) { display: none !important; }
        .bf-issue-picker::backdrop { background: transparent; }
      `}</style>
      <div
        style={{
          width: 780,
          maxWidth: '100%',
          height: 'min(560px, 80vh)',
          display: 'flex',
          flexDirection: 'column',
          background: C.sidebar,
          border: `1px solid ${C.border}`,
          borderRadius: 12,
          boxShadow: '0 18px 48px rgba(0,0,0,0.55)',
          overflow: 'hidden'
        }}
      >
        <input
          ref={inputRef}
          role="combobox"
          aria-label="Search issues"
          aria-autocomplete="list"
          aria-expanded={true}
          aria-controls={listId}
          aria-activedescendant={active ? `${listId}-${activeIndex}` : undefined}
          value={text}
          onChange={(e) => search(() => setText(e.target.value))}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault()
              setIndex(Math.min(Math.max(activeIndex + (e.key === 'ArrowDown' ? 1 : -1), 0), Math.max(issues.length - 1, 0)))
            } else if (e.key === 'Enter') {
              e.preventDefault()
              void pick(e.metaKey || e.ctrlKey)
            }
          }}
          maxLength={256}
          placeholder="Search issues…"
          spellCheck={false}
          className="bf-input bf-focus"
          style={{ flex: 'none', border: 'none', outline: 'none', background: 'transparent', color: C.text, fontSize: 13, padding: '14px 16px', borderBottom: `1px solid ${C.border}` }}
        />
        <div style={{ flex: 'none', display: 'flex', alignItems: 'center', gap: 12, padding: '8px 16px', borderBottom: `1px solid ${C.hair}` }}>
          <SegmentedControl label="Issue state" options={STATES} value={state} onChange={(v) => search(() => setState(v))} style={{ width: 180 }} />
          <Checkbox checked={mine} onChange={(v) => search(() => setMine(v))}>Assigned to me</Checkbox>
          <span style={{ flex: 1 }} />
          {loading && issues.length > 0 && <span role="status" style={{ fontSize: 11, color: C.faint }}>Searching…</span>}
        </div>
        <div style={{ flex: 1, minHeight: 0, display: 'grid', gridTemplateColumns: 'minmax(0, 340px) minmax(0, 1fr)' }}>
          <div
            id={listId}
            role="listbox"
            aria-label="Issues"
            tabIndex={-1}
            onMouseDown={(e) => e.preventDefault()}
            style={{ overflow: 'auto', padding: 6, borderRight: `1px solid ${C.hair}` }}
          >
            {failure || !issues.length ? (
              <ListState failure={failure} loading={loading} onSignIn={() => { onClose(); void remoteAccount.signIn() }} />
            ) : (
              issues.map((issue, i) => (
                <div
                  key={issue.number}
                  id={`${listId}-${i}`}
                  ref={i === activeIndex ? activeRef : undefined}
                  role="option"
                  aria-selected={i === activeIndex}
                  onMouseEnter={() => setIndex(i)}
                  onClick={() => void pick(false)}
                  style={{ padding: '8px 10px', borderRadius: 8, cursor: 'pointer', background: i === activeIndex ? C.panel : 'transparent' }}
                >
                  <IssueRow issue={issue} on={i === activeIndex} />
                </div>
              ))
            )}
            {more && !failure && (
              <Button variant="ghost" disabled={loading} onClick={() => setPage((p) => p + 1)} style={{ width: '100%', marginTop: 4 }}>
                Load more
              </Button>
            )}
          </div>
          <div style={{ overflow: 'auto', padding: '14px 18px' }}>
            <Preview summary={failure ? undefined : active} detail={active && details[active.number]} />
          </div>
        </div>
        <div style={{ flex: 'none', display: 'flex', alignItems: 'center', gap: 14, padding: '8px 16px', borderTop: `1px solid ${C.hair}`, fontSize: 11, color: C.faint }}>
          <span>↑↓ select</span>
          <span>↵ add to chat</span>
          <span>⌘↵ new worktree chat</span>
          <span>esc close</span>
          <span style={{ flex: 1 }} />
          <span role="alert" style={notice ? { color: C.red, overflowWrap: 'anywhere' } : hidden}>{notice}</span>
          {busy && <span role="status">Opening…</span>}
        </div>
      </div>
    </dialog>,
    document.body
  )
}
