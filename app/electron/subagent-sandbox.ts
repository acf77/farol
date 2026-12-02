/**
 * Farol's own confinement of a subagent whose CLI has no sandbox that Farol can rely on, on macOS: a Seatbelt
 * profile applied through `sandbox-exec`. It does not depend on which tools the CLI offers, so an edit tool
 * given an absolute path is stopped as a shell command is. The process, and everything it starts, cannot write
 * outside its Chat folder in the private copy, or into any checkout or the repository's Git data. Reading and the network stay
 * as they are. Codex runs under its own sandbox instead: one sandbox cannot start inside another.
 */

import fs from 'fs'
import { parseWorktreeList } from '../shared/worktree'
import { realPath } from './confine'
import { git } from './delegate-snapshot'

export const SANDBOX_EXEC = '/usr/bin/sandbox-exec'

/** Whether Farol can confine a subagent on this machine. */
export function canConfine(): boolean {
  return process.platform === 'darwin' && fs.existsSync(SANDBOX_EXEC)
}

/** The folders a subagent must not write to: every checkout of the repository `cwd` is in, and its Git data. */
export async function protectedFolders(cwd: string, signal?: AbortSignal): Promise<string[]> {
  const common = (await git(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir'], undefined, signal)).trim()
  const checkouts = parseWorktreeList(await git(cwd, ['worktree', 'list', '--porcelain'], undefined, signal)).map((tree) => tree.path)
  return [...new Set((await Promise.all([common, ...checkouts].map(realPath))).filter((dir): dir is string => !!dir))]
}

/** A path as a Seatbelt string. */
const quoted = (value: string): string => `"${value.replace(/[\\"]/g, '\\$&')}"`

/**
 * Allow writes only in the Chat folder in the private copy, except for protected paths and /dev/null.
 */
export function seatbeltProfile(protect: readonly string[], own: string): string {
  return [
    '(version 1)',
    '(allow default)',
    '(deny file-write*',
    ...protect.map((dir) => `  (subpath ${quoted(dir)})`),
    '  (regex #"/[.][gG][iI][tT](/|$)")',
    '  (regex #"/[.][fF][aA][rR][oO][lL](/|$)")',
    `  (require-all (require-not (subpath ${quoted(own)})) (require-not (literal "/dev/null"))))`
  ].join('\n')
}

/** The profile for a subagent working in `copyCwd`. */
export async function confinementFor(protect: readonly string[], copyCwd: string): Promise<string> {
  return seatbeltProfile(protect, await fs.promises.realpath(copyCwd))
}

/** `bin` and `args` run under `profile`. */
export function confined(bin: string, args: string[], profile: string): { bin: string; args: string[] } {
  return { bin: SANDBOX_EXEC, args: ['-p', profile, bin, ...args] }
}
