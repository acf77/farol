import * as pty from 'node-pty'
import { spawn, type ChildProcess } from 'child_process'
import fs from 'fs'
import path from 'path'
import type {
  Pipeline,
  PipelineNode,
  PipelineRunResult,
  PipelineStepResult,
  RunEvent,
  RunOrigin
} from '../shared/types'
import { aiCommand, aiSelectionLabel, normalizeAi, type AiProvider, type OpenRouterAgent } from '../shared/ai'
import { applyOpencodeConfig } from '../shared/opencode-config'
import { FAILURE_REPORT_REL, failureReport, gitignoreWithEntry, REPORT_OUTPUT_LIMIT } from '../shared/failure'
import { REMOTE_ENABLED } from '../shared/features'
import { appendTail, plainText } from '../shared/terminal'
import { exitCodeFromSignal } from '../shared/exit-code'
import { parseVerdict, verdictPromptSuffix, type StepVerdict } from '../shared/verdict'
import {
  ancestors,
  ancestorVars,
  expandWithin,
  quoteShellArg,
  topoSort,
  validateRemoteGit,
  validateRunnable
} from '../shared/graph'
import { VerifiedRun } from '../shared/verified/pipeline-core'
import { isSecretPath } from '../shared/git-status'
import { gitArgs, gitArtifactPath, gitDeltaPath, gitNamesArgs, isDiffOp, type GitRange } from '../shared/git-step'
import { listGitFiles, runGitToArtifact } from './git-artifact'
import { captureTree, mergeBase } from './delegate-snapshot'
import { aiEnv, resolveBinFrom } from './bin'
import { openRouterAgent } from './openrouter-agent'
import { defaultShell, pipelineEnv, PtySession } from './session'
import { killPidTree, killPty, stillRunning, waitForExit } from './kill'
import { errorMessage } from '../shared/jev'
import { verdictFromOutput } from './jev'
import { shellFamily } from './protocol'
import { openRemote as openRemoteWorkspace, PaymentRequired, SignInRequired, type OpenRemote, type RemoteWorkspace } from './remote'
import { SIGN_IN_REQUIRED } from '../shared/remote'
import { providerFailure } from '../shared/provider-failure'
import { CHECKOUT_LOCKED, checkoutLocked, finishesWithin, insideCheckout } from './checkout-lock'
import { loadSettings } from './store'
import { pipelineModelFallbacks, type ModelChoice } from '../shared/settings'
import { backoffDelayMs } from './backoff'

/**
 * Runs a pipeline DAG. Ready nodes start together; a gated shell failure
 * skips its descendants, while AI nodes finish without blocking siblings.
 * Shell cmds and AI prompts expand `${name}` from ancestor named outputs.
 * A `remote` pipeline runs its shell steps in a sandbox on the Farol service holding a snapshot of
 * the checkout; AI steps always run here, where the agent CLIs are signed in.
 * `git` steps run here with fixed arguments. Each result is the step's `${as}` value and a file
 * under `.farol/git/`; a remote run does them first and adds those files to the snapshot.
 * A diff step compares the merge-base with a snapshot of the working copy, and `${as}_delta`
 * holds what changed since the pipeline last ran on this checkout.
 */

/** Live per-step stdout kept for named vars, failure reports, and settled results. */
const LIVE_OUTPUT_LIMIT = Math.max(12_000, REPORT_OUTPUT_LIMIT)
/** Trailing window for AI verdict parsing — only the end of the stream matters. */
const VERDICT_SCAN_LIMIT = 16_384
const STEP_RESULT_LIMIT = 4000
/** Tries to start a remote sandbox before the run fails (or falls back to this machine). */
const REMOTE_START_ATTEMPTS = 3
const REMOTE_START_BACKOFF_MS = 500
/** Most bytes of an expanded step command, below the roughly 128 KB a single argument can hold. */
const COMMAND_LIMIT = 120_000

async function pauseUnlessCancelled(state: { cancelled: boolean }, ms: number): Promise<void> {
  if (state.cancelled || ms <= 0) return
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (state.cancelled) return
    await new Promise((resolve) => setTimeout(resolve, Math.min(200, end - Date.now())))
  }
}

export type AiAttemptResult = { exit: number; verdict: StepVerdict | null; output: string }

/** Keep in sync with ../shared/ai-step-attempt.ts (Full Check slices this file). */
export function resolveAiStepAttempt(
  result: AiAttemptResult,
  rungIndex: number,
  chainLength: number
): number | null {
  if (result.verdict === 'pass') return 0
  if (result.verdict === 'fail') return 1
  const providerReason = providerFailure(result.output)
  if (result.exit === 127 || providerReason) {
    if (rungIndex >= chainLength - 1) return result.exit === 127 ? 127 : 1
    return null
  }
  return result.exit
}

function remoteStartErrorMessage(error: unknown): string {
  return String((error as Error)?.message ?? error)
}

/**
 * Leave a failed step somewhere an agent can read it. The file lives in the
 * working copy that failed (which may be a worktree), so a terminal sitting in
 * that folder can refer to it by the relative path every agent is handed.
 */
