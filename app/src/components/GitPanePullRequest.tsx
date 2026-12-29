import { ChecksList, FixBudget, Check, StatusGlyph } from './PrControls'
import { useState, type CSSProperties, type ReactNode } from 'react'
import { aiSelectionLabel } from '@shared/ai'
import {
  conflictMergeBase,
  conflictStatusItems,
  mergePullRequestBlockReason,
  pullRequestBlockReason
} from '@shared/git-status'
import {
  type AiProvider,
  type GitHubInfo,
  type GitStatus,
  type MergeStrategy,
  type PrCheckSummary,
  type PrDraft,
  type PullRequest
} from '@shared/types'
import { type GitAction, type MergedPr } from '../hooks/useGitPanel'
import { C, ELLIPSIS } from '../theme'
import { BranchDropdown } from './controls'
import { type BabysitWatch } from '@shared/pr-babysit'
import type { BabysitRead } from '@shared/pr-babysit-read'
import { ago, babysitLine, fixesLabel } from '../babysit'
import { BabysitEye, BabysitGlyph } from './BabysitParts'
import { col, between, caps, lead, ui13, mono12, note12, rule, bare, UpDownGlyph, TextAction, Pill, HoldButton, raised, PathLabel } from './GitPaneParts'


/* ---------------------------------------------------------------- pull request tab */

/** Base branches a pull request from `branch` can target, and the one in effect. */
export function resolvePrBase(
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
        <FixBudget preferred={preferred} budget={budget} setBudget={setBudget} />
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

export function PullRequestTab({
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
