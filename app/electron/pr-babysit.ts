/**
 * The renderer schedules watches. Here Farol reads GitHub and prepares a dedicated checkout
 * only when a repository watch needs a Build turn.
 */

import { watchKey, isWatchTask, type PrTarget } from '../shared/pr-target'
import { canonical, insideCheckout, lockCheckout, unlockCheckout, checkoutLocked } from './checkout-lock'
import { watchTree, watchBranch, info, removeCleanWatchTree, alone } from './git'
import type { BabysitCard, BabysitWake } from '../shared/pr-babysit'
import { WAKE_LOG_LIMIT, babysitComments, closedRead, openRead, wakeCard, wakePrompt, type BabysitRead } from '../shared/pr-babysit-read'
import { cutJobLog, isTrustedAssociation } from '../shared/pull-request'
import type { AppSettings } from '../shared/types'
import {
  mergeSelected,
  repositoryPrs,
  selectedPr,
  jobLog,
  openPullRequest,
  pullRequestComments,
  pullRequestState,
  type Answer
} from './github'

/**
 * Repository watches follow an explicit number. Existing chat watches stay on their branch.
 */
export async function readBabysit(cwd: string, number: number, repo?: string): Promise<Answer<BabysitRead>> {
  if (repo) return readRepositoryPr(cwd, number, repo)
  const found = await openPullRequest(cwd)
  if (!found.ok) return found
  const pr = found.value
  if (pr?.number === number) {
    const conversation = await pullRequestComments(cwd, number)
    if (!conversation.ok) return conversation
    return { ok: true, value: openRead(pr, conversation.value) }
  }
  const state = await pullRequestState(cwd, number)
  if (!state.ok) return state
  const lifecycle = state.value.state
  return { ok: true, value: closedRead(lifecycle === 'open' ? 'missing' : lifecycle) }
}

/** The prompt and card of a turn woken by `wake` on pull request `number`, with each failed job's log read now. */
export async function babysitWake(
  cwd: string,
  number: number,
  wake: BabysitWake,
  allow: { push: boolean; reply: boolean },
  target?: PrTarget
): Promise<Answer<{ prompt: string; card: BabysitCard }>> {
  const found = target ? await selectedPr(cwd, target) : await openPullRequest(cwd)
  if (!found.ok) return found
  const pr = found.value
  if (pr?.number !== number) return { ok: false, message: `Pull request #${number} is no longer this branch's open pull request.` }
  const conversation = await pullRequestComments(cwd, number, target?.repo)
  if (!conversation.ok) return conversation
  const trusted = new Set(
    babysitComments(conversation.value)
      .filter((c) => isTrustedAssociation(c.association))
      .map((c) => c.id)
  )
  if (wake.comments.some((id) => !trusted.has(id))) return { ok: false, message: 'The review changed. Checking again later.' }
  const byName = new Map(pr.checks.map((check) => [check.name, check]))
  if (wake.failed.some((name) => byName.get(name)?.state !== 'failed'))
    return { ok: false, message: 'Checks changed. Checking again later.' }
  const logs = new Map<string, { log: string } | { error: string }>()
  await Promise.all(
    wake.failed.map(async (name) => {
      const job = byName.get(name)?.job
      if (job === undefined) return
      const log = await jobLog(cwd, job, target?.repo)
      logs.set(name, log.ok ? { log: cutJobLog(log.value, WAKE_LOG_LIMIT) } : { error: log.message })
    })
  )
  return {
    ok: true,
    value: {
      prompt: wakePrompt({ pr, wake, conversation: conversation.value, logs, ...allow }),
      card: wakeCard(pr, wake, conversation.value)
    }
  }
}

export async function mergeWatch(
  cwd: string,
  target: PrTarget,
  strategy: unknown,
  settings: Pick<AppSettings, 'gitActions' | 'babysitMerge' | 'babysitMergeStrategy'>
) {
  if (!settings.gitActions || !settings.babysitMerge || strategy !== settings.babysitMergeStrategy)
    return { ok: false, message: 'Merge not authorized.' }
  return mergeSelected(cwd, target, settings.babysitMergeStrategy)
}

export interface WatchBinding {
  dir: string
  branch: string
  target: PrTarget
  push: boolean
  reply: boolean
  commit?: string
}

export class WatchWorktrees {
  private bindings = new Map<string, WatchBinding>()
  private pending = new Map<string, AbortController>()
  private unclaimed = new Map<string, ReturnType<typeof setTimeout>>()

  constructor(private busy: (dir: string) => boolean) {}

  permits(task: string, cwd?: string, checkout?: string): boolean {
    if (typeof task !== 'string' || !cwd || !checkout || typeof cwd !== 'string' || typeof checkout !== 'string') return false
    const binding = this.binding(task)
    if (binding) return binding.dir === canonical(cwd) && binding.dir === canonical(checkout)
    return !isWatchTask(task) && !this.reserved(cwd) && !this.reserved(checkout)
  }

