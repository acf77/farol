import {
  defaultPlanSelection,
  observeToolUse,
  toolPolicyFor,
  toolSelectionState,
  type ToolPolicy,
  type ToolSelection
} from '../shared/tool-policy'
import type { Task } from './agent-task'
import { selectTools } from './jev'
import { logJev } from './jev-log'

/**
 * Resolve the turn's tool policy. Build asks Jev for a focus among all
 * host-prepared foci; uncertainty restores every Build family (edit, web, shell).
 * Plan asks Jev only among read-only foci (`inspect` / `answer`) and soft-fails
 * to inspect, so Plan never has a shell. `toolPolicyFor` rejects stale or unknown foci before apply.
 */
export async function resolveToolPolicy(
  task: Task,
  opening: string,
  attempt: number
): Promise<ToolPolicy> {
  const mode = task.request.mode === 'plan' ? 'plan' : 'build'
  // Build keeps every managed tool (files, web and the sandboxed shell). A focus picked before the turn
  // could take away the edits the task turned out to need.
  if (mode === 'build') {
    task.toolSelection = { kind: 'fallback-full', reason: 'build' }
    task.toolSelectionAttempt = attempt
    return toolPolicyFor(task.toolSelection)
  }
  if (task.toolSelection && task.toolSelectionAttempt === attempt) {
    return toolPolicyFor(task.toolSelection)
  }
  const state = toolSelectionState({
    task: task.request.prompt,
    opening,
    mode,
    attempt
  })
  const selected = await selectTools(state, { attempt, mode })
  const resolved: ToolSelection =
    selected ??
    (mode === 'plan' ? defaultPlanSelection() : { kind: 'fallback-full', reason: 'jev-unavailable' })
  task.toolSelection = resolved
  task.toolSelectionAttempt = attempt
  return toolPolicyFor(resolved)
}

/** Diagnostic-only: log omitted-family tool cards without killing the run. */
export function observeTools(task: Task, policy: ToolPolicy, toolNames: string[], attempt: number): void {
  const observation = observeToolUse(policy, toolNames)
  if (!observation.violations.length && !observation.unknownCount) return
  logJev({
    timestamp: new Date().toISOString(),
    purpose: 'tool-observation',
    taskId: task.request.id,
    attempt,
    provider: task.request.provider,
    selection: policy.selection.kind,
    used: observation.used,
    violations: observation.violations,
    unknownCount: observation.unknownCount
  })
}
