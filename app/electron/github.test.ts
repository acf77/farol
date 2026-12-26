import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GITHUB_SIGN_IN_REQUIRED, GitHubSignInRequired } from '../shared/remote'

const { execCli, githubFetch, githubToken } = vi.hoisted(() => ({
  execCli: vi.fn(),
  githubFetch: vi.fn(),
  githubToken: vi.fn()
}))
vi.mock('electron', () => ({ app: { getAppPath: () => '/mock/app' } }))
vi.mock('./exec-cli', () => ({ execCli }))
vi.mock('./remote', () => ({ githubFetch, githubToken }))
vi.mock('./git-credential-broker', async (original) => ({
  ...(await original<typeof import('./git-credential-broker')>()),
  grantCredential: async () => ({ socket: '/mock/cred.sock', nonce: 'one-use' })
}))

import {
  commentOnPullRequest,
  createPullRequest,
  editPullRequest,
  githubGitEnv,
  githubInfo,
  mergePullRequest,
  noPullRequestMessage,
  jobLog,
  normalizeCheckState,
  openPullRequest,
  parseStatusCheckRollup,
  repositoryPrs, selectedPr, mergeSelected,
  issueDetail,
  openIssues,
  openPullRequests,
  pullRequestByNumber,
  pullRequestComments
} from './github'

type Cli = { code: number; out: string; err: string }

const ok = (out = ''): Cli => ({ code: 0, out, err: '' })
const fail = (err: string): Cli => ({ code: 1, out: '', err })
const reply = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status })

const ORIGIN = 'origin\thttps://github.com/acme/repo.git (fetch)\norigin\thttps://github.com/acme/repo.git (push)\n'
/** What `git remote -v` prints; a test swaps it to change the repository. */
let remotes = ORIGIN
/** What `git log` prints for the commits ahead of the base. */
let commitLog = ''
/** The gh CLI's answers by its first two arguments; a missing entry is "command not found". */
let gh: Record<string, Cli> = {}
/** The pull requests GraphQL finds for the branch, and the one it shows. */
let found: unknown[] = []
let view: unknown
/** REST answers by `METHOD /path`. */
let rest = new Map<string, (init?: RequestInit) => Response>()

const GH_READY = { '--version': ok('gh version 2'), 'auth status': ok('Logged in') }

const checkRun = (name: string, status: string, conclusion: string | null, isRequired = true) => ({
  __typename: 'CheckRun',
  name,
  status,
  conclusion,
  isRequired
})

const pullRequest = (extra: object = {}, checks: object[] = []) => ({
  number: 9,
  state: 'OPEN',
  mergeable: 'MERGEABLE',
  ...extra,
  commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: checks } } } }] }
})

const bodyOf = (init?: RequestInit): unknown => JSON.parse(String(init?.body))

/** The clock only moves forward, so the gh readiness one test caches has expired by the next. */
let clock = Date.parse('2026-01-01T00:00:00Z')

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  clock += 10 * 60_000
  vi.setSystemTime(clock)
  remotes = ORIGIN
  commitLog = ''
  gh = {}
  found = [{ number: 9, headRepositoryOwner: { login: 'acme' } }]
  view = pullRequest()
  rest = new Map()
  execCli.mockImplementation(async (bin: string, _cwd: string, args: string[]): Promise<Cli> => {
    if (bin === 'gh') return gh[args.slice(0, 2).join(' ')] ?? fail('gh: command not found')
    if (args[0] === 'rev-parse') return ok('feat/x\n')
    if (args[0] === 'remote') return ok(remotes)
    return ok(commitLog)
  })
  githubFetch.mockImplementation(async (path: string, init?: RequestInit) => {
    if (path === '/graphql') {
      const { query } = bodyOf(init) as { query: string }
      const repository = query.includes('pullRequests(') ? { pullRequests: { nodes: found } } : { pullRequest: view }
      return reply({ data: { repository } })
    }
    return rest.get(`${init?.method ?? 'GET'} ${path}`)?.(init) ?? reply({ message: 'Not Found' }, 404)
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  execCli.mockReset()
  githubFetch.mockReset()
  githubToken.mockReset()
})

const ghCalls = () => execCli.mock.calls.filter(([bin]) => bin === 'gh')

describe('githubGitEnv', () => {
  it('has nothing to add without a token', async () => {
    githubToken.mockResolvedValue(null)
    await expect(githubGitEnv()).resolves.toBeUndefined()
  })

  it('registers a credential helper for github.com and keeps the token out of the environment', async () => {
    vi.stubEnv('GIT_CONFIG_COUNT', '')
    githubToken.mockResolvedValue('tok')
    const env = await githubGitEnv()
    expect(env?.GIT_CONFIG_KEY_0).toBe('credential.https://github.com.helper')
    // An empty helper first clears the chain, so no other helper is handed the login to store.
    expect(env?.GIT_CONFIG_VALUE_0).toBe('')
    expect(env?.GIT_CONFIG_KEY_1).toBe('credential.https://github.com.helper')
    expect(env?.GIT_CONFIG_VALUE_1).toMatch(/^!/)
    expect(env?.GIT_CONFIG_VALUE_1).toContain('git-credential.js')
    expect(env?.GIT_CONFIG_VALUE_1).not.toContain('tok')
    expect(env?.GIT_CONFIG_VALUE_1).not.toMatch(/Authorization/i)
    expect(env).toMatchObject({
      GIT_TERMINAL_PROMPT: '0',
      ELECTRON_RUN_AS_NODE: '1',
      GIT_CONFIG_COUNT: '2',
      FAROL_GIT_CREDENTIAL_SOCKET: '/mock/cred.sock',
      FAROL_GIT_CREDENTIAL_NONCE: 'one-use'
    })
    expect(Object.values(env ?? {})).not.toContain('tok')
  })

  it('goes after the git configuration the environment already holds', async () => {
    vi.stubEnv('GIT_CONFIG_COUNT', '2')
    githubToken.mockResolvedValue('tok')
    await expect(githubGitEnv()).resolves.toMatchObject({
      GIT_CONFIG_COUNT: '4',
      GIT_CONFIG_KEY_2: 'credential.https://github.com.helper',
      GIT_CONFIG_VALUE_2: '',
      GIT_CONFIG_KEY_3: 'credential.https://github.com.helper'
    })
  })
})

