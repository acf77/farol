import { describe, expect, it } from 'vitest'
import {
  branchNameError,
  owningWorktree,
  parseAlreadyOpenPath,
  parseWorktreeList,
  parseWorktreeRequest,
  pipelineStoreRoot,
  primaryRepoFolderName,
  worktreeFolderName
} from './worktree'

describe('parseWorktreeList', () => {
  it('reads porcelain worktrees', () => {
    const raw = [
      'worktree /repos/app',
      'HEAD abc',
      'branch refs/heads/main',
      '',
      'worktree /repos/app-feature-x',
      'HEAD def',
      'branch refs/heads/feature/x',
      '',
      'worktree /repos/app-detached',
      'HEAD ghi',
      'detached',
      ''
    ].join('\n')
    expect(parseWorktreeList(raw)).toEqual([
      { path: '/repos/app', branch: 'main' },
      { path: '/repos/app-feature-x', branch: 'feature/x' },
      { path: '/repos/app-detached', branch: null }
    ])
  })
})

describe('parseWorktreeList private copies', () => {
  it('leaves out the private worktrees of parallel subagents', () => {
    const raw = [
      'worktree /repos/app',
      'branch refs/heads/main',
      '',
      'worktree /var/folders/xy/T/farol-subagents/4242/app-d1',
      'detached',
      '',
      'worktree /repos/app-feature',
      'branch refs/heads/feature',
      ''
    ].join('\n')
    expect(parseWorktreeList(raw).map((entry) => entry.path)).toEqual(['/repos/app', '/repos/app-feature'])
  })
})

describe('pipelineStoreRoot', () => {
  const trees = parseWorktreeList(
    ['worktree /repos/app', 'branch refs/heads/main', '', 'worktree /repos/app-feature', 'branch refs/heads/feature/x', ''].join(
      '\n'
    )
  )

  it('uses the primary worktree for linked checkouts', () => {
    expect(pipelineStoreRoot('/repos/app-feature', trees)).toBe('/repos/app')
  })

  it('falls back to the main checkout via git-common-dir', () => {
    expect(pipelineStoreRoot('/repos/app-feature', [], '/repos/app/.git')).toBe('/repos/app')
  })

  it('keeps a non-repo path as-is', () => {
    expect(pipelineStoreRoot('/tmp/sandbox', [], null)).toBe('/tmp/sandbox')
  })
})

describe('owningWorktree', () => {
  const trees = parseWorktreeList(
    [
      'worktree /repos/app',
      'branch refs/heads/main',
      '',
      'worktree /repos/app-feature',
      'branch refs/heads/feature/x',
      ''
    ].join('\n')
  )

  it('picks the deepest worktree that contains the path', () => {
    expect(owningWorktree('/repos/app/src', trees)?.path).toBe('/repos/app')
    expect(owningWorktree('/repos/app-feature/src', trees)?.path).toBe('/repos/app-feature')
  })

  it('ignores trailing separators and returns null outside every worktree', () => {
    expect(owningWorktree('/repos/app/', trees)?.path).toBe('/repos/app')
    expect(owningWorktree('/tmp/sandbox', trees)).toBeNull()
  })
})

describe('parseAlreadyOpenPath', () => {
  it('pulls the folder out of git checkout/worktree errors', () => {
    expect(
      parseAlreadyOpenPath(
        "fatal: 'feat/x' is already checked out at '/repos/app-feat-x'"
      )
    ).toBe('/repos/app-feat-x')
    expect(
      parseAlreadyOpenPath("fatal: 'feat/x' is already used by worktree at '/repos/app-feat-x'")
    ).toBe('/repos/app-feat-x')
  })
})

describe('primaryRepoFolderName', () => {
  const trees = parseWorktreeList(
    [
      'worktree /repos/app',
      'branch refs/heads/main',
      '',
      'worktree /repos/app-feature-x',
      'branch refs/heads/feature/x',
      ''
    ].join('\n')
  )

  it('uses the primary checkout basename, not the current worktree folder', () => {
    expect(primaryRepoFolderName('/repos/app-feature-x', trees)).toBe('app')
    expect(primaryRepoFolderName('/repos/app', trees)).toBe('app')
  })

  it('falls back to the current toplevel when git lists no worktrees', () => {
    expect(primaryRepoFolderName('/repos/app-feature-x', [])).toBe('app-feature-x')
  })
})

describe('worktreeFolderName', () => {
  it('turns slashes into dashes so the folder is a sibling of the repo', () => {
    expect(worktreeFolderName('allaboard365', 'feature/quote')).toBe('allaboard365-feature-quote')
  })

  it('prefers a name the user typed', () => {
    expect(worktreeFolderName('allaboard365', 'feature/quote', 'quote-wip')).toBe('quote-wip')
  })

  it('keeps a custom name to one folder deep', () => {
    expect(worktreeFolderName('app', 'x', '../../etc/passwd')).toBe('etc-passwd')
    expect(worktreeFolderName('app', 'x', 'a/b')).toBe('a-b')
  })

  it('falls back to the branch when the custom name sanitises away', () => {
    expect(worktreeFolderName('app', 'ci/lint', '   ')).toBe('app-ci-lint')
    expect(worktreeFolderName('app', 'ci/lint', '...')).toBe('app-ci-lint')
  })
})

describe('branchNameError', () => {
  it('accepts the shapes people actually use', () => {
    for (const ok of ['ci/lint', 'feature/JIRA-12_thing', 'v2.1-rc', 'fix']) {
      expect(branchNameError(ok)).toBeNull()
    }
  })

  it('explains what git would reject', () => {
    expect(branchNameError('')).toBe('Enter a branch name')
    expect(branchNameError('my branch')).toBe('No spaces')
    expect(branchNameError('feat~1')).toBe('No ~ ^ : ? * [ or backslash')
    expect(branchNameError('-x')).toBe('Cannot start with - or .')
    expect(branchNameError('a//b')).toBe('Misplaced /')
    expect(branchNameError('x.lock')).toBe('Cannot end with . or .lock')
    expect(branchNameError('a..b')).toBe('No .. or @{')
    expect(branchNameError('@')).toBe('@ is reserved')
  })
})

describe('parseWorktreeRequest', () => {
  it('keeps only the known fields of a valid request', () => {
    expect(parseWorktreeRequest({ branch: 'fix/a', base: 'main', folder: 'tree', extra: 1 })).toEqual({ branch: 'fix/a', base: 'main', folder: 'tree' })
    expect(parseWorktreeRequest({ branch: 'fix/a' })).toEqual({ branch: 'fix/a' })
  })

  it('refuses a branch or base git could read as an option, and fields of the wrong type', () => {
    for (const bad of [null, {}, { branch: 1 }, { branch: '--force' }, { branch: 'a..b' }, { branch: 'a', base: '-x' }, { branch: 'a', base: 1 }, { branch: 'a', folder: {} }]) {
      expect(parseWorktreeRequest(bad)).toHaveProperty('error')
    }
  })
})
