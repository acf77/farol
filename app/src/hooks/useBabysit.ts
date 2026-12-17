import { useCallback, useEffect, useRef, useState } from 'react'
import { watchKey, type PrTarget } from '@shared/pr-target'
import { trimSlashes } from '@shared/project-groups'
import { babysitDelay, babysitStep, mergeReady, seedBabysit, type BabysitCard, type BabysitWatch, type PrSnapshot } from '@shared/pr-babysit'
import type { BabysitRead } from '@shared/pr-babysit-read'
import { AGENT_LIVE, type MergeStrategy, type PullRequest } from '@shared/types'
import type { AgentPane, Pane, Tab } from '../types'
import { rememberWakeCard } from '../babysit'

const api = window.farol

export function cancelAgentTask(taskId: string) {
  void api.agent.cancel(taskId).catch(() => undefined)
}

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
  /** An explicit number selects a repository watch in App. */
  pr?: number
}

export const agentPanes = (tabs: Tab[]): AgentPane[] =>
  tabs.flatMap((tab) => Object.values(tab.panes).filter((pane): pane is AgentPane => pane.kind === 'agent'))

export function watchIdentity(w: BabysitWatch): string {
  const repo = w.repo ?? w.url?.match(/^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\//i)?.[1] ?? w.checkout
  return watchKey({ repo, number: w.pr })
}

function targetFor(w: BabysitWatch, snapshot: PrSnapshot): PrTarget | undefined {
  if (!w.repo || !w.headRepo) return undefined
  return { repo: w.repo, number: w.pr, headRepo: w.headRepo, headRefName: w.branch, headRefOid: snapshot.headSha }
}

const samePath = (a: string, b: string): boolean => trimSlashes(a) === trimSlashes(b)

/** `pane` with a line from Farol at the end of its chat. */
const withLine = (pane: Pane, text: string): Pane => (pane.kind === 'agent' ? { ...pane, messages: [...pane.messages, { role: 'system', text }] } : pane)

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
 * One scheduler for repository watches and legacy branch watches. Each repository watch owns
 * a dedicated chat in the saved session. Project views share claims keyed by repository and PR.
 */
export function useBabysit({
  tabs,
  patchPane,
  wake,
  locate,
  auto,
  owners,
  merge
}: {
  owners?: ReturnType<typeof createWatchOwners>
  tabs: Tab[]
  patchPane: (paneId: string, fn: (pane: Pane) => Pane) => void
  /** Send `prompt` in this chat as a Build turn. */
  wake: (pane: AgentPane, prompt: string, worktree?: string) => void
  /** Where a chat works; undefined for a chat that has no checkout of its own. */
  locate: (pane: AgentPane) => BabysitPlace | undefined
  /** Start watching on its own when a chat's branch has an open pull request, with `budget` fixes; `push` is whether its fixes may be pushed. */
  auto: { on: boolean; push: boolean; budget: number }
  /** How to merge a watched pull request once every check passes; undefined never merges. */
  merge?: MergeStrategy | undefined
}): {
  claimWatch: (key: string, task: string) => boolean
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
  const paneFor = (taskId: string): AgentPane | undefined => agentPanes(tabsRef.current).find((pane) => pane.taskId === taskId)
  const mounted = useRef(true)
  const claimWatch = useWatchOwner(owners, tabsRef, mounted)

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
    const target = targetFor(watch, snapshot)
    if (target && !watch.merge) return
    const done = await api.git.babysitMerge(watch.checkout, watch.pr, strategy, target)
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
  const step = async (pane: AgentPane, watch: BabysitWatch, read: BabysitRead, pending: boolean): Promise<void> => {
    const { taskId } = pane
    const prepared = planWatchStep(pane, watch, read, tabsRef.current, inFlight.current.size)
    if (!prepared) return fail(taskId, 'The PR source branch changed. Stop and reselect it.', false)
    const { snapshot, running, next, selected, allow } = prepared
    const woke = next.wake && (await api.git.babysitWake(watch.checkout, watch.pr, next.wake, allow, selected))
    // A stop, another step or a turn that began while GitHub answered wins: this step is dropped
    // and the next poll steps again, so a wake never follows a stop or joins a running turn
    // (NoWakeDuringTurn). A step taken while the turn ran (a merge or close) still applies.
    const latest = paneFor(taskId)
    if (!mounted.current || latest?.babysit !== watch || (!running && watchBusy(latest))) {
      if (woke?.ok && woke.value.worktree) cancelAgentTask(taskId)
      return
    }
    if (woke && !woke.ok) return fail(taskId, woke.message, pending)
    const worktree = woke?.value.worktree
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
            ...(worktree ? { worktree } : {}),
            ...(read.url ? { url: read.url } : {}),
            ...(card ? { woke: { at: now, checks: card.checks.length, comments: card.comments.length }, waking: true } : {}),
            ...(next.state.status === 'stopped' ? { stoppedAt: holder.messages.length } : {})
          }
    )
    if (next.state.reason === 'exhausted') notify(`Babysitting #${watch.pr} stopped`, `After ${next.state.wakes} fixes it still needs you.`)
    if (card && woke?.value.prompt) {
      rememberWakeCard(latest.taskId, woke.value.prompt, card)
      wakeRef.current(latest, woke.value.prompt, worktree)
    }
    // MergeNeverWithWake: a step after which it may merge neither woke nor stopped.
    await mergeIfReady(latest, watch, snapshot, running)
  }

  const poll = useCallback(
    async (taskId: string) => {
      const start = paneFor(taskId)?.babysit
      if (start?.state.status !== 'watching' || inFlight.current.has(taskId)) return
      if (!claimWatch(watchIdentity(start), taskId) || start.paused) return
      if (inFlight.current.size >= 2) return
      inFlight.current.add(taskId)
      try {
        const answer = await api.git.babysitRead(start.checkout, start.pr, start.repo)
        const pane = paneFor(taskId)
        if (!mounted.current || pane?.babysit !== start) return
        if (!answer.ok) return fail(taskId, answer.message, true)
        const pending = answer.value.checks.some((check) => check.state === 'pending')
        // Paced before anything can drop the step, so a running turn never makes it poll every tick.
        nextAt.current.set(taskId, Date.now() + babysitDelay(pending, 0))
        setReads((prev) => ({ ...prev, [taskId]: answer.value }))
        await step(pane, start, answer.value, pending)
      } catch (error) {
        if (mounted.current) fail(taskId, String(error), true)
      } finally {
        inFlight.current.delete(taskId)
      }
    },
    [patchWatch, claimWatch]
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
          if (!watch || !samePath(watch.worktree ?? watch.checkout, event.projectPath)) continue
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
      const key = watchIdentity(watch)
      if (!claimWatch(key, pane.taskId)) return 'Already watching this PR. Open PRs to manage it.'
      patchPane(pane.id, (current) => (current.kind === 'agent' ? { ...current, babysit: watch } : current))
      setReads((prev) => ({ ...prev, [pane.taskId]: read.value }))
      pollSoon(pane.taskId)
      return undefined
    },
    [patchPane, pollSoon, claimWatch]
  )

  useAutoBabysit({ tabs, locate, auto, begin, patchPane })

  return { reads, errors, pollSoon, begin, claimWatch }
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
  const paneFor = (taskId: string): AgentPane | undefined => agentPanes(tabsRef.current).find((pane) => pane.taskId === taskId)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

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
        if (agentPanes(tabsRef.current).some((p) => p.babysit?.repo && p.babysit.pr === open.number)) return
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

