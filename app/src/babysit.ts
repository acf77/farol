/**
 * What the chat pill and the pull request view say about a babysat pull request, and the hand-off
 * of a woken turn's card from the wake to the `user` event that echoes its prompt.
 */

import { plural, type BabysitCard, type BabysitWatch } from '@shared/pr-babysit'
import type { BabysitRead } from '@shared/pr-babysit-read'

/* ---------------------------------------------------------------- the woken turn's card */

/** The latest woken turn's card per chat: a wake that was never sent is replaced, so the map stays one entry per chat. */
const wakeCards = new Map<string, { text: string; card: BabysitCard }>()

/** Farol is about to send `text` to chat `taskId` as a woken turn; its echo shows as `card`. */
export function rememberWakeCard(taskId: string, text: string, card: BabysitCard): void {
  wakeCards.set(taskId, { text: text.trim(), card })
}

/** The card of the woken turn whose prompt is `text`, once: the `user` event takes it. */
export function takeWakeCard(taskId: string, text: string): BabysitCard | undefined {
  const pending = wakeCards.get(taskId)
  if (pending?.text !== text.trim()) return undefined
  wakeCards.delete(taskId)
  return pending.card
}

/* ---------------------------------------------------------------- one line */

/** `watching`: the violet dot. `pass`: a green check. `quiet`: a faint dash. `amber`: it needs the developer. */
export type BabysitTone = 'watching' | 'pass' | 'quiet' | 'amber'

export interface BabysitLine {
  tone: BabysitTone
  /** The reading, in the text colour. */
  words: string
  /** What follows it, muted. */
  detail?: string
  /** What the amber states offer. */
  action?: 'keep-going' | 'open-changes'
}


/** `2 failed checks, 1 review comment`. */
export function wokeOn(woke: { checks: number; comments: number }): string {
  return [
    ...(woke.checks ? [plural(woke.checks, 'failed check', 'failed checks')] : []),
    ...(woke.comments ? [plural(woke.comments, 'review comment', 'review comments')] : [])
  ].join(', ')
}

const names = (list: string[]): string => (list.length > 2 ? `${list.slice(0, 2).join(', ')} and ${list.length - 2} more` : list.join(' and '))

/** Why a watch stopped, in one line. A watch saved before the `held` reason still carries `held` text. */
function stoppedLine(watch: BabysitWatch, read: BabysitRead | undefined): BabysitLine {
  const { state, pr } = watch
  if (watch.held || state.reason === 'held') return { tone: 'amber', words: 'Push held', ...(watch.held ? { detail: watch.held } : {}), action: 'open-changes' }
  switch (state.reason) {
    case 'merged':
      return { tone: 'pass', words: `Stopped: #${pr} merged` }
    case 'closed':
      return { tone: 'quiet', words: `Stopped: #${pr} closed` }
    case 'missing':
      return { tone: 'quiet', words: `Stopped: #${pr} is not open on ${watch.branch}` }
    case 'exhausted': {
      const failing = (read?.checks ?? []).filter((check) => check.state === 'failed').map((check) => check.name)
      return {
        tone: 'amber',
        words: `Stopped after ${plural(state.wakes, 'fix', 'fixes')}`,
        ...(failing.length ? { detail: `#${pr} still fails ${names(failing)}` } : {}),
        action: 'keep-going'
      }
    }
    default:
      return { tone: 'quiet', words: 'Stopped by you' }
  }
}

/** What a watch is doing, or why it stopped, in one line. */
export function babysitLine(watch: BabysitWatch, read: BabysitRead | undefined, turnRunning: boolean): BabysitLine {
  const { state, pr } = watch
  if (state.status === 'stopped') return stoppedLine(watch, read)
  if (watch.paused) return {tone:'quiet',words:'Paused'}
  if (watch.waking && turnRunning && watch.woke) return { tone: 'watching', words: `Fixing ${wokeOn(watch.woke)}` }
  if (!read) return { tone: 'watching', words: `Checking #${pr}…` }
  const checks = read.checks
  const failed = checks.filter((check) => check.state === 'failed').length
  const pending = checks.filter((check) => check.state === 'pending').length
  if (turnRunning) {
    return { tone: 'watching', words: 'Waiting for this turn to end', ...(failed ? { detail: plural(failed, 'check failed', 'checks failed') } : {}) }
  }
  if (pending) return { tone: 'watching', words: 'Checks running', detail: `${checks.length - pending} of ${checks.length}` }
  if (failed) return { tone: 'watching', words: plural(failed, 'check failing', 'checks failing'), detail: watch.push ? 'waiting for the fix' : 'waiting for your push' }
  if (!checks.length) return { tone: 'watching', words: 'No checks', detail: 'waiting for review' }
  return { tone: 'watching', words: 'Checks passed', detail: 'waiting for review' }
}

/** `1 of 3 fixes`. */
export const fixesLabel = (watch: BabysitWatch): string => `${watch.state.wakes} of ${watch.state.budget} fixes`

/** Whether the chat still shows a watch: while it watches, and for one more turn after it stops. */
export function pillVisible(watch: BabysitWatch | undefined, messages: { role: string }[]): boolean {
  if (!watch) return false
  if (watch.state.status === 'watching') return true
  const since = watch.stoppedAt ?? messages.length
  return !messages.slice(since).some((message) => message.role === 'user')
}

/** `40s`, `12 min`, `3 h`, `2 d`: how long ago, at a glance. */
export function ago(at: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - at) / 1000))
  if (s < 60) return `${s}s`
  const m = Math.round(s / 60)
  if (m < 60) return `${m} min`
  const h = Math.round(m / 60)
  return h < 48 ? `${h} h` : `${Math.round(h / 24)} d`
}

/* ---------------------------------------------------------------- /babysit */

export type BabysitCommand = { kind: 'start'; pr?: number } | { kind: 'stop' }

/** `/babysit`, `/babysit #51` or `/babysit stop`; anything else is a message for the agent. */
export function babysitCommand(text: string): BabysitCommand | undefined {
  const match = /^\/babysit(?:\s+(.*))?$/i.exec(text.trim())
  if (!match) return undefined
  const arg = (match[1] ?? '').trim().toLowerCase()
  if (!arg) return { kind: 'start' }
  if (arg === 'stop') return { kind: 'stop' }
  const pr = /^(?:pr\s*)?#?(\d+)$/.exec(arg)?.[1]
  return pr ? { kind: 'start', pr: Number(pr) } : undefined
}
