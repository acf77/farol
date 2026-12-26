import { describe, expect, it } from 'vitest'
import { GIT_MARKER, isControlLine, stripControlMarkerLines } from './control-line'
import { formatGitResult, formatGitStatus, gitActionsFrom, isGitHubAction, isGitReadAction, parseGitAction, prTargetRefusal } from './git-action'
import type { GitStatus } from './types'

describe('parseGitAction', () => {
  it('reads each action', () => {
    expect(parseGitAction({ action: 'status' })).toEqual({ action: 'status' })
    expect(parseGitAction({ action: 'push', extra: 1 })).toEqual({ action: 'push' })
    expect(parseGitAction({ action: 'commit', message: '  feat: x  ', files: ['a.ts', 3, 'b.ts'] })).toEqual({
      action: 'commit',
      message: 'feat: x',
      files: ['a.ts', 'b.ts']
    })
    expect(parseGitAction({ action: 'create_pr', title: 'T', body: ' ', base: 'main' })).toEqual({
      action: 'create_pr',
      title: 'T',
      base: 'main'
    })
    expect(parseGitAction({ action: 'create_pr' })).toEqual({ action: 'create_pr' })
  })

  it('reads fixed inspection actions and checks show revisions', () => {
    for (const action of ['status', 'diff', 'log'] as const) {
      expect(parseGitAction({ action })).toEqual({ action })
      expect(isGitReadAction({ action })).toBe(true)
    }
    expect(parseGitAction({ action: 'show' })).toEqual({ action: 'show', ref: 'HEAD' })
    expect(parseGitAction({ action: 'show', ref: 'HEAD~12' })).toEqual({ action: 'show', ref: 'HEAD~12' })
    for (const ref of ['--output=/tmp/x', '../other', 'HEAD:../../secret', 'main; git push', '', 42]) {
      expect(parseGitAction({ action: 'show', ref })).toHaveProperty('error')
    }
    expect(isGitReadAction({ action: 'commit', message: 'x' })).toBe(false)
  })

  it('reads the pull request actions; only the reads run in Plan', () => {
    expect(parseGitAction({ action: 'pr_view' })).toEqual({ action: 'pr_view' })
    expect(parseGitAction({ action: 'pr_view', number: 7 })).toEqual({ action: 'pr_view', number: 7 })
    expect(parseGitAction({ action: 'ci_log', job: 5, number: 7 })).toEqual({ action: 'ci_log', job: 5, number: 7 })
    expect(parseGitAction({ action: 'issue_view', number: 7 })).toEqual({ action: 'issue_view', number: 7 })
    for (const action of ['pr_list', 'issue_list'] as const) {
      expect(parseGitAction({ action })).toEqual({ action })
      expect(isGitReadAction({ action })).toBe(true)
      expect(isGitHubAction({ action })).toBe(true)
    }
    expect(parseGitAction({ action: 'pr_comments' })).toEqual({ action: 'pr_comments' })
    expect(parseGitAction({ action: 'ci_log', job: 123 })).toEqual({ action: 'ci_log', job: 123 })
    expect(parseGitAction({ action: 'edit_pr', title: ' New ', body: ' ', base: 'main' })).toEqual({ action: 'edit_pr', title: 'New', base: 'main' })
    expect(parseGitAction({ action: 'comment_pr', body: ' Fixed. ', reply_to: 99 })).toEqual({ action: 'comment_pr', body: 'Fixed.', replyTo: 99 })
    expect(parseGitAction({ action: 'comment_pr', body: 'Thanks' })).toEqual({ action: 'comment_pr', body: 'Thanks' })
    // The bridge and performGitAction parse an action that was parsed already: the reply target survives.
    const reply = parseGitAction({ action: 'comment_pr', body: 'b', reply_to: 4 })
    expect(parseGitAction(reply)).toEqual({ action: 'comment_pr', body: 'b', replyTo: 4 })
    for (const action of ['pr_view', 'pr_comments'] as const) expect(isGitReadAction({ action })).toBe(true)
    expect(isGitReadAction({ action: 'ci_log', job: 1 })).toBe(true)
    expect(isGitReadAction({ action: 'edit_pr', title: 't' })).toBe(false)
    expect(isGitReadAction({ action: 'comment_pr', body: 'b' })).toBe(false)
    expect(isGitHubAction({ action: 'create_pr' })).toBe(true)
    expect(isGitHubAction({ action: 'ci_log', job: 1 })).toBe(true)
    expect(isGitHubAction({ action: 'push' })).toBe(false)
  })

  it('refuses pull request requests it cannot use', () => {
    for (const job of [undefined, 0, -3, 1.5, '12', Number.MAX_SAFE_INTEGER + 1]) {
      expect(parseGitAction({ action: 'ci_log', job })).toHaveProperty('error')
    }
    for (const number of [0, -1, 1.5, '7', null]) {
      for (const action of ['pr_view', 'pr_comments', 'issue_view']) expect(parseGitAction({ action, number })).toHaveProperty('error')
    }
    expect(parseGitAction({ action: 'issue_view' })).toHaveProperty('error')
    expect(parseGitAction({ action: 'edit_pr' })).toHaveProperty('error')
    expect(parseGitAction({ action: 'edit_pr', title: ' ' })).toHaveProperty('error')
    for (const base of ['--force', 'a..b', 'main; rm -rf /']) expect(parseGitAction({ action: 'edit_pr', base })).toHaveProperty('error')
    expect(parseGitAction({ action: 'comment_pr', body: '  ' })).toHaveProperty('error')
    for (const reply_to of [0, 'x', 2.5]) expect(parseGitAction({ action: 'comment_pr', body: 'b', reply_to })).toHaveProperty('error')
  })

  it('says what is wrong with a request it cannot use', () => {
    expect(parseGitAction({ action: 'commit', message: '  ' })).toEqual({ error: 'A commit needs a non-empty "message".' })
    expect(parseGitAction({ action: 'reset' })).toMatchObject({ error: expect.stringContaining('Unknown Git action "reset"') })
    expect(parseGitAction(['commit'])).toMatchObject({ error: expect.stringContaining('one JSON object') })
    expect(parseGitAction(null)).toMatchObject({ error: expect.stringContaining('one JSON object') })
  })
})

