import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { aiSelectionLabel, normalizeModel } from '@shared/ai'
import {
  activeHooks,
  committableChanges,
  commitBlockReason,
  conflictMergeBase,
  conflictStatusItems,
  mergePullRequestBlockReason,
  pullRequestBlockReason,
  pushBlockReason
} from '@shared/git-status'
import {
  type AiProvider,
  type GitFileKind,
  type GitHookInfo,
  type GitHubInfo,
  type GitStatus,
  type GitStatusFile,
  type MergeStrategy,
  type PrCheck,
  type PrCheckState,
  type PrCheckSummary,
  type PrDraft,
  type PullRequest
} from '@shared/types'
import { useGitPanel, type GitAction, type GitLogEntry, type MergedPr } from '../hooks/useGitPanel'
import { remoteAccount } from '../remote-account'
import { C, MONO, UI, ELLIPSIS, EYEBROW, BARE_BUTTON } from '../theme'
import { BranchDropdown } from './controls'
import { StatusGlyph as SharedStatusGlyph, Stroke } from './icons'
import { budgetChoices, type BabysitWatch } from '@shared/pr-babysit'
import type { BabysitRead } from '@shared/pr-babysit-read'
import { ago, babysitLine, fixesLabel } from '../babysit'
import { BabysitEye, BabysitGlyph } from './BabysitParts'

interface Props extends ReturnType<typeof useGitPanel> {
  branch: string
  branches: string[]
  remotes: string[]
  provider: AiProvider
  model?: string
  /** Babysitting the open pull request from the chat; absent, the row is not shown. */
  babysit?: GitBabysit | undefined
}

/* ---------------------------------------------------------------- type and layout, from Paper */

const col = (gap: number): CSSProperties => ({ display: 'flex', flexDirection: 'column', gap, width: '100%' })
const between: CSSProperties = { display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%' }
const caps = EYEBROW
const lead: CSSProperties = { fontSize: 14, fontWeight: 300, lineHeight: '22px', color: C.text }
const ui13: CSSProperties = { fontSize: 13, lineHeight: '20px' }
const mono12: CSSProperties = { fontFamily: MONO, fontSize: 12, lineHeight: '20px' }
const mono11: CSSProperties = { fontFamily: MONO, fontSize: 11, lineHeight: '16px' }
const note12: CSSProperties = { fontSize: 12, fontWeight: 300, lineHeight: '16px' }
const rule = (index: number): CSSProperties => (index ? { borderTop: `1px solid ${C.hair}` } : {})
const bare = BARE_BUTTON

const AGO_UNIT: Record<string, string> = { second: 's', minute: 'm', hour: 'h', day: 'd', week: 'w', month: 'mo', year: 'y' }

/** "12 minutes ago" as "12m". */
function shortAgo(when: string): string {
  const match = /^(\d+)\s+(second|minute|hour|day|week|month|year)s?\b/.exec(when.trim())
  return match ? `${match[1]}${AGO_UNIT[match[2] as string]}` : when
}

/* ---------------------------------------------------------------- glyphs */

const svg = (size: number): CSSProperties & { width: number; height: number } => ({ width: size, height: size, display: 'block', flex: 'none' })

function RefreshGlyph({ spinning }: { spinning: boolean }) {
  return (
    <svg viewBox="0 0 14 14" aria-hidden style={{ ...svg(14), animation: spinning ? 'bfspin 0.8s linear infinite' : 'none' }}>
      <Stroke d="M11.5 7a4.5 4.5 0 1 1-1.4-3.2" color={C.textMuted} />
      <Stroke d="M10.5 1.8v2.4H8.1" color={C.textMuted} join />
    </svg>
  )
}

/** 16 px status glyph used by checks and summaries. */
function StatusGlyph({ state }: { state: PrCheckState | 'conflict' }) {
  const status = state === 'pending' ? 'running' : state === 'passed' ? 'pass' : state === 'failed' || state === 'conflict' ? 'fail' : 'cancelled'
  return <SharedStatusGlyph status={status} speed="0.8s" />
}

function UpDownGlyph() {
  return (
    <svg viewBox="0 0 14 14" aria-hidden style={svg(14)}>
      <Stroke d="M4.5 5.5L7 3l2.5 2.5M4.5 8.5L7 11l2.5-2.5" color={C.faint} join />
    </svg>
  )
}

/* ---------------------------------------------------------------- controls */

/** A quiet text action: "Unstage all", "Draft with AI", "Open on GitHub". */
function TextAction({ children, disabled, title, onClick }: { children: ReactNode; disabled?: boolean; title?: string; onClick: () => void }) {
  return (
    <button
      type="button"
      className="bf-focus bf-link-btn"
      disabled={disabled}
      title={title}
      onClick={onClick}
      style={{ ...bare, ...ui13, flex: 'none', color: C.textMuted, cursor: disabled ? 'default' : 'pointer', opacity: disabled ? 0.4 : 1 }}
    >
      {children}
    </button>
  )
}

/** The accent pill: 36 px and full width for the main action of a tab, 32 px for Commit. */
function Pill({ children, size = 'lg', disabled, title, onClick }: { children: ReactNode; size?: 'lg' | 'md'; disabled?: boolean; title?: string; onClick: () => void }) {
  const lg = size === 'lg'
  return (
    <button
      type="button"
      className="bf-focus bf-btn-primary"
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
        fontWeight: 500,
        whiteSpace: 'nowrap',
        height: lg ? 36 : 32,
        borderRadius: lg ? 18 : 16,
        padding: lg ? 0 : '0 16px',
        width: lg ? '100%' : undefined,
        background: disabled && lg ? C.hair : C.accent,
        color: disabled && lg ? C.textMuted : C.accentInk,
        opacity: disabled && !lg ? 0.4 : 1,
        cursor: disabled ? 'default' : 'pointer'
      }}
    >
      {children}
    </button>
  )
}

