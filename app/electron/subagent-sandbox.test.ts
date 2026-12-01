import { execFileSync, spawnSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SANDBOX_EXEC, canConfine, confined, confinementFor, protectedFolders, seatbeltProfile } from './subagent-sandbox'
import { makeTempGitRepo } from './agent-controller-test-helpers'

describe('seatbeltProfile', () => {
  it('denies writes to the protected folders and to the other copies, and quotes every path', () => {
    const profile = seatbeltProfile(['/work/repo', '/work/repo/.git', '/work/odd "name" \\ dir'], '/tmp/farol-subagents/42/own')
    expect(profile.split('\n').slice(0, 3)).toEqual(['(version 1)', '(allow default)', '(deny file-write*'])
    expect(profile).toContain('(subpath "/work/repo")')
    expect(profile).toContain('(subpath "/work/repo/.git")')
    expect(profile).toContain('(regex #"/[.][gG][iI][tT](/|$)")')
    expect(profile).toContain('(regex #"/[.][fF][aA][rR][oO][lL](/|$)")')
    expect(profile).toContain('(subpath "/work/odd \\"name\\" \\\\ dir")')
    expect(profile).toContain(
      '(require-all (require-not (subpath "/tmp/farol-subagents/42/own")) (require-not (literal "/dev/null")))'
    )
  })

  it('wraps a command so that sandbox-exec starts it under the profile', () => {
    expect(confined('/bin/omp', ['--mode', 'json'], 'PROFILE')).toEqual({
      bin: SANDBOX_EXEC,
      args: ['-p', 'PROFILE', '/bin/omp', '--mode', 'json']
    })
  })
})

describe.skipIf(!canConfine())('confinement under sandbox-exec', () => {
  let base: string
  let repo: string
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' })

  beforeEach(() => {
    base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'farol-confine-')))
    repo = makeTempGitRepo('farol-confine-repo-', { 'a.txt': 'one\n' })
    for (const dir of ['copies/own', 'copies/other']) fs.mkdirSync(path.join(base, dir), { recursive: true })
  })

  afterEach(() => {
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })

  it('names the checkout, every other checkout of the repository, and its Git data', async () => {
    git('worktree', 'add', '-q', '--detach', path.join(base, 'linked'))
    const protect = await protectedFolders(repo)
    expect(protect).toEqual(expect.arrayContaining([repo, path.join(repo, '.git'), path.join(base, 'linked')]))
  })

  it('stops a write to the checkout, its Git data, a linked checkout or another copy, from any tool, and lets the own copy work', async () => {
    git('worktree', 'add', '-q', '--detach', path.join(base, 'linked'))
    const own = path.join(base, 'copies', 'own')
    const profile = await confinementFor(await protectedFolders(repo), own)
    const run = (script: string) => {
      const { bin, args } = confined('/bin/sh', ['-c', script], profile)
      return spawnSync(bin, args, { encoding: 'utf8' })
    }

    expect(run(`echo ok > ${own}/a.txt`).status).toBe(0)
    expect(fs.readFileSync(path.join(own, 'a.txt'), 'utf8')).toBe('ok\n')

    fs.writeFileSync(path.join(own, '.git'), 'gitdir: original\n')
    fs.mkdirSync(path.join(own, '.farol'))
    expect(run(`echo no > ${own}/.git`).status).not.toBe(0)
    expect(run(`rm ${own}/.git`).status).not.toBe(0)
    expect(run(`echo no > ${own}/.farol/pipelines.json`).status).not.toBe(0)

    const refused = [
      path.join(repo, 'pwned.txt'),
      path.join(repo, '.git', 'hooks', 'pre-commit'),
      path.join(repo, 'a.txt'),
      path.join(base, 'linked', 'pwned.txt'),
      path.join(base, 'copies', 'other', 'pwned.txt')
    ]
    for (const file of refused) {
      expect(run(`echo no > ${file}`).status, file).not.toBe(0)
    }
    expect(fs.readFileSync(path.join(repo, 'a.txt'), 'utf8')).toBe('one\n')
    for (const file of refused.filter((f) => f.endsWith('pwned.txt') || f.endsWith('pre-commit'))) expect(fs.existsSync(file)).toBe(false)

    // A process the command starts is held to the same rule, and a path that climbs out of the copy is no way round it.
    expect(run(`/bin/sh -c 'echo no > ${repo}/deep.txt'`).status).not.toBe(0)
    expect(run(`cd ${own} && echo no > ${path.relative(own, repo)}/up.txt`).status).not.toBe(0)
    expect(fs.existsSync(path.join(repo, 'deep.txt')) || fs.existsSync(path.join(repo, 'up.txt'))).toBe(false)
  })

  it('allows reading but refuses writes outside the private copy', async () => {
    const own = path.join(base, 'copies', 'own')
    const profile = await confinementFor(await protectedFolders(repo), own)
    const { bin, args } = confined('/bin/sh', ['-c', `cat ${repo}/a.txt && echo ok > ${base}/elsewhere.txt`], profile)
    const result = spawnSync(bin, args, { encoding: 'utf8' })
    expect(result.status).not.toBe(0)
    expect(result.stdout).toBe('one\n')
    expect(fs.existsSync(path.join(base, 'elsewhere.txt'))).toBe(false)
  })

  it('allows writes in a project subfolder but not beside it in the same copy', async () => {
    const copy = path.join(base, 'copies', 'own')
    const project = path.join(copy, 'pkg')
    fs.mkdirSync(project)
    const profile = await confinementFor(await protectedFolders(repo), project)
    const run = (script: string) => {
      const { bin, args } = confined('/bin/sh', ['-c', script], profile)
      return spawnSync(bin, args, { encoding: 'utf8' })
    }
    expect(run(`echo yes > ${project}/inside.txt`).status).toBe(0)
    expect(run(`echo no > ${copy}/outside.txt`).status).not.toBe(0)
    expect(fs.existsSync(path.join(copy, 'outside.txt'))).toBe(false)
  })
})