describe('noPullRequestMessage', () => {
  it('detects gh\'s empty-branch wording', () => {
    expect(noPullRequestMessage('no pull requests found for branch "feat/x"')).toBe(true)
    expect(noPullRequestMessage('HTTP 401')).toBe(false)
  })
})

describe('normalizeCheckState', () => {
  it('maps pending, passed, failed, skipped, and neutral outcomes', () => {
    expect(normalizeCheckState({ status: 'IN_PROGRESS' })).toBe('pending')
    expect(normalizeCheckState({ status: 'COMPLETED', conclusion: 'SUCCESS' })).toBe('passed')
    expect(normalizeCheckState({ status: 'COMPLETED', conclusion: 'FAILURE' })).toBe('failed')
    expect(normalizeCheckState({ status: 'COMPLETED', conclusion: 'SKIPPED' })).toBe('skipped')
    expect(normalizeCheckState({ status: 'COMPLETED', conclusion: 'NEUTRAL' })).toBe('neutral')
    expect(normalizeCheckState({ state: 'SUCCESS' })).toBe('passed')
    expect(normalizeCheckState({ state: 'PENDING' })).toBe('pending')
  })
})

describe('parseStatusCheckRollup', () => {
  it('parses check runs and status contexts', () => {
    expect(
      parseStatusCheckRollup(
        [
          {
            name: 'build',
            status: 'COMPLETED',
            conclusion: 'SUCCESS',
            detailsUrl: 'https://example.com/build'
          },
          {
            context: 'lint',
            state: 'FAILURE',
            targetUrl: 'https://example.com/lint'
          },
          { name: 'build', status: 'COMPLETED', conclusion: 'FAILURE' }
        ],
        new Set(['lint'])
      )
    ).toEqual([
      { name: 'build', state: 'passed', url: 'https://example.com/build' },
      { name: 'lint', state: 'failed', required: true, url: 'https://example.com/lint' }
    ])
  })

  it('treats a missing rollup as no checks', () => {
    expect(parseStatusCheckRollup(null)).toEqual([])
    expect(parseStatusCheckRollup(undefined)).toEqual([])
  })
})

describe('githubInfo through the API', () => {
  it('returns the branch PR with its checks, which of them are required, and draft state', async () => {
    view = pullRequest(
      { title: ' Add subagents ', mergeable: 'CONFLICTING', baseRefName: 'staging', url: 'https://github.com/acme/repo/pull/9', isDraft: true },
      [
        checkRun('build', 'COMPLETED', 'SUCCESS'),
        checkRun('test', 'IN_PROGRESS', null),
        { __typename: 'StatusContext', context: 'lint', state: 'SUCCESS', isRequired: false }
      ]
    )
    await expect(githubInfo('/repo')).resolves.toEqual({
      available: true,
      prs: [
        {
          number: 9,
          title: 'Add subagents',
          hasConflicts: true,
          isDraft: true,
          base: 'staging',
          url: 'https://github.com/acme/repo/pull/9',
          checks: {
            state: 'pending',
            pending: 1,
            passed: 2,
            failed: 0,
            skipped: 0,
            neutral: 0,
            checks: [
              { name: 'build', state: 'passed', required: true },
              { name: 'test', state: 'pending', required: true },
              { name: 'lint', state: 'passed' }
            ]
          }
        }
      ]
    })
    expect(ghCalls()).toHaveLength(0)
  })

  it('counts every check as required when branch protection requires none', async () => {
    view = pullRequest({}, [checkRun('build', 'COMPLETED', 'FAILURE', false)])
    await expect(githubInfo('/repo')).resolves.toMatchObject({ prs: [{ checks: { state: 'failed' } }] })
  })

  it('treats a branch with no pull request as available with an empty list', async () => {
    found = []
    await expect(githubInfo('/repo')).resolves.toEqual({ available: true, prs: [] })
  })

  it.each([
    ['a pull request list that is not a list', () => { found = 'oops' as unknown as unknown[] }],
    ['a pull request without a number', () => { found = [{ headRepositoryOwner: { login: 'acme' } }] }],
    ['a view without commits', () => { view = { number: 9, state: 'OPEN' } }]
  ])('reports a fixed message for %s, never a raw error', async (_name, shape) => {
    shape()
    const info = await githubInfo('/repo')
    expect(info).toMatchObject({ available: false, message: 'GitHub sent a reply Farol could not read.' })
  })

  it('ignores a pull request from someone else\'s branch of the same name', async () => {
    found = [{ number: 5, headRepositoryOwner: { login: 'someone-else' } }]
    await expect(githubInfo('/repo')).resolves.toEqual({ available: true, prs: [] })
  })

  it.each(['MERGED', 'CLOSED'])('treats a %s pull request as no pull request', async (state) => {
    view = pullRequest({ state })
    await expect(githubInfo('/repo')).resolves.toEqual({ available: true, prs: [] })
  })

  it('omits a non-http url', async () => {
    view = pullRequest({ url: 'javascript:alert(1)' })
    const info = await githubInfo('/repo')
    expect(info.prs[0]).not.toHaveProperty('url')
  })

  it('looks for pull requests in the upstream repository when the clone is a fork', async () => {
    remotes = 'origin\thttps://github.com/me/repo.git (fetch)\nupstream\tgit@github.com:acme/repo.git (fetch)\n'
    found = [{ number: 9, headRepositoryOwner: { login: 'me' } }]
    await expect(githubInfo('/repo')).resolves.toMatchObject({ prs: [{ number: 9 }] })
    const [, init] = githubFetch.mock.calls[0]!
    expect(bodyOf(init)).toMatchObject({ variables: { owner: 'acme', repo: 'repo', head: 'feat/x' } })
  })

  it('reports GitHub\'s own error without asking gh', async () => {
    githubFetch.mockResolvedValue(reply({ message: 'Bad credentials' }, 502))
    gh = { ...GH_READY }
    await expect(githubInfo('/repo')).resolves.toEqual({ available: false, message: 'Bad credentials', prs: [] })
    expect(ghCalls()).toHaveLength(0)
  })
})

