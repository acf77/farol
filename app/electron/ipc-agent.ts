import { ipcMain } from 'electron'
import type { AgentTaskRequest, Pipeline } from '../shared/types'
import { isApprovalChoice } from '../shared/approval'
import { normalizeEffort } from '../shared/ai'
import { canonical } from './checkout-lock'
import type { AgentController } from './agent-controller'
import type { Confined } from './confine'
import type { WatchWorktrees } from './pr-babysit'
import type { PipelineRunner } from './runner'

/** What the run and Chat IPC needs from the app: the runner, the agents, and its check on which folder a chat may work in. */
export interface AgentIpcHost {
  agents: AgentController
  runner: PipelineRunner
  watchTrees: WatchWorktrees
  openProjectDir: (cwd: unknown) => Promise<Confined | undefined>
  /** The saved pipelines behind the ids the window named (see `savedPipelines`). */
  savedPipelines: (asked: unknown) => Promise<Pipeline[]>
}

async function launchAgent(
  { watchTrees, openProjectDir, savedPipelines }: AgentIpcHost,
  task: string,
  { cwd, checkout, pipelines: asked }: { cwd: unknown; checkout: unknown; pipelines: unknown },
  launch: (dir: string, root: string, pipelines: Pipeline[]) => { ok: boolean; message?: string }
) {
  const at = await openProjectDir(cwd)
  const pipelines = at ? await savedPipelines(asked) : []
  if (
    !at ||
    typeof checkout !== 'string' ||
    !checkout ||
    canonical(at.checkout) !== canonical(checkout) ||
    !watchTrees.permits(task, at.dir, at.checkout)
  ) {
    return { ok: false, message: 'This checkout is reserved or outside the open project.' }
  }
  const result = launch(at.dir, canonical(at.checkout), pipelines)
  if (result.ok) watchTrees.claim(task)
  return result
}

/**
 * Pipeline runs a person starts. The window names a saved pipeline and a folder, which must be inside an open
 * project or one of its linked worktrees; the run works in the folder that check resolved.
 */
function registerRunIpc({ runner, watchTrees, openProjectDir, savedPipelines }: AgentIpcHost): void {
  /** Starts that are still being checked. Nothing runs yet for a cancel to stop, so it takes the start back here. */
  const starting = new Map<string, symbol>()
  ipcMain.handle('run:start', async (_e, pipelineId: unknown, cwd: unknown, branch: unknown) => {
    if (typeof pipelineId !== 'string' || !pipelineId) throw new Error('Invalid pipeline.')
    if (typeof branch !== 'string') throw new Error('Invalid branch.')
    if (starting.has(pipelineId)) throw new Error('This pipeline is already starting.')
    const start = Symbol(pipelineId)
    starting.set(pipelineId, start)
    try {
      const at = await openProjectDir(cwd)
      const [pipeline] = at ? await savedPipelines([{ id: pipelineId }]) : []
      if (starting.get(pipelineId) !== start) throw new Error('Stopped before it began.')
      if (!at || watchTrees.reserved(at.dir)) throw new Error('This folder is reserved or outside the open projects.')
      if (!pipeline) throw new Error('This pipeline is not saved in the project.')
      return runner.start(pipeline, at.dir, branch)
    } finally {
      if (starting.get(pipelineId) === start) starting.delete(pipelineId)
    }
  })
  ipcMain.handle('run:cancel', (_e, pipelineId: string) => {
    starting.delete(pipelineId)
    return runner.cancelAndWait(pipelineId)
  })
}

