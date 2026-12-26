import { describe, expect, it } from 'vitest'
import type { AgentMessage, AgentPipelineCard } from './types'
import { diffStat, formatDiffStat, gitGroupAt, gitLineText, previewText, splitGitDetail, todoLineHidden, todoLineText } from './git-lines'

const card = (action: string, detail: string, status: AgentPipelineCard['status'] = 'passed'): AgentPipelineCard => ({
  pipelineId: `git:${action}`,
  pipelineName: `Git ${action}`,
  status,
  startedAt: 1_000,
  finishedAt: 1_300,
  durationMs: 300,
  tabId: 'x',
  git: { detail }
})

const line = (action: string, detail: string, status: AgentPipelineCard['status'] = 'passed') => {
  const text = gitLineText(card(action, detail, status))!
  return { ...text, preview: previewText(text.preview) }
}

const PATCH = [
  'diff --git a/app/src/tool-groups.ts b/app/src/tool-groups.ts',
  'index 1..2 100644',
  '--- a/app/src/tool-groups.ts',
  '+++ b/app/src/tool-groups.ts',
  '@@ -1,3 +1,4 @@',
  ' keep',
  '-old',
  '+new',
  '+more',
  'diff --git a/README.md b/README.md',
  '--- a/README.md',
  '+++ b/README.md',
  '@@ -1 +1 @@',
  '-a',
  '+b'
].join('\n')

describe('git lines', () => {
  it('counts a patch like git diff --stat', () => {
    const stat = diffStat(PATCH)
    expect(stat).toEqual({
      files: [
        { path: 'app/src/tool-groups.ts', added: 2, removed: 1 },
        { path: 'README.md', added: 1, removed: 1 }
      ],
      added: 3,
      removed: 2
    })
    expect(formatDiffStat(stat)).toBe(
      ['app/src/tool-groups.ts | 3 ++-', 'README.md              | 2 +-', '2 files changed, 3 insertions(+), 2 deletions(-)'].join('\n')
    )
  })

  it('says what each read found', () => {
    expect(line('status', 'Git status done: Branch feat/x: 0 ahead and 0 behind its remote branch.\n2 changed files:\n  modified: a.ts\n  added: b.ts')).toMatchObject({
      title: 'Git status',
      preview: 'feat/x · 2 files changed',
      output: 'modified: a.ts\nadded: b.ts'
    })
    expect(line('status', 'Git status done: Branch main: no remote.\nWorking tree is clean.').preview).toBe('main · clean')
    expect(line('diff', `Git diff done: ${PATCH}`)).toMatchObject({ preview: '2 files · +3 −2', diff: true })
    expect(line('diff', 'Git diff done: No output.').preview).toBe('no changes')
    expect(line('log', 'Git log done: 3041311 feat: add PR babysit\n79c2394 docs: design').preview).toBe('2 commits · 3041311 feat: add PR babysit')
    expect(line('pr_view', 'Git pull request view done: #64 Group tool calls — Open, main <- feat/x, https://github.com/o/r/pull/64\n').preview).toBe('#64 Group tool calls · Open')
    expect(line('pr_view', 'Git pull request view done: #64 Group tool calls — merged, main <- feat/x, https://github.com/o/r/pull/64\n').preview).toBe('#64 Group tool calls · merged')
    expect(line('issue_view', 'Git issue view done: #5 Crash — open, https://github.com/o/r/issues/5\n').preview).toBe('#5 Crash · open')
    expect(line('issue_list', 'Git issue list done: 3 open issues, latest activity first:\n#5 Crash — by guest').preview).toContain('3 open issues')
    expect(line('ci_log', 'Git CI log done: Log of job 7:\na\nb\nc').preview).toBe('job 7 · 3 lines')
  })

  it('keeps only the first lines of a long log, and the last of a job log', () => {
    const commits = Array.from({ length: 20 }, (_, k) => `abc${k} commit ${k}`).join('\n')
    expect(line('log', `Git log done: ${commits}`).outputNote).toBe('First 12 of 20 lines')
    const log = Array.from({ length: 30 }, (_, k) => `line ${k}`).join('\n')
    const job = line('ci_log', `Git CI log done: Log of job 7:\n${log}`)
    expect(job.outputNote).toBe('Last 12 of 30 lines')
    expect(job.output?.split('\n').at(-1)).toBe('line 29')
  })

  it('says what each write made', () => {
    expect(line('commit', 'Git commit done: Committed 2 files as a91c0e2: test: count grouped tool calls')).toMatchObject({
      title: 'Committed',
      preview: 'a91c0e2 test: count grouped tool calls · 2 files'
    })
    expect(line('commit', 'Git commit done: Committed 1 file: fix').preview).toBe('fix · 1 file')
    expect(line('push', 'Git push done: Pushed feat/pr-babysit to origin (1 commit)')).toMatchObject({ title: 'Pushed', preview: 'feat/pr-babysit → origin · 1 commit' })
    expect(line('create_pr', 'Git pull request done: Opened pull request #64: Group tool calls in Chat — https://github.com/o/r/pull/64')).toMatchObject({
      title: 'Opened pull request',
      preview: '#64 Group tool calls in Chat',
      url: 'https://github.com/o/r/pull/64'
    })
    expect(line('create_pr', 'Git pull request done: Pull request created: https://github.com/o/r/pull/9')).toMatchObject({ preview: '#9', url: 'https://github.com/o/r/pull/9' })
    expect(line('comment_pr', 'Git pull request comment done: Commented on pull request #64: comment 12, https://github.com/o/r/pull/64#c12')).toMatchObject({
      title: 'Commented',
      preview: 'on #64'
    })
  })

  it('says what did not happen, and why, with the hook that blocked it', () => {
    const detail = 'Git push failed: error: failed to push some refs\nBlocked by pre-push. Its output:\nE2E failed\n3 specs'
    expect(splitGitDetail(detail)).toEqual({ outcome: 'failed', message: 'error: failed to push some refs', hooks: 'pre-push', hookOutput: 'E2E failed\n3 specs' })
    expect(line('push', detail, 'failed')).toMatchObject({
      title: 'Not pushed',
      failed: true,
      preview: 'pre-push: error: failed to push some refs',
      output: 'E2E failed\n3 specs'
    })
    expect(line('commit', 'Git commit refused: Git actions are off for this chat.', 'failed')).toMatchObject({ title: 'Not committed', failed: true })
  })

  it('names a running action by what it is doing', () => {
    expect(line('push', '', 'running')).toMatchObject({ title: 'Pushing', preview: '' })
    expect(line('status', '', 'running').title).toBe('Git status')
  })

  it('folds Git reads next to each other, and leaves a write alone', () => {
    const msg = (pc: AgentPipelineCard): AgentMessage => ({ role: 'system', text: pc.git!.detail, pipeline: pc })
    const messages: AgentMessage[] = [
      { role: 'system', text: 'Bash', tool: { toolId: 't', name: 'Bash', state: 'done' } },
      msg(card('status', 'Git status done: Branch a: no remote.\nWorking tree is clean.')),
      { role: 'assistant', text: '' },
      msg(card('diff', 'Git diff done: No output.')),
      msg(card('commit', 'Git commit done: Committed 1 file as abc1234: x')),
      msg(card('log', 'Git log done: abc1234 x'))
    ]
    const quiet = (m: AgentMessage) => m.role === 'assistant' && !m.text
    expect(gitGroupAt(messages, 1, quiet)).toMatchObject({ cards: [{ pc: { pipelineId: 'git:status' } }, { pc: { pipelineId: 'git:diff' } }], tight: true })
    expect(gitGroupAt(messages, 3, quiet)).toBeUndefined()
    expect(gitGroupAt(messages, 4, quiet)).toBeUndefined()
    expect(gitGroupAt(messages, 5, quiet)?.cards).toHaveLength(1)
  })
})

