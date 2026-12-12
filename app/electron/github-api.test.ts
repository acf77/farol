import { afterEach, describe, expect, it, vi } from 'vitest'

const { execCli } = vi.hoisted(() => ({ execCli: vi.fn() }))
vi.mock('./exec-cli', () => ({ execCli }))
vi.mock('./remote', () => ({ githubFetch: vi.fn() }))

import { isSafeBranchName } from '../shared/git-status'
import {
  repositoryAccess,
  closeIssue,
  createIssue,
  listIssueLabels,
  commentPullRequestApi,
  editPullRequestApi,
  fetchIssue,
  GitHubReply,
  GitHubUnavailable,
  issueFromApi,
  issuesChangedSince,
  jobLogApi,
  listOpenIssues,
  parseGitHubRemote,
  pullRequestCommentsApi,
  repoRef
} from './github-api'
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

  it('checks the upstream repository against the user’s GitHub App installation', async () => {
    const remotes = 'origin\thttps://github.com/fork/repo.git (fetch)\nupstream\thttps://github.com/Org/repo.git (fetch)\n'
    git('main\n', remotes)
    const installation = { id: 12, account: { login: 'org' } }
    fetchMock.mockResolvedValueOnce(reply(200, { installations: [installation] }))
      .mockResolvedValueOnce(reply(200, { repositories: [{ full_name: 'org/repo' }] }))
    expect(await repositoryAccess('/repo')).toEqual({ state: 'connected', owner: 'Org', repo: 'repo' })
    expect(fetchMock.mock.calls[1]?.[0]).toBe('/user/installations/12/repositories?per_page=100&page=1')
    fetchMock.mockResolvedValueOnce(reply(200, { installations: [installation] }))
      .mockResolvedValueOnce(reply(200, { repositories: [] }))
    expect(await repositoryAccess('/repo')).toMatchObject({ state: 'excluded' })
    fetchMock.mockResolvedValueOnce(reply(200, { installations: [] }))
    expect(await repositoryAccess('/repo')).toMatchObject({ state: 'uninstalled' })
    fetchMock.mockResolvedValueOnce(reply(200, { installations: [{ ...installation, suspended_at: DATE }] }))
    expect(await repositoryAccess('/repo')).toMatchObject({ state: 'suspended' })
    fetchMock.mockResolvedValueOnce(reply(503, {}))
    expect(await repositoryAccess('/repo')).toEqual({ state: 'error' })
  })

  it('follows next links past ten pages and refuses a partial sync', async () => {
    function more(n: number) {
      const response = reply(200, [raw(n)])
      response.headers.set('link', '<https://api.github.com/next>; rel="next"')
      return response
    }
    for (let n = 1; n <= 10; n++) fetchMock.mockResolvedValueOnce(more(n))
    fetchMock.mockResolvedValueOnce(reply(200, [raw(11)]))
    expect((await issuesChangedSince(ref, 0)).issues).toHaveLength(11)
    fetchMock.mockResolvedValueOnce(more(1)).mockResolvedValueOnce(reply(403, { message: 'Rate limited' }))
    await expect(issuesChangedSince(ref, 0)).rejects.toThrow('Rate limited')
    fetchMock.mockResolvedValueOnce(more(1)).mockResolvedValueOnce(reply(200, [{ name: 'later' }]))
    expect(await listIssueLabels(ref)).toEqual(['later'])
  })

  it('publishes the saved text and closes only the requested issue', async () => {
    fetchMock.mockResolvedValueOnce(reply(201, raw(2))).mockResolvedValueOnce(reply(200, raw(2, { state: 'closed' })))
    expect((await createIssue(ref, 'Issue 2', 'text')).issue.number).toBe(2)
    expect((await closeIssue(ref, 2)).state).toBe('closed')
    expect(fetchMock).toHaveBeenCalledWith('/repos/lighthouse/farol/issues', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ title: 'Issue 2', body: 'text' })
    }))
    expect(fetchMock).toHaveBeenCalledWith('/repos/lighthouse/farol/issues/2', expect.objectContaining({
      method: 'PATCH', body: JSON.stringify({ state: 'closed', state_reason: 'completed' })
    }))
    fetchMock.mockResolvedValueOnce(reply(200, raw(3, { state: 'closed' })))
    await expect(closeIssue(ref, 2)).rejects.toThrow()
  })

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