const HOLD_MS = 2500

/** Remote-reaching action: only fires after a 2.5 second press. */
function HoldButton({
  label,
  holdingLabel,
  busyLabel,
  busy,
  disabled,
  title,
  variant = 'pill',
  onConfirm
}: {
  label: string
  holdingLabel: string
  busyLabel: string
  busy: boolean
  disabled: boolean
  title: string
  /** `pill`: the full-width accent button. `text`: a quiet label beside Commit. */
  variant?: 'pill' | 'text'
  onConfirm: () => void
}) {
  const [holding, setHolding] = useState(false)
  const timer = useRef<number | null>(null)
  const unbind = useRef<(() => void) | null>(null)

  const cancel = useCallback(() => {
    if (timer.current !== null) window.clearTimeout(timer.current)
    timer.current = null
    unbind.current?.()
    unbind.current = null
    setHolding(false)
  }, [])

  const prevDisabled = useRef(disabled)
  useEffect(() => {
    if (disabled && !prevDisabled.current) cancel()
    prevDisabled.current = disabled
  }, [cancel, disabled])

  useEffect(() => () => cancel(), [cancel])

  const begin = (): void => {
    if (disabled || busy || timer.current !== null) return
    setHolding(true)
    const stop = (): void => cancel()
    window.addEventListener('pointerup', stop)
    window.addEventListener('pointercancel', stop)
    unbind.current = () => {
      window.removeEventListener('pointerup', stop)
      window.removeEventListener('pointercancel', stop)
    }
    timer.current = window.setTimeout(() => {
      timer.current = null
      unbind.current?.()
      unbind.current = null
      setHolding(false)
      onConfirm()
    }, HOLD_MS)
  }

  const pill = variant === 'pill'
  const inactive = disabled || busy
  const text = holding ? C.text : pill ? (inactive ? C.textMuted : C.accentInk) : C.textMuted
  return (
    <button
      type="button"
      disabled={inactive}
      title={holding ? 'Keep holding to confirm' : title}
      aria-label={`${label}. Hold until the button fills to confirm`}
      className={`bf-focus bf-hold-btn${holding ? ' is-holding' : ''}`}
      onPointerDown={(event) => {
        if (event.button !== 0) return
        event.preventDefault()
        event.currentTarget.focus()
        begin()
      }}
      onKeyDown={(event) => {
        if ((event.key !== ' ' && event.key !== 'Enter') || event.repeat) return
        event.preventDefault()
        begin()
      }}
      onKeyUp={(event) => {
        if (event.key !== ' ' && event.key !== 'Enter') return
        event.preventDefault()
        cancel()
      }}
      onBlur={cancel}
      onContextMenu={(event) => event.preventDefault()}
      style={{
        ...bare,
        ...ui13,
        flex: 'none',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        fontWeight: pill ? 500 : 400,
        color: text,
        cursor: inactive ? 'default' : 'pointer',
        ['--bf-hold-ms' as string]: `${HOLD_MS}ms`,
        ...(pill
          ? { width: '100%', height: 36, borderRadius: 18, background: holding || inactive ? C.hair : C.accent }
          : { height: 20 })
      }}
    >
      {pill && <span className="bf-hold-fill" aria-hidden />}
      <span className="bf-hold-label">{busy ? busyLabel : holding ? holdingLabel : label}</span>
    </button>
  )
}