describe('an unexpected failure', () => {
  it('is not shown, only a fixed message is', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    githubFetch.mockResolvedValue(undefined)
    const info = await githubInfo('/repo')
    expect(info.available).toBe(false)
    expect(info.message).toBe('Could not complete the GitHub request.')
    expect(log).toHaveBeenCalled()
    log.mockRestore()
  })
})

describe('githubInfo without the API', () => {
  it('asks the user to sign in when there is no token and gh cannot help', async () => {
    githubFetch.mockRejectedValue(new GitHubSignInRequired())
    await expect(githubInfo('/repo')).resolves.toEqual({
      available: false,
      signInRequired: true,
      message: GITHUB_SIGN_IN_REQUIRED,
      prs: []
    })
  })

  it('has nothing to ask when the repository has no github.com remote', async () => {
    remotes = 'origin\thttps://gitlab.com/acme/repo.git (fetch)\n'
    await expect(githubInfo('/repo')).resolves.toEqual({
      available: false,
      message: 'This repository has no github.com remote.',
      prs: []
    })
    expect(githubFetch).not.toHaveBeenCalled()
  })

  it('falls back to gh when there is no token', async () => {
    githubFetch.mockRejectedValue(new GitHubSignInRequired())
    gh = {
      ...GH_READY,
      'pr view': ok(
        JSON.stringify({
          number: 12,
          title: 'Fix the thing',
          mergeable: 'CONFLICTING',
          baseRefName: 'staging',
          url: 'https://github.com/acme/repo/pull/12',
          isDraft: true,
          statusCheckRollup: [
            { name: 'build', status: 'COMPLETED', conclusion: 'SUCCESS' },
            { name: 'test', status: 'IN_PROGRESS', conclusion: null }
          ]
        })
      ),
      'pr checks': ok('build\tpass\ntest\tpending\n')
    }
    await expect(githubInfo('/repo')).resolves.toEqual({
      available: true,
      prs: [
        {
          number: 12,
          title: 'Fix the thing',
          hasConflicts: true,
          isDraft: true,
          base: 'staging',
          url: 'https://github.com/acme/repo/pull/12',
          checks: {
            state: 'pending',
            pending: 1,
            passed: 1,
            failed: 0,
            skipped: 0,
            neutral: 0,
            checks: [
              { name: 'build', state: 'passed', required: true },
              { name: 'test', state: 'pending', required: true }
            ]
          }
        }
      ]
    })
  })

  it('falls back to gh when GitHub cannot be reached, and reads a branch with no PR', async () => {
    githubFetch.mockRejectedValue(new TypeError('fetch failed'))
    gh = { ...GH_READY, 'pr view': fail('no pull requests found for branch "feat/x"') }
    await expect(githubInfo('/repo')).resolves.toEqual({ available: true, prs: [] })
  })

  it.each(['MERGED', 'CLOSED'])('reads a %s pull request from gh as no pull request', async (state) => {
    githubFetch.mockRejectedValue(new GitHubSignInRequired())
    gh = { ...GH_READY, 'pr view': ok(JSON.stringify({ number: 3, state, baseRefName: 'main' })) }
    await expect(githubInfo('/repo')).resolves.toEqual({ available: true, prs: [] })
  })

  it('marks checks unavailable when gh omits statusCheckRollup', async () => {
    githubFetch.mockRejectedValue(new GitHubSignInRequired())
    gh = { ...GH_READY, 'pr view': ok(JSON.stringify({ number: 3, mergeable: 'MERGEABLE' })), 'pr checks': fail('HTTP 404') }
    await expect(githubInfo('/repo')).resolves.toMatchObject({
      available: true,
      prs: [{ number: 3, hasConflicts: false, checks: { state: 'unavailable', checks: [] } }]
    })
  })
})

