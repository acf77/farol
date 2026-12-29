import { useCallback, type Dispatch, type SetStateAction } from 'react'
import { AGENT_LIVE, type AgentMode, type AppSettings, type GitHubInfo, type GitInfo, type Project } from '@shared/types'
import { trimSlashes } from '@shared/project-groups'
import { extendBabysit, seedBabysit, stopBabysit } from '@shared/pr-babysit'
import { watchKey, type RepositoryPr } from '@shared/pr-target'
import type { babysitCommand } from '../babysit'
import { agentPaneFor, chatTabFor } from '../chat-context'
import type { SidebarTab } from '../components/SidebarTabs'
import type { AgentPane, Tab } from '../types'
import { agentChatTab, branchForTab, checkoutOfOwner } from '../workspace-tabs'
import { agentPanes, cancelAgentTask, useBabysit, watchIdentity, type BabysitPlace, type BabysitStart, type createWatchOwners } from './useBabysit'
import type { PatchPane } from './useWorkspaceTabs'

const api = window.farol

/** The chat already watching this checkout's open pull request. */
function watchOfPr(watched: AgentPane[], github: GitHubInfo | null): AgentPane | undefined {
  const url = github?.available ? github.prs[0]?.url : undefined
  if (!url) return undefined
  return watched.find((pane) => pane.babysit?.url === url && pane.babysit.state.status === 'watching')
}

/** Why Changes cannot start babysitting here: the chat in view works in another worktree. */
export function babysitBlocked(pane: AgentPane | null, owner: Tab | undefined, projectPath: string, git: GitInfo): string | undefined {
  if (pane?.babysit?.repo || !owner || trimSlashes(checkoutOfOwner(owner, projectPath, git)) === trimSlashes(projectPath)) return undefined
  return 'The chat in view works in another worktree. Run /babysit in its chat.'
}

/**
 * Babysitting pull requests from this workspace: the scheduler's wiring to its chats, and what
 * Chat, Changes and the pull request list do to start, stop and extend a watch.
 */
