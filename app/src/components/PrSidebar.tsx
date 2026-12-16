import { useEffect, useState } from 'react'
import { budgetChoices } from '@shared/pr-babysit'
import { AGENT_LIVE } from '@shared/types'
import { watchKey, type RepositoryPr } from '@shared/pr-target'
import { watchIdentity, type BabysitStart } from '../hooks/useBabysit'
import type { AgentPane } from '../types'
import { C, MONO, BARE_BUTTON } from '../theme'
import type { BabysitRead } from '@shared/pr-babysit-read'
import { babysitLine } from '../babysit'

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

const button = { ...BARE_BUTTON, color: C.accent, cursor: 'pointer', padding: '4px 0' }
const row = { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' as const }
const input = {
  background: C.panel,
  color: C.text,
  border: '1px solid ' + C.border,
  borderRadius: 6,
  padding: 7,
  font: 'inherit',
  minWidth: 0
}

export default function PrSidebar(props: Props) {
  const { cwd, visible, panes, reads, errors } = props
  const [prs, setPrs] = useState<RepositoryPr[]>([])
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState('All open')
  const [revision, refresh] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [selected, select] = useState<string[]>([])
  const [override, setBudget] = useState<number>()
  const budget = override ?? props.budget
  const [push, setPush] = useState(false)
  const [reply, setReply] = useState(false)
  const [merge, setMerge] = useState(false)
  const [busy, setBusy] = useState(false)
  const [removing, setRemoving] = useState<string>()
  const worktreeControls = (pane: AgentPane) => {
    const watch = pane.babysit
    if (!watch?.worktree) return null
    const dir = watch.worktree
    const cleanup = async () => {
      const result = await window.farol.git.cleanupWatch(cwd, watch.pr, pane.taskId)
      setRemoving(undefined)
      if (result.ok) props.cleaned(pane)
      else setError(result.message)
    }
    return (
      <>
        <button style={button} onClick={() => props.open(dir)}>
          Worktree
        </button>
        {watch.state.status === 'stopped' &&
          (removing === pane.id ? (
            <>
              <span>Remove clean worktree? The local branch stays.</span>
              <button style={button} onClick={() => void cleanup().catch(() => setError('Could not remove worktree.'))}>
                Remove
              </button>
              <button style={button} onClick={() => setRemoving(undefined)}>
                Cancel
              </button>
            </>
          ) : (
            <button style={button} onClick={() => setRemoving(pane.id)}>
              Clean up
            </button>
          ))}
      </>
    )
  }
  function watchControls(pane: AgentPane) {
    const watch = pane.babysit
    if (!watch) return null
    return (
      <>
        <div style={{ color: C.yellow }}>{errors[pane.taskId] || watch.held || watch.mergeRefused}</div>
        <div style={row}>
          <button style={button} onClick={() => props.chat(pane)}>
            Open chat
          </button>
          {watch.state.status === 'watching' && (
            <button style={button} onClick={() => props.stop(pane)}>
              Stop
            </button>
          )}
          {watch.state.reason === 'exhausted' && (
            <button style={button} onClick={() => props.extend(pane)}>
              Keep going
            </button>
          )}
          {worktreeControls(pane)}
        </div>
      </>
    )
  }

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
  const watches = new Map<string, AgentPane>()
  for (const pane of panes) {
    const watch = pane.babysit
    if (!watch) continue
    const key = watchIdentity(watch)
    if (!watches.has(key) || watch.state.status === 'watching') watches.set(key, pane)
  }
  const active = panes.filter((p) => p.babysit?.state.status === 'watching')
  const paused = active.length > 0 && active.every((p) => p.babysit?.paused)
  const watching = (pr: RepositoryPr) => watches.get(watchKey(pr))?.babysit?.state.status === 'watching'
  const chosen = prs.filter((pr) => selected.includes(watchKey(pr)) && !watching(pr) && pr.eligible)
  const list = prs
    .filter((pr) => {
      if (filter === 'Mine' && pr.viewer !== pr.author) return false
      if (filter === 'Watching' && !watching(pr)) return false
      return ['#' + pr.number, pr.title, '@' + pr.author, pr.headRefName, pr.headRepo]
        .join(' ')
        .toLowerCase()
        .includes(query.trim().toLowerCase())
    })
    .sort((a, b) => Number(watching(b)) - Number(watching(a)))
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
  return (
    <section
      aria-label="Pull requests"
      style={{ overflowY: 'auto', padding: '14px 16px', fontSize: 12, lineHeight: 1.55, color: C.textMuted, accentColor: C.accent }}
    >
      <div style={row}>
        <input
          type="search"
          aria-label="Search pull requests"
          placeholder="Search PRs, branches, authors"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          style={{ ...input, flex: 1 }}
        />
        <button
          style={button}
          onClick={() => {
            setLoading(true)
            refresh((n) => n + 1)
          }}
        >
          Refresh
        </button>
      </div>
      <div style={{ ...row, margin: '10px 0' }}>
        {['All open', 'Mine', 'Watching'].map((f) => (
          <button
            key={f}
            aria-pressed={filter === f}
            style={{
              ...button,
              color: f === filter ? C.text : C.textMuted,
              borderBottom: '1px solid ' + (f === filter ? C.accent : 'transparent')
            }}
            onClick={() => setFilter(f)}
          >
            {f}
          </button>
        ))}
        {!!active.length && (
          <button style={{ ...button, marginLeft: 'auto' }} onClick={() => active.forEach((p) => props.pause(p, !paused))}>
            {paused ? 'Resume all' : 'Pause all'}
          </button>
        )}
      </div>
      {!!chosen.length && (
        <div style={{ padding: 10, background: C.panel, borderRadius: 8 }}>
          <div style={row}>
            Fix budget
            <select aria-label="Fix budget" style={input} value={budget} onChange={(e) => setBudget(Number(e.target.value))}>
              {budgetChoices(props.budget).map((n) => (
                <option key={n}>{n}</option>
              ))}
            </select>
            <button style={button} disabled={busy} onClick={() => void start()}>
              {busy ? 'Starting…' : 'Babysit ' + chosen.length}
            </button>
          </div>
          <div style={row}>
            {(
              [
                ['Push', push, setPush, 'push'],
                ['Reply', reply, setReply, 'reply'],
                ['Merge', merge, setMerge, 'merge']
              ] as const
            ).map(([name, on, set, key]) => {
              const enabled = props.gitActions && (key !== 'merge' || props.merge) && chosen.some((pr) => pr[key])
              return (
                <label key={key}>
                  <input type="checkbox" disabled={!enabled} checked={enabled && on} onChange={(e) => set(e.target.checked)} /> {name}
                </label>
              )
            })}
          </div>
          Only permitted actions apply to each PR.
          {chosen.some((pr) => pr.headRepo !== pr.repo) && (
            <p style={{ color: C.yellow }}>Fork selected. Automated fixes can run code from the fork. Select only branches you trust.</p>
          )}
        </div>
      )}
      {error && (
        <p role="alert" style={{ color: C.yellow }}>
          {error}
        </p>
      )}
      {loading && <p>Reading GitHub…</p>}
      {!loading && !error && !list.length && <p>{prs.length ? 'No matching pull requests.' : 'No open pull requests.'}</p>}
      {list.map((pr) => {
        const key = watchKey(pr)
        const pane = watches.get(key)
        const watch = pane?.babysit
        const live = pane && AGENT_LIVE.has(pane.status)
        const read = pane && reads[pane.taskId]
        const checks = read?.checks ?? pr.checks
        const failed = checks.filter((c) => c.state === 'failed').length
        const line = watch && babysitLine(watch, read, !!live)
        return (
          <article key={key} style={{ padding: '12px 0', borderTop: '1px solid ' + C.hair, overflowWrap: 'anywhere' }}>
            <div style={{ display: 'flex', gap: 6, alignItems: 'baseline' }}>
              {watching(pr) ? (
                <span style={{ color: C.accent }}>●</span>
              ) : (
                <input
                  type="checkbox"
                  aria-label={'Select #' + pr.number}
                  disabled={!pr.eligible || busy || live}
                  checked={selected.includes(key)}
                  onChange={() => select((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]))}
                />
              )}
              <details style={{ flex: 1, minWidth: 0 }}>
                <summary style={{ cursor: 'pointer', color: C.text, fontSize: 13 }}>
                  <span style={{ color: C.accent }}>#{pr.number}</span> {pr.title}
                </summary>
                <div>
                  {pr.headRepo} → {pr.repo} · {pr.baseRefName}
                </div>
                <div>
                  {pr.reviewDecision || 'No review decision'}
                  {pr.isDraft ? ' · Draft' : ''}
                </div>
                {checks.map((c) => (
                  <div key={c.name}>
                    {c.name} · {c.state}
                  </div>
                ))}
                {read?.threads?.map((thread, i) => (
                  <div key={i} style={{ borderLeft: '2px solid ' + C.border, paddingLeft: 8, margin: '6px 0' }}>
                    {thread.path}
                    {thread.line ? ':' + thread.line : ''} · @{thread.author}
                    <div>{thread.excerpt}</div>
                  </div>
                ))}
                {watch && (
                  <div>
                    {watch.push ? 'Push enabled' : 'Local fixes'} · {watch.reply ? 'Replies enabled' : 'Replies off'} ·{' '}
                    {watch.merge ? 'Auto-merge' : 'Manual merge'}
                  </div>
                )}
                <div>
                  {pr.push ? 'Can push' : 'Cannot push'} · {pr.reply ? 'Can reply' : 'Cannot reply'} ·{' '}
                  {pr.merge ? 'Can merge' : 'Cannot merge'}
                </div>
              </details>
            </div>
            <div style={{ marginTop: 4, fontFamily: MONO }}>
              {pr.headRefName} · @{pr.author}
            </div>
            <div style={{ color: failed ? C.red : C.textMuted }}>
              {failed
                ? failed + ' failed'
                : checks.some((c) => c.state === 'pending')
                  ? 'Checks running'
                  : checks.length
                    ? 'Checks complete'
                    : 'No checks'}
              {!pr.eligible ? ' · Read-only' : ''}
            </div>
            {pane && watch && (
              <>
                <div style={{ color: watch.paused ? C.yellow : C.accent }}>
                  {watch.paused ? 'Paused' : line?.words} · {watch.state.wakes}/{watch.state.budget} fixes
                </div>
                {watchControls(pane)}
              </>
            )}
          </article>
        )
      })}
      {panes
        .filter((p) => p.babysit?.repo && !prs.some((pr) => watchKey(pr) === watchIdentity(p.babysit!)))
        .map((p) => (
          <div key={p.id} style={row}>
            <span>
              #{p.babysit?.pr} · {p.babysit?.state.reason || 'Watching'}
            </span>
            {watchControls(p)}
          </div>
        ))}
    </section>
  )
}