function writeFailureReport(
  cwd: string,
  pipelineName: string,
  pipelineId: string,
  branch: string,
  node: PipelineNode | undefined,
  output: string,
  code: number
): string | undefined {
  if (!node) return undefined
  try {
    const file = path.join(cwd, FAILURE_REPORT_REL)
    const dir = path.dirname(file)
    fs.mkdirSync(dir, { recursive: true })

    const ignore = path.join(dir, '.gitignore')
    const current = fs.existsSync(ignore) ? fs.readFileSync(ignore, 'utf8') : ''
    const next = gitignoreWithEntry(current, path.basename(file))
    if (next !== null) fs.writeFileSync(ignore, next, 'utf8')

    fs.writeFileSync(
      file,
      failureReport({
        pipeline: pipelineName,
        pipelineId,
        step: node.name || node.id,
        branch,
        cwd,
        cmd: node.cmd,
        code,
        output
      }),
      'utf8'
    )
    return file
  } catch {
    // A read-only checkout is not a reason to fail the run.
    return undefined
  }
}

interface Active {
  runId: string
  cwd: string
  branch: string
  origin: RunOrigin
  session: PtySession | null
  remote: RemoteWorkspace | null
  /** Aborts sandbox creation and in-flight remote commands on cancel. */
  abort: AbortController
  sessionBusy: boolean
  currentShellId: string | null
  aiProcs: Map<string, pty.IPty>
  oneshots: Map<string, ChildProcess>
  finishers: Map<string, (code: number) => void>
  cancelled: boolean
}

/** Snapshots for git steps: the working copy as a tree, and where the branch left a base. */
export interface RunTrees {
  /** The working copy as a tree id, or undefined outside a git checkout. */
  capture(cwd: string): Promise<string | undefined>
  mergeBase(cwd: string, base: string): Promise<string>
}

const checkoutTrees: RunTrees = {
  capture: (cwd) => captureTree(cwd).catch(() => undefined),
  mergeBase
}

/** `${name_delta}` for each ancestor diff step that succeeded; a named output of the same name wins. */
function gitDeltaVars(graph: RunGraph, id: string): Record<string, string> {
  const ancestorIds = new Set(ancestors(graph.nodes, id))
  return Object.fromEntries(
    graph.nodes
      .filter((n) => n.op === 'diff' && n.as && ancestorIds.has(n.id) && graph.stepResults.get(n.id)?.ok)
      .map((n) => [`${n.as}_delta`, graph.deltas[n.id] ?? ''])
  )
}

/** `${name_file}` for each ancestor git step that succeeded; a named output of the same name wins. */
function gitFileVars(graph: RunGraph, id: string): Record<string, string> {
  const ancestorIds = new Set(ancestors(graph.nodes, id))
  return Object.fromEntries(
    graph.nodes
      .filter((n) => n.type === 'git' && ancestorIds.has(n.id) && graph.stepResults.get(n.id)?.ok)
      .map((n) => [`${n.as ?? n.id}_file`, gitArtifactPath(n, graph.pipelineId)])
  )
}

interface RunGraph {
  pipelineId: string
  /** The run goes to a sandbox, so git results must not carry what the snapshot leaves out. */
  remote: boolean
  nodes: PipelineNode[]
  indexOf: Map<string, number>
  byId: Map<string, PipelineNode>
  outputs: Record<string, string>
  /** Full result text of each finished git step; `outputs` keeps only the tail. */
  artifacts: Record<string, string>
  /** Each diff step's changes since the pipeline's previous run here (`${as}_delta`). */
  deltas: Record<string, string>
  /** The working copy as a tree, taken once when the first diff step needs it. */
  tree?: Promise<string | undefined>
  /** Which steps wait, run, passed, failed or were skipped: the proved model in shared/verified. */
  run: VerifiedRun
  stepResults: Map<string, PipelineStepResult>
  failedAt?: number
  failedNodeId?: string
  failedCode: number
}

const treeKey = (cwd: string, pipelineId: string): string => `${cwd}\0${pipelineId}`

function defaultStepResult(nodeId: string): PipelineStepResult {
  return { nodeId, ok: false, code: 0, skipped: true, output: '' }
}

function settleSteps(nodes: PipelineNode[], stepResults: Map<string, PipelineStepResult>): PipelineStepResult[] {
  return nodes.map((node) => stepResults.get(node.id) ?? defaultStepResult(node.id))
}

/** Why a pipeline cannot run, or null. Remote runs are deferred while `REMOTE_ENABLED` is off. */
function runBlocker(pipeline: Pipeline): string | null {
  const remote = pipeline.target === 'remote'
  if (remote && !REMOTE_ENABLED) return 'Remote pipelines are not available yet. Set "Runs on" to this machine.'
  return validateRunnable(pipeline.nodes) ?? (remote ? validateRemoteGit(pipeline.nodes) : null)
}

export class PipelineRunner {
  private active = new Map<string, Active>()
  /** Killed run processes that may not have exited yet: pid to the folder the run used. */
  private terminating = new Map<number, string>()
  private waiters = new Map<string, ((result: PipelineRunResult) => void)[]>()
  private finished = new Map<string, PipelineRunResult>()
  /** The working-copy tree each pipeline's last finished run diffed, per checkout. */
  private lastTrees = new Map<string, string>()
  /** The app is quitting: nothing starts any more, not even a run that already waits for its slot. */
  private closed = false

  constructor(
    private emit: (e: RunEvent) => void,
    private openRemote: OpenRemote = openRemoteWorkspace,
    private trees: RunTrees = checkoutTrees
  ) {}

