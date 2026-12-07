import { afterEach, describe, expect, it, vi } from 'vitest'

const { execCli } = vi.hoisted(() => ({ execCli: vi.fn() }))
vi.mock('./exec-cli', () => ({ execCli }))
vi.mock('./remote', () => ({ githubFetch: vi.fn() }))

import { isSafeBranchName } from '../shared/git-status'
import { fetchIssue, GitHubUnavailable, issueFromApi, issuesChangedSince, listOpenIssues, parseGitHubRemote, repoRef } from './github-api'
import { githubFetch } from './remote'

const ok = (out: string) => ({ code: 0, out, err: '' })

/** `git rev-parse` prints `branch`; `git remote -v` prints `remotes`. */
function git(branch: string, remotes: string, config: Record<string, string> = {}): void {
  execCli.mockImplementation(async (_bin: string, _cwd: string, args: string[]) => {
    if (args[0] === 'rev-parse') return ok(branch)
    if (args[0] === 'config') return ok(config[args[2] ?? ''] ?? '')
    return ok(remotes)
  })
}

afterEach(() => execCli.mockReset())

describe('parseGitHubRemote', () => {
  it.each([
    'https://github.com/acme/repo.git',
    'https://github.com/acme/repo',
    'https://github.com/acme/repo/',
    'https://x-access-token:tok@github.com/acme/repo.git',
    'git@github.com:acme/repo.git',
    'ssh://git@github.com/acme/repo.git'
  ])('reads the owner and repository from %s', (url) => {
    expect(parseGitHubRemote(url)).toEqual({ owner: 'acme', repo: 'repo' })
  })

  it.each([
    'https://gitlab.com/acme/repo.git',
    'git@bitbucket.org:acme/repo.git',
    'https://github.com/acme',
    'https://github.com/acme/repo/extra',
    'https://github.com/../repo.git',
    'https://github.com/acme/..',
    'https://github.com/ac me/repo',
    '/srv/git/repo.git',
    ''
  ])('has no repository in %s', (url) => {
    expect(parseGitHubRemote(url)).toBeNull()
  })

  it('keeps the dots, dashes and underscores GitHub allows in names', () => {
    expect(parseGitHubRemote('git@github.com:my-org/my_repo.js.git')).toEqual({ owner: 'my-org', repo: 'my_repo.js' })
  })
})

describe('isSafeBranchName', () => {
  it('accepts ordinary branch names and refuses anything git could read as an option or a range', () => {
    expect(['main', 'feat/x', 'release-1.2', 'user/fix_thing'].every(isSafeBranchName)).toBe(true)
    expect(['', '-x', '--output=/tmp/x', 'a..b', 'a b', '/etc', 'a;b', 'a:b', '+main', 'main:other'].some(isSafeBranchName)).toBe(false)
  })
})

describe('repoRef', () => {
  it('takes the branch and the origin repository', async () => {
    git('feat/x\n', 'origin\thttps://github.com/acme/repo.git (fetch)\norigin\thttps://github.com/acme/repo.git (push)\n')
    await expect(repoRef('/repo')).resolves.toEqual({ owner: 'acme', repo: 'repo', headOwner: 'acme', branch: 'feat/x' })
  })

  it('uses the only remote when it is not called origin', async () => {
    git('main\n', 'github\tgit@github.com:acme/repo.git (fetch)\n')
    await expect(repoRef('/repo')).resolves.toMatchObject({ owner: 'acme', repo: 'repo', branch: 'main' })
  })

  it('sends pull requests to the upstream repository of a fork', async () => {
    git('feat/x\n', 'origin\thttps://github.com/me/repo.git (fetch)\nupstream\thttps://github.com/acme/repo.git (fetch)\n')
    await expect(repoRef('/repo')).resolves.toEqual({ owner: 'acme', repo: 'repo', headOwner: 'me', branch: 'feat/x' })
  })

  it('names the remote and branch a push goes to when they differ from the local ones', async () => {
    git(
      'feature\n',
      'origin\thttps://github.com/me/repo.git (fetch)\nreview\thttps://github.com/alice/repo.git (fetch)\n',
      { 'branch.feature.remote': 'review', 'branch.feature.merge': 'refs/heads/alice-feature' }
    )
    await expect(repoRef('/repo')).resolves.toMatchObject({ headOwner: 'alice', branch: 'alice-feature' })
  })

  it('reports no branch on a detached HEAD', async () => {
    git('HEAD\n', 'origin\thttps://github.com/acme/repo.git (fetch)\n')
    await expect(repoRef('/repo')).resolves.toMatchObject({ branch: '' })
  })

  it('is unavailable without a github.com remote', async () => {
    git('main\n', 'origin\thttps://gitlab.com/acme/repo.git (fetch)\n')
    await expect(repoRef('/repo')).rejects.toBeInstanceOf(GitHubUnavailable)
    git('main\n', '')
    await expect(repoRef('/repo')).rejects.toBeInstanceOf(GitHubUnavailable)
  })
})