describe('createPullRequest', () => {
  const created = () => reply({ number: 7, html_url: 'https://github.com/acme/repo/pull/7' }, 201)

  it('opens the PR from the commit and the default branch, and reports the new URL and state', async () => {
    commitLog = 'feat: add the thing\x1fIt does the thing.\x1e'
    rest.set('GET /repos/acme/repo', () => reply({ default_branch: 'main' }))
    let sent: unknown
    rest.set('POST /repos/acme/repo/pulls', (init) => {
      sent = bodyOf(init)
      return created()
    })
    view = pullRequest({ number: 7 })
    const result = await createPullRequest('/repo')
    expect(result).toMatchObject({ ok: true, message: 'Pull request created: https://github.com/acme/repo/pull/7' })
    expect(result.github?.prs[0]).toMatchObject({ number: 7 })
    expect(sent).toEqual({ title: 'feat: add the thing', body: 'It does the thing.', base: 'main', head: 'feat/x' })
  })

  it('names the branch and lists the commits when there are several', async () => {
    commitLog = 'first\x1f\x1esecond\x1f\x1e'
    rest.set('GET /repos/acme/repo', () => reply({ default_branch: 'main' }))
    let sent: unknown
    rest.set('POST /repos/acme/repo/pulls', (init) => {
      sent = bodyOf(init)
      return created()
    })
    await createPullRequest('/repo')
    expect(sent).toMatchObject({ title: 'Feat/x', body: '- first\n- second' })
  })

  it('targets a chosen base, title, and body', async () => {
    let sent: unknown
    rest.set('POST /repos/acme/repo/pulls', (init) => {
      sent = bodyOf(init)
      return created()
    })
    await createPullRequest('/repo', 'staging', 'My change', '## Summary\n\nDid the thing.')
    expect(sent).toEqual({ title: 'My change', body: '## Summary\n\nDid the thing.', base: 'staging', head: 'feat/x' })
  })

  it('opens from a fork with the owner in the head', async () => {
    remotes = 'origin\thttps://github.com/me/repo.git (fetch)\nupstream\thttps://github.com/acme/repo.git (fetch)\n'
    let sent: unknown
    rest.set('POST /repos/acme/repo/pulls', (init) => {
      sent = bodyOf(init)
      return created()
    })
    await createPullRequest('/repo', 'main', 'Title', 'Body')
    expect(sent).toMatchObject({ head: 'me:feat/x' })
  })

  it('refuses a base that git would read as an option', async () => {
    await expect(createPullRequest('/repo', '--output=/tmp/x', 'Title', 'Body')).resolves.toEqual({
      ok: false,
      message: '"--output=/tmp/x" is not a valid base branch name.'
    })
    expect(githubFetch).not.toHaveBeenCalled()
  })

  it('shows what GitHub refused', async () => {
    rest.set('POST /repos/acme/repo/pulls', () =>
      reply({ message: 'Validation Failed', errors: [{ message: 'A pull request already exists for acme:feat/x.' }] }, 422)
    )
    await expect(createPullRequest('/repo', 'main', 'Title', 'Body')).resolves.toEqual({
      ok: false,
      message: 'Validation Failed: A pull request already exists for acme:feat/x.'
    })
  })

  it('falls back to gh and fills the PR from commits when there is no token', async () => {
    githubFetch.mockRejectedValue(new GitHubSignInRequired())
    gh = { ...GH_READY, 'pr create': ok('https://github.com/acme/repo/pull/7\n'), 'pr view': fail('nope') }
    await expect(createPullRequest('/repo')).resolves.toEqual({
      ok: true,
      message: 'Pull request created: https://github.com/acme/repo/pull/7'
    })
    const create = ghCalls().find(([, , args]) => args[1] === 'create')
    expect(create?.[2]).toEqual(['pr', 'create', '--fill'])
  })

  it('gives gh the chosen base, title, and body', async () => {
    githubFetch.mockRejectedValue(new GitHubSignInRequired())
    gh = { ...GH_READY, 'pr create': ok('https://github.com/acme/repo/pull/8\n'), 'pr view': fail('nope') }
    await createPullRequest('/repo', 'staging', 'My change', '## Summary\n\nDid the thing.')
    const create = ghCalls().find(([, , args]) => args[1] === 'create')
    expect(create?.[2]).toEqual([
      'pr',
      'create',
      '--fill',
      '--base',
      'staging',
      '--title',
      'My change',
      '--body',
      '## Summary\n\nDid the thing.'
    ])
  })

  it('surfaces the first line of a gh failure', async () => {
    githubFetch.mockRejectedValue(new GitHubSignInRequired())
    gh = { ...GH_READY, 'pr create': fail('pull request create failed: no commits between main and feat/x') }
    await expect(createPullRequest('/repo')).resolves.toEqual({
      ok: false,
      message: 'pull request create failed: no commits between main and feat/x'
    })
  })

  it('asks the user to sign in when neither the API nor gh can open it', async () => {
    githubFetch.mockRejectedValue(new GitHubSignInRequired())
    await expect(createPullRequest('/repo')).resolves.toEqual({ ok: false, message: GITHUB_SIGN_IN_REQUIRED })
  })
})