  async run(
    pipeline: Pipeline,
    cwd: string,
    branch: string,
    origin: RunOrigin = 'app',
    signal?: AbortSignal
  ): Promise<PipelineRunResult> {
    if (signal?.aborted || this.closed) {
      return {
        runId: `${pipeline.id}:cancelled`,
        pipelineId: pipeline.id,
        ok: false,
        cancelled: true,
        steps: []
      }
    }
    const existing = this.active.get(pipeline.id)
    if (existing) {
      await this.wait(existing.runId, signal)
      return this.run(pipeline, cwd, branch, origin, signal)
    }
    const runId = this.start(pipeline, cwd, branch, origin)
    const cancel = (): void => this.cancel(pipeline.id)
    signal?.addEventListener('abort', cancel, { once: true })
    try {
      return await this.wait(runId)
    } finally {
      signal?.removeEventListener('abort', cancel)
    }
  }

  /** The result of a run once it ends; undefined as soon as `signal` aborts, for a caller that only waits its turn. */
  private wait(runId: string): Promise<PipelineRunResult>
  private wait(runId: string, signal: AbortSignal | undefined): Promise<PipelineRunResult | undefined>
  private wait(runId: string, signal?: AbortSignal): Promise<PipelineRunResult | undefined> {
    const result = this.finished.get(runId)
    if (result) return Promise.resolve(result)
    return new Promise((resolve) => {
      const waiter = (ended: PipelineRunResult): void => {
        signal?.removeEventListener('abort', leave)
        resolve(ended)
      }
      const leave = (): void => {
        const left = (this.waiters.get(runId) ?? []).filter((other) => other !== waiter)
        if (left.length) this.waiters.set(runId, left)
        else this.waiters.delete(runId)
        resolve(undefined)
      }
      this.waiters.set(runId, [...(this.waiters.get(runId) ?? []), waiter])
      signal?.addEventListener('abort', leave, { once: true })
    })
  }

  private settle(result: PipelineRunResult): void {
    this.finished.set(result.runId, result)
    const waiters = this.waiters.get(result.runId) ?? []
    this.waiters.delete(result.runId)
    for (const resolve of waiters) resolve(result)
    setTimeout(() => this.finished.delete(result.runId), 60_000)
  }

  start(pipeline: Pipeline, cwd: string, branch: string, origin: RunOrigin = 'app'): string {
    if (this.closed) throw new Error('Farol is quitting.')
    if (checkoutLocked(cwd)) throw new Error(CHECKOUT_LOCKED)
    const existing = this.active.get(pipeline.id)
    if (existing && !existing.cancelled) return existing.runId
    // Cancelled runs may still be winding down. Re-assert cancel so any leftover
    // PTYs/oneshots die before this slot is reused (sync MCP callers cannot await).
    if (existing) this.cancel(pipeline.id)

    const runId = `${pipeline.id}:${Date.now()}`
    const state: Active = {
      runId,
      cwd,
      branch,
      origin,
      session: null,
      remote: null,
      abort: new AbortController(),
      sessionBusy: false,
      currentShellId: null,
      aiProcs: new Map(),
      oneshots: new Map(),
      finishers: new Map(),
      cancelled: false
    }
    this.active.set(pipeline.id, state)
    void this.execute(pipeline, cwd, state)
    return runId
  }

  cancel(pipelineId: string): void {
    const state = this.active.get(pipelineId)
    if (!state) return
    state.cancelled = true
    this.rememberProcesses(state)
    state.abort.abort()
    void state.remote?.close()
    state.session?.interrupt()
    for (const proc of state.aiProcs.values()) killPty(proc)
    state.aiProcs.clear()
    for (const child of state.oneshots.values()) {
      if (child.pid) killPidTree(child.pid)
    }
    state.oneshots.clear()
    for (const done of state.finishers.values()) done(130)
    state.finishers.clear()
    state.session?.kill()
  }

  /** Stop a run and wait until it has fully left `active`, so a re-run can start cleanly. */
  async cancelAndWait(pipelineId: string): Promise<void> {
    const state = this.active.get(pipelineId)
    if (!state) return
    const { runId } = state
    this.cancel(pipelineId)
    await this.wait(runId)
  }

  /** Stop every run for good, when the app quits. */
  shutdown(): void {
    this.closed = true
    this.cancelAll()
  }

  cancelAll(): void {
    for (const id of this.active.keys()) this.cancel(id)
  }

  /** Keep the run's process ids until they exit, so a delete waits for them even after the run is gone. */
  private rememberProcesses(state: Active): void {
    const pids = [
      state.session?.proc.pid,
      ...[...state.aiProcs.values()].map((proc) => proc.pid),
      ...[...state.oneshots.values()].map((child) => child.pid)
    ]
    for (const pid of pids) if (pid) this.terminating.set(pid, state.cwd)
  }

  /**
   * Stop every run working inside `dir` and wait, within `timeoutMs` in all, for the runs to end and
   * their processes to exit. A process that has not exited stays on `terminating`, so a retry still
   * waits for it. False when anything is still alive.
   */
  async cancelIn(dir: string, timeoutMs = 3000): Promise<boolean> {
    const deadline = Date.now() + timeoutMs
    const ids = [...this.active].filter(([, state]) => insideCheckout(dir, state.cwd)).map(([id]) => id)
    const ended = await finishesWithin(Promise.all(ids.map((id) => this.cancelAndWait(id))), timeoutMs)
    const waiting = [...this.terminating].filter(([, cwd]) => insideCheckout(dir, cwd)).map(([pid]) => pid)
    const exited = await waitForExit(waiting, Math.max(0, deadline - Date.now()))
    for (const pid of waiting) if (!stillRunning([pid]).length) this.terminating.delete(pid)
    return ended && exited
  }