/** The raised surface behind title, description and message fields. */
const raised: CSSProperties = { background: C.sidebar, boxSizing: 'border-box', width: '100%' }

function SectionHead({ label, meta, action }: { label: string; meta?: string; action?: ReactNode }) {
  return (
    <div style={{ ...between, height: 20, flexShrink: 0 }}>
      <span style={caps}>{label}</span>
      {action ?? (meta && <span style={{ fontSize: 12, lineHeight: '16px', color: C.faint }}>{meta}</span>)}
    </div>
  )
}

/** "chat/" in faint, "Turn.tsx" in full. */
function PathLabel({ path, color }: { path: string; color: string }) {
  const slash = path.lastIndexOf('/') + 1
  return (
    <span title={path} style={{ ...mono12, flex: 1, minWidth: 0, color, ...ELLIPSIS }}>
      <span style={{ color: C.faint }}>{path.slice(0, slash)}</span>
      {path.slice(slash)}
    </span>
  )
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

/* ---------------------------------------------------------------- pull request tab */

/** Base branches a pull request from `branch` can target, and the one in effect. */
function resolvePrBase(
  branch: string,
  branches: string[],
  remotes: string[],
  knownBase: string,
  userBase: string | null
): { baseOptions: string[]; base: string } {
  const baseOptions = [
    ...new Set([
      ...(knownBase ? [knownBase] : []),
      ...branches,
      ...remotes.map((name) => name.replace(/^[^/]+\//, ''))
    ])
  ].filter((name) => name && name !== branch)
  const preferred = ['staging', 'main', 'master', 'develop']
    .map((name) => baseOptions.find((option) => option === name || option.endsWith(`/${name}`)))
    .find(Boolean)
  // An open pull request's base is fixed; the saved selection only applies without one.
  const base = knownBase || (userBase && baseOptions.includes(userBase) ? userBase : '') || preferred || ''
  return { baseOptions, base }
}

const STRATEGIES: { key: MergeStrategy; label: string; action: string; hint: (base: string) => string }[] = [
  { key: 'squash', label: 'Squash', action: 'squash and merge', hint: (base) => `One commit on ${base}` },
  { key: 'merge', label: 'Merge commit', action: 'merge', hint: () => 'Keep every commit' },
  { key: 'rebase', label: 'Rebase', action: 'rebase and merge', hint: () => 'Replay, no merge commit' }
]

const CHECK_TEXT: Record<PrCheckState, string> = { passed: 'Passed', failed: 'Failed', pending: 'Running', skipped: 'Skipped', neutral: 'Neutral' }

function PrHead({ label, title, url }: { label: string; title?: string; url?: string }) {
  return (
    <div style={col(6)}>
      <div style={between}>
        <span style={{ ...mono12, lineHeight: '16px', color: C.faint }}>{label}</span>
        {url && <TextAction title="Open the pull request on GitHub" onClick={() => window.open(url, '_blank', 'noopener,noreferrer')}>Open on GitHub</TextAction>}
      </div>
      {title && <span style={{ fontSize: 16, fontWeight: 500, lineHeight: '24px', color: C.text }}>{title}</span>}
    </div>
  )
}

function ChecksList({ checks }: { checks: PrCheck[] }) {
  return (
    <div style={col(0)}>
      {checks.map((check, index) => (
        <div key={check.name} style={{ display: 'flex', alignItems: 'center', gap: 12, height: 36, ...rule(index) }}>
          <StatusGlyph state={check.state} />
          <span title={check.name} style={{ ...ui13, flex: 1, minWidth: 0, color: C.text, ...ELLIPSIS }}>
            {check.name}
            {check.required && <span style={{ color: C.faint }}> · required</span>}
          </span>
          <span style={{ fontSize: 12, lineHeight: '16px', color: C.textMuted }}>{CHECK_TEXT[check.state]}</span>
        </div>
      ))}
    </div>
  )
}

function ChecksBlock({ checks }: { checks: PrCheckSummary }) {
  const list = checks.checks
  return (
    <div style={col(8)}>
      <span style={caps}>Checks · {checks.passed} of {list.length} passed</span>
      <ChecksList checks={list} />
    </div>
  )
}

type PrFacts = ReturnType<typeof derivePrFacts>

/** What the pull request tab needs to decide which state to show. */
function derivePrFacts(status: GitStatus | null, github: GitHubInfo | null, gitAction: GitAction | null) {
  const attached = github?.available ? github.prs[0] : undefined
  const mergeLoaded = !!status?.conflicts.length || !!github || !!status?.baseMerge
  const mergeItems = mergeLoaded ? conflictStatusItems(status, github) : []
  const working = (status?.conflicts ?? []).map((file) => file.path)
  const workingSet = new Set(working)
  const predicted = (github?.conflictFiles ?? []).filter((file) => !workingSet.has(file))
  const canCheck =
    !gitAction &&
    !!status &&
    (status.clean || status.conflicts.length > 0) &&
    (working.length > 0 || !!conflictMergeBase(status, github))
  const fixTitle = !status
    ? 'Reading working changes…'
    : gitAction
      ? 'Wait for the current Git action to finish'
      : canCheck
        ? 'Merge the base into your working tree if needed, then send the conflicts to Chat to fix'
        : !working.length && !conflictMergeBase(status, github)
          ? 'No pull request or base branch to check.'
          : 'Commit or stash local changes before merging the pull request base'
  const conflictFiles = [...working, ...predicted]
  const hasConflict = mergeItems.some((item) => item.tone === 'conflict') || !!attached?.hasConflicts
  return { attached, mergeItems, conflictFiles, canCheck, fixTitle, hasConflict }
}

function ConflictBlock({ files, base, facts, gitAction, onFix }: { files: string[]; base: string; facts: PrFacts; gitAction: GitAction | null; onFix: () => void }) {
  const text = files.length
    ? `${files.length} ${files.length === 1 ? 'file conflicts' : 'files conflict'} with ${base}`
    : (facts.mergeItems.find((item) => item.tone === 'conflict')?.text ?? `Conflicts with ${base}`)
  return (
    <>
      <div style={col(8)}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <StatusGlyph state="conflict" />
          <span style={{ ...lead, flex: 1 }}>{text}</span>
        </div>
        {files.length > 0 && (
          <div style={{ ...col(0), paddingLeft: 28, width: 'auto' }}>
            {files.map((file, index) => (
              <div key={file} style={{ display: 'flex', alignItems: 'center', height: 32, ...rule(index) }}>
                <PathLabel path={file} color={C.text} />
              </div>
            ))}
          </div>
        )}
      </div>
      <div style={col(12)}>
        <Pill disabled={!facts.canCheck} title={facts.fixTitle} onClick={onFix}>{gitAction === 'conflicts' ? 'Fixing…' : 'Fix in Chat'}</Pill>
        <span style={{ ...note12, color: C.textMuted, textAlign: 'center' }}>Merging unlocks once the conflicts are resolved</span>
      </div>
    </>
  )
}

function MergeBlock({
  pr,
  base,
  checks,
  mergeStrategy,
  gitAction,
  onMergeStrategy,
  onMergePr
}: {
  pr: PullRequest
  base: string
  checks: PrCheckSummary | undefined
  mergeStrategy: MergeStrategy | ''
  gitAction: GitAction | null
  onMergeStrategy: (strategy: MergeStrategy) => void
  onMergePr: (strategy: MergeStrategy, pr: MergedPr) => void
}) {
  const [showChecks, setShowChecks] = useState(false)
  const reason = mergePullRequestBlockReason(pr, mergeStrategy || null)
  const current = STRATEGIES.find((s) => s.key === mergeStrategy)
  const passed = checks && checks.state === 'passed' ? `${checks.passed} checks passed` : 'No checks to wait for'
  return (
    <>
      <div style={col(8)}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <StatusGlyph state="passed" />
          <span style={{ ...lead, flex: 1 }}>{passed} · no conflicts with {base}</span>
          {checks && checks.checks.length > 0 && <TextAction onClick={() => setShowChecks((on) => !on)}>{showChecks ? 'Hide' : 'Show'}</TextAction>}
        </div>
        {showChecks && checks && <ChecksList checks={checks.checks} />}
      </div>
      <div style={col(8)}>
        <span style={caps}>How to merge</span>
        <div role="radiogroup" aria-label="How to merge" style={col(0)}>
          {STRATEGIES.map((strategy, index) => {
            const on = strategy.key === mergeStrategy
            return (
              <button
                key={strategy.key}
                type="button"
                role="radio"
                aria-checked={on}
                className="bf-focus"
                onClick={() => onMergeStrategy(strategy.key)}
                style={{ ...bare, display: 'flex', alignItems: 'center', gap: 12, height: 44, width: '100%', textAlign: 'left', cursor: 'pointer', ...rule(index) }}
              >
                <span aria-hidden style={{ width: 16, height: 16, flex: 'none', borderRadius: 8, display: 'grid', placeItems: 'center', boxShadow: on ? `inset 0 0 0 1px ${C.accent}` : 'inset 0 0 0 1px #F0F0EC40' }}>
                  {on && <span style={{ width: 8, height: 8, borderRadius: 4, background: C.accent }} />}
                </span>
                <span style={{ ...ui13, flex: 1, color: on ? C.text : C.textMuted }}>{strategy.label}</span>
                <span style={{ ...note12, color: on ? C.textMuted : C.faint }}>{strategy.hint(base)}</span>
              </button>
            )
          })}
        </div>
      </div>
      <HoldButton
        label={`Hold to ${current?.action ?? 'merge'}`}
        holdingLabel="Keep holding to merge"
        busyLabel="Merging…"
        busy={gitAction === 'merge'}
        disabled={!!reason || !!gitAction}
        title={reason ?? `Hold to ${mergeStrategy} merge pull request #${pr.number}`}
        onConfirm={() => {
          if (mergeStrategy) onMergePr(mergeStrategy, { number: pr.number, url: pr.url })
        }}
      />
    </>
  )
}

/** What the pull request view needs to babysit the branch's pull request from its chat. */
export interface GitBabysit {
  /** The fix budget Settings gives a new watch; the form starts on it. */
  budget: number
  /** The chat's watch; shown only when it is of the pull request on screen. */
  watch?: BabysitWatch | undefined
  read?: BabysitRead | undefined
  turnRunning: boolean
  /** Set when the chat in view does not work in this checkout, so it cannot watch this pull request. */
  blocked?: string | undefined
  /** Returns why it could not start. */
  onStart: (opts: { budget: number; push: boolean; reply: boolean }) => Promise<string | undefined>
  onStop: () => void
  onKeepGoing: () => void
}

function Check({ on, label, onChange }: { on: boolean; label: string; onChange: (on: boolean) => void }) {
  return (
    <label style={{ display: 'flex', alignItems: 'center', gap: 10, height: 20, cursor: 'pointer', ...ui13, color: on ? C.text : C.textMuted }}>
      <input type="checkbox" className="bf-focus" checked={on} onChange={(event) => onChange(event.target.checked)} style={{ width: 14, height: 14, margin: 0, accentColor: C.accent, cursor: 'pointer' }} />
      {label}
    </label>
  )
}

/** Choosing how to babysit, in place of the row: the fix budget and the two permissions. */
function BabysitForm({ preferred, onStart, onCancel }: { preferred: number; onStart: GitBabysit['onStart']; onCancel: () => void }) {
  const [budget, setBudget] = useState(preferred)
  const [push, setPush] = useState(true)
  const [reply, setReply] = useState(false)
  const [busy, setBusy] = useState(false)
  const [refused, setRefused] = useState<string>()
  const start = () => {
    setBusy(true)
    setRefused(undefined)
    void onStart({ budget, push, reply }).then((why) => {
      setBusy(false)
      if (why) setRefused(why)
      else onCancel()
    })
  }
  return (
    <div style={{ ...col(14), paddingTop: 12, borderTop: `1px solid ${C.hair}` }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, height: 20 }}>
        <BabysitEye on />
        <span style={{ ...ui13, color: C.text }}>Babysit in Chat</span>
      </div>
      <div style={{ ...between, paddingLeft: 28 }}>
        <span style={{ ...note12, color: C.textMuted }}>Fixes before it asks you</span>
        <div role="radiogroup" aria-label="Fixes before it asks you" style={{ display: 'flex', gap: 12 }}>
          {budgetChoices(preferred).map((n) => (
            <button
              key={n}
              type="button"
              role="radio"
              aria-checked={budget === n}
              className="bf-focus bf-link-btn"
              onClick={() => setBudget(n)}
              style={{
                ...bare,
                ...ui13,
                cursor: 'pointer',
                color: budget === n ? C.text : C.faint,
                textDecoration: budget === n ? 'underline' : 'none',
                textDecorationColor: C.accent,
                textUnderlineOffset: 4
              }}
            >
              {n}
            </button>
          ))}
        </div>
      </div>
      <div style={{ ...col(10), paddingLeft: 28 }}>
        <Check on={push} label="Push fixes" onChange={setPush} />
        <Check on={reply} label="Reply to reviewers" onChange={setReply} />
      </div>
      {refused && <span role="alert" style={{ ...note12, paddingLeft: 28, color: C.red }}>{refused}</span>}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 16, paddingTop: 4 }}>
        <TextAction onClick={onCancel}>Cancel</TextAction>
        <button
          type="button"
          className="bf-focus bf-btn-primary"
          disabled={busy}
          onClick={start}
          style={{ ...bare, ...ui13, flex: 'none', height: 28, padding: '0 14px', borderRadius: 14, fontWeight: 500, background: C.accent, color: C.accentInk, cursor: busy ? 'default' : 'pointer', opacity: busy ? 0.6 : 1 }}
        >
          {busy ? 'Starting…' : 'Start babysitting'}
        </button>
      </div>
    </div>
  )
}

