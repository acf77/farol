import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import type { Board } from '@shared/board'
import { MAX_IMPORT, repoName, ticketForIssue, type GitHubIssue, type IssueFilter, type IssueList, type IssueResult } from '@shared/board-issues'
import { useRemoteAccount } from '../remote-account'
import { ago } from '@shared/ago'
import { BARE_BUTTON, C, MONO } from '../theme'
import { shortAge } from '../board-view'
import { PIPELINE_PANEL_WIDTH, sidePanelShellStyle } from './side-panel'

interface Props {
  /** The live board, so issues already on it show as such while the panel is open. */
  board: Board
  /** Read open issues from GitHub. */
  load: (filter: IssueFilter) => Promise<IssueList>
  onImport: (numbers: number[]) => Promise<IssueResult>
  onSignIn: () => Promise<void>
  onClose: () => void
}

type Listing = { state: 'loading' } | { state: 'ready'; list: IssueList }

/**
 * Open issues on GitHub, to bring onto the board. It sits in the right column like a ticket does;
 * imported issues land at the top of Backlog and the panel closes.
 */
export default function ImportIssuesPanel({ board, load, onImport, onSignIn, onClose }: Props) {
  const { account } = useRemoteAccount()
  const login = account?.state === 'signedIn' ? account.login : null
  const [filter, setFilter] = useState<IssueFilter>({ scope: 'mine' })
  const [listing, setListing] = useState<Listing>({ state: 'loading' })
  const [chosen, setChosen] = useState<ReadonlySet<number>>(() => new Set())
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const asked = useRef(0)

  const read = useCallback(
    (next: IssueFilter) => {
      const ask = ++asked.current
      setListing({ state: 'loading' })
      void load(next).then(
        (list) => {
          if (ask === asked.current) setListing({ state: 'ready', list })
        },
        () => {
          if (ask === asked.current) setListing({ state: 'ready', list: { ok: false, reason: 'error', message: 'Could not read issues from GitHub.' } })
        }
      )
    },
    [load]
  )
  useEffect(() => {
    read(filter)
  }, [read, filter, login])
  useEffect(() => () => void (asked.current += 1), [])

  const list = listing.state === 'ready' ? listing.list : null
  const issues = list?.ok ? list.issues : []
  const importable = issues.filter((issue) => !ticketForIssue(board, issue.number))
  const picked = importable.filter((issue) => chosen.has(issue.number)).map((issue) => issue.number)

  const toggle = (number: number): void =>
    setChosen((prev) => {
      const next = new Set(prev)
      if (next.has(number)) next.delete(number)
      else if (next.size < MAX_IMPORT) next.add(number)
      return next
    })

  const submit = async (): Promise<void> => {
    if (!picked.length || busy) return
    setBusy(true)
    setFailure(null)
    const result = await onImport(picked).catch((): IssueResult => ({ ok: false, reason: 'error', message: 'Could not import the issues.' }))
    setBusy(false)
    if (result.ok) onClose()
    else setFailure(result.message)
  }

  return (
    <aside aria-label="Import issues" style={{ ...sidePanelShellStyle(false, { panelWidth: PIPELINE_PANEL_WIDTH, edge: 'left' }), gap: 32, padding: '20px 24px 24px' }}>
      <div style={{ flex: 'none', height: 36, display: 'flex', alignItems: 'center', justifyContent: 'space-between', borderBottom: `1px solid ${C.hair}` }}>
        <span style={{ fontSize: 13, lineHeight: '16px', color: C.text }}>Import issues</span>
        <button
          type="button"
          className="bf-focus bf-chat-text-btn"
          onClick={onClose}
          title="Close"
          aria-label="Close import issues"
          style={{ ...BARE_BUTTON, width: 20, height: 20, display: 'grid', placeItems: 'center', color: C.textMuted, cursor: 'pointer' }}
        >
          <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden>
            <path d="M3.5 3.5l7 7M10.5 3.5l-7 7" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
          </svg>
        </button>
      </div>

      <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 20, paddingTop: 20 }}>
        {list && !list.ok && list.reason === 'signedOut' ? (
          <Note title="Sign in with GitHub to import issues.">
            <span>The same sign-in Farol uses for pull requests.</span>
            <button
              type="button"
              className="bf-focus bf-btn-primary"
              onClick={() => void onSignIn().then(() => read(filter))}
              style={{ ...primaryButton, marginTop: 8 }}
            >
              Sign in with GitHub
            </button>
          </Note>
        ) : list && !list.ok && list.reason === 'noRemote' ? (
          <Note title="No GitHub remote">This repository has no github.com remote, so its board keeps local tickets only.</Note>
        ) : (
          <>
            <div style={{ flex: 'none', display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 16, lineHeight: '24px', color: C.text }}>Open issues on GitHub</span>
              {list?.ok && (
                <span style={{ fontSize: 12, lineHeight: '16px', fontWeight: 300, color: C.faint }}>
                  In <span style={{ fontFamily: MONO, fontSize: 11, color: C.textMuted }}>{repoName(list.repo)}</span>
                  {list.syncedAt !== undefined && ` · synced ${ago(list.syncedAt)}`}
                </span>
              )}
            </div>

            <div style={{ flex: 'none', height: 24, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
              <div role="radiogroup" aria-label="Which issues" style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
                {(['mine', 'all'] as const).map((scope) => {
                  const on = filter.scope === scope
                  return (
                    <button
                      key={scope}
                      type="button"
                      role="radio"
                      aria-checked={on}
                      className="bf-focus bf-chat-text-btn"
                      onClick={() => {
                        if (!on) setFilter((prev) => ({ ...prev, scope }))
                      }}
                      style={{
                        ...BARE_BUTTON,
                        fontSize: 13,
                        lineHeight: '20px',
                        paddingBottom: 1,
                        borderBottom: `1px solid ${on ? C.accent : 'transparent'}`,
                        color: on ? C.text : C.faint,
                        cursor: on ? 'default' : 'pointer',
                        whiteSpace: 'nowrap'
                      }}
                    >
                      {scope === 'mine' ? 'Assigned to me' : 'All open'}
                    </button>
                  )
                })}
              </div>
              <LabelMenu
                labels={list?.ok ? list.labels : []}
                value={filter.label}
                onChange={(label) => setFilter((prev) => ({ scope: prev.scope, ...(label ? { label } : {}) }))}
              />
            </div>

            <div role="group" aria-label="Open issues" style={{ flex: 1, minHeight: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 2, margin: '0 -8px', padding: '0 8px' }}>
              {listing.state === 'loading' ? (
                <span style={{ fontSize: 13, lineHeight: '20px', fontWeight: 300, color: C.faint }}>Reading issues…</span>
              ) : list && !list.ok ? (
                <div role="alert" style={{ display: 'flex', flexDirection: 'column', gap: 8, alignItems: 'flex-start' }}>
                  <span style={{ fontSize: 12, lineHeight: '16px', color: C.red }}>{list.message}</span>
                  <button type="button" className="bf-focus bf-chat-text-btn" onClick={() => read(filter)} style={{ ...textButton, color: C.textMuted }}>
                    Try again
                  </button>
                </div>
              ) : !importable.length ? (
                <Note title={nothingTitle(filter)}>{nothingText(filter, issues.length)}</Note>
              ) : (
                issues.map((issue) => {
                  const onBoard = ticketForIssue(board, issue.number)
                  return (
                    <IssueRow
                      key={issue.number}
                      issue={issue}
                      onBoardAs={onBoard?.id}
                      checked={!onBoard && chosen.has(issue.number)}
                      onToggle={() => toggle(issue.number)}
                    />
                  )
                })
              )}
            </div>

            <div style={{ flex: 'none', display: 'flex', flexDirection: 'column', gap: 12 }}>
              {failure ? (
                <span role="alert" style={{ fontSize: 12, lineHeight: '16px', color: C.red }}>
                  Not imported: {failure}
                </span>
              ) : (
                <span style={{ fontSize: 12, lineHeight: '16px', fontWeight: 300, color: C.faint }}>
                  {picked.length === MAX_IMPORT && <strong>Limit of {MAX_IMPORT} per import. </strong>}Imported issues land in Backlog. GitHub keeps the title, text and open or closed; the board keeps column, order and priority.
                </span>
              )}
              <button
                type="button"
                className="bf-focus bf-btn-primary"
                disabled={!picked.length || busy}
                onClick={() => void submit()}
                style={{ ...primaryButton, opacity: picked.length ? 1 : 0.45, cursor: picked.length && !busy ? 'pointer' : 'default' }}
              >
                {busy ? 'Importing…' : picked.length ? `Import ${picked.length} ${picked.length === 1 ? 'issue' : 'issues'}` : 'Choose issues to import'}
              </button>
            </div>
          </>
        )}
      </div>
    </aside>
  )
}