  private async execute(pipeline: Pipeline, cwd: string, state: Active): Promise<void> {
    const { runId, branch, origin } = state
    const pipelineId = pipeline.id
    try {
      await this.executeRun(pipeline, cwd, state)
    } catch (error) {
      // Spawn / unexpected throws must still settle waiters (cancelAndWait).
      if (!this.finished.has(runId)) {
        const message = errorMessage(error)
        this.emit({
          kind: 'output',
          runId,
          pipelineId,
          branch,
          origin,
          index: 0,
          nodeId: pipeline.nodes[0]?.id ?? 'n1',
          chunk: `farol: ${message}\r\n`
        })
        this.emit({
          kind: 'end',
          runId,
          pipelineId,
          branch,
          origin,
          ok: false,
          failedAt: 0,
          failedNodeId: pipeline.nodes[0]?.id,
          cancelled: state.cancelled || undefined
        })
        this.settle({
          runId,
          pipelineId,
          ok: false,
          cancelled: state.cancelled || undefined,
          failedNodeId: pipeline.nodes[0]?.id,
          steps: []
        })
      }
    } finally {
      // Only drop active when this run still owns the slot — a newer re-run may
      // have replaced us while we were winding down.
      void state.remote?.close()
      if (this.active.get(pipelineId)?.runId === runId) {
        this.active.delete(pipelineId)
      }
    }
  }

  private async executeRun(pipeline: Pipeline, cwd: string, state: Active): Promise<void> {
    const { runId, branch, origin } = state
    const pipelineId = pipeline.id
    const remote = pipeline.target === 'remote'
    const invalid = runBlocker(pipeline)
    const nodes = invalid ? pipeline.nodes : (topoSort(pipeline.nodes) as PipelineNode[])
    const graph: RunGraph = {
      pipelineId,
      remote,
      nodes,
      indexOf: new Map(nodes.map((n, i) => [n.id, i])),
      byId: new Map(nodes.map((n) => [n.id, n])),
      outputs: {},
      artifacts: {},
      deltas: {},
      // An invalid pipeline (a cycle, duplicate ids) runs no step, and VerifiedRun refuses it.
      run: VerifiedRun.create(invalid ? [] : nodes),
      stepResults: new Map(),
      failedCode: 1
    }

    this.emit({ kind: 'start', runId, pipelineId, branch, origin, steps: nodes.length, cwd, startedAt: Date.now() })

    if (invalid) {
      this.settleInvalid(state, graph, invalid)
      return
    }

    if (remote) await this.runGitFirst(cwd, state, graph)
    const opened = remote
      ? await this.openRemoteWorkspace(cwd, state, graph, pipeline.fallbackLocal === true)
      : await this.openRunShell(cwd, state, graph)
    if (!opened) return

    const inflight = new Map<string, Promise<void>>()
    const pump = (): void => this.pumpReady(cwd, state, graph, inflight)

    pump()
    while (inflight.size) {
      await Promise.race(inflight.values())
      if (state.cancelled) {
        this.markUnstartedCancelled(state, graph)
        break
      }
      pump()
    }

    await state.remote?.close()
    this.finalizeGraph(pipeline, cwd, state, graph)
  }

  private emitOut(state: Active, graph: RunGraph, nodeId: string, chunk: string): void {
    const { runId, branch, origin } = state
    graph.outputs[nodeId] = appendTail(graph.outputs[nodeId] || '', plainText(chunk), LIVE_OUTPUT_LIMIT)
    this.emit({
      kind: 'output',
      runId,
      pipelineId: graph.pipelineId,
      branch,
      origin,
      index: graph.indexOf.get(nodeId) ?? 0,
      nodeId,
      chunk
    })
  }

  private settleInvalid(state: Active, graph: RunGraph, invalid: string): void {
    const { runId, branch, origin } = state
    const nodeId = graph.nodes[0]?.id ?? 'n1'
    this.emitOut(state, graph, nodeId, `farol: ${invalid}\r\n`)
    this.emit({
      kind: 'end',
      runId,
      pipelineId: graph.pipelineId,
      branch,
      origin,
      ok: false,
      failedAt: 0,
      failedNodeId: graph.nodes[0]?.id,
      cancelled: state.cancelled || undefined
    })
    this.settle({
      runId,
      pipelineId: graph.pipelineId,
      ok: false,
      cancelled: state.cancelled || undefined,
      failedNodeId: graph.nodes[0]?.id,
      steps: graph.nodes.map((node) => ({
        nodeId: node.id,
        ok: false,
        code: 1,
        skipped: true,
        output: node.id === nodeId ? `farol: ${invalid}` : ''
      }))
    })
  }