describe('mergePullRequest', () => {
  const green = [checkRun('build', 'COMPLETED', 'SUCCESS')]

  it('merges through the API with an explicit squash strategy when checks are green', async () => {
    view = pullRequest({}, green)
    let sent: unknown
    rest.set('PUT /repos/acme/repo/pulls/9/merge', (init) => {
      sent = bodyOf(init)
      return reply({ merged: true, message: 'Pull Request successfully merged' })
    })
    await expect(mergePullRequest('/repo', 'squash')).resolves.toEqual({
      ok: true,
      message: 'Pull Request successfully merged'
    })
    expect(sent).toEqual({ merge_method: 'squash' })
  })

  it('merges for babysitting only the pull request it watches', async () => {
    view = pullRequest({}, green)
    let calls = 0
    rest.set('PUT /repos/acme/repo/pulls/9/merge', () => {
      calls++
      return reply({ merged: true, message: 'Pull Request successfully merged' })
    })
    await expect(mergePullRequest('/repo', 'squash', 8)).resolves.toEqual({
      ok: false,
      message: "Pull request #8 is no longer this branch's open pull request."
    })
    expect(calls).toBe(0)
    await expect(mergePullRequest('/repo', 'squash', 9)).resolves.toMatchObject({ ok: true })
    expect(calls).toBe(1)
  })

  it('shows why GitHub refused the merge', async () => {
    view = pullRequest({}, green)
    rest.set('PUT /repos/acme/repo/pulls/9/merge', () => reply({ message: 'Pull Request is not mergeable' }, 405))
    await expect(mergePullRequest('/repo', 'merge')).resolves.toEqual({
      ok: false,
      message: 'Pull Request is not mergeable'
    })
  })

  it('refuses draft, conflicting, and pending-check merges', async () => {
    view = pullRequest({ isDraft: true })
    await expect(mergePullRequest('/repo', 'merge')).resolves.toEqual({
      ok: false,
      message: 'Mark the pull request as ready for review before merging.'
    })

    view = pullRequest({ mergeable: 'CONFLICTING', baseRefName: 'main' })
    await expect(mergePullRequest('/repo', 'rebase')).resolves.toEqual({
      ok: false,
      message: 'Resolve merge conflicts with main before merging.'
    })

    view = pullRequest({}, [checkRun('build', 'IN_PROGRESS', null)])
    await expect(mergePullRequest('/repo', 'merge')).resolves.toEqual({
      ok: false,
      message: 'Wait for required checks to finish.'
    })
  })

  it('rejects an unknown strategy before asking GitHub', async () => {
    await expect(mergePullRequest('/repo', 'fast-forward' as 'merge')).resolves.toEqual({
      ok: false,
      message: 'Choose a merge strategy.'
    })
    expect(githubFetch).not.toHaveBeenCalled()
    expect(execCli).not.toHaveBeenCalled()
  })

  it('merges with gh when there is no token', async () => {
    githubFetch.mockRejectedValue(new GitHubSignInRequired())
    gh = {
      ...GH_READY,
      'pr view': ok(JSON.stringify({ number: 9, mergeable: 'MERGEABLE', statusCheckRollup: [{ name: 'build', status: 'COMPLETED', conclusion: 'SUCCESS' }] })),
      'pr checks': ok('build\tpass\n'),
      'pr merge': ok('Pull request successfully merged\n')
    }
    await expect(mergePullRequest('/repo', 'squash')).resolves.toEqual({
      ok: true,
      message: 'Pull request successfully merged'
    })
    expect(ghCalls().at(-1)?.[2]).toEqual(['pr', 'merge', '9', '--squash'])
  })
})

