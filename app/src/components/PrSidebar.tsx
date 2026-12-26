import { useEffect, useState, type CSSProperties, type ReactNode } from 'react'
import { ChecksList, FixBudget, Check } from './PrControls'
import { AGENT_LIVE, type PrCheck } from '@shared/types'
import { watchKey, type RepositoryPr } from '@shared/pr-target'
import { watchIdentity, type BabysitStart } from '../hooks/useBabysit'
import type { AgentPane } from '../types'
import { C, MONO, BARE_BUTTON, ELLIPSIS, EYEBROW } from '../theme'
import type { BabysitRead } from '@shared/pr-babysit-read'
import { babysitLine, fixesLabel, type BabysitLine } from '../babysit'
import { BabysitGlyph } from './BabysitParts'
import { SearchIcon, RefreshIcon, StatusGlyph } from './icons'

interface Props {
  cwd: string
  visible: boolean
  panes: AgentPane[]
  reads: Record<string, BabysitRead>
  errors: Record<string, string>
  budget: number
  gitActions: boolean
  merge: boolean
  start: (pr: RepositoryPr, opts: BabysitStart & { merge: boolean }) => Promise<string | undefined>
  stop: (pane: AgentPane) => void
  extend: (pane: AgentPane) => void
  pause: (pane: AgentPane, paused: boolean) => void
  chat: (pane: AgentPane) => void
  open: (dir: string) => void
  cleaned: (pane: AgentPane) => void
}

const FILTERS = ['All open', 'Mine', 'Watching'] as const
type Filter = (typeof FILTERS)[number]

const text = (size: number, color: string, extra: CSSProperties = {}): CSSProperties => ({
  fontSize: size,
  lineHeight: size >= 13 ? '20px' : '16px',
  color,
  ...extra
})
const action = (color: string = C.textMuted, extra: CSSProperties = {}): CSSProperties => ({
  ...BARE_BUTTON,
  ...text(12, color),
  cursor: 'pointer',
  whiteSpace: 'nowrap',
  ...extra
})
const LANE: CSSProperties = { width: 16, height: 20, flex: 'none', display: 'grid', placeItems: 'center' }
const CHECKBOX: CSSProperties = { width: 14, height: 14, margin: 0, accentColor: C.accent, cursor: 'pointer' }

const REVIEW: Record<string, string> = {
  APPROVED: 'approved',
  CHANGES_REQUESTED: 'changes requested',
  REVIEW_REQUIRED: 'review required'
}

/** `@jun · changes requested`: who opened it and where review stands. */
function reviewLine(pr: RepositoryPr): string {
  const state = pr.isDraft ? 'draft' : REVIEW[pr.reviewDecision] || 'open'
  const access = pr.eligible ? state : pr.headRepo !== pr.repo ? 'fork, read-only' : 'read-only'
  return `@${pr.author} · ${access}`
}

/** One mark for a PR's checks: failed, running, passed, or nothing without checks. */
function ChecksMark({ checks, watched }: { checks: PrCheck[]; watched: boolean }) {
  if (!checks.length) return null
  const failed = checks.filter((c) => c.state === 'failed').length
  const pending = checks.some((c) => c.state === 'pending')
  const label = failed ? `${failed} failed` : pending ? 'Checks running' : 'Checks passed'
  return (
    <span role="img" aria-label={label} title={label}>
      <StatusGlyph status={failed ? 'fail' : pending ? (watched ? 'running' : 'idle') : 'pass'} />
    </span>
  )
}

function PausedGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden style={{ display: 'block', flex: 'none' }}>
      <path d="M6 5v6M10 5v6" stroke={C.textMuted} strokeWidth="1.25" strokeLinecap="round" />
    </svg>
  )
}

function LockGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden style={{ display: 'block', flex: 'none' }}>
      <rect x="3" y="6.25" width="8" height="5.5" rx="1.25" fill="none" stroke={C.faint} strokeWidth="1.1" />
      <path d="M4.75 6.25V4.75a2.25 2.25 0 0 1 4.5 0v1.5" fill="none" stroke={C.faint} strokeWidth="1.1" />
    </svg>
  )
}

function GroupLabel({ children, end }: { children: ReactNode; end?: ReactNode }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', height: 24, marginTop: 16 }}>
      <span style={EYEBROW}>{children}</span>
      {end}
    </div>
  )
}