describe('todo line', () => {
  it('counts what is done and names the item in hand', () => {
    expect(
      todoLineText([
        { content: 'Read the log', status: 'completed' },
        { content: 'Move T-4 to Done', status: 'in_progress' },
        { content: 'Drop', status: 'cancelled' }
      ])
    ).toBe('1 of 2 done · Move T-4 to Done')
    expect(todoLineText([{ content: 'a', status: 'completed' }])).toBe('1 of 1 done')
    expect(todoLineText([])).toBe('cleared')
  })

  it('draws nothing when the list is the same as the last one shown', () => {
    const todo = (toolId: string, detail: string, todos?: { content: string; status: 'pending' | 'completed' }[], state: 'done' | 'error' = 'done'): AgentMessage => ({
      role: 'system',
      text: 'todo',
      tool: { toolId, name: 'todo', detail, state, ...(todos ? { todos } : {}) }
    })
    const a = [{ content: 'x', status: 'pending' as const }]
    const b = [{ content: 'x', status: 'completed' as const }]
    const messages: AgentMessage[] = [
      todo('1', '1 open · 0 done', a),
      { role: 'assistant', text: 'working' },
      todo('2', '1 open · 0 done', a),
      todo('3', 'Could not save', undefined, 'error'),
      todo('4', '0 open · 1 done', b),
      todo('5', 'Checking the list', b),
      todo('6', '0 open · 1 done'),
      todo('7', '2 open · 0 done')
    ]
    expect(messages.map((_, i) => todoLineHidden(messages, i))).toEqual([false, false, true, false, false, false, false, false])
    // A card saved before the snapshot compares by its counts: `0 open · 1 done` repeats the list above it.
    const old: AgentMessage[] = [todo('a', '2 open · 0 done'), todo('b', '2 open · 0 done')]
    expect(todoLineHidden(old, 1)).toBe(true)
  })
})