describe("the branch's pull request, for an agent", () => {
  const noToken = () => githubFetch.mockRejectedValue(new GitHubSignInRequired())
  const ghArgs = (first: string) => ghCalls().filter(([, , args]) => args[0] === first).map(([, , args]) => args)

  it('reads the open pull request with the job id of each Actions check', async () => {
    view = pullRequest(
      { title: 'T', body: 'B', headRefName: 'feat/x', headRefOid: 'abc', reviewDecision: 'CHANGES_REQUESTED', url: 'https://github.com/acme/repo/pull/9' },
      [
        { ...checkRun('build', 'COMPLETED', 'FAILURE'), databaseId: 77, checkSuite: { app: { slug: 'github-actions' } } },
        { ...checkRun('deploy', 'COMPLETED', 'SUCCESS', false), databaseId: 78, checkSuite: { app: { slug: 'vercel' } } }
      ]
    )
    const read = await openPullRequest('/repo')
    expect(read).toMatchObject({ ok: true, value: { number: 9, title: 'T', body: 'B', headRefName: 'feat/x', reviewDecision: 'CHANGES_REQUESTED' } })
    const checks = read.ok ? read.value?.checks : []
    expect(checks).toEqual([
      { name: 'build', state: 'failed', required: true, job: 77 },
      { name: 'deploy', state: 'passed' }
    ])
  })

  it('has no open pull request when the branch has none or only a closed one', async () => {
    found = []
    await expect(openPullRequest('/repo')).resolves.toEqual({ ok: true, value: undefined })
    noToken()
    gh = { ...GH_READY, 'pr view': ok(JSON.stringify({ number: 3, state: 'MERGED' })) }
    await expect(openPullRequest('/repo')).resolves.toEqual({ ok: true, value: undefined })
    gh = { ...GH_READY, 'pr view': fail('no pull requests found for branch "feat/x"') }
    await expect(openPullRequest('/repo')).resolves.toEqual({ ok: true, value: undefined })
  })

  it('falls back to gh pr view and takes the job id from an Actions details link', async () => {
    noToken()
    const rollup = [{ __typename: 'CheckRun', name: 'build', status: 'COMPLETED', conclusion: 'FAILURE', detailsUrl: 'https://github.com/acme/repo/actions/runs/5/job/77' }]
    gh = { ...GH_READY, 'pr view': ok(JSON.stringify({ number: 9, state: 'OPEN', statusCheckRollup: rollup })) }
    const read = await openPullRequest('/repo')
    expect(read.ok && read.value?.checks[0]?.job).toBe(77)
    expect(ghArgs('pr')[0]).toEqual(['pr', 'view', '--json', expect.stringContaining('headRefOid')])
  })

  it('falls back to gh for comments and reviews, which lists no review threads', async () => {
    noToken()
    const comments = [{ author: { login: 'bob' }, authorAssociation: 'NONE', body: 'hi', createdAt: 't', url: 'https://github.com/acme/repo/pull/9#issuecomment-55' }]
    gh = { ...GH_READY, 'pr view': ok(JSON.stringify({ comments, reviews: [] })) }
    await expect(pullRequestComments('/repo', 9)).resolves.toEqual({
      ok: true,
      value: {
        comments: [{ id: 55, author: 'bob', association: 'NONE', createdAt: 't', body: 'hi' }],
        reviews: [],
        omitted: { comments: 0, reviews: 0, threads: 0 }
      }
    })
    expect(ghArgs('pr')[0]).toEqual(['pr', 'view', '9', '--json', 'comments,reviews'])
  })

  it("falls back to gh for a job's log, the whole log when no step failed", async () => {
    noToken()
    gh = { ...GH_READY }
    execCli.mockImplementation(async (bin: string, _cwd: string, args: string[]): Promise<Cli> => {
      if (bin !== 'gh') return ok(args[0] === 'remote' ? remotes : 'feat/x\n')
      if (args[0] === 'run') return ok(args.includes('--log-failed') ? '' : 'build\tstep\twhole log')
      return GH_READY[args.join(' ') as keyof typeof GH_READY] ?? fail('nope')
    })
    await expect(jobLog('/repo', 77)).resolves.toEqual({ ok: true, value: 'build\tstep\twhole log' })
    expect(ghArgs('run')).toEqual([
      ['run', 'view', '--job=77', '--log-failed'],
      ['run', 'view', '--job=77', '--log']
    ])
    expect(execCli.mock.calls.filter(([bin]) => bin === 'gh').every(([, , , timeout]) => typeof timeout === 'number')).toBe(true)
  })

  it('gives gh pr edit only the fields to change, each value inside its flag', async () => {
    noToken()
    gh = { ...GH_READY, 'pr edit': ok('https://github.com/acme/repo/pull/9\n') }
    await expect(editPullRequest('/repo', 9, { body: '--title=pwned', base: 'main' })).resolves.toEqual({
      ok: true,
      value: 'https://github.com/acme/repo/pull/9'
    })
    expect(ghArgs('pr')[0]).toEqual(['pr', 'edit', '9', '--body=--title=pwned', '--base=main'])
  })

  it('comments with gh pr comment and reads the id from the URL it prints', async () => {
    noToken()
    gh = { ...GH_READY, 'pr comment': ok('https://github.com/acme/repo/pull/9#issuecomment-123\n') }
    await expect(commentOnPullRequest('/repo', 9, '-v starts with a dash')).resolves.toEqual({
      ok: true,
      value: { id: 123, url: 'https://github.com/acme/repo/pull/9#issuecomment-123' }
    })
    expect(ghArgs('pr')[0]).toEqual(['pr', 'comment', '9', '--body=-v starts with a dash'])
  })

  it('replies in a review thread with gh api', async () => {
    noToken()
    const made = { id: 600, html_url: 'https://github.com/acme/repo/pull/9#discussion_r600' }
    gh = { ...GH_READY, 'api --method=POST': ok(JSON.stringify(made)) }
    await expect(commentOnPullRequest('/repo', 9, '-x', 500)).resolves.toEqual({ ok: true, value: { id: 600, url: made.html_url } })
    expect(ghArgs('api')[0]).toEqual(['api', '--method=POST', 'repos/{owner}/{repo}/pulls/9/comments/500/replies', '--raw-field=body=-x'])
  })

  it("shows GitHub's refusal without asking gh", async () => {
    rest.set('POST /repos/acme/repo/issues/9/comments', () => reply({ message: 'Validation Failed' }, 422))
    await expect(commentOnPullRequest('/repo', 9, 'hi')).resolves.toEqual({ ok: false, message: 'Validation Failed' })
    expect(ghCalls()).toEqual([])
  })

  it("asks gh when GitHub refuses this sign-in's access, as gh has its own token", async () => {
    rest.set('POST /repos/acme/repo/issues/9/comments', () => reply({ message: 'Resource not accessible by integration' }, 403))
    gh = { ...GH_READY, 'pr comment': ok('https://github.com/acme/repo/pull/9#issuecomment-5\n') }
    await expect(commentOnPullRequest('/repo', 9, 'hi')).resolves.toEqual({
      ok: true,
      value: { id: 5, url: 'https://github.com/acme/repo/pull/9#issuecomment-5' }
    })
  })
})