  /** End a run that could not start any step, saying why when there is a reason. */
  private failRun(state: Active, graph: RunGraph, reason?: string): void {
    const { runId, branch, origin } = state
    const nodeId = graph.nodes[0]?.id
    if (reason) this.emitOut(state, graph, nodeId ?? 'n1', `farol: ${reason}\r\n`)
    this.emit({
      kind: 'end',
      runId,
      pipelineId: graph.pipelineId,
      branch,
      origin,
      ok: false,
      failedAt: 0,
      failedNodeId: nodeId,
      cancelled: state.cancelled || undefined
    })
    this.settle({
      runId,
      pipelineId: graph.pipelineId,
      ok: false,
      cancelled: state.cancelled || undefined,
      failedNodeId: nodeId,
      steps: []
    })
  }

  /**
   * Tries to open the remote sandbox up to REMOTE_START_ATTEMPTS times; returns why it failed.
   * Not being signed in, or owing payment, is reported as is (`final`) and never retried.
   */
  private async retryOpenRemote(
    cwd: string,
    state: Active,
    graph: RunGraph,
    first: string
  ): Promise<{ reason: string; final: boolean }> {
    let failure = ''
    for (let attempt = 1; attempt <= REMOTE_START_ATTEMPTS && !state.remote; attempt++) {
      const retry = attempt > 1 ? ` (attempt ${attempt}/${REMOTE_START_ATTEMPTS})` : ''
      this.emitOut(state, graph, first, `farol: starting remote sandbox${retry}…\r\n`)
      try {
        const files = graph.nodes.filter((n) => Object.hasOwn(graph.artifacts, n.id)).map((n) => gitArtifactPath(n, graph.pipelineId))
        state.remote = await this.openRemote(cwd, state.abort.signal, files)
      } catch (error) {
        const stop = this.remoteStartStop(error, state, graph, first)
        if (stop !== undefined) return { reason: stop, final: true }
        failure = remoteStartErrorMessage(error)
        this.emitOut(state, graph, first, `farol: remote sandbox failed to start: ${failure}\r\n`)
        if (attempt < REMOTE_START_ATTEMPTS) {
          await new Promise((resolve) => setTimeout(resolve, REMOTE_START_BACKOFF_MS * attempt))
        }
      }
    }
    return { reason: failure, final: false }
  }

  /** Sign-in or payment required (retrying cannot help), or undefined to keep retrying. */
  private remoteStartStop(
    error: unknown,
    state: Active,
    graph: RunGraph,
    first: string
  ): string | undefined {
    if (state.cancelled) return ''
    if (error instanceof SignInRequired) {
      this.emitOut(state, graph, first, `farol: ${SIGN_IN_REQUIRED}\r\n`)
      return SIGN_IN_REQUIRED
    }
    if (error instanceof PaymentRequired) {
      this.emitOut(state, graph, first, `farol: ${error.message}\r\n`)
      return error.message
    }
    return undefined
  }

  private async openRemoteWorkspace(
    cwd: string,
    state: Active,
    graph: RunGraph,
    fallbackLocal: boolean
  ): Promise<boolean> {
    const first = graph.nodes[0]?.id ?? 'n1'
    const { reason, final } = await this.retryOpenRemote(cwd, state, graph, first)

    if (!state.remote) {
      if (state.cancelled) {
        this.failRun(state, graph, undefined)
        return false
      }
      if (fallbackLocal) {
        this.emitOut(state, graph, first, 'farol: falling back to this machine\r\n')
        return this.openRunShell(cwd, state, graph)
      }
      this.failRun(
        state,
        graph,
        final ? reason : `remote run could not start after ${REMOTE_START_ATTEMPTS} attempts: ${reason}`
      )
      return false
    }
    if (state.cancelled) {
      await state.remote.close()
      state.remote = null
      this.markUnstartedCancelled(state, graph)
    } else {
      this.emitOut(state, graph, first, `farol: running on remote sandbox (${state.remote.summary})\r\n`)
    }
    return true
  }

  private async openRunShell(cwd: string, state: Active, graph: RunGraph): Promise<boolean> {
    try {
      state.session = new PtySession({
        cwd,
        cols: 110,
        onData: (chunk) => {
          if (state.currentShellId) this.emitOut(state, graph, state.currentShellId, chunk)
        },
        onEnd: () => {
          state.session = null
        }
      })
    } catch (error) {
      const message = errorMessage(error)
      this.failRun(state, graph, `failed to spawn login shell: ${message}`)
      return false
    }

    const shellReady = await state.session.whenReady()
    if (state.cancelled) {
      state.session?.kill()
      state.session = null
    } else if (!shellReady) {
      this.emitOut(
        state,
        graph,
        graph.nodes[0]?.id ?? 'n1',
        'farol: login shell did not become ready; shell steps run as one-shot commands.\r\n'
      )
      state.session?.kill()
      state.session = null
    }
    return true
  }

  /** Steps a gated failure has skipped (its downstream cone) but not yet reported. */
  private reportConeSkips(state: Active, graph: RunGraph): void {
    const { runId, branch, origin } = state
    for (const { id } of graph.nodes) {
      if (graph.run.status(id) !== 'skipped' || graph.stepResults.has(id)) continue
      graph.stepResults.set(id, { nodeId: id, ok: false, code: 0, skipped: true, output: '' })
      this.emit({
        kind: 'step-end',
        runId,
        pipelineId: graph.pipelineId,
        branch,
        origin,
        index: graph.indexOf.get(id) ?? 0,
        nodeId: id,
        ok: false,
        code: 0,
        durationMs: 0,
        skipped: true
      })
    }
  }

