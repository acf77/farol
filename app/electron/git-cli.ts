import { execCli } from './exec-cli'
import { CHECKOUT_LOCKED, checkoutLocked, trackWork } from './checkout-lock'

/** Run git. Refused while the checkout is being deleted. Tracked so a delete can wait for it. */
export function git(
  cwd: string,
  args: string[],
  timeout = 10_000
): Promise<{ code: number; out: string; err: string }> {
  if (checkoutLocked(cwd)) return Promise.resolve({ code: 1, out: '', err: CHECKOUT_LOCKED })
  return trackWork(cwd, execCli('git', cwd, args, timeout))
}

export function cliFirstLine(res: { out: string; err: string }): string {
  return (res.err || res.out).trim().split('\n').filter(Boolean)[0] ?? ''
}

export function cliLastLine(res: { out: string; err: string }): string {
  const lines = (res.err || res.out).trim().split('\n').filter(Boolean)
  return lines.length ? lines[lines.length - 1]! : ''
}

export async function refExists(cwd: string, ref: string): Promise<boolean> {
  const res = await git(cwd, ['show-ref', '--verify', '--quiet', ref])
  return res.code === 0
}

/**
 * Resolve a user-supplied base into a ref git can start a branch from, and say
 * whether it is remote-tracking (which earns `--track`). `staging` matches a
 * local branch first, then `origin/staging`.
 */
export async function resolveBase(
  cwd: string,
  base: string
): Promise<{ ref: string; remote: boolean } | null> {
  const b = base.trim()
  if (!b) return null
  if (await refExists(cwd, `refs/heads/${b}`)) return { ref: b, remote: false }
  if (await refExists(cwd, `refs/remotes/${b}`)) return { ref: b, remote: true }
  if (await refExists(cwd, `refs/remotes/origin/${b}`)) return { ref: `origin/${b}`, remote: true }
  return null
}