describe('repository PRs', () => {
  const node = (number: number, owner: string, role: string) =>
    pullRequest({
      number,
      headRefName: 'fix',
      headRefOid: 'a'.repeat(40),
      author: { login: owner },
      headRepository: { nameWithOwner: owner + '/repo', viewerPermission: role },
      locked: false,
      viewerCanEditFiles: role === 'WRITE'
    })
  const page = (fields: object) => ({
    data: { viewer: { login: 'me' }, repository: { nameWithOwner: 'Acme/repo', viewerPermission: 'READ', ...fields } }
  })

  it('rejects cyclic pages and invalid repo arguments before invoking a CLI', async () => {
    for (const endCursor of ['a','b','a']) {
      githubFetch.mockResolvedValueOnce(reply(page({pullRequests:{nodes:[],pageInfo:{hasNextPage:true,endCursor}}})))
    }
    expect((await repositoryPrs('/repo')).ok).toBe(false)
    expect(githubFetch).toHaveBeenCalledTimes(3)
    execCli.mockClear()
    expect((await jobLog('/repo',1,'--bad/name')).ok).toBe(false)
    expect((await pullRequestComments('/repo',1,'bad/..')).ok).toBe(false)
    expect((await commentOnPullRequest('/repo',1,'hello',1,'a/b/c')).ok).toBe(false)
    expect(execCli).not.toHaveBeenCalled()
  })

  it('paginates independently of HEAD, separates fork branches and distinguishes authorship from write access', async () => {
    githubFetch
      .mockResolvedValueOnce(
        reply(page({ pullRequests: { nodes: [node(2, 'me', 'READ')], pageInfo: { hasNextPage: true, endCursor: 'next' } } }))
      )
      .mockResolvedValueOnce(
        reply(page({ pullRequests: { nodes: [node(1, 'peer', 'WRITE'), node(3, 'guest', 'READ')], pageInfo: { hasNextPage: false } } }))
      )
    const result = await repositoryPrs('/repo')
    expect(result).toMatchObject({
      ok: true,
      value: [
        { number: 2, repo: 'acme/repo', headRepo: 'me/repo', eligible: true, push: false, reply: true, merge: false },
        { number: 1, headRepo: 'peer/repo', eligible: true, push: true },
        { number: 3, eligible: false, push: false }
      ]
    })
    expect(bodyOf(githubFetch.mock.calls[1][1])).toMatchObject({ variables: { after: 'next' } })
  })

  it('refuses a moved head, a revoked push and a different fork before acting', async () => {
    const target = { repo: 'acme/repo', number: 2, headRepo: 'me/repo', headRefName: 'fix', headRefOid: 'a'.repeat(40) }
    githubFetch.mockImplementation(async () => reply(page({ pullRequest: node(2, 'me', 'READ') })))
    expect((await selectedPr('/repo', target)).ok).toBe(true)
    expect((await selectedPr('/repo', target, 'push')).ok).toBe(false)
    expect((await selectedPr('/repo', { ...target, headRepo: 'peer/repo' })).ok).toBe(false)
    expect((await mergeSelected('/repo', { ...target, headRefOid: 'b'.repeat(40) }, 'merge')).ok).toBe(false)
    expect(githubFetch.mock.calls.every(([path]) => path === '/graphql')).toBe(true)
  })

  it('uses explicit repository variables with gh when signed out', async () => {
    githubFetch.mockRejectedValue(new GitHubSignInRequired())
    gh = { ...GH_READY, 'api graphql': ok(JSON.stringify(page({ pullRequest: node(5, 'me', 'WRITE') }))) }
    expect(await repositoryPrs('/repo', 5)).toMatchObject({ ok: true, value: [{ number: 5, push: true }] })
    expect(ghCalls().at(-1)?.[2]).toEqual(expect.arrayContaining(['owner=acme', 'repo=repo', 'number=5']))
  })

  it('asks gh when GraphQL hides the repository or a field from this sign-in', async () => {
    gh = { ...GH_READY, 'api graphql': ok(JSON.stringify(page({ pullRequest: node(5, 'me', 'WRITE') }))) }
    const hidden = [
      { data: { viewer: { login: 'me' }, repository: null }, errors: [{ type: 'NOT_FOUND', message: 'Could not resolve to a Repository.' }] },
      { ...page({ pullRequest: node(5, 'me', 'READ') }), errors: [{ type: 'FORBIDDEN', message: 'Resource not accessible by integration' }] }
    ]
    for (const body of hidden) {
      githubFetch.mockResolvedValueOnce(reply(body))
      expect(await repositoryPrs('/repo', 5)).toMatchObject({ ok: true, value: [{ number: 5, push: true }] })
    }
  })
})

