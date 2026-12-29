import { StatusGlyph } from './PrControls'
import { useEffect, useState, type CSSProperties, type ReactNode } from 'react'
import { aiSelectionLabel, normalizeModel } from '@shared/ai'
import {
  activeHooks,
  committableChanges,
  commitBlockReason,
  pushBlockReason
} from '@shared/git-status'
import {
  type AiProvider,
  type GitFileKind,
  type GitHookInfo,
  type GitStatus,
  type GitStatusFile,
  type MergeStrategy
} from '@shared/types'
import { useGitPanel, type GitAction, type GitLogEntry, type MergedPr } from '../hooks/useGitPanel'
import { remoteAccount } from '../remote-account'
import { C, UI, ELLIPSIS } from '../theme'
import { Stroke } from './icons'
import { col, between, caps, ui13, mono12, mono11, note12, rule, bare, shortAgo, svg, RefreshGlyph, TextAction, HoldButton, SectionHead } from './GitPaneParts'
import { PullRequestTab, resolvePrBase, type GitBabysit } from './GitPanePullRequest'

export type { GitBabysit } from './GitPanePullRequest'

interface Props extends ReturnType<typeof useGitPanel> {
  branch: string
  branches: string[]
  remotes: string[]
  provider: AiProvider
  model?: string
  /** Babysitting the open pull request from the chat; absent, the row is not shown. */
  babysit?: GitBabysit | undefined
}

/* ---------------------------------------------------------------- changes view */

const FILE_LETTER: Record<GitFileKind, { letter: string; color: string }> = {
  modified: { letter: 'M', color: C.yellow },
  renamed: { letter: 'R', color: C.yellow },
  added: { letter: 'A', color: C.green },
  untracked: { letter: 'A', color: C.green },
  deleted: { letter: 'D', color: C.red },
  conflict: { letter: 'U', color: C.red }
}

/** One 32 px row; hover and keyboard focus raise it (see `.bf-change-row` in styles.css). */
const changeRow: CSSProperties = { position: 'relative', display: 'flex', alignItems: 'center', gap: 10, height: 32, boxSizing: 'border-box', padding: '0 8px', borderRadius: 8 }
const hiddenInput: CSSProperties = { position: 'absolute', opacity: 0, pointerEvents: 'none' }

function FileLetter({ kind }: { kind: GitFileKind }) {
  const { letter, color } = FILE_LETTER[kind]
  return (
    <span title={kind} style={{ ...mono11, width: 12, flex: 'none', textAlign: 'center', color }}>
      {letter}
    </span>
  )
}

function FileName({ path }: { path: string }) {
  const slash = path.lastIndexOf('/')
  return (
    <span title={path} style={{ ...ui13, flex: 1, minWidth: 0, ...ELLIPSIS }}>
      {path.slice(slash + 1)}
      {slash > 0 && <span style={{ marginLeft: 6, fontSize: 12, color: C.faint }}>{path.slice(0, slash)}</span>}
    </span>
  )
}

function FileCounts({ file }: { file: GitStatusFile }) {
  return (
    <span style={{ ...mono11, flex: 'none', display: 'flex', gap: 6 }}>
      {!!file.added && <span style={{ color: C.green }}>+{file.added}</span>}
      {!!file.removed && <span style={{ color: C.red }}>−{file.removed}</span>}
    </span>
  )
}

/** A file that goes into the commit; clicking the row includes or leaves it out. */
function ChangeRow({ file, on, onSelected }: { file: GitStatusFile; on: boolean; onSelected: (selected: boolean) => void }) {
  return (
    <label className="bf-change-row" style={{ ...changeRow, color: on ? C.textMuted : C.faint, cursor: 'pointer' }}>
      <input type="checkbox" checked={on} aria-label={`Include ${file.path} in the commit`} onChange={(event) => onSelected(event.target.checked)} style={hiddenInput} />
      <FileLetter kind={file.kind} />
      <FileName path={file.path} />
      <FileCounts file={file} />
    </label>
  )
}

