import { beforeEach, expect, it, vi } from 'vitest'
import { pushWatch, watchBranch, watchTree } from './git'

const execCli = vi.hoisted(() => vi.fn())
vi.mock('./exec-cli', () => ({ execCli }))
vi.mock('./ai-oneshot', () => ({ runAiOnce: vi.fn() }))
vi.mock('./github', () => ({ githubGitEnv: async () => undefined }))

const sha = 'a'.repeat(40)
const commit = 'b'.repeat(40)
const target = { repo: 'base/repo', headRepo: 'peer/repo', number: 5, headRefName: 'topic', headRefOid: sha }
const branch = watchBranch(5, 'task')
const listed = 'worktree /project\nbranch refs/heads/main\n\nworktree /managed\nbranch refs/heads/' + branch + '\n'
let dirty = false
let head = sha

beforeEach(() => {
  dirty = false
  head = sha
  execCli.mockReset().mockImplementation(async (_bin, _cwd, args: string[]) => {
    const answers: Record<string, string> = {
      'worktree list --porcelain': listed,
      'rev-parse --show-toplevel': '/project',
      'rev-parse HEAD': head,
      ['rev-parse ' + commit + '^']: sha,
      'status --porcelain': dirty ? ' M local.txt' : '',
      'symbolic-ref --short -q HEAD': branch
    }
    return { code: 0, out: answers[args.join(' ')] ?? '', err: '' }
  })
})

it('only reuses a clean, idle managed branch and leaves the working project alone', async () => {
  expect((await watchTree('/project', target, 'task', () => true)).ok).toBe(false)
  dirty = true
  expect((await watchTree('/project', target, 'task', () => false)).ok).toBe(false)
  dirty = false
  expect(await watchTree('/project', target, 'task', () => false)).toMatchObject({ ok: true, path: '/managed', branch })
  const args = execCli.mock.calls.map((call) => call[2])
  expect(args.some((a) => a.includes('checkout') || a.includes('reset') || a.includes('merge'))).toBe(false)
  expect(args.find((a) => a.includes('fetch'))).toContain('refs/pull/5/head')
})

it('pushes only the validated commit to the selected fork ref and refuses an unexpected local HEAD', async () => {
  const scope = { branch, tree: 'tree' }
  expect((await pushWatch('/managed', target, commit, scope)).ok).toBe(false)
  head = commit
  expect((await pushWatch('/managed', target, commit, scope)).ok).toBe(true)
  const pushes = execCli.mock.calls.map((call) => call[2]).filter((args) => args.includes('push'))
  expect(pushes).toEqual([['push', '--', 'https://github.com/peer/repo.git', commit + ':refs/heads/topic']])
})
