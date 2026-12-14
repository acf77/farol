import { useCallback, useEffect, useRef, useState } from 'react'
import { trimSlashes } from '@shared/project-groups'
import { babysitDelay, babysitStep, mergeReady, seedBabysit, type BabysitCard, type BabysitWatch, type PrSnapshot } from '@shared/pr-babysit'
import type { BabysitRead } from '@shared/pr-babysit-read'
import { AGENT_LIVE, type MergeStrategy, type PullRequest } from '@shared/types'
import type { AgentPane, Pane, Tab } from '../types'
import { rememberWakeCard } from '../babysit'

const api = window.farol

/** How often the hook looks for a watch that is due; each watch keeps its own pace (babysitDelay). */
const TICK = 5_000
/** After a turn ends, events that waited for it are read this soon. */
const AFTER_TURN = 3_000
/** How often a chat that watches nothing looks for an open pull request on its branch. */
const LOOK_EVERY = 120_000

/** Where a chat works: the checkout its turns run in, and that checkout's branch. */
export interface BabysitPlace {
  checkout: string
  branch: string
}

export interface BabysitStart {
  budget: number
  push: boolean
  reply: boolean
  /** The pull request asked for by number; it must be the branch's own. */
  pr?: number
}

const agentPanes = (tabs: Tab[]): AgentPane[] =>
  tabs.flatMap((tab) => Object.values(tab.panes).filter((pane): pane is AgentPane => pane.kind === 'agent'))

const samePath = (a: string, b: string): boolean => trimSlashes(a) === trimSlashes(b)

/** `pane` with a line from Farol at the end of its chat. */
const withLine = (pane: Pane, text: string): Pane =>
  pane.kind === 'agent' ? { ...pane, messages: [...pane.messages, { role: 'system', text }] } : pane

/** Tell the developer when a watch stopped and needs them, even with Farol in the background. */
function notify(title: string, body: string): void {
  if (typeof Notification === 'undefined') return
  try {
    new Notification(title, { body })
  } catch {
    // A notification is a courtesy; the pill still says it.
  }
}

/**
 * Runs every chat's watch of its branch's pull request: polls at babysitDelay's pace, steps the
 * loop (shared/pr-babysit.ts), and wakes the chat with a Build turn through `wake`. The watch lives
 * on the chat pane, so it is saved with the session; the latest reading of each is kept here.
 */