  claim(task: string) {
    clearTimeout(this.unclaimed.get(task))
    this.unclaimed.delete(task)
  }

  release(task: string) {
    this.pending.get(task)?.abort()
    this.claim(task)
    this.bindings.delete(task)
  }

  disconnect(cancel: (task: string) => void) {
    for (const abort of this.pending.values()) abort.abort()
    for (const task of this.bindings.keys()) {
      this.release(task)
      cancel(task)
    }
  }

  binding(task?: string) {
    return task ? this.bindings.get(task) : undefined
  }

  reserved(dir: string) {
    return [...this.bindings.values()].some((item) => insideCheckout(item.dir, dir))
  }

  async cleanup(
    cwd: string,
    number: number,
    task: string,
    openPaths: () => Promise<string[]>,
    quiesce: (dir: string) => Promise<string | null>
  ) {
    const branch = watchBranch(number, task)
    const tree = (await info(cwd)).worktrees?.find((w) => w.branch === branch)
    if (!tree || insideCheckout(tree.path, cwd)) return { ok: false, message: 'Managed worktree not found.' }
    const dir = canonical(tree.path)
    const lock = lockCheckout(dir)
    if (!lock) return { ok: false, message: 'Worktree busy.' }
    try {
      const open = (await openPaths()).some((path) => insideCheckout(dir, path))
      if (open || this.reserved(dir) || this.busy(dir)) return { ok: false, message: 'Close the worktree and stop its watch first.' }
      const blocked = await quiesce(dir)
      if (blocked) return { ok: false, message: blocked }
      return await removeCleanWatchTree(dir, branch)
    } finally {
      unlockCheckout(lock)
    }
  }

  async prepare(cwd: string, task: string, target: PrTarget, wake: BabysitWake, allow: { push: boolean; reply: boolean }) {
    if (!isWatchTask(task)) return { ok: false as const, message: 'Invalid watch task.' }
    if (this.pending.has(task) || this.bindings.has(task)) return { ok: false as const, message: 'Already preparing this watch.' }
    const abort = new AbortController()
    this.pending.set(task, abort)
    try {
      return await this.prepareTree(cwd, task, target, wake, allow, abort.signal)
    } finally {
      this.pending.delete(task)
    }
  }

  private async prepareTree(
    cwd: string,
    task: string,
    target: PrTarget,
    wake: BabysitWake,
    allow: { push: boolean; reply: boolean },
    signal: AbortSignal
  ) {
    const result = await babysitWake(cwd, target.number, wake, allow, target)
    if (!result.ok) return result
    return alone(cwd, async () => {
      const stopped = { ok: false as const, message: 'Stopped preparing the PR worktree.' }
      if (signal.aborted) return stopped
      const tree = await watchTree(cwd, target, task, this.busy)
      if (!tree.ok || !tree.path || !tree.branch) return { ok: false as const, message: tree.message }
      const found = await selectedPr(tree.path, target)
      if (!found.ok) return found
      if (signal.aborted) return stopped
      const duplicate = [...this.bindings.values()].some((b) => watchKey(b.target) === watchKey(target))
      if (duplicate || checkoutLocked(tree.path) || this.busy(tree.path) || this.reserved(tree.path))
        return { ok: false as const, message: 'PR worktree is busy.' }
      const { repo, number, headRepo, headRefName, headRefOid } = found.value
      this.bindings.set(task, {
        dir: canonical(tree.path),
        branch: tree.branch,
        target: { repo, number, headRepo, headRefName, headRefOid },
        push: allow.push && found.value.push,
        reply: allow.reply && found.value.reply
      })
      // Preparation and launch are separate IPC calls. A renderer may never make the second one.
      this.unclaimed.set(
        task,
        setTimeout(() => this.release(task), 30000)
      )
      return { ok: true as const, value: { ...result.value, worktree: tree.path } }
    })
  }
}

async function readRepositoryPr(cwd: string, number: number, repo: string): Promise<Answer<BabysitRead>> {
  const rows = await repositoryPrs(cwd, number)
  if (!rows.ok) return rows
  const pr = rows.value[0]
  if (pr.repo !== repo) return { ok: false, message: 'Project repository changed.' }
  if (pr.state !== 'OPEN') return { ok: true, value: closedRead(pr.state === 'MERGED' ? 'merged' : 'closed') }
  if (!pr.eligible) return { ok: false, message: 'No longer authorized to babysit this PR.' }
  const conversation = await pullRequestComments(cwd, number, pr.repo)
  if (!conversation.ok) return conversation
  return { ok: true, value: { ...openRead(pr, conversation.value), headRepo: pr.headRepo, branch: pr.headRefName } }
}