/**
 * One quiet row under the checks: start babysitting from here, see that the chat watches and
 * stop it, or read why it stopped. The panel's accent stays on merge.
 */
function BabysitRow({ pr, babysit }: { pr: PullRequest; babysit: GitBabysit }) {
  const [form, setForm] = useState(false)
  const watch = babysit.watch?.pr === pr.number ? babysit.watch : undefined
  if (form) return <BabysitForm preferred={babysit.budget} onStart={babysit.onStart} onCancel={() => setForm(false)} />
  const rowStyle: CSSProperties = { display: 'flex', alignItems: 'center', gap: 12, minHeight: 44, paddingTop: 8, borderTop: `1px solid ${C.hair}` }
  if (!watch) {
    return (
      <button
        type="button"
        className="bf-focus bf-link-btn"
        disabled={!!babysit.blocked}
        title={babysit.blocked ?? 'Watch this pull request from Chat'}
        onClick={() => setForm(true)}
        style={{ ...bare, ...rowStyle, width: '100%', textAlign: 'left', cursor: babysit.blocked ? 'default' : 'pointer' }}
      >
        <BabysitEye />
        <span style={col(0)}>
          <span style={{ ...ui13, color: babysit.blocked ? C.textMuted : C.text }}>Babysit in Chat</span>
          <span style={{ ...note12, color: C.textMuted }}>{babysit.blocked ?? 'Wakes on failed checks and reviews'}</span>
        </span>
      </button>
    )
  }
  const line = babysitLine(watch, babysit.read, babysit.turnRunning)
  const watching = watch.state.status === 'watching'
  return (
    <div role="status" style={rowStyle}>
      <BabysitGlyph tone={line.tone} />
      <span style={{ ...col(0), flex: 1, minWidth: 0 }}>
        {watching ? (
          <>
            <span style={{ ...ui13, ...ELLIPSIS, color: C.text }}>Babysitting in this branch's chat</span>
            <span style={{ ...note12, color: C.textMuted }}>
              {`${fixesLabel(watch)} used${watch.checkedAt ? ` · checked ${ago(watch.checkedAt)}` : ''}`}
            </span>
          </>
        ) : (
          <span style={{ ...ui13, color: C.text, overflowWrap: 'anywhere' }}>
            {line.words}
            {line.detail && <span style={{ display: 'block', ...note12, color: C.textMuted }}>{line.detail}</span>}
          </span>
        )}
      </span>
      {watching ? (
        <button type="button" className="bf-focus bf-link-btn" onClick={babysit.onStop} style={{ ...bare, ...ui13, flex: 'none', color: C.red, cursor: 'pointer' }}>
          Stop
        </button>
      ) : line.action === 'keep-going' ? (
        <button type="button" className="bf-focus bf-link-btn" onClick={babysit.onKeepGoing} style={{ ...bare, ...ui13, flex: 'none', color: C.accent, cursor: 'pointer' }}>
          Keep going
        </button>
      ) : (
        <TextAction disabled={!!babysit.blocked} title={babysit.blocked} onClick={() => setForm(true)}>Start again</TextAction>
      )}
    </div>
  )
}