export function useBabysit({
  tabs,
  patchPane,
  wake,
  locate,
  auto,
  merge
}: {
  tabs: Tab[]
  patchPane: (paneId: string, fn: (pane: Pane) => Pane) => void
  /** Send `prompt` in this chat as a Build turn. */
  wake: (pane: AgentPane, prompt: string) => void
  /** Where a chat works; undefined for a chat that has no checkout of its own. */
  locate: (pane: AgentPane) => BabysitPlace | undefined
  /** Start watching on its own when a chat's branch has an open pull request, with `budget` fixes; `push` is whether its fixes may be pushed. */
  auto: { on: boolean; push: boolean; budget: number }
  /** How to merge a watched pull request once every check passes; undefined never merges. */
  merge?: MergeStrategy | undefined
}): {
  reads: Record<string, BabysitRead>
  errors: Record<string, string>
  pollSoon: (taskId: string) => void
  begin: (pane: AgentPane, place: BabysitPlace, opts: BabysitStart, known?: PullRequest) => Promise<string | undefined>
} {
  const [reads, setReads] = useState<Record<string, BabysitRead>>({})
  const [errors, setErrors] = useState<Record<string, string>>({})
  const tabsRef = useRef(tabs)
  tabsRef.current = tabs
  const wakeRef = useRef(wake)
  wakeRef.current = wake
  const mergeRef = useRef(merge)
  mergeRef.current = merge
  const nextAt = useRef(new Map<string, number>())
  const failures = useRef(new Map<string, number>())
  const inFlight = useRef(new Set<string>())
  const wasRunning = useRef(new Map<string, boolean>())
  /** Cleared on unmount, so a poll GitHub answers later changes nothing. */
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const paneFor = (taskId: string): AgentPane | undefined => agentPanes(tabsRef.current).find((pane) => pane.taskId === taskId)

  const patchWatch = useCallback(
    (paneId: string, fn: (watch: BabysitWatch, pane: AgentPane) => BabysitWatch | undefined) =>
      patchPane(paneId, (pane) => {
        if (pane.kind !== 'agent' || !pane.babysit) return pane
        const next = fn(pane.babysit, pane)
        return next === pane.babysit ? pane : { ...pane, babysit: next }
      }),
    [patchPane]
  )

  const fail = (taskId: string, message: string, pending: boolean): void => {
    const count = (failures.current.get(taskId) ?? 0) + 1
    failures.current.set(taskId, count)
    nextAt.current.set(taskId, Date.now() + babysitDelay(pending, count))
    setErrors((prev) => ({ ...prev, [taskId]: message }))
  }

  /**
   * Merge the watched pull request. Done, the next poll reads it merged and stops; refused, the chat
   * says why once and a later poll tries again (a required review may still come).
   */
  const mergeIfReady = async (pane: AgentPane, watch: BabysitWatch, snapshot: PrSnapshot, running: boolean): Promise<void> => {
    const strategy = mergeRef.current
    if (!strategy || !mergeReady(watch.state, snapshot, running)) return
    const done = await api.git.babysitMerge(watch.checkout, watch.pr, strategy)
    if (!mounted.current) return
    if (done.ok) {
      patchPane(pane.id, (current) => withLine(current, `Every check passed, so Farol merged #${watch.pr} (${strategy}).`))
      notify(`Merged #${watch.pr}`, done.message)
      nextAt.current.set(pane.taskId, 0)
      return
    }
    patchPane(pane.id, (current) =>
      current.kind !== 'agent' || !current.babysit || current.babysit.mergeRefused === done.message
        ? current
        : withLine(
            { ...current, babysit: { ...current.babysit, mergeRefused: done.message } },
            `Every check passed, but Farol could not merge #${watch.pr}: ${done.message} It tries again later.`
          )
    )
  }

  /** Step the loop on `read`; on a wake, fetch the logs and comments the agent will get; when allowed and green, merge. */
  const step = async (taskId: string, pr: number, read: BabysitRead, pending: boolean): Promise<void> => {
    // The pane may have changed while GitHub answered: step what it holds now.
    const pane = paneFor(taskId)
    const watch = pane?.babysit
    if (!pane || watch?.state.status !== 'watching' || watch.pr !== pr) return
    const own = new Set(watch.own)
    const snapshot = { ...read.snapshot, comments: read.snapshot.comments.map((comment) => ({ ...comment, own: own.has(comment.id) })) }
    const running = AGENT_LIVE.has(pane.status)
    const next = babysitStep(watch.state, snapshot, running)
    const woke = next.wake ? await api.git.babysitWake(watch.checkout, watch.pr, next.wake, { push: watch.push, reply: watch.reply }) : undefined
    // A stop, another step or a turn that began while GitHub answered wins: this step is dropped
    // and the next poll steps again, so a wake never follows a stop or joins a running turn
    // (NoWakeDuringTurn). A step taken while the turn ran (a merge or close) still applies.
    const latest = paneFor(taskId)
    if (!mounted.current || !latest || latest.babysit?.state !== watch.state) return
    if (!running && AGENT_LIVE.has(latest.status)) return
    if (woke && !woke.ok) return fail(taskId, woke.message, pending)
    const card: BabysitCard | undefined = woke?.value.card
    failures.current.delete(taskId)
    setErrors(({ [taskId]: _dropped, ...rest }) => rest)
    const now = Date.now()
    patchWatch(latest.id, (current, holder) =>
      current.state !== watch.state
        ? current
        : {
            ...current,
            state: next.state,
            checkedAt: now,
            ...(read.url ? { url: read.url } : {}),
            ...(card ? { woke: { at: now, checks: card.checks.length, comments: card.comments.length }, waking: true } : {}),
            ...(next.state.status === 'stopped' ? { stoppedAt: holder.messages.length } : {})
          }
    )
    if (next.state.reason === 'exhausted') notify(`Babysitting #${watch.pr} stopped`, `After ${next.state.wakes} fixes it still needs you.`)
    if (card && woke?.value.prompt) {
      rememberWakeCard(latest.taskId, woke.value.prompt, card)
      wakeRef.current(latest, woke.value.prompt)
    }
    // MergeNeverWithWake: a step after which it may merge neither woke nor stopped.
    await mergeIfReady(latest, watch, snapshot, running)
  }

  const poll = useCallback(
    async (taskId: string) => {
      const start = paneFor(taskId)?.babysit
      if (start?.state.status !== 'watching' || inFlight.current.has(taskId)) return
      inFlight.current.add(taskId)
      try {
        const answer = await api.git.babysitRead(start.checkout, start.pr)
        if (!mounted.current) return
        if (!answer.ok) return fail(taskId, answer.message, true)
        const pending = answer.value.checks.some((check) => check.state === 'pending')
        // Paced before anything can drop the step, so a running turn never makes it poll every tick.
        nextAt.current.set(taskId, Date.now() + babysitDelay(pending, 0))
        setReads((prev) => ({ ...prev, [taskId]: answer.value }))
        await step(taskId, start.pr, answer.value, pending)
      } catch (error) {
        if (mounted.current) fail(taskId, String(error instanceof Error ? error.message : error), true)
      } finally {
        inFlight.current.delete(taskId)
      }
    },
    [patchWatch]
  )

  // One clock for every watch; each is polled when its own time comes.
  useEffect(() => {
    const tick = (): void => {
      const now = Date.now()
      for (const pane of agentPanes(tabsRef.current)) {
        if (pane.babysit?.state.status !== 'watching') continue
        if ((nextAt.current.get(pane.taskId) ?? 0) <= now) void poll(pane.taskId)
      }
    }
    tick()
    const timer = setInterval(tick, TICK)
    return () => clearInterval(timer)
  }, [poll])

  // A turn ending lets events that waited for it through, and ends a woken turn.
  useEffect(() => {
    for (const pane of agentPanes(tabs)) {
      const running = AGENT_LIVE.has(pane.status)
      const was = wasRunning.current.get(pane.taskId) ?? false
      wasRunning.current.set(pane.taskId, running)
      if (!pane.babysit || running || !was) continue
      if (pane.babysit.waking) patchWatch(pane.id, (watch) => ({ ...watch, waking: false }))
      if (pane.babysit.state.status === 'watching') nextAt.current.set(pane.taskId, Date.now() + AFTER_TURN)
    }
  }, [tabs, patchWatch])

  /** Stop a watch for the developer, with `held` saying why. */
  const hold = useCallback(
    (pane: AgentPane, held: string) => {
      patchWatch(pane.id, (current, holder) => ({
        ...current,
        state: { ...current.state, status: 'stopped', reason: 'held' },
        held,
        waking: false,
        stoppedAt: holder.messages.length
      }))
      notify(`Babysitting #${pane.babysit?.pr} stopped`, held)
    },
    [patchWatch]
  )

  /**
   * A comment Farol posted: its id joins `own`, so it never wakes the watch. Without an id, a watch
   * that can still wake (watching, or stopped for its budget, which Keep going revives) stops instead.
   */
  const ownComment = useCallback(
    (pane: AgentPane, id: number | undefined) => {
      const state = pane.babysit?.state
      if (id !== undefined) patchWatch(pane.id, (current) => (current.own.includes(id) ? current : { ...current, own: [...current.own, id] }))
      else if (state?.status === 'watching' || state?.reason === 'exhausted') {
        hold(pane, 'Farol posted a comment but did not learn its id, so it stopped rather than wake on its own comment.')
      }
    },
    [patchWatch, hold]
  )

  // A push a woken turn could not make stops the watch for the developer.
  useEffect(
    () =>
      api.git.onAction((event) => {
        for (const pane of agentPanes(tabsRef.current)) {
          const watch = pane.babysit
          if (!watch || !samePath(watch.checkout, event.projectPath)) continue
          if (event.action === 'comment_pr' && event.ok) ownComment(pane, event.commentId)
          else if (event.action === 'push' && !event.ok && watch.waking && watch.state.status === 'watching') {
            hold(pane, event.message.trim().split('\n')[0] || 'The push was refused.')
          }
        }
      }),
    [ownComment, hold]
  )

  const pollSoon = useCallback((taskId: string) => {
    nextAt.current.set(taskId, 0)
    failures.current.delete(taskId)
  }, [])

  /**
   * Watch the open pull request of `place`'s branch from chat `pane`. Babysitting never attaches to
   * another branch's pull request. Returns why it could not start.
   */
  const begin = useCallback(
    async (pane: AgentPane, place: BabysitPlace, opts: BabysitStart, known?: PullRequest): Promise<string | undefined> => {
      const info = known ? undefined : await api.git.github(place.checkout)
      const open = known ?? (info?.available ? info.prs[0] : undefined)
      if (!open) return info?.available ? `No pull request is open for ${place.branch}.` : info?.message || 'GitHub is unavailable.'
      if (opts.pr !== undefined && opts.pr !== open.number) {
        return `#${opts.pr} is not this branch's pull request: ${place.branch} has #${open.number}. Babysit #${opts.pr} from its own branch's chat.`
      }
      const read = await api.git.babysitRead(place.checkout, open.number)
      if (!read.ok) return read.message
      if (!mounted.current) return undefined
      const watch: BabysitWatch = {
        branch: place.branch,
        checkout: place.checkout,
        pr: open.number,
        ...(open.url ? { url: open.url } : {}),
        state: seedBabysit(opts.budget, read.value.snapshot),
        push: opts.push,
        reply: opts.reply,
        own: []
      }
      patchPane(pane.id, (current) => (current.kind === 'agent' ? { ...current, babysit: watch } : current))
      setReads((prev) => ({ ...prev, [pane.taskId]: read.value }))
      pollSoon(pane.taskId)
      return undefined
    },
    [patchPane, pollSoon]
  )

  useAutoBabysit({ tabs, locate, auto, begin, patchPane })

  return { reads, errors, pollSoon, begin }
}