/** The words of a stopped watch once its PR left the list. */
function finishedWords(line: BabysitLine, reason: string | undefined): string {
  if (reason === 'merged') return 'Merged'
  if (reason === 'closed') return 'Closed'
  if (reason === 'missing') return 'No longer open'
  return line.words
}

/** The chat that watches each pull request; one still watching wins over a stopped one. */
function watchesByPr(panes: AgentPane[]): Map<string, AgentPane> {
  const watches = new Map<string, AgentPane>()
  for (const pane of panes) {
    const watch = pane.babysit
    if (!watch) continue
    const key = watchIdentity(watch)
    if (!watches.has(key) || watch.state.status === 'watching') watches.set(key, pane)
  }
  return watches
}

/** The filters, or the search field in their place, and Refresh. */
function SidebarHeader({
  query,
  setQuery,
  filter,
  setFilter,
  onRefresh
}: {
  query: string
  setQuery: (query: string) => void
  filter: Filter
  setFilter: (filter: Filter) => void
  onRefresh: () => void
}) {
  const [searching, setSearching] = useState(false)
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 16, height: 44, padding: '0 16px', flex: 'none' }}>
      {searching ? (
        <input
          type="search"
          autoFocus
          aria-label="Search pull requests"
          placeholder="Search PRs, branches, authors"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              setQuery('')
              setSearching(false)
            }
          }}
          onBlur={() => !query && setSearching(false)}
          style={{
            flex: 1,
            minWidth: 0,
            height: 28,
            padding: '0 10px',
            borderRadius: 6,
            border: 0,
            outline: 'none',
            background: C.sidebar,
            color: C.text,
            font: 'inherit',
            fontSize: 13
          }}
        />
      ) : (
        <>
          {FILTERS.map((f) => (
            <button
              key={f}
              className="bf-focus bf-chat-text-btn"
              aria-pressed={filter === f}
              style={action(f === filter ? C.text : C.faint)}
              onClick={() => setFilter(f)}
            >
              {f}
            </button>
          ))}
          <span style={{ flex: 1 }} />
          <button
            className="bf-focus"
            aria-label="Search pull requests"
            title="Search"
            style={{ ...BARE_BUTTON, cursor: 'pointer', display: 'grid' }}
            onClick={() => setSearching(true)}
          >
            <SearchIcon size={16} color={query ? C.accent : C.faint} aria-hidden />
          </button>
        </>
      )}
      <button
        className="bf-focus"
        aria-label="Refresh"
        title="Refresh"
        style={{ ...BARE_BUTTON, cursor: 'pointer', display: 'grid', flex: 'none' }}
        onClick={onRefresh}
      >
        <RefreshIcon size={16} color={C.faint} aria-hidden />
      </button>
    </div>
  )
}

function LoadingRows() {
  return (
    <div role="status" aria-label="Reading GitHub">
      {[190, 150].map((w) => (
        <div key={w} style={{ display: 'flex', gap: 10, padding: '12px 0' }}>
          <span style={{ width: 14, height: 14, borderRadius: 4, background: C.sidebar, flex: 'none', marginTop: 3 }} />
          <span style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <span style={{ width: w, height: 10, borderRadius: 5, background: C.sidebar }} />
            <span style={{ width: w - 70, height: 8, borderRadius: 4, background: C.sidebar }} />
          </span>
        </div>
      ))}
    </div>
  )
}

function NoPrs({ filtered }: { filtered: boolean }) {
  return (
    <div style={{ padding: '24px 0', display: 'flex', flexDirection: 'column', gap: 4 }}>
      <span style={text(13, C.text)}>{filtered ? 'No matching pull requests' : 'No open pull requests'}</span>
      <span style={text(12, C.textMuted)}>{filtered ? 'Try another search or filter.' : 'Open one from Changes and it shows up here.'}</span>
    </div>
  )
}

