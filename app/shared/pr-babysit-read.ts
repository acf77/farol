/**
 * What Farol reads to babysit a pull request, and what it hands the agent when it wakes it. Pure:
 * `electron/pr-babysit.ts` fetches, this shapes. The loop itself is `pr-babysit.ts`.
 */

import { plural, type BabysitCard, type BabysitWake, type PrLifecycle, type PrSnapshot } from './pr-babysit'
import { formatPrComments, isTrustedAssociation, type PrComment, type PrConversation, type PullRequestDetail } from './pull-request'
import type { PrCheck } from './types'

/** One poll's reading: the loop's snapshot, and what the pill and the pull request view show. */
export interface BabysitRead {
  threads?: {path:string;line?:number;author:string;excerpt?:string}[]
  headRepo?: string
  branch?: string
  snapshot: PrSnapshot
  title?: string
  url?: string
  /** The checks of its latest commit; none once it is not open. */
  checks: PrCheck[]
  /** Comments from people without write access: never sent to the agent, only counted. */
  untrusted: number
}

/** A comment with an id, wherever it was made: the conversation, a review, or a review thread. */
export interface BabysitComment extends PrComment {
  id: number
  path?: string
  line?: number
}

/** Every comment Farol can tell apart by id. A review without text and a comment without an id cannot wake the agent. */
export function babysitComments(conversation: PrConversation): BabysitComment[] {
  const withId = (comment: PrComment, where: { path?: string; line?: number } = {}): BabysitComment[] =>
    comment.id ? [{ ...comment, id: comment.id, ...where }] : []
  return [
    ...conversation.comments.flatMap((comment) => withId(comment)),
    ...conversation.reviews.filter((review) => review.body.trim()).flatMap((review) => withId(review)),
    ...(conversation.threads ?? []).flatMap((thread) =>
      thread.comments.flatMap((comment) => withId(comment, { path: thread.path, ...(thread.line ? { line: thread.line } : {}) }))
    )
  ]
}

/** The reading of the branch's open pull request `pr`. Farol's own comments are marked by the caller, which knows them. */
export function openRead(pr: PullRequestDetail, conversation: PrConversation): BabysitRead {
  const comments = babysitComments(conversation)
  return {
    snapshot: {
      state: 'open',
      headSha: pr.headRefOid,
      checks: pr.checks.map((check) => ({ name: check.name, state: check.state })),
      comments: comments.map((comment) => ({ id: comment.id, trusted: isTrustedAssociation(comment.association), own: false }))
    },
    ...(conversation.threads ? {threads:conversation.threads.flatMap(thread=>{
      const last=thread.comments.at(-1)
      return last ? [{path:thread.path,line:thread.line,author:last.author,excerpt:excerpt(last.body)}] : []
    })} : {}),
    title: pr.title,
    url: pr.url,
    checks: pr.checks,
    untrusted: comments.filter((comment) => !isTrustedAssociation(comment.association)).length
  }
}

/** The reading once the pull request is no longer this branch's open one. */
export const closedRead = (state: Exclude<PrLifecycle, 'open'>): BabysitRead => ({
  snapshot: { state, headSha: '', checks: [], comments: [] },
  checks: [],
  untrusted: 0
})

const EXCERPT = 80

/** The first line of a comment, short enough for one row. */
function excerpt(body: string): string | undefined {
  const line = body.trim().split('\n')[0]?.trim() ?? ''
  if (!line) return undefined
  return line.length > EXCERPT ? `${line.slice(0, EXCERPT - 1)}…` : line
}

/** The conversation cut to the comments with `ids`, so formatPrComments shows only what is new. */
function onlyComments(conversation: PrConversation, ids: Set<number>): PrConversation {
  const keep = (comment: PrComment): boolean => comment.id !== undefined && ids.has(comment.id)
  return {
    comments: conversation.comments.filter(keep),
    reviews: conversation.reviews.filter(keep),
    ...(conversation.threads
      ? {
          threads: conversation.threads
            .map((thread) => ({ ...thread, comments: thread.comments.filter(keep), omitted: 0 }))
            .filter((thread) => thread.comments.length)
        }
      : {}),
    omitted: { comments: 0, reviews: 0, threads: 0 }
  }
}

