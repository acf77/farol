import fs from 'fs'
import net from 'net'
import type { GitHookEvent, Pipeline } from '../shared/types'
import { takeLines, type BridgeReply, type BridgeRequest } from '../shared/bridge'
import { formatGitResult, parseGitAction, type GitAction, type GitActionResult } from '../shared/git-action'
import { resolvePipeline, topoSort } from '../shared/graph'
import { errorMessage } from '../shared/jev'
import { currentBranch, info as gitInfo, type GitScope } from './git'
import { loadPipelines } from './store'
import { runForAgent } from './agent-pipeline-run'
import type { PipelineRunner } from './runner'

/** Run every pipeline configured for `event`, stopping at the first failure like a shell `&&` chain. */
async function runHookPipelines(
  runner: PipelineRunner,
  req: { id: number; cwd: string },
  event: GitHookEvent,
  pipelines: Pipeline[],
  projectPath: string,
  signal: AbortSignal
): Promise<BridgeReply> {
  const matches = pipelines.filter((p) => p.gitHooks?.includes(event))
  if (!matches.length) return { id: req.id, ok: true, op: 'hook', text: '', failed: false }
  const git = await gitInfo(req.cwd)
  const branch = git.branch || '(no branch)'
  const parts: string[] = []
  let failed = false
  for (const pipeline of matches) {
    const result = await runForAgent(runner, pipeline, req.cwd, branch, projectPath, signal)
    parts.push(result.text)
    failed = result.failed
    if (failed) break
  }
  return { id: req.id, ok: true, op: 'hook', text: parts.join('\n\n'), failed }
}

/** What a project's bridge needs from the app that serves it. */
export interface BridgeHost {
  runner: PipelineRunner
  confinedCwd: (projectPath: string, cwd: unknown) => Promise<{ dir: string; checkout: string } | undefined>
  runGitAction: (cwd: string, request: GitAction, checkout: string, scope?: GitScope) => Promise<GitActionResult>
}

export async function handleBridge(
  { runner, confinedCwd, runGitAction }: BridgeHost,
  req: Exclude<BridgeRequest, { op: 'delegate' | 'approve' }>,
  projectPath: string,
  signal: AbortSignal
): Promise<BridgeReply> {
  const confined = await confinedCwd(projectPath, req.cwd)
  if (!confined) {
    return {
      id: req.id,
      ok: false,
      message: `cwd is outside this project: ${req.cwd}`
    }
  }
  // Everything below runs in the folder that was checked, symlinks resolved, never in `req.cwd`
  // as it was written: a link there could lead elsewhere by the time it is used.
  const cwd = confined.dir
  if (req.op === 'git') {
    // The socket is open to any process of this user, so the action is validated again here,
    // `performGitAction` checks that git's repository belongs to the checkout, and
    // `runGitAction` refuses it while the Git actions switch is off.
    const action = parseGitAction(req.action)
    if ('error' in action) return { id: req.id, ok: false, message: action.error }
    // A requester that hangs up while queued behind another action does not get its action run afterwards.
    const scope: GitScope = { branch: await currentBranch(cwd), tree: undefined, anyTree: true, signal }
    const result = await runGitAction(cwd, action, confined.checkout, scope)
    return { id: req.id, ok: true, op: 'git', text: formatGitResult(action.action, result), failed: !result.ok }
  }
  // The agent's own directory wins, so an agent in a worktree runs that worktree.
  const pipelines = await loadPipelines(cwd)
  if (req.op === 'list') {
    return {
      id: req.id,
      ok: true,
      op: 'list',
      pipelines: pipelines.map((p) => ({
        id: p.id,
        name: p.name,
        steps: (topoSort(p.nodes) ?? p.nodes).map((n) => `${n.name || n.id} (${n.type})`)
      }))
    }
  }
  if (req.op === 'hook') {
    return runHookPipelines(runner, { id: req.id, cwd }, req.event, pipelines, projectPath, signal)
  }
  const found = resolvePipeline(pipelines, req.pipeline)
  if (!found.ok) {
    const detail = found.candidates.length ? `\nAvailable:\n- ${found.candidates.join('\n- ')}` : ''
    return { id: req.id, ok: false, message: found.message + detail }
  }
  const git = await gitInfo(cwd)
  const { text, failed } = await runForAgent(
    runner,
    found.pipeline,
    cwd,
    git.branch || '(no branch)',
    projectPath,
    signal
  )
  return { id: req.id, ok: true, op: 'run', text, failed }
}

const bridges = new Map<string, net.Server>()
/** For each bridge, one for each open connection: aborts what it asked for, and drops it. */
const hangUps = new Map<string, Set<() => void>>()

/** Stop serving `file`, when its project closes. Closing a server leaves its connections open, so each is hung up too. */
export function closeBridge(file: string): void {
  bridges.get(file)?.close()
  bridges.delete(file)
  const open = hangUps.get(file)
  hangUps.delete(file)
  for (const hangUp of open ?? []) hangUp()
}

/** Stop serving, when the app quits. */
export function closeBridges(): void {
  for (const file of [...bridges.keys(), ...hangUps.keys()]) closeBridge(file)
}

/**
 * Serve NDJSON bridge requests on `file`. `signal` aborts when the asking
 * socket closes, so a caller that goes away (an agent killed mid-call) does
 * not leave its work running.
 */
export function listenBridge(
  file: string,
  handle: (req: BridgeRequest, signal: AbortSignal) => Promise<BridgeReply>
): net.Server {
  bridges.get(file)?.close()
  bridges.delete(file)
  try {
    fs.rmSync(file, { force: true })
  } catch {
    /* nothing to clear */
  }
  const open = hangUps.get(file) ?? new Set()
  hangUps.set(file, open)
  const server = net.createServer((socket) => {
    let buffer = ''
    const BRIDGE_BUFFER_LIMIT = 256 * 1024
    const gone = new AbortController()
    const hangUp = (): void => {
      gone.abort()
      socket.destroy()
    }
    open.add(hangUp)
    socket.on('close', () => {
      open.delete(hangUp)
      gone.abort()
    })
    socket.on('data', (chunk) => {
      buffer += chunk.toString()
      if (buffer.length > BRIDGE_BUFFER_LIMIT) {
        socket.destroy()
        return
      }
      const { lines, rest } = takeLines(buffer)
      buffer = rest
      for (const line of lines) {
        let req: BridgeRequest
        try {
          req = JSON.parse(line) as BridgeRequest
        } catch {
          continue
        }
        void handle(req, gone.signal)
          .then((reply) => socket.write(JSON.stringify(reply) + '\n'))
          .catch((err) =>
            socket.write(
              JSON.stringify({
                id: req.id,
                ok: false,
                message: errorMessage(err)
              }) + '\n'
            )
          )
      }
    })
    socket.on('error', () => socket.destroy())
  })
  // Losing the race for the socket is fine: agents fall back to running headless.
  server.on('error', () => undefined)
  server.on('close', () => {
    if (bridges.get(file) === server) bridges.delete(file)
  })
  // Owner only: another user on this machine cannot reach the bridge. (On Windows a named pipe has no mode; the error is ignored.)
  server.listen(file, () => fs.chmod(file, 0o600, () => undefined))
  bridges.set(file, server)
  return server
}