/** Starting watches on the selected pull requests: the fix budget and what each watch may do. */
function StartPanel({
  chosen,
  busy,
  preferred,
  budget,
  setBudget,
  permissions,
  onClear,
  onStart
}: {
  chosen: RepositoryPr[]
  busy: boolean
  /** The budget Settings gives a new watch. */
  preferred: number
  budget: number
  setBudget: (budget: number) => void
  permissions: ReactNode
  onClear: () => void
  onStart: () => void
}) {
  return (
    <div
      style={{
        flex: 'none',
        display: 'flex',
        flexDirection: 'column',
        gap: 14,
        padding: '14px 16px 16px',
        background: C.sidebar,
        borderTop: '1px solid ' + C.hair
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <span style={text(13, C.text, { fontWeight: 500 })}>
          Babysit {chosen.length} pull {chosen.length === 1 ? 'request' : 'requests'}
        </span>
        <button className="bf-focus bf-chat-text-btn" style={action()} onClick={onClear}>
          Clear
        </button>
      </div>
      <div role="radiogroup" aria-label="Fix budget" style={{ display: 'flex', alignItems: 'center', gap: 14, height: 20 }}>
        <span style={text(12, C.textMuted, { flex: 1 })}>Fixes before it asks you</span>
        <FixBudget preferred={preferred} budget={budget} setBudget={setBudget} label="Fix budget" />
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>{permissions}</div>
      {chosen.some((pr) => pr.headRepo !== pr.repo) && (
        <div style={text(12, C.text, { lineHeight: '18px' })}>
          <span style={{ color: C.yellow }}>A fork is selected.</span>{' '}
          <span style={{ color: C.textMuted }}>Fixes run its code on this machine. Start it only if you trust the branch.</span>
        </div>
      )}
      <button
        className="bf-focus bf-btn-primary"
        disabled={busy}
        onClick={onStart}
        style={{
          ...BARE_BUTTON,
          height: 32,
          borderRadius: 16,
          background: C.accent,
          color: C.accentInk,
          fontSize: 13,
          fontWeight: 500,
          cursor: busy ? 'default' : 'pointer',
          opacity: busy ? 0.6 : 1
        }}
      >
        {busy ? 'Starting…' : 'Start babysitting'}
      </button>
    </div>
  )
}

export default function PrSidebar(props: Props) {
  const { cwd, visible, panes, reads } = props
  const [prs, setPrs] = useState<RepositoryPr[]>([])
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<Filter>('All open')
  const [revision, refresh] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [selected, select] = useState<string[]>([])
  const [expanded, expand] = useState<string>()
  const [override, setBudget] = useState<number>()
  const budget = override ?? props.budget
  const [push, setPush] = useState(false)
  const [reply, setReply] = useState(false)
  const [merge, setMerge] = useState(false)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!visible) return
    let cancelled = false
    let timer: ReturnType<typeof setTimeout>
    async function load() {
      try {
        const result = await window.farol.git.repositoryPrs(cwd)
        if (cancelled) return
        if (result.ok) {
          setPrs(result.value)
          setError('')
        } else setError(result.message)
      } catch {
        if (!cancelled) setError('Could not read pull requests.')
      } finally {
        if (!cancelled) {
          setLoading(false)
          timer = setTimeout(load, 120000)
        }
      }
    }
    void load()
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [cwd, visible, revision])

  const watches = watchesByPr(panes)
  const active = panes.filter((p) => p.babysit?.state.status === 'watching')
  const paused = active.length > 0 && active.every((p) => p.babysit?.paused)
  const watching = (pr: RepositoryPr) => watches.get(watchKey(pr))?.babysit?.state.status === 'watching'
  /** Stopped on something only the developer can settle: out of fixes, or a held push. */
  const needsYou = (pr: RepositoryPr) => {
    const pane = watches.get(watchKey(pr))
    return !!pane?.babysit && pane.babysit.state.status === 'stopped' && lineOf(pane, reads).tone === 'amber'
  }
  const chosen = prs.filter((pr) => selected.includes(watchKey(pr)) && !watching(pr) && pr.eligible)
  const list = prs.filter((pr) => {
    if (filter === 'Mine' && pr.viewer !== pr.author) return false
    if (filter === 'Watching' && !watching(pr) && !needsYou(pr)) return false
    return ['#' + pr.number, pr.title, '@' + pr.author, pr.headRefName, pr.headRepo].join(' ').toLowerCase().includes(query.trim().toLowerCase())
  })
  const asking = list.filter(needsYou)
  const watched = list.filter(watching)
  const rest = list.filter((pr) => !watching(pr) && !needsYou(pr))
  const finished = panes.filter((p) => p.babysit?.repo && !prs.some((pr) => watchKey(pr) === watchIdentity(p.babysit!)))

  async function start() {
    setBusy(true)
    const failed: string[] = []
    try {
      for (const pr of chosen) {
        const message = await props.start(pr, {
          budget,
          push: push && props.gitActions,
          reply: reply && props.gitActions,
          merge: merge && props.merge
        })
        if (message) failed.push('#' + pr.number + ' ' + message)
      }
      select([])
      setBudget(undefined)
      setPush(false)
      setReply(false)
      setMerge(false)
      setError(failed.join(' · '))
    } catch {
      setError('Could not start the selected watches.')
    } finally {
      setBusy(false)
    }
  }

  const row = (pr: RepositoryPr) => {
    const key = watchKey(pr)
    const pane = watches.get(key)
    return (
      <PrRow
        key={key}
        pr={pr}
        pane={pane}
        props={props}
        setError={setError}
        busy={busy}
        isOpen={expanded === key}
        expand={expand}
        selected={selected.includes(key)}
        toggle={() => select((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]))}
      />
    )
  }

  const permissions = (
    [
      ['Push fixes', push, setPush, 'push'],
      ['Reply to reviewers', reply, setReply, 'reply'],
      ['Merge when green', merge, setMerge, 'merge']
    ] as const
  ).map(([name, on, set, key]) => {
    const setting = props.gitActions && (key !== 'merge' || props.merge)
    const allowed = chosen.filter((pr) => pr[key]).length
    const why = !setting ? 'Off in Settings' : allowed < chosen.length ? `${allowed} of ${chosen.length}` : ''
    return <Check key={key} label={name} on={on} disabled={!setting || !allowed} onChange={set} hint={why} />
  })

  return (
    <section aria-label="Pull requests" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', fontSize: 12, color: C.textMuted }}>
      <SidebarHeader
        query={query}
        setQuery={setQuery}
        filter={filter}
        setFilter={setFilter}
        onRefresh={() => {
          setLoading(true)
          refresh((n) => n + 1)
        }}
      />

      <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '0 16px 16px' }}>
        {error && (
          <div role="alert" style={{ display: 'flex', gap: 10, alignItems: 'flex-start', padding: '8px 0' }}>
            <span style={{ ...LANE, height: 20 }}>
              <BabysitGlyph tone="amber" />
            </span>
            <span style={text(12, C.yellow)}>{error}</span>
          </div>
        )}
        {!prs.length && loading && <LoadingRows />}
        {!loading && !error && !list.length && !finished.length && <NoPrs filtered={!!prs.length} />}
        {!!asking.length && <GroupLabel>Needs you · {asking.length}</GroupLabel>}
        {asking.map(row)}
        {!!watched.length && (
          <GroupLabel
            end={
              !!active.length && (
                <button className="bf-focus bf-chat-text-btn" style={action()} onClick={() => active.forEach((p) => props.pause(p, !paused))}>
                  {paused ? 'Resume all' : 'Pause all'}
                </button>
              )
            }
          >
            Watching · {watched.length}
          </GroupLabel>
        )}
        {watched.map(row)}
        {!!rest.length && <GroupLabel>Open · {rest.length}</GroupLabel>}
        {rest.map(row)}
        {!!finished.length && <GroupLabel>Finished · {finished.length}</GroupLabel>}
        {finished.map((p) => {
          const watch = p.babysit!
          const line = lineOf(p, reads)
          return (
            <article key={p.id} style={{ display: 'flex', alignItems: 'flex-start', gap: 10, padding: '10px 0' }}>
              <span style={LANE}>
                <BabysitGlyph tone={line.tone} />
              </span>
              <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
                <span style={text(13, C.textMuted, ELLIPSIS)}>
                  <span style={{ fontFamily: MONO, fontSize: 12, color: C.faint, marginRight: 6 }}>#{watch.pr}</span>
                  {reads[p.taskId]?.title ?? watch.branch}
                </span>
                <span style={text(12, C.textMuted)}>{finishedWords(line, watch.state.reason)}</span>
                <WatchActions props={props} pane={p} full={false} setError={setError} />
              </div>
            </article>
          )
        })}
      </div>

      {!!chosen.length && (
        <StartPanel
          chosen={chosen}
          busy={busy}
          preferred={props.budget}
          budget={budget}
          setBudget={setBudget}
          permissions={permissions}
          onClear={() => select([])}
          onStart={() => void start()}
        />
      )}
    </section>
  )
}