function OpenPr({
  pr,
  base,
  facts,
  gitAction,
  mergeStrategy,
  onMergeStrategy,
  onFixConflicts,
  onMergePr,
  babysit
}: {
  pr: PullRequest
  base: string
  facts: PrFacts
  gitAction: GitAction | null
  mergeStrategy: MergeStrategy | ''
  onMergeStrategy: (strategy: MergeStrategy) => void
  onFixConflicts: () => void
  onMergePr: (strategy: MergeStrategy, pr: MergedPr) => void
  babysit?: GitBabysit | undefined
}) {
  const checks = pr.checks
  const waiting = checks?.state === 'pending' || checks?.state === 'failed'
  const row = babysit && <BabysitRow pr={pr} babysit={babysit} />
  return (
    <>
      <PrHead label={`#${pr.number} · ${pr.isDraft ? 'Draft' : 'Open'}`} title={pr.title} url={pr.url} />
      {facts.hasConflict ? (
        <>
          <ConflictBlock files={facts.conflictFiles} base={base} facts={facts} gitAction={gitAction} onFix={onFixConflicts} />
          {babysit?.watch?.pr === pr.number && row}
        </>
      ) : waiting && checks ? (
        <>
          <ChecksBlock checks={checks} />
          {row}
          <Pill disabled onClick={() => undefined}>{checks.state === 'failed' ? 'Checks failing' : 'Waiting for checks'}</Pill>
        </>
      ) : (
        <>
          {row}
          <MergeBlock pr={pr} base={base} checks={checks} mergeStrategy={mergeStrategy} gitAction={gitAction} onMergeStrategy={onMergeStrategy} onMergePr={onMergePr} />
        </>
      )}
    </>
  )
}

