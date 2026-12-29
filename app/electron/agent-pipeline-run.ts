import type { Pipeline, PipelineRunResult, PipelineStepResult } from '../shared/types'
import { topoSort, validateRunnable } from '../shared/graph'
import { scopedRuntimeId } from '../shared/runtime'
import type { PipelineRunner } from './runner'

const AGENT_RUN_TIMEOUT_MS = 15 * 60 * 1000
const AGENT_STEP_OUTPUT_LIMIT = 4000

function agentStepLabel(step: PipelineStepResult | undefined): string {
  if (!step || step.skipped) return 'SKIP'
  return step.ok ? 'PASS' : 'FAIL'
}

function agentRunOutcomeLabel(cancelled: boolean | undefined, ok: boolean): string {
  if (cancelled) return 'CANCELLED'
  return ok ? 'PASSED' : 'FAILED'
}

function formatAgentRunReport(
  pipelineName: string,
  branch: string,
  nodes: { id: string; name: string }[],
  result: PipelineRunResult
): string {
  const steps = new Map(result.steps.map((step) => [step.nodeId, step]))
  const lines = [`${agentRunOutcomeLabel(result.cancelled, result.ok)}: ${pipelineName} on ${branch}`, '']
  for (const n of nodes) {
    const step = steps.get(n.id)
    const label = agentStepLabel(step)
    lines.push(`[${label}] ${n.name || n.id}${label === 'FAIL' ? ` (exit ${step?.code})` : ''}`)
  }
  for (const n of nodes) {
    const step = steps.get(n.id)
    if (agentStepLabel(step) !== 'FAIL') continue
    const text = (step?.output ?? '').trim().slice(-AGENT_STEP_OUTPUT_LIMIT)
    if (text) lines.push('', `--- output: ${n.name || n.id} ---`, text)
  }
  return lines.join('\n')
}

/**
 * Run a pipeline an agent or a git hook asked for, and report how that very run ended. It goes through the
 * app's own runner, so the run tab, streaming log, and sidebar status behave as if a person clicked Run.
 * `signal` aborts when whoever asked is gone: the run stops, and one still waiting for its slot never starts.
 */
export async function runForAgent(
  runner: Pick<PipelineRunner, 'run'>,
  pipeline: Pipeline,
  cwd: string,
  branch: string,
  projectPath: string,
  signal: AbortSignal
): Promise<{ text: string; failed: boolean }> {
  const nodes = topoSort(pipeline.nodes) ?? []
  const invalid = validateRunnable(pipeline.nodes)
  if (invalid || !nodes.length) return { text: `FAILED: ${pipeline.name} — ${invalid || 'empty pipeline'}`, failed: true }

  // Keep MCP runs off the UI `pipeline:` slot so a user Run and an agent
  // `run_pipeline` of the same definition cannot join or orphan each other.
  // Requests from several worktrees share the slot and take turns: `run` waits for the
  // slot, then runs in its own `cwd` and answers with that run's result, never another's.
  const runtimePipeline = { ...pipeline, id: scopedRuntimeId(projectPath, `mcp-pipeline:${pipeline.id}`) }
  const timeout = new AbortController()
  const timer = setTimeout(() => timeout.abort(), AGENT_RUN_TIMEOUT_MS)
  try {
    const result = await runner.run(runtimePipeline, cwd, branch, 'agent', AbortSignal.any([signal, timeout.signal]))
    if (timeout.signal.aborted && !result.ok) return { text: `TIMED OUT after 15 minutes: ${pipeline.name}`, failed: true }
    return { text: formatAgentRunReport(pipeline.name, branch, nodes, result), failed: !result.ok }
  } finally {
    clearTimeout(timer)
  }
}