describe('issues', () => {
  const ref = { owner: 'lighthouse', repo: 'farol' }
  const fetchMock = vi.mocked(githubFetch)
  const DATE = 'Sun, 06 Dec 2026 12:00:00 GMT'
  const reply = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', date: DATE } })
  const raw = (number: number, over: Record<string, unknown> = {}) => ({
    number,
    title: `Issue ${number}`,
    body: 'text',
    html_url: `https://github.com/lighthouse/farol/issues/${number}`,
    state: 'open',
    labels: [{ name: 'bug' }],
    created_at: '2026-12-01T00:00:00Z',
    updated_at: '2026-12-02T00:00:00Z',
    closed_at: null,
    ...over
  })

  afterEach(() => fetchMock.mockReset())

  it('reads an issue, and drops pull requests and issues that answer from another repository', () => {
    expect(issueFromApi(raw(5), ref)).toEqual({
      number: 5,
      title: 'Issue 5',
      body: 'text',
      url: 'https://github.com/lighthouse/farol/issues/5',
      state: 'open',
      labels: ['bug'],
      createdAt: Date.parse('2026-12-01T00:00:00Z'),
      updatedAt: Date.parse('2026-12-02T00:00:00Z')
    })
    expect(issueFromApi(raw(5, { pull_request: {} }), ref)).toBeNull()
    expect(issueFromApi(raw(5, { html_url: 'https://github.com/elsewhere/farol/issues/5' }), ref)).toBeNull()
    expect(issueFromApi(raw(5, { state: 'closed', closed_at: '2026-12-03T00:00:00Z' }), ref)?.closedAt).toBe(Date.parse('2026-12-03T00:00:00Z'))
  })

  it('lists my open issues page by page, with GitHub’s clock', async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url === '/user') return reply(200, { login: 'octo' })
      const page = Number(new URL(url, 'https://api.github.com').searchParams.get('page'))
      return reply(200, page === 1 ? Array.from({ length: 100 }, (_, i) => raw(i + 1)) : [raw(101), raw(102, { pull_request: {} })])
    })
    const { issues, serverTime } = await listOpenIssues(ref, { scope: 'mine', label: 'good first issue' })
    expect(issues).toHaveLength(101)
    expect(serverTime).toBe(Date.parse(DATE))
    const first = new URL(fetchMock.mock.calls.find(([u]) => String(u).includes('/issues'))![0] as string, 'https://api.github.com')
    expect(first.pathname).toBe('/repos/lighthouse/farol/issues')
    expect(Object.fromEntries(first.searchParams)).toMatchObject({ state: 'open', assignee: 'octo', labels: 'good first issue', per_page: '100', page: '1' })
  })

  it('asks for everything changed since the last sync, open or closed', async () => {
    fetchMock.mockResolvedValue(reply(200, [raw(3, { state: 'closed' })]))
    const { issues } = await issuesChangedSince(ref, Date.parse('2026-12-05T10:00:00Z'))
    expect(issues.map((i) => i.state)).toEqual(['closed'])
    const asked = new URL(fetchMock.mock.calls[0]![0] as string, 'https://api.github.com').searchParams
    expect(asked.get('state')).toBe('all')
    expect(asked.get('since')).toBe('2026-12-05T10:00:00.000Z')
  })

  it('calls an issue gone when GitHub deleted it or it moved, but not when the repository is out of reach', async () => {
    fetchMock.mockResolvedValueOnce(reply(410, { message: 'This issue was deleted' }))
    expect((await fetchIssue(ref, 1)).issue).toBe('gone')
    fetchMock.mockResolvedValueOnce(reply(200, raw(1, { html_url: 'https://github.com/other/place/issues/7' })))
    expect((await fetchIssue(ref, 1)).issue).toBe('gone')
    fetchMock.mockResolvedValueOnce(reply(404, { message: 'Not Found' })).mockResolvedValueOnce(reply(200, { full_name: 'lighthouse/farol' }))
    expect((await fetchIssue(ref, 1)).issue).toBe('gone')
    fetchMock.mockResolvedValueOnce(reply(404, { message: 'Not Found' })).mockResolvedValueOnce(reply(404, { message: 'Not Found' }))
    await expect(fetchIssue(ref, 1)).rejects.toThrow('GitHub could not find lighthouse/farol, or this sign-in has no access to it.')
  })
})