describe('prTargetRefusal', () => {
  const pr = { number: 12, jobs: [501, 502] }

  it('touches only the open pull request of the branch', () => {
    expect(prTargetRefusal({ action: 'create_pr' }, undefined)).toBeUndefined()
    expect(prTargetRefusal({ action: 'create_pr' }, pr)).toMatchObject({ ok: false, refused: true, message: expect.stringContaining('#12') })
    expect(prTargetRefusal({ action: 'pr_view' }, undefined)).toBeUndefined()
    for (const request of [{ action: 'pr_comments' }, { action: 'ci_log', job: 501 }, { action: 'edit_pr', title: 't' }, { action: 'comment_pr', body: 'b' }] as const) {
      expect(prTargetRefusal(request, undefined)).toMatchObject({ ok: false, refused: true })
      expect(prTargetRefusal(request, pr)).toBeUndefined()
    }
  })

  it('reads a CI log only for a job of the latest commit', () => {
    expect(prTargetRefusal({ action: 'ci_log', job: 999 }, pr)).toMatchObject({ refused: true, message: expect.stringContaining('pr_view') })
  })

  it('leaves Git actions alone', () => {
    expect(prTargetRefusal({ action: 'push' }, undefined)).toBeUndefined()
    expect(prTargetRefusal({ action: 'commit', message: 'm' }, pr)).toBeUndefined()
  })
})