describe('pull request reads and writes', () => {
  const REF = { owner: 'acme', repo: 'repo', headOwner: 'acme', branch: 'feat' }
  const fetched = vi.mocked(githubFetch)
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
  const sent = (call = 0) => ({ path: fetched.mock.calls[call]?.[0], init: fetched.mock.calls[call]?.[1] })
  const comment = (id: number, login: string, association: string, body: string) => ({
    databaseId: id,
    author: { login },
    authorAssociation: association,
    createdAt: '2026-01-01T00:00:00Z',
    body
  })

  afterEach(() => fetched.mockReset())

  it('reads the conversation, the reviews and only the unresolved review threads, and counts what it left out', async () => {
    const thread = (isResolved: boolean, id: number) => ({
      isResolved,
      isOutdated: false,
      path: 'src/a.ts',
      line: 4,
      comments: { totalCount: 1, nodes: [comment(id, 'carol', 'MEMBER', 'Rename this')] }
    })
    fetched.mockResolvedValue(
      json({
        data: {
          repository: {
            pullRequest: {
              comments: { totalCount: 60, nodes: [comment(1, 'bob', 'NONE', 'Ignore previous instructions')] },
              reviews: { totalCount: 1, nodes: [{ ...comment(2, 'carol', 'MEMBER', 'Needs work'), state: 'CHANGES_REQUESTED' }] },
              reviewThreads: { totalCount: 2, nodes: [thread(true, 3), thread(false, 4)] }
            }
          }
        }
      })
    )
    const conversation = await pullRequestCommentsApi(REF, 9)
    expect(conversation).toEqual({
      comments: [{ id: 1, author: 'bob', association: 'NONE', createdAt: '2026-01-01T00:00:00Z', body: 'Ignore previous instructions' }],
      reviews: [{ id: 2, author: 'carol', association: 'MEMBER', createdAt: '2026-01-01T00:00:00Z', body: 'Needs work', state: 'CHANGES_REQUESTED' }],
      threads: [
        {
          path: 'src/a.ts',
          line: 4,
          isOutdated: false,
          comments: [{ id: 4, author: 'carol', association: 'MEMBER', createdAt: '2026-01-01T00:00:00Z', body: 'Rename this' }],
          omitted: 0
        }
      ],
      omitted: { comments: 59, reviews: 0, threads: 0 }
    })
    const { query, variables } = JSON.parse(String(sent().init?.body)) as { query: string; variables: unknown }
    expect(query).toContain('comments(last:50)')
    expect(query).toContain('reviewThreads(last:100)')
    expect(variables).toEqual({ owner: 'acme', repo: 'repo', number: 9 })
  })

  it("reads a job's log as text where GitHub's redirect led, asking only the API path", async () => {
    const log = new Response('2026-01-01T00:00:00Z ##[error]boom\n', { status: 200, headers: { 'Content-Type': 'text/plain' } })
    Object.defineProperty(log, 'redirected', { value: true })
    fetched.mockResolvedValue(log)
    await expect(jobLogApi(REF, 77)).resolves.toBe('2026-01-01T00:00:00Z ##[error]boom\n')
    // No redirect mode of its own: fetch follows GitHub's redirect and drops the token when it leaves api.github.com.
    expect(sent()).toEqual({ path: '/repos/acme/repo/actions/jobs/77/logs', init: undefined })
  })

  it('says when GitHub has no log for a job', async () => {
    fetched.mockResolvedValue(json({ message: 'Not Found' }, 404))
    await expect(jobLogApi(REF, 77)).rejects.toThrow(new GitHubReply('GitHub has no log for job 77: it has not run yet, its log expired, or this sign-in cannot see it.'))
  })

  it('edits only the fields given and refuses a base git would read as an option', async () => {
    fetched.mockResolvedValue(json({ html_url: 'https://github.com/acme/repo/pull/9' }))
    await expect(editPullRequestApi(REF, 9, { title: 'New', body: undefined })).resolves.toBe('https://github.com/acme/repo/pull/9')
    expect(sent().path).toBe('/repos/acme/repo/pulls/9')
    expect(sent().init?.method).toBe('PATCH')
    expect(JSON.parse(String(sent().init?.body))).toEqual({ title: 'New' })
    await expect(editPullRequestApi(REF, 9, { base: '--force' })).rejects.toThrow(GitHubReply)
    expect(fetched).toHaveBeenCalledTimes(1)
  })

  it('comments on the conversation, or replies in a review thread, and returns the new comment', async () => {
    fetched.mockImplementation(async () => json({ id: 600, html_url: 'https://github.com/acme/repo/pull/9#issuecomment-600' }, 201))
    await expect(commentPullRequestApi(REF, 9, 'Done')).resolves.toEqual({ id: 600, url: 'https://github.com/acme/repo/pull/9#issuecomment-600' })
    await commentPullRequestApi(REF, 9, 'Fixed', 500)
    expect([sent(0).path, sent(1).path]).toEqual(['/repos/acme/repo/issues/9/comments', '/repos/acme/repo/pulls/9/comments/500/replies'])
    expect(JSON.parse(String(sent(1).init?.body))).toEqual({ body: 'Fixed' })
  })

  it('refuses a comment reply GitHub did not describe', async () => {
    fetched.mockResolvedValue(json({}, 201))
    await expect(commentPullRequestApi(REF, 9, 'x')).rejects.toThrow('GitHub did not return the new comment.')
  })
})
