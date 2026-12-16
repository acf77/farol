/**
 * Snapshots of a checkout taken around a subagent run, so its changes can be
 * shown on their own and undone without touching the developer's branch,
 * index or stash list. Chat also snapshots around each agent turn, to see
 * whether it changed files however it wrote them, and pipeline git steps diff
 * against one.
 *
 * A snapshot is a git tree of the working copy — tracked and untracked files,
 * `.gitignore` respected — written through a throwaway index file. Starting
 * that index from a copy of the real one means `git add -A` only rehashes
 * files that changed.
 */

import { execFile, type ExecFileOptions, type SpawnOptions } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { isSecretPath } from '../shared/git-status'
import { killPidTree } from './kill'

const GIT_TIMEOUT_MS = 30_000

/** Bound every snapshot Git command and stop its process group, including filters, on cancellation or timeout. */
export function git(cwd: string, args: string[], env?: Record<string, string>, signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('Git operation stopped.'))
    let stopped: string | undefined
    const options = {
      cwd,
      detached: process.platform !== 'win32',
      maxBuffer: 16 * 1024 * 1024,
      env: env ? { ...process.env, ...env } : process.env
    } satisfies ExecFileOptions & Pick<SpawnOptions, 'detached'>
    const child = execFile(
      'git',
      ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', ...args],
      options,
      (error, stdout, stderr) => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', abort)
        if (error && child.pid) killPidTree(child.pid)
        if (stopped) reject(new Error(stopped))
        else if (error) reject(new Error(stderr.trim() || error.message))
        else resolve(stdout)
      }
    )
    const stop = (reason: string): void => {
      stopped ??= reason
      if (child.pid) killPidTree(child.pid)
      else child.kill('SIGKILL')
    }
    const abort = (): void => stop('Git operation stopped.')
    const timer = setTimeout(() => stop('Git operation timed out.'), GIT_TIMEOUT_MS)
    signal?.addEventListener('abort', abort, { once: true })
    if (signal?.aborted) abort()
  })
}

export interface Capture {
  tree: string
  /** Changed or untracked files over the size limit, left out of `tree`. */
  skipped: string[]
}

/** Modified and untracked files larger than `maxBytes`, as paths relative to `root`. */
async function oversized(root: string, maxBytes: number, signal?: AbortSignal): Promise<string[]> {
  const listed = await git(root, ['ls-files', '-z', '--modified', '--others', '--exclude-standard'], undefined, signal)
  const big: string[] = []
  for (const file of new Set(listed.split('\0').filter(Boolean))) {
    try {
      if (fs.statSync(path.join(root, file)).size > maxBytes) big.push(file)
    } catch {
      /* deleted since listing */
    }
  }
  return big
}

/**
 * The working copy as a tree, with an optional size limit on what is added.
 * Undefined outside a git checkout. Starting the throwaway index from a copy
 * of the real one means `git add -A` only rehashes files that changed.
 */