function MergedPrBlock({ merged, onNewPr }: { merged: MergedPr; onNewPr: () => void }) {
  return (
    <>
      <PrHead label={`#${merged.number} · Merged`} url={merged.url} />
      <span style={lead}>The latest pull request was merged.</span>
      <Pill onClick={onNewPr}>Create another pull request</Pill>
    </>
  )
}

function Labeled({ label, action, children }: { label: string; action?: ReactNode; children: ReactNode }) {
  return (
    <div style={col(8)}>
      <div style={between}>
        <span style={caps}>{label}</span>
        {action}
      </div>
      {children}
    </div>
  )
}

function NewPr({
  branch,
  base,
  baseOptions,
  facts,
  github,
  status,
  prDraft,
  provider,
  model,
  gitAction,
  onBase,
  onPrTitle,
  onPrDescription,
  onPreparePr,
  onFixConflicts,
  onCreatePr,
  onSignIn
}: {
  branch: string
  base: string
  baseOptions: string[]
  facts: PrFacts
  github: GitHubInfo | null
  status: GitStatus | null
  prDraft: PrDraft
  provider: AiProvider
  model?: string
  gitAction: GitAction | null
  onBase: (base: string) => void
  onPrTitle: (title: string) => void
  onPrDescription: (description: string) => void
  onPreparePr: (base: string) => void
  onFixConflicts: () => void
  onCreatePr: (base: string, title: string, body: string) => void
  onSignIn: () => void
}) {
  const reason = github === null ? 'Reading GitHub status…' : !github.available ? github.message || 'GitHub is unavailable.' : pullRequestBlockReason(status)
  const canCreate = !reason && !gitAction
  const canGenerate = !!base && !gitAction
  const generateTitle = !base
    ? 'Choose a base branch before generating.'
    : gitAction
      ? 'Wait for the current Git action to finish'
      : `Generate with ${aiSelectionLabel(provider, model)}`
  return (
    <>
      {facts.hasConflict && <ConflictBlock files={facts.conflictFiles} base={base} facts={facts} gitAction={gitAction} onFix={onFixConflicts} />}
      <Labeled label="Into">
        <BranchDropdown
          value={base || 'Repository default'}
          groups={[{ label: 'Base branch', branches: baseOptions }]}
          onChange={onBase}
          chevron={<UpDownGlyph />}
          style={{ ...raised, height: 40, padding: '0 14px', borderRadius: 10, border: 0, ...mono12, color: C.text }}
        />
      </Labeled>
      <Labeled label="Title">
        <input
          className="bf-focus"
          value={prDraft.title}
          onChange={(event) => onPrTitle(event.target.value)}
          placeholder="Defaults to the latest commit"
          aria-label={`Pull request title for ${branch}`}
          style={{ ...raised, ...lead, height: 40, padding: '0 14px', borderRadius: 10, border: 0, outline: 'none', userSelect: 'text' }}
        />
      </Labeled>
      <Labeled label="Description" action={<TextAction disabled={!canGenerate} title={generateTitle} onClick={() => onPreparePr(base)}>{gitAction === 'generatePr' ? 'Drafting…' : 'Draft with AI'}</TextAction>}>
        <textarea
          className="bf-focus"
          value={prDraft.description}
          onChange={(event) => onPrDescription(event.target.value)}
          placeholder="Optional"
          aria-label="Pull request description"
          spellCheck={false}
          style={{ ...raised, ...lead, height: 168, padding: '12px 14px', borderRadius: 10, border: 0, outline: 'none', resize: 'none', userSelect: 'text', whiteSpace: 'pre-wrap' }}
        />
      </Labeled>
      <div style={col(12)}>
        <HoldButton
          label="Hold to create pull request"
          holdingLabel="Keep holding to create"
          busyLabel="Creating pull request…"
          busy={gitAction === 'pr'}
          disabled={!canCreate}
          title={reason ?? 'Hold to create a pull request on GitHub'}
          onConfirm={() => onCreatePr(base, prDraft.title, prDraft.description)}
        />
        {reason && !canCreate && !gitAction && <span style={{ ...note12, color: C.textMuted, textAlign: 'center' }}>{reason}</span>}
        {github?.signInRequired && <Pill onClick={onSignIn}>Sign in with GitHub</Pill>}
      </div>
    </>
  )
}

