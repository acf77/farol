import { execFileSync, spawnSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SUBAGENT_WORKTREE_DIR } from '../shared/worktree'
import { captureTree } from './delegate-snapshot'
import { makeTempGitRepo } from './agent-controller-test-helpers'
import { addSubagentWorktree, removeSubagentWorktree, sweepSubagentWorktrees } from './subagent-worktree'

let repo: string
const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' })
const listed = () => git('worktree', 'list', '--porcelain').match(/^worktree /gm)?.length

beforeEach(() => {
  repo = makeTempGitRepo('farol-copy-', { 'pkg/a.txt': 'one\n' })
})

afterEach(() => fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }))

describe('subagent worktrees', () => {
  it('does not create a copy when the caller has already stopped', async () => {
    const tree = (await captureTree(repo)) as string
    const abort = new AbortController()
    abort.abort()
    await expect(addSubagentWorktree(repo, tree, 'stopped', abort.signal)).rejects.toThrow()
    expect(listed()).toBe(1)
  })

  it('holds the working copy as it is and leaves the checkout alone', async () => {
    fs.writeFileSync(path.join(repo, 'pkg', 'a.txt'), 'edited\n')
    fs.writeFileSync(path.join(repo, 'new.txt'), 'untracked\n')
    fs.writeFileSync(path.join(repo, '.gitignore'), 'ignored.txt\n')
    fs.writeFileSync(path.join(repo, 'ignored.txt'), 'x\n')
    const tree = (await captureTree(repo)) as string
    const status = git('status', '--porcelain')
    const branch = git('rev-parse', '--abbrev-ref', 'HEAD')

    const copy = await addSubagentWorktree(repo, tree, 'run-1')
    try {
      expect(fs.readFileSync(path.join(copy.cwd, 'pkg', 'a.txt'), 'utf8')).toBe('edited\n')
      expect(fs.readFileSync(path.join(copy.cwd, 'new.txt'), 'utf8')).toBe('untracked\n')
      expect(fs.existsSync(path.join(copy.cwd, 'ignored.txt'))).toBe(false)
      expect(await captureTree(copy.cwd)).toBe(tree)

      fs.writeFileSync(path.join(copy.cwd, 'pkg', 'a.txt'), 'changed in the copy\n')
      expect(await captureTree(copy.cwd)).not.toBe(tree)
      expect(fs.readFileSync(path.join(repo, 'pkg', 'a.txt'), 'utf8')).toBe('edited\n')
      expect(git('status', '--porcelain')).toBe(status)
      expect(git('rev-parse', '--abbrev-ref', 'HEAD')).toBe(branch)
      expect(listed()).toBe(2)
    } finally {
      await removeSubagentWorktree(repo, copy.root)
    }
    expect(fs.existsSync(copy.root)).toBe(false)
    expect(listed()).toBe(1)
  })

  it('works in the matching folder when the chat is in a subfolder', async () => {
    const tree = (await captureTree(repo)) as string
    const copy = await addSubagentWorktree(path.join(repo, 'pkg'), tree, 'run:2')
    try {
      expect(copy.cwd).toBe(path.join(copy.root, 'pkg'))
      expect(path.basename(copy.root)).toBe('run-2')
      expect(fs.existsSync(path.join(copy.cwd, 'a.txt'))).toBe(true)
    } finally {
      await removeSubagentWorktree(repo, copy.root)
    }
  })

  it('removes a copy that git no longer knows, and ignores one that is gone', async () => {
    const tree = (await captureTree(repo)) as string
    const copy = await addSubagentWorktree(repo, tree, 'run-3')
    fs.rmSync(copy.root, { recursive: true, force: true })
    await expect(removeSubagentWorktree(repo, copy.root)).resolves.toBeUndefined()
    await addSubagentWorktree(repo, tree, 'run-4').then((again) => removeSubagentWorktree(repo, again.root))
    expect(listed()).toBe(1)
  })

  it('never deletes a folder that is not one of its own copies', async () => {
    const other = fs.mkdtempSync(path.join(os.tmpdir(), 'farol-keep-'))
    try {
      await removeSubagentWorktree(repo, other)
      await removeSubagentWorktree(repo, path.dirname(other))
      expect(fs.existsSync(other)).toBe(true)
    } finally {
      fs.rmSync(other, { recursive: true, force: true })
    }
  })

  it('sweeps the copies of a launch that is gone and keeps a live one', async () => {
    const parent = path.join(os.tmpdir(), SUBAGENT_WORKTREE_DIR)
    const dead = String(spawnSync(process.execPath, ['-e', '']).pid)
    const own = String(process.pid)
    fs.mkdirSync(path.join(parent, dead), { recursive: true })
    fs.mkdirSync(path.join(parent, own), { recursive: true })
    try {
      await sweepSubagentWorktrees()
      expect(fs.existsSync(path.join(parent, dead))).toBe(false)
      expect(fs.existsSync(path.join(parent, own))).toBe(true)
    } finally {
      fs.rmSync(path.join(parent, dead), { recursive: true, force: true })
      fs.rmSync(path.join(parent, own), { recursive: true, force: true })
    }
  })
})