const lineOf = (pane: AgentPane, reads: Props['reads']): BabysitLine => babysitLine(pane.babysit!, reads[pane.taskId], AGENT_LIVE.has(pane.status))

/** Links to the watch's chat, louder once the row is open. */
function OpenChat({ full, onClick }: { full: boolean; onClick: () => void }) {
  return (
    <button
      className="bf-focus bf-chat-text-btn"
      style={full ? action(C.accent, { fontWeight: 500 }) : action()}
      onClick={onClick}
    >
      Open chat
    </button>
  )
}

/** Why the watch waits: a failed read, a held push, or a refused merge. */
const watchNote = (pane: AgentPane, errors: Props['errors']): string | undefined =>
  errors[pane.taskId] || pane.babysit?.held || pane.babysit?.mergeRefused

/** Keep going, Open chat, Pause, Worktree, Clean up and Stop: all of them once a row is open, the asks otherwise. */
function WatchActions({ pane, full, props, setError }: { pane: AgentPane; full: boolean; props: Props; setError: (message: string) => void }) {
  const { cwd, errors } = props
  const [removing, setRemoving] = useState(false)
  const watch = pane.babysit
  if (!watch) return null
  const on = watch.state.status === 'watching'
  const note = watchNote(pane, errors)
  const dir = watch.worktree
  const live = full && on
  const removable = !on && !!dir
  const cleanup = async () => {
    if (!dir) return
    const result = await window.farol.git.cleanupWatch(cwd, watch.pr, pane.taskId)
    setRemoving(false)
    if (result.ok) props.cleaned(pane)
    else setError(result.message)
  }
  const exhausted = watch.state.reason === 'exhausted'
  const items = [
    exhausted && (
      <button
        key="extend"
        className="bf-focus"
        style={action(C.yellow, { fontWeight: 500, height: 24, padding: '0 10px', borderRadius: 12, background: '#FFBE2E1F' })}
        onClick={() => props.extend(pane)}
      >
        Keep going
      </button>
    ),
    (full || exhausted || watch.held) && <OpenChat key="chat" full={full} onClick={() => props.chat(pane)} />,
    live && (
      <button key="pause" className="bf-focus bf-chat-text-btn" style={action()} onClick={() => props.pause(pane, !watch.paused)}>
        {watch.paused ? 'Resume' : 'Pause'}
      </button>
    ),
    full && dir && (
      <button key="worktree" className="bf-focus bf-chat-text-btn" style={action()} onClick={() => props.open(dir)}>
        Worktree
      </button>
    ),
    removable && !removing && (
      <button key="cleanup" className="bf-focus bf-chat-text-btn" style={action()} onClick={() => setRemoving(true)}>
        Clean up
      </button>
    ),
    live && (
      <button key="stop" className="bf-focus" style={action(C.red, { marginLeft: 'auto' })} onClick={() => props.stop(pane)}>
        Stop
      </button>
    )
  ].filter(Boolean)
  return (
    <>
      {note && <div style={text(12, C.yellow, { marginTop: 6 })}>{note}</div>}
      {!!items.length && <div style={{ display: 'flex', alignItems: 'center', gap: 14, marginTop: 8 }}>{items}</div>}
      {removable && removing && (
        <div style={{ marginTop: 8, padding: '10px 12px', borderRadius: 8, background: C.sidebar, display: 'flex', flexDirection: 'column', gap: 8 }}>
          <span style={text(12, C.text)}>
            Remove its clean worktree? <span style={{ color: C.textMuted }}>The local branch stays.</span>
          </span>
          <span style={{ display: 'flex', gap: 14 }}>
            <button
              className="bf-focus"
              style={action(C.red, { fontWeight: 500 })}
              onClick={() => void cleanup().catch(() => setError('Could not remove worktree.'))}
            >
              Remove
            </button>
            <button className="bf-focus bf-chat-text-btn" style={action()} onClick={() => setRemoving(false)}>
              Cancel
            </button>
          </span>
        </div>
      )}
    </>
  )
}