function ConflictRow({ file, busy, onResolve }: { file: GitStatusFile; busy: boolean; onResolve: () => void }) {
  return (
    <div className="bf-change-row" style={{ ...changeRow, color: C.text }}>
      <FileLetter kind="conflict" />
      <FileName path={file.path} />
      <button type="button" className="bf-focus" disabled={busy} onClick={onResolve} style={{ ...bare, flex: 'none', fontSize: 12, lineHeight: '16px', color: C.accent, cursor: busy ? 'default' : 'pointer', opacity: busy ? 0.4 : 1 }}>
        Resolve
      </button>
    </div>
  )
}

function SectionAction({ children, onClick }: { children: ReactNode; onClick: () => void }) {
  return (
    <button type="button" className="bf-focus bf-link-btn" onClick={onClick} style={{ ...bare, fontSize: 12, fontWeight: 400, lineHeight: '16px', letterSpacing: 0, textTransform: 'none', color: C.textMuted, cursor: 'pointer' }}>
      {children}
    </button>
  )
}

/** Never shrinks below its rows, so sections stack inside the shared scroll; the header sticks while its rows scroll by. */
function FileSection({ label, conflict, action, children }: { label: string; conflict?: boolean; action?: ReactNode; children: ReactNode }) {
  return (
    <section aria-label={label} style={{ ...col(0), flex: 'none', padding: '0 8px', boxSizing: 'border-box' }}>
      <div style={{ ...between, ...caps, position: 'sticky', top: 0, zIndex: 1, background: C.app, boxSizing: 'border-box', padding: '8px 8px 4px', color: conflict ? C.red : C.faint }}>
        <span>{label}</span>
        {action}
      </div>
      {children}
    </section>
  )
}

function ChangeSection({ files, selectedFiles, onSelected, onSelectAll }: { files: GitStatusFile[]; selectedFiles: string[]; onSelected: (file: string, selected: boolean) => void; onSelectAll: (files: string[]) => void }) {
  const selected = new Set(selectedFiles)
  const all = files.every((file) => selected.has(file.path))
  return (
    <FileSection label="Changes" action={<SectionAction onClick={() => onSelectAll(all ? [] : files.map((file) => file.path))}>{all ? 'Unstage all' : 'Stage all'}</SectionAction>}>
      {files.map((file) => (
        <ChangeRow key={file.path} file={file} on={selected.has(file.path)} onSelected={(on) => onSelected(file.path, on)} />
      ))}
    </FileSection>
  )
}