type NewPrProps = Parameters<typeof NewPr>[0]

function PullRequestTab({
  status,
  github,
  mergedPr,
  mergeStrategy,
  onNewPr,
  onMergeStrategy,
  onMergePr,
  babysit,
  ...form
}: Omit<NewPrProps, 'facts' | 'status' | 'github'> & {
  babysit?: GitBabysit | undefined
  status: GitStatus | null
  github: GitHubInfo | null
  mergedPr: MergedPr | null
  mergeStrategy: MergeStrategy | ''
  onNewPr: () => void
  onMergeStrategy: (strategy: MergeStrategy) => void
  onMergePr: (strategy: MergeStrategy, pr: MergedPr) => void
}) {
  const facts = derivePrFacts(status, github, form.gitAction)
  const merged = mergedPr?.branch === form.branch ? mergedPr : null
  if (facts.attached) {
    return (
      <OpenPr
        pr={facts.attached}
        base={facts.attached.base ?? form.base}
        facts={facts}
        gitAction={form.gitAction}
        mergeStrategy={mergeStrategy}
        onMergeStrategy={onMergeStrategy}
        onFixConflicts={form.onFixConflicts}
        onMergePr={onMergePr}
        babysit={babysit}
      />
    )
  }
  if (merged) return <MergedPrBlock merged={merged} onNewPr={onNewPr} />
  return <NewPr {...form} facts={facts} github={github} status={status} />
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
