import { beforeEach, expect, it, vi } from 'vitest'
import type { GitAction } from '../shared/git-action'
import type { GitScope } from './git'
import type { WatchBinding } from './pr-babysit'
import { performGitAction } from './git-actions'

const mocks = vi.hoisted(() => ({
  selectedPr: vi.fn(),
  pushWatch: vi.fn(),
  refusal: vi.fn(),
  commentOnPullRequest: vi.fn()
}))
vi.mock('./github', () => mocks)
vi.mock('./git', () => ({
  ...mocks,
  repoRoot: async (dir: string) => dir,
  alone: (_dir: string, run: () => unknown) => run(),
  watchHead: async () => 'a'.repeat(40),
  commitAll: async (_dir: string, _msg: string, _files: string[], scope: GitScope) => {
    scope.onValidated?.('b'.repeat(40))
    return { ok: true }
  }
}))
vi.mock('./exec-cli', () => ({ execCli: async () => ({ code: 0, out: 'bbbbbbb' }) }))

const dir = process.cwd()
const scope = { branch: 'managed', tree: 'validated' }
let binding: WatchBinding
const run = (action: GitAction) => performGitAction(dir, action, dir, scope, binding)

beforeEach(() => {
  vi.clearAllMocks()
  binding = {
    dir,
    branch: scope.branch,
    push: true,
    reply: false,
    target: { repo: 'a/repo', headRepo: 'b/repo', headRefName: 'fix', headRefOid: 'a'.repeat(40), number: 7 }
  }
  mocks.selectedPr.mockResolvedValue({ ok: true, value: { number: 7, checks: [] } })
})

it('refuses watch reads and commits before contacting GitHub when the turn stops or the branch moves', async () => {
  mocks.refusal.mockResolvedValueOnce('Stopped before it began.').mockResolvedValueOnce('Branch moved.')
  expect(await run({ action: 'pr_view' })).toMatchObject({ ok: false, refused: true })
  expect(await run({ action: 'commit', message: 'fix', files: ['index.ts'] })).toMatchObject({ ok: false, refused: true })
  expect(mocks.selectedPr).not.toHaveBeenCalled()
  expect(binding.commit).toBeUndefined()
})

it('binds a push to the validated commit and checks access again before publishing', async () => {
  expect((await run({ action: 'push' })).ok).toBe(false)
  expect((await run({ action: 'commit', message: 'fix', files: ['index.ts'] })).ok).toBe(true)
  expect(binding.commit).toBe('b'.repeat(40))
  mocks.selectedPr.mockResolvedValueOnce({ ok: false })
  expect((await run({ action: 'push' })).ok).toBe(false)
  expect(mocks.pushWatch).not.toHaveBeenCalled()
  mocks.pushWatch.mockResolvedValue({ ok: true, message: 'sent' })
  const previous = binding.target
  expect((await run({ action: 'push' })).ok).toBe(true)
  expect(mocks.pushWatch).toHaveBeenCalledWith(dir, previous, binding.commit, scope)
  expect(binding.target.headRefOid).toBe(binding.commit)
})

it('refuses edits and unauthorized comments, then checks the branch once inside the reply lock', async () => {
  expect((await run({ action: 'create_pr' })).ok).toBe(false)
  expect((await run({ action: 'edit_pr', title: 'new' })).ok).toBe(false)
  expect((await run({ action: 'comment_pr', body: 'hello' })).ok).toBe(false)
  expect(mocks.commentOnPullRequest).not.toHaveBeenCalled()
  binding.reply = true
  mocks.refusal.mockClear()
  mocks.commentOnPullRequest.mockResolvedValue({ ok: true, value: { url: '' } })
  expect((await run({ action: 'comment_pr', body: 'hello' })).ok).toBe(true)
  expect(mocks.refusal).toHaveBeenCalledTimes(1)
  expect(mocks.selectedPr).toHaveBeenCalledWith(dir, binding.target, 'reply')
  expect(mocks.commentOnPullRequest).toHaveBeenCalledWith(dir, 7, 'hello', undefined, 'a/repo')
})
