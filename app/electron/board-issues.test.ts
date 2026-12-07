import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'fs/promises'
import os from 'os'
import path from 'path'

vi.mock('./remote', () => ({ githubFetch: vi.fn() }))
vi.mock('./exec-cli', () => ({ execCli: vi.fn() }))

import type { GitHubIssue, IssueRepo } from '../shared/board-issues'
import { GitHubSignInRequired } from '../shared/remote'
import { createBoardStore } from './board'
import { createIssueService, NoGitHubRemote, type IssueApi } from './board-issues'
import { GitHubReply } from './github-api'

const repo: IssueRepo = { owner: 'lighthouse', repo: 'farol' }
let dir: string
let checkout: string

function issue(number: number, over: Partial<GitHubIssue> = {}): GitHubIssue {
  return {
    number,
    title: `Issue ${number}`,
    body: '',
    url: `https://github.com/lighthouse/farol/issues/${number}`,
    state: 'open',
    labels: [],
    createdAt: 0,
    updatedAt: 0,
    ...over
  }
}

/** GitHub as a map of issues; `gone` issues answer 410. */
function fakeGitHub(issues: Map<number, GitHubIssue>, clock = { now: 5_000 }): IssueApi & { calls: string[] } {
  const calls: string[] = []
  return {
    calls,
    repoOf: async () => repo,
    listOpen: async (_repo, filter) => {
      calls.push(`list ${filter.scope}`)
      return { issues: [...issues.values()].filter((i) => i.state === 'open'), serverTime: clock.now }
    },
    labels: async () => ['bug'],
    changedSince: async (_repo, since) => {
      calls.push(`since ${since}`)
      return { issues: [...issues.values()].filter((i) => i.updatedAt >= since), serverTime: clock.now }
    },
    fetch: async (_repo, number) => {
      calls.push(`fetch ${number}`)
      return { issue: issues.get(number) ?? 'gone', serverTime: clock.now }
    }
  }
}

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'farol-issues-'))
  checkout = path.join(dir, 'repo')
})

afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

const storeHere = () => createBoardStore(() => dir, async (c) => c)

describe('createIssueService', () => {
  it('lists open issues with the labels and the board’s last sync', async () => {
    const github = fakeGitHub(new Map([[1, issue(1)], [2, issue(2, { state: 'closed' })]]))
    const list = await createIssueService(storeHere(), github).list(checkout, { scope: 'mine' })
    expect(list).toEqual({ ok: true, repo, issues: [issue(1)], labels: ['bug'] })
  })

  it('imports chosen issues read fresh from GitHub, leaving out closed and vanished ones', async () => {
    const store = storeHere()
    const github = fakeGitHub(new Map([[1, issue(1, { title: 'Fresh title' })], [2, issue(2, { state: 'closed' })]]))
    const result = await createIssueService(store, github).import(checkout, [1, 2, 3, 1])
    expect(result).toEqual({ ok: true, changes: [{ kind: 'add', id: 'T-1', column: 'backlog' }] })
    expect(github.calls).toEqual(['fetch 1', 'fetch 2', 'fetch 3'])
    const { board } = await store.load(checkout)
    expect(board.tickets.map((t) => [t.title, t.issue?.number])).toEqual([['Fresh title', 1]])
    expect(board.github).toEqual({ ...repo, syncedAt: 5_000 })
  })

  it('syncs only what changed since the last sync, and moves the clock on', async () => {
    const store = storeHere()
    const issues = new Map([[1, issue(1, { updatedAt: 1_000 })]])
    const clock = { now: 5_000 }
    const github = fakeGitHub(issues, clock)
    const service = createIssueService(store, github)
    await service.import(checkout, [1])

    issues.set(1, issue(1, { state: 'closed', updatedAt: 6_000, closedAt: 6_000 }))
    clock.now = 7_000
    expect(await service.sync(checkout)).toEqual({ ok: true, changes: [{ kind: 'move', id: 'T-1', column: 'done' }] })
    expect(github.calls.at(-1)).toBe('since 5000')
    expect((await store.load(checkout)).board.github?.syncedAt).toBe(7_000)

    await service.sync(checkout)
    expect(github.calls.at(-1)).toBe('since 7000')
  })

  it('asks GitHub nothing for a board with no linked tickets', async () => {
    const github = fakeGitHub(new Map())
    expect(await createIssueService(storeHere(), github).sync(checkout)).toEqual({ ok: true, changes: [] })
    expect(github.calls).toEqual([])
  })

  it('unlinks a ticket whose issue GitHub no longer has, when it is read again', async () => {
    const store = storeHere()
    const issues = new Map([[9, issue(9)]])
    const service = createIssueService(store, fakeGitHub(issues))
    await service.import(checkout, [9])
    issues.delete(9)
    expect(await service.refresh(checkout, 'T-1')).toEqual({ ok: true, changes: [{ kind: 'update', id: 'T-1' }] })
    const ticket = (await store.load(checkout)).board.tickets[0]!
    expect(ticket).toMatchObject({ title: 'Issue 9', lostIssue: 9 })
    expect(ticket.issue).toBeUndefined()
  })

  it('says why GitHub could not be asked, in words safe to show', async () => {
    const github = fakeGitHub(new Map())
    const failing = (error: Error): IssueApi => ({ ...github, repoOf: async () => Promise.reject(error) })
    const list = (error: Error) => createIssueService(storeHere(), failing(error)).list(checkout, { scope: 'all' })
    expect(await list(new GitHubSignInRequired())).toEqual({ ok: false, reason: 'signedOut', message: 'Sign in with GitHub to import issues.' })
    expect(await list(new NoGitHubRemote('x'))).toEqual({ ok: false, reason: 'noRemote', message: 'This repository has no github.com remote.' })
    expect(await list(new GitHubReply('API rate limit exceeded'))).toEqual({ ok: false, reason: 'error', message: 'API rate limit exceeded' })
    expect(await list(new Error('ENOENT /home/me/secret'))).toEqual({ ok: false, reason: 'error', message: 'Could not read issues from GitHub.' })
  })
})
