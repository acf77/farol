import { describe, expect, it } from 'vitest'
import type { RunEvent, RunOrigin } from '@shared/types'
import { agentPaneFor } from './chat-context'
import { leaf } from './layout'
import { applyTurnsEvent, canUndoPipeline, filesChangedLabel, linkRunTurn, pipelineActivityText, projectRunChat } from './pipeline-chat'
import type { AgentPane, Tab } from './types'

function chat(id: string, branch = 'main'): Tab {
  return {
    id, branch, kind: 'agent', title: 'Chat', status: null,
    root: leaf(id), focus: id,
    panes: {
      [id]: {
        id, kind: 'agent', title: 'Chat', cwd: '/repo', taskId: id,
        status: 'idle', attempt: 0, provider: 'openrouter', mode: 'build', messages: []
      }
    }
  }
}

function start(origin: RunOrigin, runId = 'run-1'): Extract<RunEvent, { kind: 'start' }> {
  return {
    kind: 'start', origin, runId, pipelineId: 'runtime:lint', branch: 'main',
    steps: 2, cwd: '/repo', startedAt: 1000
  }
}

describe('shared pipeline chat activity', () => {
  it.each<RunOrigin>(['app', 'agent', 'managed-agent'])(
    'shows and completes the same card for %s in every chat on the run branch', (origin) => {
      const event = start(origin)
      const tabs = [chat('a'), chat('b'), chat('other', 'feature')]
      const running = projectRunChat(tabs, event, 'lint', 'Lint')
      for (const tab of running.slice(0, 2)) {
        expect(agentPaneFor(tab)?.messages[0].pipeline).toMatchObject({
          runId: 'run-1', status: 'running', tabId: 'run:lint:main'
        })
        expect(agentPaneFor(tab)?.messages[0].text).toMatch(/^\$ pipeline run — started /)
      }
      expect(running[2]).toBe(tabs[2])
      const completed = projectRunChat(running, { ...event, kind: 'end', ok: true }, 'lint', 'Lint')
      expect(agentPaneFor(completed[0])?.messages).toHaveLength(1)
      expect(agentPaneFor(completed[0])?.messages[0].pipeline?.status).toBe('passed')
      expect(agentPaneFor(completed[0])?.messages[0].text).toMatch(/^passed — /)
    }
  )

  it('keeps overlapping runs separate and settles the correct card after switching branches', () => {
    const first = start('app')
    const second = start('managed-agent', 'run-2')
    let tabs = projectRunChat([chat('a')], first, 'lint', 'Lint')
    tabs = projectRunChat(tabs, second, 'lint', 'Lint')
    tabs = tabs.map((tab) => ({ ...tab, branch: 'feature' }))
    tabs = projectRunChat(tabs, { ...first, kind: 'end', ok: false, cancelled: true }, 'lint', 'Lint')
    expect(agentPaneFor(tabs[0])?.messages.map((m) => m.pipeline?.status)).toEqual(['cancelled', 'running'])
    tabs = projectRunChat(tabs, { ...second, kind: 'end', ok: false }, 'lint', 'Lint')
    expect(agentPaneFor(tabs[0])?.messages.map((m) => m.pipeline?.status)).toEqual(['cancelled', 'failed'])
  })

  it('uses the same activity line for running and finished cards', () => {
    expect(pipelineActivityText({ status: 'running', startedAt: 1_700_000_000_000 })).toMatch(
      /^\$ pipeline run — started /
    )
    expect(pipelineActivityText({
      status: 'failed', startedAt: 1, finishedAt: 2500, durationMs: 2499
    })).toMatch(/^failed — .* · 2\.5s$/)
  })

  it('does not create chats as a side effect of a run', () => {
    const shell: Tab = {
      id: 'sh1', kind: 'shell', title: 'zsh', status: null, branch: 'main',
      root: leaf('sh1'), focus: 'sh1',
      panes: { sh1: { id: 'sh1', kind: 'shell', title: 'zsh', cwd: '/repo' } }
    }
    expect(projectRunChat([shell], start('app'), 'lint', 'Lint')[0]).toBe(shell)
  })

  it('does not duplicate starts or recreate cards after a chat is cleared', () => {
    const event = start('app')
    let tabs = projectRunChat([chat('a')], event, 'lint', 'Lint')
    tabs = projectRunChat(tabs, event, 'lint', 'Lint')
    expect(agentPaneFor(tabs[0])?.messages).toHaveLength(1)
    const cleared = [chat('a')]
    expect(projectRunChat(cleared, { ...event, kind: 'end', ok: true }, 'lint', 'Lint')[0]).toBe(cleared[0])
  })

  describe('step results', () => {
    const nodes = [{ id: 'n1', name: 'Lint' }, { id: 'n2', name: 'Typecheck' }, { id: 'n3', name: 'Unit tests' }]
    const base = { runId: 'run-1', pipelineId: 'runtime:lint', branch: 'main', origin: 'app' as RunOrigin }
    const steps = (tabs: Tab[]) => agentPaneFor(tabs[0])?.messages[0].pipeline?.steps

    it('has no steps unless the caller knows the pipeline nodes', () => {
      const tabs = projectRunChat([chat('a')], start('app'), 'lint', 'Lint')
      expect(agentPaneFor(tabs[0])?.messages[0].pipeline).not.toHaveProperty('steps')
    })

    it('tracks each step and settles unrun steps as skipped on end', () => {
      let tabs = projectRunChat([chat('a')], start('app'), 'lint', 'Lint', nodes)
      expect(steps(tabs)?.map((s) => s.status)).toEqual(['pending', 'pending', 'pending'])
      tabs = projectRunChat(tabs, { ...base, kind: 'step-start', index: 0, nodeId: 'n1' }, 'lint', 'Lint', nodes)
      expect(steps(tabs)?.[0].status).toBe('running')
      tabs = projectRunChat(tabs, { ...base, kind: 'step-end', index: 0, nodeId: 'n1', ok: true, code: 0, durationMs: 38_000 }, 'lint', 'Lint', nodes)
      tabs = projectRunChat(tabs, { ...base, kind: 'step-end', index: 1, nodeId: 'n2', ok: false, code: 2, durationMs: 12_000 }, 'lint', 'Lint', nodes)
      tabs = projectRunChat(tabs, { ...base, kind: 'end', ok: false, failedNodeId: 'n2' }, 'lint', 'Lint', nodes)
      expect(steps(tabs)).toEqual([
        { name: 'Lint', status: 'passed', durationMs: 38_000 },
        { name: 'Typecheck', status: 'failed', detail: 'exit 2', durationMs: 12_000 },
        { name: 'Unit tests', status: 'skipped' }
      ])
    })
  })

  describe('turn checkpoint link', () => {
    const nodes = [{ id: 'n1', name: 'Lint' }]
    const base = { runId: 'run-1', pipelineId: 'runtime:lint', branch: 'main', origin: 'managed-agent' as RunOrigin }
    const card = (tabs: Tab[], index = 0) => agentPaneFor(tabs[index])?.messages[0].pipeline
    /** Fold a change into the first chat's pane, as App does for an agent event. */
    const inChat = (tabs: Tab[], change: (pane: AgentPane) => AgentPane): Tab[] =>
      tabs.map((tab, i) => {
        const pane = agentPaneFor(tab)
        return i === 0 && pane ? { ...tab, panes: { ...tab.panes, [pane.id]: change(pane) } } : tab
      })

    it('has no turn, file count or undo state on a run nobody linked', () => {
      const tabs = projectRunChat(projectRunChat([chat('a')], start('app'), 'lint', 'Lint'), { ...start('app'), kind: 'end', ok: true }, 'lint', 'Lint')
      expect(card(tabs)).not.toHaveProperty('turn')
      expect(card(tabs)).not.toHaveProperty('filesChanged')
      expect(card(tabs)).not.toHaveProperty('undone')
    })

    it('keeps the turn, its file count and the undo state through every later run event', () => {
      let tabs = projectRunChat([chat('a'), chat('b')], start('managed-agent'), 'lint', 'Lint', nodes)
      tabs = inChat(tabs, (pane) => linkRunTurn(pane, 'run-1', 3))
      tabs = projectRunChat(tabs, { ...base, kind: 'step-start', index: 0, nodeId: 'n1' }, 'lint', 'Lint', nodes)
      tabs = projectRunChat(tabs, { ...base, kind: 'step-end', index: 0, nodeId: 'n1', ok: true, code: 0, durationMs: 5 }, 'lint', 'Lint', nodes)
      expect(card(tabs)).toMatchObject({ turn: 3, status: 'running' })
      tabs = inChat(tabs, (pane) => applyTurnsEvent(pane, { finished: { turn: 3, fileCount: 2 } }))
      tabs = projectRunChat(tabs, { ...start('managed-agent'), kind: 'end', ok: true }, 'lint', 'Lint', nodes)
      expect(card(tabs)).toMatchObject({ turn: 3, filesChanged: 2, status: 'passed', steps: [{ name: 'Lint', status: 'passed' }] })
      expect(card(tabs)).not.toHaveProperty('undone')
      tabs = inChat(tabs, (pane) => applyTurnsEvent(pane, { undone: { turn: 3 } }))
      tabs = projectRunChat(tabs, { ...start('managed-agent'), kind: 'end', ok: true }, 'lint', 'Lint', nodes)
      expect(card(tabs)).toMatchObject({ turn: 3, filesChanged: 2, undone: true })
      // Only the chat whose agent ran it is linked; the other chat on the branch shows the same run without a turn.
      expect(card(tabs, 1)).toMatchObject({ runId: 'run-1', status: 'passed' })
      expect(card(tabs, 1)).not.toHaveProperty('turn')
    })

    it('links by run id only, and leaves the pane alone when nothing changes', () => {
      const tabs = projectRunChat([chat('a')], start('managed-agent'), 'lint', 'Lint')
      const pane = agentPaneFor(tabs[0])!
      expect(linkRunTurn(pane, 'run-9', 3)).toBe(pane)
      expect(linkRunTurn(pane, undefined, 3)).toBe(pane)
      expect(linkRunTurn(pane, 'run-1', undefined)).toBe(pane)
      const linked = linkRunTurn(pane, 'run-1', 3)
      expect(linked.messages[0].pipeline?.turn).toBe(3)
      expect(linkRunTurn(linked, 'run-1', 3)).toBe(linked)
      expect(applyTurnsEvent(linked, {})).toBe(linked)
      expect(applyTurnsEvent(linked, { finished: { turn: 4, fileCount: 1 } })).toBe(linked)
      expect(applyTurnsEvent(pane, { finished: { turn: 3, fileCount: 1 }, undone: { turn: 1, later: true } })).toBe(pane)
    })

    it('marks one turn undone, or with `later` every turn from it on', () => {
      const pipeline = (runId: string, turn: number) => ({
        role: 'system' as const, text: '',
        pipeline: { runId, pipelineId: 'lint', pipelineName: 'Lint', status: 'passed' as const, startedAt: 1, tabId: 'run:lint:main', turn, filesChanged: 1 }
      })
      const pane: AgentPane = { ...agentPaneFor(chat('a'))!, messages: [pipeline('r2', 2), pipeline('r3', 3), pipeline('r4', 4)] }
      const undone = (next: AgentPane) => next.messages.map((message) => !!message.pipeline?.undone)
      expect(undone(applyTurnsEvent(pane, { undone: { turn: 3 } }))).toEqual([false, true, false])
      expect(undone(applyTurnsEvent(pane, { undone: { turn: 3, later: true } }))).toEqual([false, true, true])
    })

    it('words the file count, and stays blank for none or unknown', () => {
      expect(filesChangedLabel(1)).toBe('1 file changed')
      expect(filesChangedLabel(2)).toBe('2 files changed')
      expect(filesChangedLabel(0)).toBe('')
      expect(filesChangedLabel(undefined)).toBe('')
    })

    it('offers Undo only for a turn that ended with changes still in place', () => {
      expect(canUndoPipeline({ turn: 3, filesChanged: 2 })).toBe(true)
      expect(canUndoPipeline({ filesChanged: 2 })).toBe(false)
      expect(canUndoPipeline({ turn: 3 })).toBe(false)
      expect(canUndoPipeline({ turn: 3, filesChanged: 0 })).toBe(false)
      expect(canUndoPipeline({ turn: 3, filesChanged: 2, undone: true })).toBe(false)
    })
  })
})