const nothingTitle = (filter: IssueFilter): string =>
  filter.label ? `Nothing new labelled ${filter.label}` : filter.scope === 'mine' ? 'Nothing new assigned to you' : 'No open issues to import'

function nothingText(filter: IssueFilter, listed: number): string {
  const which = filter.scope === 'mine' ? 'assigned to you' : ''
  if (!listed) return filter.scope === 'mine' ? 'No open issue is assigned to you. Try All open.' : 'This repository has no open issues.'
  return `Every open issue ${which ? `${which} ` : ''}is already on the board.${filter.scope === 'mine' ? ' Try All open.' : ''}`
}

function IssueRow({ issue, onBoardAs, checked, onToggle }: { issue: GitHubIssue; onBoardAs?: string; checked: boolean; onToggle: () => void }) {
  const meta = [issue.labels.slice(0, 2).join(', '), shortAge(issue.createdAt)].filter(Boolean).join(' · ')
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={onBoardAs ? true : checked}
      aria-disabled={!!onBoardAs}
      aria-label={`#${issue.number} ${issue.title}`}
      className="bf-focus"
      onClick={() => {
        if (!onBoardAs) onToggle()
      }}
      style={{
        ...BARE_BUTTON,
        flex: 'none',
        display: 'flex',
        alignItems: 'flex-start',
        gap: 10,
        padding: 8,
        borderRadius: 8,
        textAlign: 'left',
        background: checked ? C.sidebar : 'transparent',
        cursor: onBoardAs ? 'default' : 'pointer'
      }}
    >
      <span style={{ flex: 'none', width: 16, height: 20, display: 'grid', placeItems: 'center' }}>
        <span
          aria-hidden
          style={{
            width: 14,
            height: 14,
            boxSizing: 'border-box',
            borderRadius: 4,
            display: 'grid',
            placeItems: 'center',
            background: checked ? C.accent : onBoardAs ? C.hair : 'transparent',
            border: checked || onBoardAs ? 'none' : '1px solid #F0F0EC40'
          }}
        >
          {(checked || onBoardAs) && (
            <svg width="10" height="10" viewBox="0 0 10 10">
              <path d="M2.2 5.2l1.8 1.8 3.8-4" fill="none" stroke={checked ? C.accentInk : C.faint} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          )}
        </span>
      </span>
      <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
        <span style={{ fontSize: 13, lineHeight: '20px', color: onBoardAs ? C.faint : C.text, overflowWrap: 'anywhere' }}>{issue.title}</span>
        <span style={{ fontSize: 12, lineHeight: '16px', fontWeight: 300, color: C.faint }}>
          <span style={{ fontFamily: MONO, fontSize: 11, color: onBoardAs ? C.faint : C.textMuted }}>#{issue.number}</span>
          {onBoardAs ? (
            <>
              {' · on the board as '}
              <span style={{ fontFamily: MONO, fontSize: 11 }}>{onBoardAs}</span>
            </>
          ) : (
            meta && ` · ${meta}`
          )}
        </span>
      </span>
    </button>
  )
}