describe('reading any pull request or issue', () => {
  const by = (body: string, association = 'NONE') => ({
    databaseId: 1, author: { login: 'guest' }, authorAssociation: association, createdAt: '2026-01-01T00:00:00Z', body
  })
  const row = { number: 5, title: 'Crash', updatedAt: '2026-01-02T00:00:00Z', author: { login: 'guest' } }
  const issue = {
    ...by('It crashes.'), number: 5, title: 'Crash', state: 'OPEN', url: 'https://github.com/acme/repo/issues/5',
    labels: { totalCount: 1, nodes: [{ name: 'bug' }] }, comments: { totalCount: 3, nodes: [by('Same here.')] }
  }
  const repository = {
    pullRequests: { totalCount: 1, nodes: [{ ...row, isDraft: true, baseRefName: 'main', headRefName: 'fix' }] },
    issues: { totalCount: 4, nodes: [{ ...row, labels: { totalCount: 1, nodes: [{ name: 'bug' }] } }] },
    issue
  }
  const ISSUE = { number: 5, title: 'Crash', state: 'OPEN', body: 'It crashes.', labels: ['bug'], omitted: 2 }

  it('asks the API with the GitHub sign-in', async () => {
    githubFetch.mockImplementation(async () => reply({ data: { repository } }))
    expect(await openPullRequests('/repo')).toEqual({
      ok: true,
      value: { items: [{ number: 5, title: 'Crash', author: 'guest', updatedAt: row.updatedAt, isDraft: true, branches: 'main <- fix' }], omitted: 0 }
    })
    expect(await openIssues('/repo')).toMatchObject({ ok: true, value: { items: [{ number: 5, labels: ['bug'] }], omitted: 3 } })
    expect(await issueDetail('/repo', 5)).toMatchObject({ ok: true, value: ISSUE })
    expect(bodyOf(githubFetch.mock.calls[2][1])).toMatchObject({ variables: { owner: 'acme', repo: 'repo', number: 5 } })
    expect(ghCalls()).toEqual([])
  })

  it('reads a merged pull request by its number', async () => {
    view = { ...pullRequest(), number: 40, state: 'MERGED' }
    expect(await pullRequestByNumber('/repo', 40)).toMatchObject({ ok: true, value: { number: 40, state: 'MERGED', repo: 'acme/repo' } })
  })

  it('says when there is no such issue', async () => {
    githubFetch.mockImplementation(async () => reply({ data: { repository: { issue: null } } }))
    expect(await issueDetail('/repo', 6)).toMatchObject({ ok: false, message: expect.stringContaining('Issue #6') })
  })

  it('aborts the request when stopped, and does not go on to gh', async () => {
    gh = { ...GH_READY, 'api graphql': ok(JSON.stringify({ data: { repository } })) }
    for (const read of [
      (signal: AbortSignal) => issueDetail('/repo', 5, signal),
      (signal: AbortSignal) => openIssues('/repo', signal),
      (signal: AbortSignal) => pullRequestByNumber('/repo', 5, signal),
      (signal: AbortSignal) => pullRequestComments('/repo', 5, 'acme/repo', signal),
      (signal: AbortSignal) => jobLog('/repo', 5, 'acme/repo', signal),
      (signal: AbortSignal) => openPullRequest('/repo', signal),
      (signal: AbortSignal) => repositoryPrs('/repo', 5, signal)
    ]) {
      const stop = new AbortController()
      githubFetch.mockImplementationOnce(
        (_path: string, init: RequestInit) =>
          new Promise((_resolve, reject) => {
            init.signal!.addEventListener('abort', () => reject(new Error('aborted')))
            stop.abort()
          })
      )
      expect(await read(stop.signal)).toEqual({ ok: false, message: 'Stopped before GitHub answered.' })
    }
    expect(ghCalls()).toEqual([])
  })

  it('stops while it finds the repository, and while it checks the gh sign-in', async () => {
    const TARGET = { repo: 'acme/repo', number: 5, headRepo: 'me/repo', headRefName: 'fix', headRefOid: 'a'.repeat(40) }
    const plain = execCli.getMockImplementation()!
    githubFetch.mockRejectedValue(new Error('offline'))
    for (const read of [
      (signal: AbortSignal) => openPullRequest('/repo', signal),
      (signal: AbortSignal) => selectedPr('/repo', TARGET, 'watch', signal),
      (signal: AbortSignal) => openIssues('/repo', signal)
    ]) {
      for (const [step, asked] of [['remote', 0], ['auth', 1]] as const) {
        gh = { ...GH_READY, 'api graphql': ok('{}'), 'pr view': ok('{}') }
        const stop = new AbortController()
        githubFetch.mockClear()
        execCli.mockClear()
        execCli.mockImplementation(async (...call: Parameters<typeof plain>) => {
          if (call[2][0] === step) stop.abort()
          // As the real one does: nothing starts once the signal has aborted.
          return call[5]?.aborted ? fail('stopped') : plain(...call)
        })
        expect(await read(stop.signal)).toEqual({ ok: false, message: 'Stopped before GitHub answered.' })
        // Every process it started could be stopped, and none came after the sign-in check.
        expect(execCli.mock.calls.every((call) => call[5] === stop.signal)).toBe(true)
        expect(githubFetch).toHaveBeenCalledTimes(asked)
        expect(ghCalls().filter(([, , args]) => args[0] === 'api' || args[0] === 'pr')).toEqual([])
      }
    }
  })

  it('stops gh too once it has taken over', async () => {
    githubFetch.mockRejectedValue(new Error('offline'))
    gh = { ...GH_READY, 'api graphql': ok(JSON.stringify({ data: { repository } })) }
    const { signal } = new AbortController()
    expect((await openIssues('/repo', signal)).ok).toBe(true)
    expect(ghCalls().find(([, , args]) => args[0] === 'api')?.[5]).toBe(signal)
  })

  it('falls back to gh when the API cannot be asked', async () => {
    githubFetch.mockRejectedValue(new Error('offline'))
    gh = { ...GH_READY, 'api graphql': ok(JSON.stringify({ data: { repository } })) }
    expect(await issueDetail('/repo', 5)).toMatchObject({ ok: true, value: ISSUE })
    expect(await openIssues('/repo')).toMatchObject({ ok: true })
    const [, , args] = ghCalls().find(([, , list]) => list[0] === 'api')!
    expect(args).toEqual(expect.arrayContaining(['-f', 'owner=acme', '-F', 'number=5']))
    gh = { ...GH_READY, 'api graphql': fail('gh: Could not resolve to an Issue') }
    expect(await issueDetail('/repo', 6)).toEqual({ ok: false, message: 'gh: Could not resolve to an Issue' })
  })
})