export async function captureLimited(cwd: string, maxBytes?: number, untrusted = false, signal?: AbortSignal): Promise<Capture | undefined> {
  let root: string
  let realIndex: string
  try {
    root = (await git(cwd, ['rev-parse', '--show-toplevel'], undefined, signal)).trim()
    realIndex = path.resolve(root, (await git(root, ['rev-parse', '--git-path', 'index'], undefined, signal)).trim())
  } catch {
    return undefined
  }
  const skipped = maxBytes === undefined ? [] : await oversized(root, maxBytes, signal)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'farol-snap-'))
  const index = path.join(dir, 'index')
  try {
    if (fs.existsSync(realIndex)) fs.copyFileSync(realIndex, index)
    const env: Record<string, string> = { GIT_INDEX_FILE: index }
    if (untrusted) {
      const names = await git(root, ['config', '--null', '--list', '--name-only'], undefined, signal)
      const filters = new Set(names.split('\0').map((name) => /^filter\.(.+)\.(?:clean|process|required)$/i.exec(name)?.[1]).filter((name): name is string => !!name))
      const options = [...filters].flatMap((name) => [
        [`filter.${name}.clean`, ''],
        [`filter.${name}.process`, ''],
        [`filter.${name}.required`, 'false']
      ])
      env.GIT_CONFIG_COUNT = String(options.length)
      options.forEach(([key, value], i) => {
        env[`GIT_CONFIG_KEY_${i}`] = key
        env[`GIT_CONFIG_VALUE_${i}`] = value
      })
    }
    if (skipped.length) {
      const specs = path.join(dir, 'pathspecs')
      fs.writeFileSync(specs, ['.', ...skipped.map((file) => `:(exclude,literal)${file}`)].join('\0'))
      await git(root, ['add', '-A', '--pathspec-from-file', specs, '--pathspec-file-nul'], env, signal)
    } else await git(root, ['add', '-A', '--', '.'], env, signal)
    return { tree: (await git(root, ['write-tree'], env, signal)).trim(), skipped }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

/** The working copy of `cwd`'s checkout as a tree id, or undefined outside a git checkout. */
export async function captureTree(cwd: string, untrusted = false, signal?: AbortSignal): Promise<string | undefined> {
  return (await captureLimited(cwd, undefined, untrusted, signal))?.tree
}

/** Where `HEAD`'s branch left `base`: the commit a branch diff starts from. Rejects when `base` is unknown. */
export async function mergeBase(cwd: string, base: string): Promise<string> {
  return (await git(cwd, ['merge-base', base, 'HEAD'])).trim()
}

/** The paths that differ between two snapshots, relative to the checkout root. */
export async function changedPaths(cwd: string, before: string, after: string): Promise<string[]> {
  if (before === after) return []
  return (await git(cwd, ['diff', '--name-only', '--no-renames', '--no-ext-diff', '--no-textconv', '-z', before, after])).split('\0').filter(Boolean)
}

/** `git diff --stat` between two snapshots; empty when nothing changed. */
export async function treeDiffStat(cwd: string, before: string, after: string, signal?: AbortSignal): Promise<string> {
  if (before === after) return ''
  return (await git(cwd, ['diff', '--stat', '--no-color', '--no-ext-diff', '--no-textconv', before, after], undefined, signal)).trimEnd()
}

/** The patch between two snapshots, cut at `max` characters. Files that may hold secrets are left out, since this text reaches an agent. */
export async function treeDiff(cwd: string, before: string, after: string, max = 20_000): Promise<string> {
  const paths = await changedPaths(cwd, before, after)
  const safe = paths.filter((p) => !isSecretPath(p))
  if (!safe.length) return paths.length ? '[the changed files may hold secrets, so their diff is not shown]' : ''
  const args = ['diff', '--no-color', '--no-ext-diff', '--no-textconv', before, after, '--', ...safe.map((p) => `:(literal)${p}`)]
  const omitted = paths.length - safe.length ? `\n[${paths.length - safe.length} file(s) that may hold secrets are not shown]` : ''
  const patch = (await git(cwd, args)).trimEnd() + omitted
  return patch.length > max ? `${patch.slice(0, max)}\n[cut here: the diff is longer]` : patch
}

const REF_ROOT = 'refs/farol/delegate'

/** Ref names allow only a narrow alphabet; task and run ids may hold anything. */
function refPart(id: string): string {
  return id.replace(/[^A-Za-z0-9._-]/g, '-').replace(/^\.+/, '') || '-'
}

/** Keep a snapshot from `git gc` until its chat is cleared. */
export async function pinTree(cwd: string, taskId: string, runId: string, name: 'before' | 'after', tree: string): Promise<void> {
  await git(cwd, ['update-ref', `${REF_ROOT}/${refPart(taskId)}/${refPart(runId)}/${name}`, tree])
}

/** Drop every snapshot a chat pinned. */
export async function releaseTrees(cwd: string, taskId: string): Promise<void> {
  const refs = (await git(cwd, ['for-each-ref', '--format=%(refname)', `${REF_ROOT}/${refPart(taskId)}/`]))
    .split('\n')
    .filter(Boolean)
  for (const ref of refs) await git(cwd, ['update-ref', '-d', ref])
}

/** Apply the change from `from` to `to` onto the working copy only; never the index. */
export async function applyChange(cwd: string, from: string, to: string, check: boolean, stopped?: () => boolean): Promise<void> {
  const root = (await git(cwd, ['rev-parse', '--show-toplevel'])).trim()
  const patch = await git(root, ['diff', '--binary', '--no-color', '--no-ext-diff', from, to])
  if (!patch) return
  if (stopped?.()) throw new Error('Stopped')
  await new Promise<void>((resolve, reject) => {
    const proc = execFile('git', ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', 'apply', ...(check ? ['--check'] : []), '-'], { cwd: root, timeout: GIT_TIMEOUT_MS, killSignal: 'SIGKILL' }, (error, _out, stderr) =>
      error ? reject(new Error(stderr.trim() || error.message)) : resolve()
    )
    proc.stdin?.end(patch)
  })
}

export type UndoOutcome =
  | { ok: true }
  /** Later edits overlap; nothing was changed. `restoreFiles` is what restoring `before` would touch. */
  | { ok: false; conflict: string; restoreFiles: number }

/**
 * Reverse exactly what happened between `before` and `after`, keeping later
 * edits that do not overlap. All or nothing: a reverse patch that does not
 * apply cleanly changes no file.
 */
export async function undoChange(cwd: string, before: string, after: string): Promise<UndoOutcome> {
  try {
    await applyChange(cwd, after, before, true)
  } catch (error) {
    const now = await captureTree(cwd)
    const files = now ? (await git(cwd, ['diff', '--name-only', now, before])).split('\n').filter(Boolean).length : 0
    return { ok: false, conflict: error instanceof Error ? error.message : String(error), restoreFiles: files }
  }
  await applyChange(cwd, after, before, false)
  return { ok: true }
}

/** Put the whole working copy back to `before`, discarding everything since. */
export async function restoreTree(cwd: string, before: string): Promise<void> {
  const now = await captureTree(cwd)
  if (now) await applyChange(cwd, now, before, false)
}

/**
 * Drop the snapshots of every chat not in `keep` (task ids). Run when a
 * project's saved session loads, it catches what clearing a chat cannot: a
 * chat cleared after a restart, when the app no longer knew its runs, or one
 * whose worktree was removed. Refs live in the repository's shared git dir, so
 * any checkout of it sees them all.
 */
export async function pruneTrees(cwd: string, keep: Iterable<string>): Promise<number> {
  const kept = new Set([...keep].map(refPart))
  const refs = (await git(cwd, ['for-each-ref', '--format=%(refname)', `${REF_ROOT}/`])).split('\n').filter(Boolean)
  let dropped = 0
  for (const ref of refs) {
    const task = ref.slice(REF_ROOT.length + 1).split('/')[0]
    if (kept.has(task)) continue
    await git(cwd, ['update-ref', '-d', ref])
    dropped += 1
  }
  return dropped
}