/** One label to narrow to, or any. A plain select, dressed as quiet text. */
function LabelMenu({ labels, value, onChange }: { labels: string[]; value?: string; onChange: (label: string | undefined) => void }) {
  const options = value && !labels.includes(value) ? [value, ...labels] : labels
  return (
    <div style={{ position: 'relative', display: 'flex', alignItems: 'center', minWidth: 0 }}>
      <select
        aria-label="Label"
        className="bf-focus bf-chat-text-btn"
        value={value ?? ''}
        disabled={!options.length}
        onChange={(e) => onChange(e.target.value || undefined)}
        style={{
          maxWidth: 120,
          height: 20,
          padding: '0 14px 0 0',
          border: 0,
          appearance: 'none',
          background: 'transparent',
          color: C.textMuted,
          fontFamily: 'inherit',
          fontSize: 13,
          textOverflow: 'ellipsis',
          cursor: options.length ? 'pointer' : 'default'
        }}
      >
        <option value="" style={{ background: C.panel, color: C.text }}>
          Any label
        </option>
        {options.map((label) => (
          <option key={label} value={label} style={{ background: C.panel, color: C.text }}>
            {label}
          </option>
        ))}
      </select>
      <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden style={{ position: 'absolute', right: 0, pointerEvents: 'none' }}>
        <path d="M2.5 4l2.5 2.5L7.5 4" fill="none" stroke={C.faint} strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </div>
  )
}

/** A quiet card for a state with nothing to pick: why, and what to do. */
function Note({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div style={{ flex: 'none', display: 'flex', flexDirection: 'column', gap: 4, padding: 16, borderRadius: 12, background: C.sidebar }}>
      <span style={{ fontSize: 13, lineHeight: '20px', color: C.text }}>{title}</span>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12, lineHeight: '16px', fontWeight: 300, color: C.faint }}>{children}</div>
    </div>
  )
}

const primaryButton: CSSProperties = {
  ...BARE_BUTTON,
  height: 32,
  borderRadius: 16,
  background: C.accent,
  color: C.accentInk,
  fontSize: 13,
  fontWeight: 500,
  cursor: 'pointer'
}

const textButton: CSSProperties = {
  ...BARE_BUTTON,
  fontSize: 13,
  lineHeight: '20px',
  cursor: 'pointer'
}