/** What a row's second line says, and in which colour. */
function RowStatus({ pr, pane, reads }: { pr: RepositoryPr; pane?: AgentPane; reads: Props['reads'] }) {
  const watch = pane?.babysit
  if (!pane || !watch) return <span style={text(12, pr.eligible ? C.textMuted : C.faint, ELLIPSIS)}>{reviewLine(pr)}</span>
  const line = lineOf(pane, reads)
  const on = watch.state.status === 'watching'
  const color = line.tone === 'amber' ? C.yellow : watch.paused || !on ? C.textMuted : watch.waking ? C.accent : C.text
  const detail = on ? fixesLabel(watch) : line.detail
  return (
    <span style={text(12, color)}>
      {line.words}
      {detail && <span style={{ color: C.textMuted }}> · {detail}</span>}
    </span>
  )
}

type Selection = { pr: RepositoryPr; pane?: AgentPane; busy: boolean; selected: boolean; toggle: () => void }
function PrLane({ pr, pane, reads, busy, selected, toggle }: Selection & { reads: Props['reads'] }) {
  const watch = pane?.babysit
  const tone = pane && watch && lineOf(pane, reads).tone
  if (watch && tone && (watch.state.status === 'watching' || tone === 'amber')) {
    return <span style={LANE}>{watch.paused ? <PausedGlyph /> : <BabysitGlyph tone={tone} />}</span>
  }
  if (!pr.eligible)
    return (
      <span style={LANE} title="Read-only">
        <LockGlyph />
      </span>
    )
  return (
    <span style={LANE}>
      <input
        type="checkbox"
        aria-label={'Select #' + pr.number}
        disabled={busy || (!!pane && AGENT_LIVE.has(pane.status))}
        checked={selected}
        onChange={toggle}
        style={CHECKBOX}
      />
    </span>
  )
}

