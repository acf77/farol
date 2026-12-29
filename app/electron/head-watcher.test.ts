import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('./ai-oneshot', () => ({}))
vi.mock('./github', () => ({}))
vi.mock('./git-credential-broker', () => ({}))

import { HeadWatcher } from './git'

let repo: string
const close = vi.fn()
beforeEach(() => {
  repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bf-head-')))
  execFileSync('git', ['init'], { cwd: repo })
  close.mockClear()
  vi.spyOn(fs, 'watch').mockReturnValue({ close } as unknown as fs.FSWatcher)
})
afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(repo, { recursive: true, force: true })
})

it('watches a folder once, and lists it until it is unwatched', async () => {
  const head = new HeadWatcher(vi.fn())
  await Promise.all([head.watch(repo), head.watch(repo)])
  expect(fs.watch).toHaveBeenCalledTimes(1)
  expect(head.paths()).toEqual([repo])
  head.unwatch(repo)
  expect(close).toHaveBeenCalledTimes(1)
  expect(head.paths()).toEqual([])
})

it('starts no watcher for a project that closed while it was being set up', async () => {
  const head = new HeadWatcher(vi.fn())
  const watching = head.watch(repo)
  head.unwatch(repo)
  await watching
  expect(fs.watch).not.toHaveBeenCalled()
  expect(head.paths()).toEqual([])
})
