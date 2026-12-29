import path from 'path'
import { aiSelectionLabel, FAROL_FILES_REFUSAL, normalizeModel } from '../shared/ai'
import { blockedReason, stripControlMarkerLines } from '../shared/control-line'
import { errorMessage } from '../shared/jev'
import { plainText } from '../shared/terminal'
import type { AiProvider } from '../shared/types'
import { resolveThroughParents } from './agent-approvals'
import type { DelegateCard, DelegateRun } from './agent-records'
import type { Task } from './agent-task'
import { isInside, realPath } from './confine'
import { captureTree, changedPaths, restoreTree, treeDiffStat, undoChange } from './delegate-snapshot'
import { repoRoot } from './git'
import type { SubagentWorktree } from './subagent-worktree'

/** Why a subagent run did not succeed, or undefined when it did. */
export function delegateFailure(label: string, run: SubagentRun, stopped: boolean): string | undefined {
  if (stopped) return 'Stopped before it finished.'
  // Its own words say why it could not go on; the summary drops that control line.
  const blocked = blockedReason(run.said)
  if (blocked) return `${label} stopped: ${blocked}`
  if (run.code === 0) return undefined
  const tail = run.diagnostics.trim().slice(-2000)
  return `${label} exited with code ${run.code}.${tail ? `\n${tail}` : ''}`
}

/** Files changed since `before`, as a diffstat; empty when the tree could not be read. */
export async function treeChanges(
  cwd: string,
  before: string | undefined,
  untrusted = false,
  signal?: AbortSignal
): Promise<{ after?: string; diffStat: string }> {
  const after = before ? await captureTree(cwd, untrusted, signal).catch(() => undefined) : undefined
  const diffStat = before && after ? await treeDiffStat(cwd, before, after, signal).catch(() => '') : ''
  return { ...(after ? { after } : {}), diffStat }
}

/** One task of a `delegate` call, trimmed, with its title filled in. */
export interface SubagentTask {
  title: string
  /** The CLI that runs it, as the agent wrote it: checked against the providers before anything starts. */
  provider: string
  task: string
  model: string | undefined
  context: string | undefined
}

/** One subagent of a `delegate` call: what it was asked, where it works and, once it has ended, how it went. */
export interface SubagentRun {
  id: string
  item: SubagentTask
  provider: AiProvider
  model: string | undefined
  card: DelegateCard
  /** Where it works: the chat's folder, or the matching folder of a private copy of the project. */
  cwd: string
  /** The private copy, when it works in one. */
  copy?: SubagentWorktree
  /** The Seatbelt profile it is launched under, when its CLI needs Farol's confinement. */
  sandbox?: string
  said: string
  lastTurn: string
  diagnostics: string
  code: number
  /** The tree of its folder when it ended, and how that differs from the start. */
  after?: string
  diffStat: string
  /** Its changes are in the checkout: it worked there, or Farol applied them. */
  applied: boolean
  /** Why it failed or its changes were left out; absent when it succeeded. */
  message?: string
  /** What it changed, when Farol did not apply it. */
  held?: string
}

const MAX_TITLE = 60

/** The tasks of a `delegate` call; undefined unless it names at least one and each says what to do. */
export function delegateTasks(raw: unknown): SubagentTask[] | undefined {
  if (!Array.isArray(raw) || !raw.length) return undefined
  const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')
  const tasks = raw.map((item: Record<string, unknown> | null) => {
    const task = text(item?.task)
    return {
      title: (text(item?.title) || task.split('\n')[0]).slice(0, MAX_TITLE),
      provider: text(item?.provider) || 'claude',
      task,
      model: normalizeModel(item?.model),
      context: text(item?.context) || undefined
    }
  })
  return tasks.every((item) => item.task) ? tasks : undefined
}

export function delegateCard(
  task: Task,
  run: { id: string; item: SubagentTask; provider: AiProvider; model: string | undefined },
  link: { parentToolId: string | undefined; batchId: string | undefined }
): DelegateCard {
  return {
    kind: 'delegate',
    taskId: task.request.id,
    delegateId: run.id,
    ...(link.parentToolId ? { parentToolId: link.parentToolId } : {}),
    ...(link.batchId ? { batchId: link.batchId } : {}),
    title: run.item.title,
    provider: run.provider,
    ...(run.model ? { model: run.model } : {}),
    task: run.item.task
  }
}

/** What the asking agent reads back about one subagent. */
function runReport(run: SubagentRun): string {
  const summary = stripControlMarkerLines(run.lastTurn || plainText(run.said)).trim()
  const changes = run.diffStat ? `Files it changed:\n${run.diffStat}` : 'It changed no files.'
  return [
    run.message ?? `${aiSelectionLabel(run.provider, run.model)} finished.`,
    summary ? `Summary:\n${summary}` : 'It gave no summary.',
    run.applied ? changes : run.held ? `Its changes, which Farol did not apply to the checkout:\n${run.held}` : ''
  ]
    .filter(Boolean)
    .join('\n\n')
}

/** What the asking agent reads back when its subagents are done: one report, or a numbered one for each of several. */
export function delegateResult(runs: SubagentRun[]): { text: string; failed: boolean } {
  const reports = runs.map((run, i) =>
    runs.length === 1 ? runReport(run) : `Subagent ${i + 1} of ${runs.length}: ${run.item.title}\n${runReport(run)}`
  )
  return { text: reports.join('\n\n---\n\n'), failed: runs.some((run) => run.message !== undefined) }
}

/** What the agent is told when the developer undid a run, or restored the checkout to before it. */
export function undoNote(run: DelegateRun, restore: boolean): string {
  const label = aiSelectionLabel(run.card.provider, run.card.model)
  return restore
    ? `Note from Farol: the developer restored the checkout to how it was before the ${label} subagent ran (task: ${run.card.task}). Every change since then, including later ones, is gone.`
    : `Note from Farol: the developer undid the ${label} subagent's changes (task: ${run.card.task}). These are reverted:\n${run.diffStat}`
}

/** Reverse one run's changes, or restore the whole checkout to before it; the failure to return, or undefined once done. */
export async function reverseRun(
  cwd: string,
  run: DelegateRun,
  restore: boolean
): Promise<{ ok: false; message: string; restoreFiles?: number } | undefined> {
  try {
    if (restore) {
      await restoreTree(cwd, run.before)
      return undefined
    }
    const outcome = await undoChange(cwd, run.before, run.after)
    if (outcome.ok) return undefined
    return { ok: false, message: 'Later changes overlap with this subagent’s, so nothing was undone.', restoreFiles: outcome.restoreFiles }
  } catch (error) {
    return { ok: false, message: errorMessage(error) }
  }
}

/** A subagent patch may only change files under the Chat folder, excluding Farol's executable files. */
export async function subagentChangeRefusal(cwd: string, before: string, after: string): Promise<string | undefined> {
  const changed = await changedPaths(cwd, before, after)
  if (changed.some((file) => /(^|[\\/])\.farol([\\/]|$)/i.test(file))) return FAROL_FILES_REFUSAL
  const root = await repoRoot(cwd)
  const home = await realPath(cwd)
  if (!root || !home) return 'Cannot verify the project folder. Nothing was applied.'
  for (const name of changed) {
    const file = await resolveThroughParents(path.resolve(root, name))
    if (!file || !isInside(home, file)) return 'Not applied: the changes include files outside this Chat folder.'
  }
  return undefined
}