describe('gitActionsFrom', () => {
  it('takes every FAROL_GIT line in order and reports the ones it cannot read', () => {
    const control = [
      `${GIT_MARKER} {"action":"commit","message":"feat: add it"}`,
      'FAROL_TODOS: []',
      `${GIT_MARKER} {"action":"push"}`,
      `${GIT_MARKER} not json`,
      `${GIT_MARKER} {"action":"rebase"}`,
      'FAROL_PIPELINES: []'
    ].join('\n')
    const { actions, errors } = gitActionsFrom(control)
    expect(actions).toEqual([{ action: 'commit', message: 'feat: add it' }, { action: 'push' }])
    expect(errors).toHaveLength(2)
    expect(errors[0]).toContain(GIT_MARKER)
  })

  it('counts a line that repeats word for word once', () => {
    const line = `${GIT_MARKER} {"action":"commit","message":"feat: add it"}`
    expect(gitActionsFrom(`${line}\n${line}\n${GIT_MARKER} {"action":"push"}`).actions).toEqual([
      { action: 'commit', message: 'feat: add it' },
      { action: 'push' }
    ])
  })

  it('has nothing to do when the reply asks for nothing', () => {
    expect(gitActionsFrom('FAROL_PIPELINES: []')).toEqual({ actions: [], errors: [] })
  })

  it('ignores a request quoted in a code block', () => {
    const reply = ['Use this line:', '```', `${GIT_MARKER} {"action":"push"}`, '```'].join('\n')
    expect(gitActionsFrom(reply).actions).toEqual([])
  })
})

describe('FAROL_GIT as a control line', () => {
  it('is hidden from the visible message like the other control lines', () => {
    expect(isControlLine(`${GIT_MARKER} {"action":"push"}`)).toBe(true)
    expect(stripControlMarkerLines(`Done.\n${GIT_MARKER} {"action":"push"}\nFAROL_PIPELINES: []`)).toBe('Done.')
  })
})

describe('formatGitStatus', () => {
  const file = (path: string, kind: 'modified' | 'untracked', staged = false) => ({ path, kind, staged })
  const base: GitStatus = { clean: true, staged: [], unstaged: [], untracked: [], conflicts: [], ahead: 0, behind: 0, upstream: true }

  it('describes a clean branch that follows its remote', () => {
    expect(formatGitStatus('main', base)).toBe('Branch main: 0 ahead and 0 behind its remote branch.\nWorking tree is clean.')
  })

  it('lists each changed file once, and says when the branch is not published', () => {
    const text = formatGitStatus('feat/x', {
      ...base,
      clean: false,
      upstream: false,
      remote: 'origin',
      ahead: 1,
      staged: [file('a.ts', 'modified', true)],
      unstaged: [file('a.ts', 'modified')],
      untracked: [file('b.ts', 'untracked')]
    })
    expect(text).toBe(
      ['Branch feat/x: not published to origin (1 unpushed commit).', '2 changed files:', '  modified: a.ts', '  untracked: b.ts'].join('\n')
    )
  })

  it('names a repository with no remote and cuts a long list short', () => {
    const many = Array.from({ length: 45 }, (_, i) => file(`f${i}.ts`, 'modified'))
    const lines = formatGitStatus('main', { ...base, clean: false, upstream: false, unstaged: many }).split('\n')
    expect(lines[0]).toBe('Branch main: no remote.')
    expect(lines[1]).toBe('45 changed files:')
    expect(lines).toHaveLength(2 + 40 + 1)
    expect(lines.at(-1)).toBe('  …and 5 more')
  })
})

describe('formatGitResult', () => {
  it('says whether the action was done, refused, or failed', () => {
    expect(formatGitResult('push', { ok: true, message: 'Pushed' })).toBe('Git push done: Pushed')
    expect(formatGitResult('create_pr', { ok: false, message: 'No commits' })).toBe('Git pull request failed: No commits')
    expect(formatGitResult('commit', { ok: false, refused: true, message: 'Git actions are turned off.' })).toBe(
      'Git commit refused: Git actions are turned off.'
    )
  })

  it('adds the output of the hook that blocked it', () => {
    expect(
      formatGitResult('commit', { ok: false, message: 'Commit failed', hookRun: { hooks: ['pre-commit'], output: 'lint: 2 errors' } })
    ).toBe('Git commit failed: Commit failed\nBlocked by pre-commit. Its output:\nlint: 2 errors')
  })
})
