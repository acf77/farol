import { execFile } from 'child_process'
import { aiEnv, resolveBin } from './bin'

/** `extraEnv` is added to the environment of this one command; `signal` ends it, or keeps it from starting. */
export function execCli(
  bin: string,
  cwd: string,
  args: string[],
  timeout: number,
  extraEnv?: Record<string, string>,
  signal?: AbortSignal
): Promise<{ code: number; out: string; err: string }> {
  // Node starts the process first and kills it after, even when the signal has already aborted.
  if (signal?.aborted) return Promise.resolve({ code: 1, out: '', err: 'Stopped before it began.' })
  const resolved = resolveBin(bin) ?? bin
  const env = { ...aiEnv(), ...extraEnv }
  return new Promise((resolve) => {
    execFile(
      resolved,
      args,
      { cwd, timeout, maxBuffer: 4 * 1024 * 1024, env, signal },
      (error, stdout, stderr) => {
        const code =
          error && typeof (error as NodeJS.ErrnoException & { code?: number }).code === 'number'
            ? ((error as unknown as { code: number }).code as number)
            : error
              ? 1
              : 0
        resolve({ code, out: stdout.toString(), err: stderr.toString() })
      }
    )
  })
}