export function useWorkspaceBabysit({
  project,
  watchOwners,
  tabs,
  tabsRef,
  setTabs,
  patchPane,
  gitRef,
  settings,
  settingsRef,
  github,
  branchOwner,
  ensureChat,
  sendAgentMessage,
  setSidebarTab,
  setPipesCollapsed
}: {
  project: Project
  watchOwners?: ReturnType<typeof createWatchOwners>
  tabs: Tab[]
  tabsRef: { current: Tab[] }
  setTabs: Dispatch<SetStateAction<Tab[]>>
  patchPane: PatchPane
  gitRef: { current: GitInfo }
  settings: AppSettings
  settingsRef: { current: AppSettings }
  /** The checkout's pull requests, as the Changes panel read them. */
  github: GitHubInfo | null
  branchOwner: Tab | undefined
  ensureChat: (owner?: Tab) => { pane: AgentPane; owner: Tab } | null
  sendAgentMessage: (
    text: string,
    providerOverride?: AppSettings['agent'],
    ownerOverride?: Tab,
    cwdOverride?: string,
    modelOverride?: string | null,
    modeOverride?: AgentMode
  ) => void
  setSidebarTab: Dispatch<SetStateAction<SidebarTab>>
  setPipesCollapsed: Dispatch<SetStateAction<boolean>>
}) {
  /** The shell or worktree tab whose chat `pane` is. */
  const ownerOfPane = useCallback((pane: AgentPane): Tab | undefined => {
    const chat = tabsRef.current.find((tab) => tab.panes[pane.id])
    return tabsRef.current.find((tab) => tab.id === chat?.ownerTabId)
  }, [])

  /** The checkout a chat works in, and its branch; undefined outside a Git repository. */
  const placeOfOwner = useCallback(
    (owner: Tab): BabysitPlace | undefined =>
      project && gitRef.current.isRepo
        ? { checkout: checkoutOfOwner(owner, project.path, gitRef.current), branch: branchForTab(owner, project.path, gitRef.current) }
        : undefined,
    [project]
  )

  const babysit = useBabysit({
    owners:watchOwners,
    tabs,
    patchPane,
    wake: (pane, prompt, worktree) => {
      const owner = ownerOfPane(pane)
      if (owner) sendAgentMessage(prompt, undefined, owner, worktree, undefined, 'build')
    },
    locate: (pane) => {
      if (pane.babysit?.repo) return undefined
      const owner = ownerOfPane(pane)
      return owner && placeOfOwner(owner)
    },
    auto: { on: settings.autoBabysit, push: settings.gitActions, budget: settings.babysitBudget },
    merge: settings.babysitMerge ? settings.babysitMergeStrategy : undefined
  })
  const { pollSoon: pollBabysitSoon, begin: beginBabysit, claimWatch } = babysit

  const watchedPanes = agentPanes(tabs).filter((pane) => pane.babysit)

  const changesPane = watchOfPr(watchedPanes, github) ?? agentPaneFor(chatTabFor(tabs, branchOwner?.id))

  const startRepositoryWatch = useCallback(
    async (pr: RepositoryPr, opts: BabysitStart & { merge: boolean }) => {
      if (!pr.eligible || pr.state !== 'OPEN') return 'This PR is read-only or closed.'
      const key = watchKey(pr)
      const read = await api.git.babysitRead(project.path, pr.number, pr.repo)
      if (!read.ok) return read.message
      if (read.value.snapshot.state !== 'open' || read.value.headRepo !== pr.headRepo || read.value.branch !== pr.headRefName)
        return 'Refresh the PR before starting.'
      const existing = tabsRef.current.find((t) => {
        const w = agentPaneFor(t)?.babysit
        return w?.repo && watchIdentity(w) === key
      })
      const tab = existing ?? agentChatTab(undefined, project, pr.headRefName, settingsRef.current)
      const pane = agentPaneFor(tab)
      if (!pane || AGENT_LIVE.has(pane.status) || pane.status === 'asking') return 'The previous turn is still running.'
      const watch = {
        repo: pr.repo,
        headRepo: pr.headRepo,
        branch: pr.headRefName,
        pr: pr.number,
        url: pr.url,
        checkout: project.path,
        state: seedBabysit(opts.budget, read.value.snapshot),
        own: pane.babysit?.own ?? [],
        push: opts.push && pr.push,
        reply: opts.reply && pr.reply,
        merge: opts.merge && pr.merge,
        worktree: pane.babysit?.worktree
      }
      const next = { ...tab, title: 'PR #' + pr.number, panes: { [pane.id]: { ...pane, babysit: watch } } }
      if (!claimWatch(key,pane.taskId)) return 'Already watching in an open project.'
      setTabs((prev) => (existing ? prev.map((t) => (t.id === tab.id ? next : t)) : [...prev, next]))
      pollBabysitSoon(pane.taskId)
      return undefined
    },
    [project, claimWatch, pollBabysitSoon]
  )

  /** A line from Farol in a chat, outside any turn. */
  const sayInChat = useCallback(
    (paneId: string, text: string) =>
      patchPane(paneId, (pane) => (pane.kind === 'agent' ? { ...pane, messages: [...pane.messages, { role: 'system', text }] } : pane)),
    [patchPane]
  )

  /**
   * An explicit number starts a repository watch. The plain command follows the branch chat.
   */
  const startBabysit = useCallback(
    async (opts: BabysitStart, ownerOverride?: Tab): Promise<string | undefined> => {
      if (opts.pr !== undefined) {
        const result = await api.git.repositoryPrs(project.path,opts.pr)
        if (!result.ok) return result.message
        setSidebarTab('prs')
        setPipesCollapsed(false)
        return startRepositoryWatch(result.value[0],{...opts,push:opts.push && settingsRef.current.gitActions,merge:false})
      }
      const context = ensureChat(ownerOverride ?? branchOwner)
      const place = context && placeOfOwner(context.owner)
      if (!context || !place) return 'Open a Git project first.'
      return beginBabysit(context.pane, place, opts)
    },
    [ensureChat, placeOfOwner, beginBabysit,project,branchOwner,startRepositoryWatch]
  )

  const stopBabysitIn = useCallback(
    (pane: AgentPane) => {
      if (pane.babysit?.repo) cancelAgentTask(pane.taskId)
      patchPane(pane.id, (current) =>
        current.kind === 'agent' && current.babysit
          ? { ...current, babysit: { ...current.babysit, state: stopBabysit(current.babysit.state), waking: false, stoppedAt: current.messages.length } }
          : current
      )
    },
    [patchPane]
  )

  /** After the budget ran out: watch again, with as many more fixes as Settings gives a watch. */
  const keepBabysitting = useCallback(
    (pane: AgentPane) => {
      patchPane(pane.id, (current) => {
        if (current.kind !== 'agent' || !current.babysit) return current
        const { held: _held, stoppedAt: _stoppedAt, ...watch } = current.babysit
        return { ...current, babysit: { ...watch, state: extendBabysit(watch.state, settings.babysitBudget) } }
      })
      pollBabysitSoon(pane.taskId)
    },
    [patchPane, pollBabysitSoon, settings.babysitBudget]
  )

  /** `/babysit`, `/babysit #51` or `/babysit stop` in Chat. */
  const runBabysitCommand = useCallback(
    (command: NonNullable<ReturnType<typeof babysitCommand>>) => {
      const context = ensureChat()
      if (!context) return
      const { pane } = context
      if (command.kind === 'stop') {
        if (pane.babysit?.state.status === 'watching') stopBabysitIn(pane)
        else sayInChat(pane.id, 'This chat is not babysitting a pull request.')
        return
      }
      void startBabysit({ budget: settings.babysitBudget, push: true, reply: false, ...(command.pr !== undefined ? { pr: command.pr } : {}) }).then(
        (refused) => {
          if (refused) sayInChat(pane.id, refused)
        }
      )
    },
    [ensureChat, startBabysit, stopBabysitIn, sayInChat, settings.babysitBudget]
  )

  return {
    babysit,
    pollBabysitSoon,
    watchedPanes,
    changesPane,
    startRepositoryWatch,
    startBabysit,
    stopBabysitIn,
    keepBabysitting,
    runBabysitCommand
  }
}
