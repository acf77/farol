/**
 * Agents and pipeline runs emit events far faster than the eye reads them, and
 * each one used to re-render the whole workspace. Fold a window's worth into a
 * single pass instead — still well under a frame's worth of latency.
 */
const STREAM_FLUSH_MS = 60
/** Past this many waiting events, the oldest output is dropped; with none to drop, they are flushed at once. */
const MAX_STREAM_QUEUE = 400

/**
 * Only `output` is ever dropped. A run's start and steps, or an approval, are said once: without one the
 * icons stay idle through the whole run, or the chat waits for an answer nobody was asked for.
 */
export function coalesceAndFlush<T extends { kind: string }>(opts: {
  same: (last: T, incoming: T) => boolean
  merge: (last: T, incoming: T) => void
  flush: (batch: T[]) => void
}): { push: (item: T) => void; dispose: () => void } {
  const queue: T[] = []
  let timer: number | null = null
  const dispose = (): void => {
    if (timer !== null) window.clearTimeout(timer)
    timer = null
  }
  const run = (): void => {
    dispose()
    if (!queue.length) return
    opts.flush(queue.splice(0))
  }
  return {
    push(item) {
      const last = queue[queue.length - 1]
      if (last && opts.same(last, item)) opts.merge(last, item)
      else queue.push(item)
      if (queue.length > MAX_STREAM_QUEUE) {
        const oldest = queue.findIndex((event) => event.kind === 'output')
        if (oldest < 0) return run()
        queue.splice(oldest, 1)
      }
      if (timer === null) timer = window.setTimeout(run, STREAM_FLUSH_MS)
    },
    dispose
  }
}