export function registerTaskIpc(host: AgentIpcHost): void {
  const { agents, watchTrees } = host
  registerRunIpc(host)
  ipcMain.handle('agent:start', (_e, request: AgentTaskRequest) =>
    launchAgent(host, request?.id, { cwd: request?.cwd, checkout: request?.checkout, pipelines: request?.pipelines }, (cwd, checkout, pipelines) =>
      agents.start({ ...request, cwd, checkout, pipelines })
    )
  )
  ipcMain.handle('agent:freshStart', (_e, taskId: string) => agents.freshStart(taskId))
  ipcMain.handle(
    'agent:message',
    (
      _e,
      taskId: string,
      text: string,
      provider?: AgentTaskRequest['provider'],
      pipelines?: AgentTaskRequest['pipelines'],
      model?: string,
      mode?: AgentTaskRequest['mode'],
      fallbacks?: AgentTaskRequest['fallbacks'],
      cwd?: string,
      checkout?: string,
      effort?: unknown
    ) =>
      launchAgent(host, taskId, { cwd, checkout, pipelines }, (dir, root, saved) =>
        agents.message(taskId, text, provider, pipelines && saved, model, mode, fallbacks, dir, root, normalizeEffort(effort))
      )
  )
  ipcMain.handle(
    'agent:setProvider',
    (_e, taskId: string, provider: AgentTaskRequest['provider'], model?: string, mode?: AgentTaskRequest['mode']) =>
      agents.setProvider(taskId, provider, model, mode)
  )
  ipcMain.handle('agent:cancel', (_e, taskId: string) => {
    watchTrees.release(taskId)
    return agents.cancel(taskId)
  })
  ipcMain.handle('agent:dispose', (_e, taskId: string) => {
    watchTrees.release(taskId)
    return agents.dispose(taskId)
  })
  ipcMain.handle('agent:respondApproval', (_e, taskId: string, requestId: string, decision: unknown) =>
    isApprovalChoice(decision)
      ? agents.respondApproval(taskId, requestId, decision)
      : { ok: false, message: 'Unknown decision.' }
  )
  ipcMain.handle('agent:setAutoApprove', (_e, taskId: string, on: unknown) => agents.setAutoApprove(taskId, on !== false))
  ipcMain.handle('agent:undoDelegate', (_e, taskId: string, delegateId: string, restore?: boolean) =>
    agents.undoDelegate(taskId, delegateId, restore === true)
  )
  ipcMain.handle('agent:answer', (_e, taskId: string, requestId: string, answers: string[][] | null) =>
    agents.answer(taskId, requestId, answers)
  )
  registerTurnIpc(host)
}

/**
 * Per-turn checkpoints: list, preview a revert, revert, undo. Input comes from the renderer, so it is
 * checked. A `cwd` it names (a chat the app no longer runs) must be inside an open project or one of
 * its linked worktrees, and the action runs in the folder that check resolved.
 */
function registerTurnIpc({ agents, openProjectDir }: AgentIpcHost): void {
  const turnArgs = (taskId: unknown, turn: unknown) => typeof taskId === 'string' && Number.isInteger(turn) && (turn as number) > 0
  /** `{}` when no cwd was named, the resolved folder when it is inside an open project, undefined otherwise. */
  const turnDir = async (cwd: unknown): Promise<{ dir?: string } | undefined> => {
    if (cwd === undefined) return {}
    const hit = await openProjectDir(cwd)
    return hit && { dir: hit.dir }
  }
  ipcMain.handle('agent:turns', async (_e, taskId: unknown, cwd?: unknown) => {
    const where = await turnDir(cwd)
    return typeof taskId === 'string' && where ? agents.turns(taskId, where.dir) : []
  })
  ipcMain.handle('agent:revertPreview', async (_e, taskId: unknown, turn: unknown, cwd?: unknown) => {
    const where = await turnDir(cwd)
    return turnArgs(taskId, turn) && where ? agents.revertPreview(taskId as string, turn as number, where.dir) : { message: 'Invalid request.' }
  })
  ipcMain.handle('agent:revertTurn', async (_e, taskId: unknown, turn: unknown, cwd?: unknown) => {
    const where = await turnDir(cwd)
    return turnArgs(taskId, turn) && where ? agents.revertTurn(taskId as string, turn as number, where.dir) : { ok: false, message: 'Invalid request.' }
  })
  ipcMain.handle('agent:undoTurn', async (_e, taskId: unknown, turn: unknown, cwd?: unknown) => {
    const where = await turnDir(cwd)
    return turnArgs(taskId, turn) && where ? agents.undoTurn(taskId as string, turn as number, where.dir) : { ok: false, message: 'Invalid request.' }
  })
}