  private async runGraphNode(
    cwd: string,
    state: Active,
    graph: RunGraph,
    node: PipelineNode
  ): Promise<void> {
    const { runId, branch, origin } = state
    const index = graph.indexOf.get(node.id) ?? 0
    this.emit({
      kind: 'step-start',
      runId,
      pipelineId: graph.pipelineId,
      branch,
      origin,
      index,
      nodeId: node.id
    })
    const vars = { ...gitFileVars(graph, node.id), ...gitDeltaVars(graph, node.id), ...ancestorVars(graph.nodes, node.id, { ...graph.outputs, ...graph.artifacts }, graph.stepResults) }
    const onChunk = (chunk: string): void => this.emitOut(state, graph, node.id, chunk)
    const startedAt = Date.now()
    const code =
      node.type === 'git'
        ? await this.runGitStep(node, cwd, state, graph, onChunk)
        : await this.runStep(node, cwd, state, onChunk, vars)
    const durationMs = Date.now() - startedAt
    const ok = code === 0 && !state.cancelled
    graph.stepResults.set(node.id, {
      nodeId: node.id,
      ok,
      code,
      output: (graph.outputs[node.id] || '').slice(-STEP_RESULT_LIMIT)
    })
    this.emit({
      kind: 'step-end',
      runId,
      pipelineId: graph.pipelineId,
      branch,
      origin,
      index,
      nodeId: node.id,
      ok,
      code,
      durationMs,
      cancelled: state.cancelled || undefined
    })
    // After a cancel the step ends skipped, whatever it returned.
    if (state.cancelled) graph.run.cancel()
    graph.run.finish(node.id, ok)
    if (state.cancelled || ok) return
    if (graph.failedNodeId === undefined) {
      graph.failedAt = index
      graph.failedNodeId = node.id
      graph.failedCode = code
    }
    this.reportConeSkips(state, graph)
  }

  private pumpReady(
    cwd: string,
    state: Active,
    graph: RunGraph,
    inflight: Map<string, Promise<void>>
  ): void {
    if (state.cancelled) return
    for (const id of graph.run.ready()) {
      const node = graph.byId.get(id)
      if (!node) continue
      graph.run.start(id)
      const p = this.runGraphNode(cwd, state, graph, node).finally(() => inflight.delete(id))
      inflight.set(id, p)
    }
  }

  /** Cancel skips every step that has not started; report each one not reported yet. */
  private markUnstartedCancelled(state: Active, graph: RunGraph): void {
    const { runId, branch, origin } = state
    graph.run.cancel()
    for (const n of graph.nodes) {
      if (graph.run.status(n.id) !== 'skipped' || graph.stepResults.has(n.id)) continue
      graph.stepResults.set(n.id, {
        nodeId: n.id,
        ok: false,
        code: 130,
        skipped: true,
        output: ''
      })
      this.emit({
        kind: 'step-end',
        runId,
        pipelineId: graph.pipelineId,
        branch,
        origin,
        index: graph.indexOf.get(n.id) ?? 0,
        nodeId: n.id,
        ok: false,
        code: 130,
        durationMs: 0,
        cancelled: true
      })
    }
  }

  private finalizeGraph(pipeline: Pipeline, cwd: string, state: Active, graph: RunGraph): void {
    const { runId, branch, origin } = state
    state.session?.kill()
    state.session = null
    if (state.cancelled) graph.run.cancel()
    const reportPath =
      graph.failedNodeId !== undefined && !state.cancelled
        ? writeFailureReport(
            cwd,
            pipeline.name,
            pipeline.id,
            branch,
            graph.byId.get(graph.failedNodeId),
            graph.outputs[graph.failedNodeId] || '',
            graph.failedCode
          )
        : undefined
    const endEvent: RunEvent = {
      kind: 'end',
      runId,
      pipelineId: graph.pipelineId,
      branch,
      origin,
      // Proved: once the run is settled, green means every step ran and passed.
      ok: graph.run.green,
      failedAt: graph.failedAt,
      failedNodeId: graph.failedNodeId,
      cancelled: state.cancelled || undefined,
      reportPath
    }
    this.emit(endEvent)
    if (!state.cancelled) void this.rememberTree(cwd, graph)
    this.settle({
      runId,
      pipelineId: graph.pipelineId,
      ok: endEvent.ok,
      cancelled: endEvent.cancelled,
      failedNodeId: graph.failedNodeId,
      reportPath,
      steps: settleSteps(graph.nodes, graph.stepResults)
    })
  }

  /** Git steps wait on nothing but other git steps, so a remote run does them before the sandbox opens. */
  private async runGitFirst(cwd: string, state: Active, graph: RunGraph): Promise<void> {
    for (const node of graph.nodes) {
      if (node.type !== 'git' || state.cancelled || graph.run.status(node.id) !== 'waiting') continue
      graph.run.start(node.id)
      await this.runGraphNode(cwd, state, graph, node)
    }
  }

