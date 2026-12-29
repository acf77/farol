import { catalogShellCommands, matchedCatalogShells, pipelinesForCatalogCmds } from '../shared/catalog-shell'
import { lastControlLine } from '../shared/control-line'
import { PIPELINES_MARKER } from '../shared/questions'
import type { Pipeline } from '../shared/types'

/**
 * When the agent shelled catalog step cmds itself, it must still select the
 * pipelines that own those cmds. Opting out with [] after a private `npm test`
 * is how Codex skips Farol validation.
 */
export function catalogShellBypassError(
  shellInvocations: string[],
  available: Pipeline[],
  selected: Pipeline[]
): string | undefined {
  const catalog = catalogShellCommands(available)
  const matched = matchedCatalogShells(shellInvocations, catalog)
  if (!matched.length) return undefined
  const required = pipelinesForCatalogCmds(available, matched)
  if (!required.length) return undefined
  const selectedIds = new Set(selected.map((pipeline) => pipeline.id))
  const missing = required.filter((pipeline) => !selectedIds.has(pipeline.id))
  if (!missing.length) return undefined
  const cmds = matched.map((cmd) => `\`${cmd}\``).join(', ')
  const ids = missing.map((pipeline) => pipeline.id)
  return (
    `You ran catalog shell command(s) yourself (${cmds}). ` +
    `Do not do that — select the owning pipeline(s) via ${PIPELINES_MARKER} ${JSON.stringify(ids)} ` +
    `and let Farol execute them.`
  )
}

export function parsePipelineIds(output: string): { ids: string[] } | { error: string } {
  const raw = lastControlLine(output, PIPELINES_MARKER)
  if (raw === undefined) {
    return { error: `End your response with ${PIPELINES_MARKER} followed by a JSON array of pipeline ids.` }
  }
  try {
    const ids = JSON.parse(raw) as unknown
    if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string')) {
      return { error: `The value after ${PIPELINES_MARKER} must be a JSON array of pipeline id strings.` }
    }
    return { ids }
  } catch {
    return { error: `The value after ${PIPELINES_MARKER} must be a JSON array.` }
  }
}

export function selectedPipelines(
  output: string,
  available: Pipeline[]
): { pipelines: Pipeline[]; error?: string } {
  const parsed = parsePipelineIds(output)
  if ('error' in parsed) return { pipelines: [], error: parsed.error }
  // An empty array means the agent made no file changes and wants to skip
  // validation — that is intentional, not a parse error.
  if (!parsed.ids.length) return { pipelines: [] }

  const byId = new Map(available.map((pipeline) => [pipeline.id, pipeline]))
  const selected: Pipeline[] = []
  const unknown: string[] = []
  for (const id of parsed.ids) {
    const pipeline = byId.get(id)
    if (!pipeline) unknown.push(id)
    else if (!selected.includes(pipeline)) selected.push(pipeline)
  }
  if (unknown.length) {
    return { pipelines: [], error: `Unknown pipeline id${unknown.length === 1 ? '' : 's'}: ${unknown.join(', ')}` }
  }
  return { pipelines: selected }
}