/**
 * A chat that watches nothing looks for an open pull request on its branch and starts watching it,
 * with the budget from Settings: every two minutes, and soon after a turn ends, a pull request is opened
 * or a branch is pushed. A pull request the chat already watched and stopped is left alone: a
 * developer's Stop, a spent budget or a held push stay until the developer says otherwise.
 */
function useAutoBabysit({
  tabs,
  locate,
  auto,
  begin,
  patchPane
}: {
  tabs: Tab[]
  locate: (pane: AgentPane) => BabysitPlace | undefined
  auto: { on: boolean; push: boolean; budget: number }
  begin: (pane: AgentPane, place: BabysitPlace, opts: BabysitStart, known?: PullRequest) => Promise<string | undefined>
  patchPane: (paneId: string, fn: (pane: Pane) => Pane) => void
}): void {
  const tabsRef = useRef(tabs)
  tabsRef.current = tabs
  const locateRef = useRef(locate)
  locateRef.current = locate
  const autoRef = useRef(auto)
  autoRef.current = auto
  /** When each chat next looks for its branch's pull request. */
  const lookAt = useRef(new Map<string, number>())
  const looking = useRef(new Set<string>())
  const wasRunning = useRef(new Map<string, boolean>())
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const paneFor = (taskId: string): AgentPane | undefined => agentPanes(tabsRef.current).find((pane) => pane.taskId === taskId)

  /** Says in the chat that it watches now, and how to stop it. */
  const announce = useCallback(
    (paneId: string, pr: number, budget: number) =>
      patchPane(paneId, (current) =>
        withLine(
          current,
          `Babysitting #${pr}, this branch's pull request: Farol wakes this chat when a check fails or a reviewer comments, up to ${budget} fixes. Send /babysit stop to stop.`
        )
      ),
    [patchPane]
  )

  const look = useCallback(
    async (taskId: string) => {
      const pane = paneFor(taskId)
      const place = pane && locateRef.current(pane)
      if (!pane || !place || looking.current.has(taskId)) return
      looking.current.add(taskId)
      lookAt.current.set(taskId, Date.now() + LOOK_EVERY)
      try {
        const info = await api.git.github(place.checkout)
        const open = info.available ? info.prs[0] : undefined
        const latest = paneFor(taskId)
        const watch = latest?.babysit
        if (!open || !latest || !mounted.current || !autoRef.current.on) return
        if (watch?.state.status === 'watching') return
        if (watch && watch.pr === open.number && samePath(watch.checkout, place.checkout)) return
        const { push, budget } = autoRef.current
        const refused = await begin(latest, place, { budget, push, reply: false }, open)
        if (!refused && mounted.current) announce(latest.id, open.number, budget)
      } catch {
        // GitHub did not answer; the next look tries again.
      } finally {
        looking.current.delete(taskId)
      }
    },
    [begin, announce]
  )

  useEffect(() => {
    if (!auto.on) return
    const tick = (): void => {
      const now = Date.now()
      for (const pane of agentPanes(tabsRef.current)) {
        if (pane.babysit?.state.status === 'watching') continue
        if ((lookAt.current.get(pane.taskId) ?? 0) <= now) void look(pane.taskId)
      }
    }
    tick()
    const timer = setInterval(tick, TICK)
    return () => clearInterval(timer)
  }, [auto.on, look])

  /** Look soon, unless a look is due sooner. */
  const soon = (taskId: string): void => {
    lookAt.current.set(taskId, Math.min(lookAt.current.get(taskId) ?? Infinity, Date.now() + AFTER_TURN))
  }

  // The agent may have opened a pull request with gh in the shell: look once its turn ends.
  useEffect(() => {
    for (const pane of agentPanes(tabs)) {
      const running = AGENT_LIVE.has(pane.status)
      const was = wasRunning.current.get(pane.taskId) ?? false
      wasRunning.current.set(pane.taskId, running)
      if (was && !running) soon(pane.taskId)
    }
  }, [tabs])

  // A pull request Farol opened, or a push, in a chat's checkout is a reason to look now.
  useEffect(
    () =>
      api.git.onAction((event) => {
        if (!event.ok || (event.action !== 'create_pr' && event.action !== 'push')) return
        for (const pane of agentPanes(tabsRef.current)) {
          const place = locateRef.current(pane)
          if (place && samePath(place.checkout, event.projectPath)) soon(pane.taskId)
        }
      }),
    []
  )
}