  /** Run the fixed git command; keep its output as `${as}` text and write it to the step's file. */
  private async runGitStep(
    node: PipelineNode,
    cwd: string,
    state: Active,
    graph: RunGraph,
    onChunk: (chunk: string) => void
  ): Promise<number> {
    if (state.cancelled) return 130
    try {
      const { signal } = state.abort
      const range = await this.diffRange(node, cwd, graph)
      const shown = await this.gitToArtifact(node, cwd, graph, range, gitArtifactPath(node, graph.pipelineId), signal)
      graph.artifacts[node.id] = shown
      if (node.op === 'diff' && node.as && range) graph.deltas[node.id] = await this.gitDelta(node, cwd, graph, range, signal)
      onChunk(shown.replace(/\r?\n/g, '\r\n'))
      return 0
    } catch (error) {
      if (state.cancelled) return 130
      const { stderr, code } = error as { stderr?: string; code?: unknown }
      onChunk(`farol: ${(stderr || errorMessage(error)).trim().replace(/\r?\n/g, '\r\n')}\r\n`)
      return typeof code === 'number' ? code : 1
    }
  }

  /**
   * What a diff op compares: where the branch left `base` (HEAD without one) and the working copy
   * as a tree, taken once per run. Undefined outside a checkout, where git diffs the working copy.
   */
  private async diffRange(node: PipelineNode, cwd: string, graph: RunGraph): Promise<GitRange | undefined> {
    if (!isDiffOp(node.op)) return undefined
    graph.tree ??= this.trees.capture(cwd)
    const to = await graph.tree
    if (!to) return undefined
    return { from: node.base ? await this.trees.mergeBase(cwd, node.base) : 'HEAD', to }
  }

  /**
   * Run a git step's command into `rel` and return the text to show. A diff that can hold untracked
   * files (a snapshot) or leaves this machine (remote) leaves out likely-secret files (.env, keys).
   */
  private async gitToArtifact(
    node: PipelineNode,
    cwd: string,
    graph: RunGraph,
    range: GitRange | undefined,
    rel: string,
    signal: AbortSignal
  ): Promise<string> {
    const hidden =
      node.op === 'diff' && (graph.remote || range)
        ? (await listGitFiles(cwd, gitNamesArgs(node, range), signal)).filter(isSecretPath)
        : []
    const { preview, truncated } = await runGitToArtifact(cwd, gitArgs(node, hidden, range), rel, signal)
    return truncated ? `${preview}\n[cut here; the full text is in ${rel}]` : preview
  }

  /** What changed since this pipeline last ran on this checkout; empty on its first run. */
  private async gitDelta(node: PipelineNode, cwd: string, graph: RunGraph, range: GitRange, signal: AbortSignal): Promise<string> {
    const previous = this.lastTrees.get(treeKey(cwd, graph.pipelineId))
    if (!previous) return ''
    return this.gitToArtifact(node, cwd, graph, { from: previous, to: range.to }, gitDeltaPath(node, graph.pipelineId), signal)
  }

  /** Keep the tree this run diffed, so the next run's `${as}_delta` starts from it. */
  private async rememberTree(cwd: string, graph: RunGraph): Promise<void> {
    const tree = await graph.tree
    if (tree) this.lastTrees.set(treeKey(cwd, graph.pipelineId), tree)
  }

  private async runStep(
    node: PipelineNode,
    cwd: string,
    state: Active,
    onChunk: (chunk: string) => void,
    vars: Readonly<Record<string, string>>
  ): Promise<number> {
    const shell = node.type === 'shell'
    const cmd = expandWithin(node.cmd, vars, COMMAND_LIMIT, shell ? { quote: quoteShellArg } : undefined)
    if (cmd === null) {
      onChunk(`farol: the command is over ${COMMAND_LIMIT} bytes before any value is added\r\n`)
      return 1
    }
    return shell ? this.runShellStep(node, cmd, cwd, state, onChunk) : this.runAiStep(node, cmd, cwd, state, onChunk)
  }

  private async runShellStep(
    node: PipelineNode,
    cmd: string,
    cwd: string,
    state: Active,
    onChunk: (chunk: string) => void
  ): Promise<number> {
    if (state.cancelled) return 130
    if (state.remote) return this.runRemoteStep(state.remote, cmd, state, onChunk)
    if (state.session && !state.sessionBusy) {
      state.sessionBusy = true
      state.currentShellId = node.id
      try {
        const { code } = await state.session.exec(cmd)
        return code
      } finally {
        if (state.currentShellId === node.id) state.currentShellId = null
        state.sessionBusy = false
      }
    }
    return this.runOneshot(node.id, cmd, cwd, state, onChunk)
  }

  private async runRemoteStep(
    remote: RemoteWorkspace,
    cmd: string,
    state: Active,
    onChunk: (chunk: string) => void
  ): Promise<number> {
    try {
      return await remote.exec(cmd, onChunk)
    } catch (error) {
      if (state.cancelled) return 130
      onChunk(`farol: ${errorMessage(error)}\r\n`)
      return 127
    }
  }

  private async runAiStep(
    node: PipelineNode,
    cmd: string,
    cwd: string,
    state: Active,
    onChunk: (chunk: string) => void
  ): Promise<number> {
    if (state.cancelled) return 130
    const settings = await loadSettings()
    const primary = normalizeAi(node.ai)
    const chain: ModelChoice[] = [
      { agent: primary, ...(node.model ? { model: node.model } : {}) },
      ...pipelineModelFallbacks(settings, primary, node.model)
    ]
    const prompt = [cmd, verdictPromptSuffix()].join('\n')
    const via = openRouterAgent()
    let fallbackWait = 0

    for (let i = 0; i < chain.length; i++) {
      const code = await this.runAiFallbackRung(
        chain,
        i,
        node,
        prompt,
        via,
        cwd,
        state,
        onChunk,
        () => backoffDelayMs(++fallbackWait)
      )
      if (code !== null) return code
    }
    return 127
  }