const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`

/** The clean state: nothing to list, so the column says so, and offers the push when commits wait. */
function NothingToCommit({ status, ahead, gitAction, pushReason, onPush }: { status: GitStatus; ahead: number; gitAction: GitAction | null; pushReason: string | null; onPush: () => void }) {
  return (
    <div style={{ ...col(16), flex: '1 0 auto', alignItems: 'center', justifyContent: 'center', boxSizing: 'border-box', padding: '48px 24px', textAlign: 'center' }}>
      <div style={col(4)}>
        <span style={{ fontSize: 15, lineHeight: '24px', color: C.text }}>Nothing to commit</span>
        <span style={{ fontSize: 13, fontWeight: 300, lineHeight: '20px', color: C.textMuted }}>
          {status.clean ? 'Edit a file or ask the agent. Changes show here.' : 'Only files that look like secrets are left. They were not staged.'}
        </span>
      </div>
      {ahead > 0 && (
        <HoldButton
          label={`Hold to push ${ahead}`}
          holdingLabel={`Keep holding to push ${ahead}`}
          busyLabel="Pushing…"
          busy={gitAction === 'push'}
          disabled={!!pushReason || !!gitAction}
          title={pushReason ?? `Hold to push ${plural(ahead, 'commit', 'commits')}`}
          onConfirm={onPush}
        />
      )}
    </div>
  )
}

function HistoryList({ commits, unpushed }: { commits: ReturnType<typeof useGitPanel>['commits']; unpushed: number }) {
  return (
    <div style={{ ...col(8), boxSizing: 'border-box', padding: '16px 16px 0' }}>
      <SectionHead label="History" meta={unpushed > 0 ? `${unpushed} not pushed` : undefined} />
      {!commits.length && <span style={{ ...ui13, color: C.textMuted }}>No commits yet</span>}
      <div style={col(0)}>
        {commits.map((commit, index) => {
          const pending = index < unpushed
          return (
            <div key={commit.hash} style={{ display: 'flex', alignItems: 'center', gap: 12, height: 40, ...rule(index) }}>
              <span aria-hidden style={{ width: 6, height: 6, flex: 'none', borderRadius: 3, background: pending ? C.accent : '#F0F0EC33' }} />
              <span title={commit.subject} style={{ ...ui13, flex: 1, minWidth: 0, color: pending ? C.text : C.textMuted, ...ELLIPSIS }}>{commit.subject}</span>
              <span style={{ ...mono11, flex: 'none', color: C.faint }}>{shortAgo(commit.when)}</span>
            </div>
          )
        })}
      </div>
    </div>
  )
}

const SUB_VIEWS = [
  { value: 'pr', label: 'Pull request' },
  { value: 'hooks', label: 'Hooks' },
  { value: 'log', label: 'Log' }
] as const
type SubView = (typeof SUB_VIEWS)[number]['value']

/** Where the pull request, hooks and log views live: an accent pill for the pull request, outlined pills for the rest. */
function MoreViews({ onView }: { onView: (view: SubView) => void }) {
  return (
    <nav aria-label="More source control views" style={{ display: 'flex', gap: 8, marginTop: 'auto', boxSizing: 'border-box', padding: 16 }}>
      {SUB_VIEWS.map((item) => {
        const primary = item.value === 'pr'
        return (
          <button
            key={item.value}
            type="button"
            className={primary ? 'bf-focus bf-btn-primary' : 'bf-focus bf-hover-fill'}
            onClick={() => onView(item.value)}
            style={{
              ...bare,
              ...ui13,
              flex: primary ? 1 : 'none',
              height: 32,
              padding: primary ? 0 : '0 14px',
              borderRadius: 16,
              fontWeight: 500,
              whiteSpace: 'nowrap',
              border: primary ? 0 : `1px solid ${C.hair}`,
              boxSizing: 'border-box',
              background: primary ? C.accent : 'transparent',
              color: primary ? C.accentInk : C.text,
              cursor: 'pointer'
            }}
          >
            {item.label}
          </button>
        )
      })}
    </nav>
  )
}

type CommitFooterProps = {
  provider: AiProvider
  model?: string
  draft: ReturnType<typeof useGitPanel>['draft']
  selectedCount: number
  gitAction: GitAction | null
  commitReason: string | null
  pushReason: string | null
  ahead: number
  conflicted: boolean
  onDraftMessage: (message: string) => void
  onPrepare: () => void
  onCommit: () => void
  onPush: () => void
}

function CommitPill({ label, blocked, disabled, title, onClick }: { label: string; blocked: boolean; disabled: boolean; title?: string; onClick: () => void }) {
  return (
    <button
      type="button"
      className={blocked ? 'bf-focus' : 'bf-focus bf-btn-primary'}
      disabled={disabled}
      title={title}
      onClick={onClick}
      style={{
        ...bare,
        ...ui13,
        flex: 'none',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: '100%',
        height: 32,
        borderRadius: 16,
        fontWeight: 500,
        whiteSpace: 'nowrap',
        background: blocked ? C.hair : C.accent,
        color: blocked ? C.faint : C.accentInk,
        opacity: disabled && !blocked ? 0.4 : 1,
        cursor: disabled ? 'default' : 'pointer'
      }}
    >
      {label}
    </button>
  )
}

/** The commit message and the accent pill, pinned under the file list. */
function CommitFooter({ provider, model, draft, selectedCount, gitAction, commitReason, pushReason, ahead, conflicted, onDraftMessage, onPrepare, onCommit, onPush }: CommitFooterProps) {
  const blocked = commitReason ?? (selectedCount ? null : 'Select at least one file to commit.')
  const canGenerate = !blocked && !gitAction
  const canCommit = canGenerate && !!draft.message.trim()
  const label = conflicted ? 'Commit blocked by conflicts' : gitAction === 'commit' ? 'Committing…' : selectedCount ? `Commit ${plural(selectedCount, 'file', 'files')}` : 'Commit'
  const pill = <CommitPill label={label} blocked={conflicted} disabled={conflicted || !canCommit} title={blocked ?? (!draft.message.trim() ? 'Enter a commit message.' : undefined)} onClick={onCommit} />
  if (conflicted) {
    return <div style={{ ...col(12), flex: 'none', boxSizing: 'border-box', padding: 16, borderTop: `1px solid ${C.hair}` }}>{pill}</div>
  }
  return (
    <div style={{ ...col(12), flex: 'none', boxSizing: 'border-box', padding: 16, borderTop: `1px solid ${C.hair}` }}>
      {draft.skipped.length > 0 && <span style={{ ...note12, color: C.yellow }}>Excluded possible secrets: {draft.skipped.join(', ')}</span>}
      <textarea
        value={draft.message}
        onChange={(event) => onDraftMessage(event.target.value)}
        rows={1}
        disabled={gitAction === 'commit'}
        placeholder="Commit message"
        spellCheck={false}
        aria-label="Commit message"
        className="bf-focus bf-commit-input"
        style={{ ...bare, ...ui13, display: 'block', boxSizing: 'border-box', width: '100%', height: 36, padding: '8px 12px', borderRadius: 10, background: C.hair, resize: 'none', outline: 'none', color: C.text, userSelect: 'text' }}
      />
      {pill}
      <div style={between}>
        <TextAction disabled={!canGenerate} title={blocked ?? `Generate with ${aiSelectionLabel(provider, model)}`} onClick={onPrepare}>
          {gitAction === 'generate' ? 'Drafting…' : 'Draft with AI'}
        </TextAction>
        {ahead > 0 && (
          <HoldButton
            variant="text"
            label={`Hold to push ${ahead}`}
            holdingLabel={`Keep holding to push ${ahead}`}
            busyLabel="Pushing…"
            busy={gitAction === 'push'}
            disabled={!!pushReason || !!gitAction}
            title={pushReason ?? `Hold to push ${plural(ahead, 'commit', 'commits')}`}
            onConfirm={onPush}
          />
        )}
      </div>
    </div>
  )
}

type ChangesViewProps = Omit<CommitFooterProps, 'commitReason' | 'pushReason' | 'selectedCount' | 'ahead' | 'conflicted'> & {
  status: GitStatus | null
  selectedFiles: string[]
  commits: ReturnType<typeof useGitPanel>['commits']
  ahead: number
  onSelected: (file: string, selected: boolean) => void
  onSelectAll: (files: string[]) => void
  onResolve: () => void
  onView: (view: SubView) => void
}

function ChangesView({ status, selectedFiles, commits, ahead, onSelected, onSelectAll, onResolve, onView, ...commit }: ChangesViewProps) {
  const files = status ? committableChanges(status) : []
  const conflicts = status?.conflicts ?? []
  const pushReason = status ? pushBlockReason(status) : 'Reading remote status…'
  return (
    <>
      <div style={{ ...col(0), flex: 1, minHeight: 0 }}>
        {(!status || conflicts.length > 0 || files.length > 0) && (
          <div role="region" aria-label="Working changes" style={{ ...col(0), flex: '0 1 auto', maxHeight: '50%', minHeight: 96, overflowX: 'hidden', overflowY: 'auto', borderBottom: `1px solid ${C.hair}` }}>
            {!status && <span style={{ ...ui13, padding: '8px 16px', color: C.textMuted }}>Reading working changes…</span>}
            {conflicts.length > 0 && (
              <FileSection label={plural(conflicts.length, 'conflict', 'conflicts')} conflict>
                {conflicts.map((file) => (
                  <ConflictRow key={file.path} file={file} busy={!!commit.gitAction} onResolve={onResolve} />
                ))}
              </FileSection>
            )}
            {files.length > 0 && <ChangeSection files={files} selectedFiles={selectedFiles} onSelected={onSelected} onSelectAll={onSelectAll} />}
          </div>
        )}
        <div style={{ ...col(0), flex: 1, minHeight: 0, overflowX: 'hidden', overflowY: 'auto' }}>
          {status && !files.length && !conflicts.length && (
            <NothingToCommit status={status} ahead={ahead} gitAction={commit.gitAction} pushReason={pushReason} onPush={commit.onPush} />
          )}
          <HistoryList commits={commits} unpushed={ahead} />
          <MoreViews onView={onView} />
        </div>
      </div>
      {status && (files.length > 0 || conflicts.length > 0) && (
        <CommitFooter {...commit} selectedCount={selectedFiles.length} ahead={ahead} conflicted={conflicts.length > 0} commitReason={commitBlockReason(status)} pushReason={pushReason} />
      )}
    </>
  )
}

/* ---------------------------------------------------------------- hooks and log */

const HOOK_NOTE: Record<string, string> = {
  'pre-commit': 'Runs before every commit',
  'pre-push': 'Runs before every push',
  'commit-msg': 'Checks the message format',
  'prepare-commit-msg': 'Prepares the commit message',
  'post-commit': 'Runs after every commit',
  'post-merge': 'Runs after a merge',
  'post-checkout': 'Runs after a checkout'
}

function HookRows({ title, hooks, blocking, strong }: { title: string; hooks: GitHookInfo[]; blocking: Map<string, string>; strong: boolean }) {
  return (
    <div style={col(8)}>
      <span style={caps}>{title}</span>
      <div style={col(0)}>
        {hooks.map((hook, index) => (
          <div key={hook.name} title={hook.path} style={{ ...col(2), height: 56, justifyContent: 'center', ...rule(index) }}>
            <span style={{ ...mono12, color: strong && hook.enabled ? C.text : C.textMuted }}>{hook.name}</span>
            <span style={{ ...note12, color: strong ? C.textMuted : C.faint }}>
              {hook.enabled ? (blocking.has(hook.name) ? `Can stop a ${blocking.get(hook.name)}` : (HOOK_NOTE[hook.name] ?? `Git ${hook.name} hook`)) : 'Disabled'}
            </span>
          </div>
        ))}
      </div>
    </div>
  )
}

function HooksTab({ hooks }: { hooks: GitHookInfo[] | null }) {
  const list = hooks ?? []
  const blocking = new Map<string, string>()
  for (const kind of ['commit', 'push'] as const) {
    for (const hook of activeHooks(list, kind)) {
      blocking.set(hook.name, [...(blocking.get(hook.name)?.split(' or ') ?? []), kind].join(' or '))
    }
  }
  const first = list.filter((hook) => blocking.has(hook.name))
  const rest = list.filter((hook) => !blocking.has(hook.name))
  if (!list.length) {
    return <span style={{ ...ui13, color: C.textMuted }}>{hooks ? 'No hooks installed in this repository.' : 'Reading hooks…'}</span>
  }
  return (
    <>
      {first.length > 0 && <HookRows title="Blocking · can stop a commit or push" hooks={first} blocking={blocking} strong />}
      {rest.length > 0 && <HookRows title="Other" hooks={rest} blocking={blocking} strong={false} />}
    </>
  )
}

function LogTab({ log }: { log: GitLogEntry[] }) {
  const entries = [...log].reverse()
  if (!entries.length) return <span style={{ ...ui13, color: C.textMuted }}>Nothing yet.</span>
  return (
    <div role="log" aria-live="polite" style={col(0)}>
      {entries.map((entry, index) => (
        <div key={entry.id} style={{ display: 'flex', gap: 14, padding: '8px 0', ...rule(index) }}>
          <span style={{ ...mono12, flex: 'none', width: 40, color: C.faint }}>{entry.time.slice(0, 5)}</span>
          <span style={{ ...mono12, flex: 1, minWidth: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', color: entry.ok ? C.text : C.red }}>
            {entry.action}
            {entry.message && <>{'\n'}<span style={{ color: C.textMuted }}>{entry.message}</span></>}
          </span>
        </div>
      ))}
    </div>
  )
}

/* ---------------------------------------------------------------- the pane */

function PullGlyph() {
  return (
    <svg viewBox="0 0 14 14" aria-hidden style={svg(14)}>
      <Stroke d="M7 2v6.5M4.5 6.2L7 8.7l2.5-2.5M3 11.5h8" color={C.textMuted} join />
    </svg>
  )
}

function BarButton({ label, title, disabled, onClick, children }: { label: string; title: string; disabled: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      className="bf-focus bf-icon-btn"
      disabled={disabled}
      onClick={onClick}
      title={title}
      aria-label={label}
      style={{ ...bare, width: 20, height: 20, flex: 'none', display: 'grid', placeItems: 'center', borderRadius: 5, cursor: disabled ? 'default' : 'pointer' }}
    >
      {children}
    </button>
  )
}

/** "3 ahead" in faint, "2 behind" in red, otherwise "Up to date". */
function branchStatus(known: boolean, loading: boolean, ahead: number, behind: number): { text: string; color: string } {
  if (loading) return { text: 'Updating…', color: C.faint }
  if (!known) return { text: '', color: C.faint }
  if (behind > 0) return { text: `${behind} behind`, color: C.red }
  return { text: ahead > 0 ? `${ahead} ahead` : 'Up to date', color: C.faint }
}

type BranchBarProps = {
  branch: string
  ahead: number
  behind: number
  known: boolean
  loading: boolean
  refreshError: string | null
  gitAction: GitAction | null
  onRefresh: () => void
  onPull: () => void
}

/** 40 px: the branch on the left, its state and the refresh and pull buttons on the right. */
function BranchBar({ branch, ahead, behind, known, loading, refreshError, gitAction, onRefresh, onPull }: BranchBarProps) {
  const status = branchStatus(known, loading, ahead, behind)
  const pulling = gitAction === 'pull'
  return (
    <div style={{ ...between, flex: 'none', height: 40, boxSizing: 'border-box', padding: '0 16px', gap: 12 }}>
      <span title={branch} style={{ ...mono12, lineHeight: '16px', minWidth: 0, color: C.text, ...ELLIPSIS }}>{branch}</span>
      <span style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 'none' }}>
        <span style={{ fontSize: 12, lineHeight: '16px', color: status.color }}>{status.text}</span>
        <BarButton label="Refresh" title={refreshError ?? 'Refresh status and GitHub checks'} disabled={loading} onClick={onRefresh}>
          <RefreshGlyph spinning={loading} />
        </BarButton>
        <BarButton label="Pull" title={pulling ? 'Pulling current branch…' : 'Pull current branch'} disabled={gitAction !== null} onClick={onPull}>
          {pulling ? <StatusGlyph state="pending" /> : <PullGlyph />}
        </BarButton>
      </span>
    </div>
  )
}

function SubViewHead({ label, onBack }: { label: string; onBack: () => void }) {
  return (
    <div style={{ ...between, flex: 'none', height: 32, boxSizing: 'border-box', padding: '0 16px', borderBottom: `1px solid ${C.hair}` }}>
      <button type="button" className="bf-focus bf-link-btn" onClick={onBack} style={{ ...bare, fontSize: 12, lineHeight: '16px', color: C.textMuted, cursor: 'pointer' }}>
        ‹ Changes
      </button>
      <span style={caps}>{label}</span>
    </div>
  )
}

type SubViewBodyProps = {
  view: SubView
  pr: Parameters<typeof PullRequestTab>[0]
  hooks: GitHookInfo[] | null
  log: GitLogEntry[]
}

function SubViewBody({ view, pr, hooks, log }: SubViewBodyProps) {
  return (
    <div role="tabpanel" style={{ ...col(28), flex: 1, minHeight: 0, overflowX: 'hidden', overflowY: 'auto', boxSizing: 'border-box', padding: 16 }}>
      {view === 'pr' && <PullRequestTab {...pr} />}
      {view === 'hooks' && <HooksTab hooks={hooks} />}
      {view === 'log' && <LogTab log={log} />}
    </div>
  )
}

/** The last pull's failure, kept where the Pull button is. */
function pullFailure(log: GitLogEntry[], gitAction: GitAction | null): string | null {
  if (gitAction === 'pull') return null
  const last = log.filter((entry) => entry.action === 'Pull').at(-1)
  return last && !last.ok ? last.message || 'Pull failed' : null
}

/**
 * The body of the right column's Changes tab: branch, changed files and the commit, with the
 * pull request, hooks and log views one click away. The column supplies the frame and the tabs.
 */
export default function GitPane({
  branch,
  branches,
  remotes,
  provider,
  model,
  status,
  commits,
  github,
  hooks,
  loading,
  gitAction,
  draft,
  prDraft,
  mergedPr,
  dismissMergedPr,
  selectedFiles,
  log,
  refreshError,
  refresh,
  prepareCommit,
  preparePr,
  setDraftMessage,
  setPrTitle,
  setPrDescription,
  setFileSelected,
  selectAllFiles,
  confirmCommit,
  push,
  pull,
  createPr,
  mergePr,
  resolveConflicts,
  setConflictBase,
  babysit
}: Props) {
  const [prBase, setPrBase] = useState<string | null>(null)
  const [mergeStrategy, setMergeStrategy] = useState<MergeStrategy | ''>('squash')
  const [view, setView] = useState<SubView | null>(null)
  const aiModel = normalizeModel(model)

  const attachedBase = github?.available ? github.prs[0]?.base : undefined
  const { baseOptions, base } = resolvePrBase(branch, branches, remotes, attachedBase ?? '', prBase)

  // Until the poll reports on the base now in effect, don't show the previous base's result.
  const baseStatus = status?.baseMerge && status.baseMerge.base !== base ? { ...status, baseMerge: undefined } : status

  // A base picked for one branch should not carry over to another.
  useEffect(() => {
    setPrBase(null)
  }, [branch])

  // The conflict check follows whichever base is in effect.
  useEffect(() => {
    setConflictBase(base || undefined)
  }, [base, setConflictBase])

  const failure = pullFailure(log, gitAction)
  const pr = {
    branch,
    base,
    baseOptions,
    status: baseStatus,
    github,
    gitAction,
    prDraft,
    mergedPr,
    provider,
    model: aiModel,
    mergeStrategy,
    onBase: setPrBase,
    onNewPr: dismissMergedPr,
    onPrTitle: setPrTitle,
    onPrDescription: setPrDescription,
    onPreparePr: (nextBase: string) => void preparePr(nextBase, provider, aiModel),
    onMergeStrategy: setMergeStrategy,
    onFixConflicts: resolveConflicts,
    onCreatePr: createPr,
    onMergePr: (strategy: MergeStrategy, merged: MergedPr) => {
      void mergePr(strategy, merged)
      setMergeStrategy('squash')
    },
    onSignIn: () => void remoteAccount.signIn().then(() => refresh()),
    babysit
  }

  return (
    <section aria-label="Source control" style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, width: '100%', color: C.text, fontFamily: UI, fontSize: 12, lineHeight: '16px' }}>
      <BranchBar branch={branch} ahead={status?.ahead ?? 0} behind={status?.behind ?? 0} known={!!status} loading={loading} refreshError={refreshError} gitAction={gitAction} onRefresh={refresh} onPull={pull} />
      {failure && <span role="alert" style={{ ...note12, flex: 'none', padding: '0 16px 8px', color: C.textMuted }}>{failure}</span>}
      {view ? (
        <>
          <SubViewHead label={SUB_VIEWS.find((item) => item.value === view)?.label ?? ''} onBack={() => setView(null)} />
          <SubViewBody view={view} pr={pr} hooks={hooks} log={log} />
        </>
      ) : (
        <ChangesView
          status={status}
          selectedFiles={selectedFiles}
          commits={commits}
          ahead={status?.ahead ?? 0}
          provider={provider}
          model={aiModel}
          draft={draft}
          gitAction={gitAction}
          onSelected={setFileSelected}
          onSelectAll={selectAllFiles}
          onResolve={resolveConflicts}
          onView={setView}
          onDraftMessage={setDraftMessage}
          onPrepare={() => void prepareCommit(provider, aiModel)}
          onCommit={confirmCommit}
          onPush={push}
        />
      )}
    </section>
  )
}
