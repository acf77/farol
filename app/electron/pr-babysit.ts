/**
 * The GitHub reads of babysitting: one poll of the branch's pull request, and what a woken turn is
 * given. The loop runs in the renderer, which owns the chat; this only fetches. Shapes are in
 * shared/pr-babysit-read.ts.
 */

import type { BabysitCard, BabysitWake } from '../shared/pr-babysit'
import { WAKE_LOG_LIMIT, closedRead, openRead, wakeCard, wakePrompt, type BabysitRead } from '../shared/pr-babysit-read'
import { cutJobLog } from '../shared/pull-request'
import { jobLog, openPullRequest, pullRequestComments, pullRequestState, type Answer } from './github'

/**
 * Pull request `number`, read for the checkout `cwd`. While it is the branch's open pull request,
 * its checks and comments; otherwise whether it was merged or closed. One that is open but no
 * longer this branch's reads as missing: babysitting acts on the branch's own pull request only.
 */
export async function readBabysit(cwd: string, number: number): Promise<Answer<BabysitRead>> {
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
  allow: { push: boolean; reply: boolean }
): Promise<Answer<{ prompt: string; card: BabysitCard }>> {
  const found = await openPullRequest(cwd)
  if (!found.ok) return found
  const pr = found.value
  if (pr?.number !== number) return { ok: false, message: `Pull request #${number} is no longer this branch's open pull request.` }
  const conversation = await pullRequestComments(cwd, number)
  if (!conversation.ok) return conversation
  const byName = new Map(pr.checks.map((check) => [check.name, check]))
  const logs = new Map<string, { log: string } | { error: string }>()
  await Promise.all(
    wake.failed.map(async (name) => {
      const job = byName.get(name)?.job
      if (job === undefined) return
      const log = await jobLog(cwd, job)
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