  private async runAiFallbackRung(
    chain: ModelChoice[],
    index: number,
    node: PipelineNode,
    prompt: string,
    via: OpenRouterAgent,
    cwd: string,
    state: Active,
    onChunk: (chunk: string) => void,
    backoffMs: () => number
  ): Promise<number | null> {
    if (state.cancelled) return 130
    const rung = chain[index]!
    if (index > 0) {
      onChunk(`farol: Retrying with ${aiSelectionLabel(rung.agent, rung.model)}.\r\n`)
      await pauseUnlessCancelled(state, backoffMs())
      if (state.cancelled) return 130
    }
    const result = await this.runOneAiAttempt(node, prompt, rung.agent, rung.model, via, cwd, state, onChunk)
    if (state.cancelled || result.exit === 130) return 130
    return resolveAiStepAttempt(result, index, chain.length)
  }

  private runOneAiAttempt(
    node: PipelineNode,
    prompt: string,
    agent: AiProvider,
    model: string | undefined,
    via: OpenRouterAgent,
    cwd: string,
    state: Active,
    onChunk: (chunk: string) => void
  ): Promise<{ exit: number; verdict: StepVerdict | null; output: string }> {
    const spec = aiCommand(normalizeAi(agent), prompt, model, via)
    const bin = resolveBinFrom(spec.bins)
    if (!bin) {
      const listed = spec.bins.map((b) => `'${b}'`).join(' or ')
      onChunk(`farol: ${listed} is not on PATH. ${spec.hint}\r\n`)
      return Promise.resolve({ exit: 127, verdict: null, output: '' })
    }

    return new Promise((resolve) => {
      let collected = ''
      const finish = (exit: number, verdict: StepVerdict | null): void => {
        if (state.finishers.get(node.id) !== done) return
        state.finishers.delete(node.id)
        const proc = state.aiProcs.get(node.id)
        if (proc) state.aiProcs.delete(node.id)
        resolve({ exit, verdict, output: collected })
      }
      const done = (code: number): void => finish(code, null)
      state.finishers.set(node.id, done)
      if (state.cancelled) {
        finish(130, null)
        return
      }

      let proc: pty.IPty
      const env = aiEnv(normalizeAi(agent), via)
      applyOpencodeConfig(env, spec.opencodeConfig)
      try {
        proc = pty.spawn(bin, spec.args, {
          name: 'xterm-256color',
          cols: 110,
          rows: 40,
          cwd,
          env
        })
      } catch (err) {
        onChunk(`farol: ${errorMessage(err)}\r\n`)
        finish(127, null)
        return
      }
      state.aiProcs.set(node.id, proc)
      proc.onData((chunk) => {
        collected = appendTail(collected, plainText(chunk), VERDICT_SCAN_LIMIT)
        onChunk(chunk)
      })
      proc.onExit(({ exitCode, signal }) => {
        const exit = exitCode === 0 ? (exitCodeFromSignal(signal) ?? 0) : exitCode
        const exitFromVerdict = (verdict: StepVerdict | null): number =>
          verdict === 'pass' ? 0 : verdict === 'fail' ? 1 : exit
        const verdict = parseVerdict(collected)
        if (verdict) finish(exitFromVerdict(verdict), verdict)
        else {
          void verdictFromOutput(collected).then((jevVerdict) =>
            finish(exitFromVerdict(jevVerdict), jevVerdict)
          )
        }
      })
      if (state.cancelled) {
        killPty(proc)
        finish(130, null)
      }
    })
  }

  private runOneshot(
    nodeId: string,
    cmd: string,
    cwd: string,
    state: Active,
    onChunk: (chunk: string) => void
  ): Promise<number> {
    return new Promise((resolve) => {
      const shell = defaultShell()
      const family = shellFamily(shell)
      const args = family === 'powershell' ? ['-NoLogo', '-Command', cmd] : ['-lc', cmd]
      let child: ChildProcess
      try {
        // Nobody can type into a one-shot step, so one that reads stdin gets its end instead of waiting for ever.
        child = spawn(shell, args, { cwd, env: pipelineEnv(), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
      } catch (err) {
        onChunk(`farol: ${errorMessage(err)}\r\n`)
        resolve(127)
        return
      }
      state.oneshots.set(nodeId, child)
      const push = (chunk: string): void => {
        onChunk(chunk.replace(/\r?\n/g, '\r\n'))
      }
      // The streams decode, so a character split between two reads stays whole.
      child.stdout?.setEncoding('utf8').on('data', push)
      child.stderr?.setEncoding('utf8').on('data', push)
      child.on('error', (err) => {
        if (state.oneshots.get(nodeId) === child) state.oneshots.delete(nodeId)
        onChunk(`farol: ${err.message}\r\n`)
        resolve(127)
      })
      child.on('close', (code, signal) => {
        if (state.oneshots.get(nodeId) === child) state.oneshots.delete(nodeId)
        // A signalled step reports 128+signum, so an out-of-memory crash
        // (SIGABRT, 134) is not mistaken for a cancellation (SIGINT, 130).
        resolve(state.cancelled ? 130 : (exitCodeFromSignal(signal) ?? code ?? 127))
      })
    })
  }
}