function watchBusy(pane: AgentPane) {
  return AGENT_LIVE.has(pane.status) || pane.status === 'asking'
}

/** One registry per app. Polling also claims watches restored from a session. */
export function createWatchOwners() {
  const owners = new Map<string, { task: string; workspace: object; active: () => boolean }>()
  return {
    claim(key: string, task: string, workspace: object, active: () => boolean) {
      const owner = owners.get(key)
      if (owner && owner.active()) return owner.workspace === workspace && owner.task === task
      owners.set(key, { task, workspace, active })
      return true
    },
    release(workspace: object) {
      for (const [key, owner] of owners) if (owner.workspace === workspace) owners.delete(key)
    }
  }
}

function useWatchOwner(
  owners: ReturnType<typeof createWatchOwners> | undefined,
  tabsRef: React.MutableRefObject<Tab[]>,
  mounted: React.MutableRefObject<boolean>
) {
  const [registry] = useState(() => owners ?? createWatchOwners())
  const claimWatch = useCallback(
    (key: string, task: string) => {
      const atClaim = new WeakRef(tabsRef.current)
      return (
        mounted.current &&
        registry.claim(key, task, mounted, () => {
          // A new watch reserves its slot before React commits the tab update.
          if (tabsRef.current === atClaim.deref()) return true
          const watch = agentPanes(tabsRef.current).find((p) => p.taskId === task)?.babysit
          return watch?.state.status === 'watching' && watchIdentity(watch) === key
        })
      )
    },
    [registry, tabsRef, mounted]
  )
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      registry.release(mounted)
    }
  }, [registry, mounted])

  return claimWatch
}

function planWatchStep(pane: AgentPane, watch: BabysitWatch, read: BabysitRead, tabs: Tab[], pending: number) {
  if (watch.repo && read.snapshot.state === 'open' && (watch.headRepo !== read.headRepo || watch.branch !== read.branch)) {
    return undefined
  }
  const own = new Set(watch.own)
  const snapshot = { ...read.snapshot, comments: read.snapshot.comments.map((comment) => ({ ...comment, own: own.has(comment.id) })) }
  const active = agentPanes(tabs).filter((p) => p.babysit?.repo && watchBusy(p))
  const running = watchBusy(pane) || (!!watch.repo && pending + active.length > 2)
  const next = babysitStep(watch.state, snapshot, running)
  const target = targetFor(watch, snapshot)
  const allow = { push: watch.push, reply: watch.reply }
  return { snapshot, running, next, selected: target ? { target, task: pane.taskId } : undefined, allow }
}