function PrRow({
  pr,
  pane,
  props,
  setError,
  busy,
  isOpen,
  expand,
  selected,
  toggle
}: Selection & {
  props: Props
  setError: (message: string) => void
  isOpen: boolean
  expand: (key?: string) => void
}) {
  const key = watchKey(pr)
  const { reads } = props
  const read = pane && reads[pane.taskId]
  const checks = read?.checks ?? pr.checks
  const isWatched = pane?.babysit?.state.status === 'watching'
  return (
    <article style={{ padding: '10px 0', overflowWrap: 'anywhere' }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
        <PrLane pane={pane} pr={pr} reads={reads} busy={busy} selected={selected} toggle={toggle} />
        <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
          <button
            className="bf-focus"
            aria-expanded={isOpen}
            onClick={() => expand(isOpen ? undefined : key)}
            style={{
              ...BARE_BUTTON,
              ...text(13, pr.eligible ? C.text : C.textMuted, isOpen ? { fontWeight: 500 } : ELLIPSIS),
              cursor: 'pointer',
              textAlign: 'left',
              display: 'block',
              width: '100%'
            }}
          >
            <span style={{ fontFamily: MONO, fontSize: 12, fontWeight: 400, color: C.faint, marginRight: 6 }}>#{pr.number}</span>
            {pr.title}
          </button>
          {isOpen && (
            <span style={text(11, C.faint, { fontFamily: MONO, ...ELLIPSIS })}>
              {pr.headRefName} → {pr.baseRefName}
            </span>
          )}
          <RowStatus pr={pr} pane={pane} reads={reads} />
          {pane && <WatchActions props={props} pane={pane} full={isOpen} setError={setError} />}
        </div>
        <span style={{ width: 20, height: 20, flex: 'none', display: 'grid', placeItems: 'center end' }}>
          <ChecksMark checks={checks} watched={isWatched} />
        </span>
      </div>
      {isOpen && (checks.length > 0 || !!read?.threads?.length) && (
        <div style={{ paddingLeft: 26, marginTop: 12, display: 'flex', flexDirection: 'column', gap: 14 }}>
          {checks.length > 0 && (
            <div>
              <div style={{ ...EYEBROW, paddingBottom: 4 }}>
                Checks ·{' '}
                {checks.some((c) => c.state === 'failed')
                  ? checks.filter((c) => c.state === 'failed').length + ' failed'
                  : checks.some((c) => c.state === 'pending')
                    ? 'running'
                    : 'passed'}
              </div>
              <ChecksList checks={checks} compact />
            </div>
          )}
          {read?.threads?.map((thread, i) => (
            <div key={i} style={{ borderLeft: '1.5px solid #F0F0EC26', paddingLeft: 10 }}>
              <div style={text(11, C.faint, { fontFamily: MONO, ...ELLIPSIS })}>
                {thread.path}
                {thread.line ? ':' + thread.line : ''} · @{thread.author}
              </div>
              {thread.excerpt && <div style={text(12, C.textMuted, { lineHeight: '18px' })}>{thread.excerpt}</div>}
            </div>
          ))}
        </div>
      )}
    </article>
  )
}
