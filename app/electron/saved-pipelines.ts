import type { Pipeline } from '../shared/types'
import { savedPipelineId } from '../shared/runtime'
import { loadPipelines } from './store'

/** The real folder of the open project that a runner slot id belongs to, or undefined when no open project has it. */
export type PipelineHome = (slotId: string) => Promise<string | undefined>

/**
 * The saved pipelines behind the slot ids in `asked`, still under those ids. A request only names pipelines: what they
 * run always comes from a project's file, never from the request. That project is the one the id belongs to, not the
 * folder the work runs in, which may be a subfolder or another repository inside the project.
 */
export async function savedPipelines(homeOf: PipelineHome, asked: unknown): Promise<Pipeline[]> {
  if (!Array.isArray(asked)) return []
  const files = new Map<string, Pipeline[]>()
  const found: Pipeline[] = []
  for (const item of asked as unknown[]) {
    const id = (item as { id?: unknown } | null)?.id
    const home = typeof id === 'string' ? await homeOf(id) : undefined
    if (typeof id !== 'string' || !home) continue
    const saved = files.get(home) ?? (await loadPipelines(home))
    files.set(home, saved)
    const pipeline = saved.find((one) => one.id === savedPipelineId(id))
    if (pipeline) found.push({ ...pipeline, id })
  }
  return found
}