/** What the card at the top of the woken turn lists. */
export function wakeCard(pr: PullRequestDetail, wake: BabysitWake, conversation: PrConversation): BabysitCard {
  const byName = new Map(pr.checks.map((check) => [check.name, check]))
  const comments = new Map(babysitComments(conversation).map((comment) => [comment.id, comment]))
  return {
    pr: pr.number,
    checks: wake.failed.map((name) => {
      const check = byName.get(name)
      return { name, ...(check?.job !== undefined ? { jobId: check.job } : {}), ...(check?.url ? { url: check.url } : {}) }
    }),
    comments: wake.comments.flatMap((id) => {
      const comment = comments.get(id)
      if (!comment) return []
      const text = excerpt(comment.body)
      return [
        {
          id,
          author: comment.author || 'ghost',
          ...(text ? { excerpt: text } : {}),
          ...(comment.path ? { path: comment.path } : {}),
          ...(comment.line !== undefined ? { line: comment.line } : {}),
          ...(pr.url ? { url: pr.url } : {})
        }
      ]
    })
  }
}

/** The most of one job's log a wake carries, so two failed jobs still fit one prompt. */
export const WAKE_LOG_LIMIT = 15_000

/**
 * The prompt of a woken turn: why it woke, each failed job's log (cut by cutJobLog to WAKE_LOG_LIMIT, or why
 * it could not be read), the new comments fenced as formatPrComments does, and what the agent may do.
 */
export function wakePrompt(input: {
  pr: PullRequestDetail
  wake: BabysitWake
  conversation: PrConversation
  /** By check name: the log, or why it could not be read. */
  logs: Map<string, { log: string } | { error: string }>
  push: boolean
  reply: boolean
}): string {
  const { pr, wake, conversation, logs, push, reply } = input
  const why = [
    ...(wake.failed.length ? [plural(wake.failed.length, 'failed check', 'failed checks')] : []),
    ...(wake.comments.length ? [plural(wake.comments.length, 'new review comment', 'new review comments')] : [])
  ].join(' and ')
  const byName = new Map(pr.checks.map((check) => [check.name, check]))
  const sections = [
    `Farol is babysitting pull request #${pr.number}${pr.url ? ` (${pr.url})` : ''} for this branch, and woke you on ${why}.`
  ]
  if (wake.failed.length) {
    sections.push(
      `Failed checks on commit ${pr.headRefOid.slice(0, 12)}:`,
      ...wake.failed.map((name) => {
        const job = byName.get(name)?.job
        const read = logs.get(name)
        const body = !read
          ? job === undefined
            ? 'It is not a GitHub Actions job, so Farol has no log for it.'
            : 'Farol did not read its log.'
          : 'log' in read
            ? read.log
            : `Farol could not read its log: ${read.error}`
        return `### ${name}${job !== undefined ? ` (job ${job})` : ''}\n${body}`
      })
    )
  }
  if (wake.comments.length) sections.push('New comments from people with write access:', formatPrComments(onlyComments(conversation, new Set(wake.comments))))
  sections.push(
    [
      'Fix what failed or what the reviewers asked on this branch, then run the validation pipeline.',
      push
        ? 'When it passes, commit with git_commit and push with git_push, so the checks run again.'
        : 'When it passes, commit with git_commit. Do not push: the developer pushes.',
      reply
        ? 'Once the fix is pushed, you may answer a reviewer in their thread with git_comment_pr and reply_to.'
        : 'Do not comment on the pull request.',
      'Never merge the pull request.'
    ].join(' ')
  )
  return sections.join('\n\n')
}
