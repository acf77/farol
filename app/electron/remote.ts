import { setTimeout as delay } from 'node:timers/promises'
import { REMOTE_ENABLED } from '../shared/features'
import { shell } from 'electron'
import type { GitHubGrant } from '../shared/github-grant'
import type { RemoteAccount, RemoteSignInStart } from '../shared/types'
import { checkoutSnapshot, snapshotPlan } from './checkout-snapshot'
import { buildManifest } from './snapshot-manifest'
import { ServiceError, syncSnapshot, type SyncedSnapshot } from './snapshot-sync'
import { GitHubSignInRequired, SIGN_IN_REQUIRED, serviceHost, snapshotSummary, syncSummary } from '../shared/remote'
import type { RemoteWorkspace } from './sandbox'
import { clearSecret, peekSecret, setSecret } from './secrets'
import { SERVICE_URL } from './service-url'
import { clearBillingLinks, notePaymentRequired } from './billing-links'

export type { RemoteWorkspace }

/** `extra`: checkout-relative files to add to the snapshot even when git ignores them. */
export type OpenRemote = (cwd: string, signal: AbortSignal, extra?: string[]) => Promise<RemoteWorkspace>

/** The user is not signed in, or the service no longer accepts their session. Not worth retrying. */
export class SignInRequired extends Error {
  constructor() {
    super(SIGN_IN_REQUIRED)
  }
}

/** The service wants payment before this run or workspace: 402. Retrying cannot help. */
export class PaymentRequired extends ServiceError {
  constructor(message: string) {
    super(message, 402)
  }
}

/** The session token for the built-in service; throws SignInRequired when there is none. */
export function session(): string {
  const token = peekSecret('remoteSession')
  if (!token) throw new SignInRequired()
  return token
}

export async function serviceCall(path: string, init: RequestInit & { token?: string }): Promise<Response> {
  const { token, ...rest } = init
  const res = await fetch(new URL(path, SERVICE_URL), {
    ...rest,
    headers: { ...rest.headers, ...(token ? { Authorization: `Bearer ${token}` } : {}) }
  })
  if (res.status === 401) {
    // The session expired or was revoked: forget it so the account menu offers Sign in.
    // The GitHub token goes with it; it cannot be refreshed without a session.
    if (token && peekSecret('remoteSession') === token) {
      clearSecret('remoteSession')
      if (REMOTE_ENABLED) clearSecret('githubGrant')
    }
    clearBillingLinks()
    throw new SignInRequired()
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string; upgradeUrl?: string }
    if (res.status === 402) {
      notePaymentRequired(body.upgradeUrl)
      throw new PaymentRequired(body.error ?? 'Upgrade to keep running remote pipelines.')
    }
    throw new ServiceError(body.error ?? `Remote service replied HTTP ${res.status}`, res.status)
  }
  return res
}

/** Read the service's NDJSON reply to an exec: `{chunk}` lines, then one `{code}` line. */
async function readExec(res: Response, onChunk: (chunk: string) => void): Promise<number> {
  const decoder = new TextDecoder()
  let pending = ''
  let code: number | undefined
  const take = (line: string): void => {
    if (!line) return
    const event = JSON.parse(line) as { chunk?: string; code?: number }
    if (event.chunk !== undefined) onChunk(event.chunk.replace(/\r?\n/g, '\r\n'))
    if (event.code !== undefined) code = event.code
  }
  for await (const part of res.body as unknown as AsyncIterable<Uint8Array>) {
    pending += decoder.decode(part, { stream: true })
    const lines = pending.split('\n')
    pending = lines.pop() ?? ''
    lines.forEach(take)
  }
  take(pending)
  if (code === undefined) throw new Error('The remote service ended the step without an exit code.')
  return code
}

type Prepared = { plan: Awaited<ReturnType<typeof snapshotPlan>>; manifest: Awaited<ReturnType<typeof buildManifest>> }

/**
 * One run, one snapshot plan: the start-up retries share the run's abort signal, so
 * they reuse the hashed manifest instead of walking the checkout again. Keying on
 * the signal (not the directory) means a later run always sees the files as they are then.
 */
const preparedByRun = new WeakMap<AbortSignal, Promise<Prepared>>()

function prepare(cwd: string, signal: AbortSignal, extra: string[], fresh = false): Promise<Prepared> {
  let prepared = fresh ? undefined : preparedByRun.get(signal)
  if (!prepared) {
    prepared = snapshotPlan(cwd, extra).then(async (plan) => ({ plan, manifest: await buildManifest(cwd, plan) }))
    // A failed plan is not worth keeping: let the next attempt try again.
    prepared.catch(() => preparedByRun.delete(signal))
    preparedByRun.set(signal, prepared)
  }
  return prepared
}

/** Send the service what it lacks. A file edited while packing, or an evicted blob, gets one fresh try. */
async function syncWithRetry(cwd: string, signal: AbortSignal, token: string, extra: string[]): Promise<{ synced: SyncedSnapshot; files: number } | null> {
  const call = (path: string, init: Parameters<typeof serviceCall>[1]) => serviceCall(path, { ...init, signal, token })
  for (let attempt = 0; ; attempt++) {
    const { plan, manifest } = await prepare(cwd, signal, extra, attempt > 0)
    try {
      const synced = await syncSnapshot(call, cwd, plan, manifest)
      return synced && { synced, files: manifest.entries.length }
    } catch (err) {
      if (attempt === 0 && err instanceof ServiceError && (err.status === 422 || err.status === 409)) continue
      throw err
    }
  }
}

/** Create the workspace from a synced snapshot; if its files were evicted meanwhile, sync once more. */
async function createWorkspace(cwd: string, signal: AbortSignal, token: string, extra: string[]): Promise<{ id: string; summary: string }> {
  for (let attempt = 0; ; attempt++) {
    const synced = await syncWithRetry(cwd, signal, token, extra)
    if (!synced) {
      // An older service: upload the whole archive, as before.
      const { archive, count } = await checkoutSnapshot(cwd, extra)
      const created = await serviceCall('/v1/workspaces', { method: 'POST', body: new Uint8Array(archive), signal, token })
      return { id: ((await created.json()) as { id: string }).id, summary: snapshotSummary(count, archive.length) }
    }
    try {
      const created = await serviceCall('/v1/workspaces', {
        method: 'POST',
        headers: { 'X-Farol-Snapshot': synced.synced.id },
        signal,
        token
      })
      return { id: ((await created.json()) as { id: string }).id, summary: syncSummary(synced.files, synced.synced.uploadedBytes) }
    } catch (err) {
      if (attempt === 0 && err instanceof ServiceError && err.status === 409) continue
      throw err
    }
  }
}

export const openRemote: OpenRemote = async (cwd, signal, extra = []) => {
  const token = session()
  const { id, summary } = await createWorkspace(cwd, signal, token, extra)
  let closed: Promise<unknown> | undefined
  // One command at a time: parallel commands on a single sandbox are unreliable.
  let queue: Promise<unknown> = Promise.resolve()
  return {
    summary,
    close: async () => {
      closed ??= serviceCall(`/v1/workspaces/${id}`, { method: 'DELETE', signal: AbortSignal.timeout(30_000), token }).catch(
        () => undefined
      )
      await closed
    },
    exec(cmd, onChunk) {
      const run = async (): Promise<number> =>
        readExec(await serviceCall(`/v1/workspaces/${id}/exec`, { method: 'POST', body: cmd, signal, token }), onChunk)
      const result = queue.then(run, run)
      queue = result.catch(() => undefined)
      return result
    }
  }
}

/** Forget this machine's session and GitHub token. */
export function signOutRemote(): void {
  cancelRemoteSignIn()
  clearSecret('githubAppGrant')
  clearSecret('remoteSession')
  clearSecret('githubGrant')
  clearBillingLinks()
}

type DesktopGrant = Required<GitHubGrant> & { clientId: string; refreshExpiresAt: string }

function desktopClientId(): string {
  return import.meta.env.MAIN_VITE_GITHUB_CLIENT_ID?.trim() || process.env.MAIN_VITE_GITHUB_CLIENT_ID?.trim() || ''
}

function grantKey() {
  return REMOTE_ENABLED ? 'githubGrant' : 'githubAppGrant'
}

function saveGrant(grant: GitHubGrant): GitHubGrant {
  const { token, expiresAt, refreshToken } = grant
  const saved = REMOTE_ENABLED
    ? { token, ...(expiresAt ? { expiresAt } : {}), ...(refreshToken ? { refreshToken } : {}) }
    : grant
  setSecret(grantKey(), JSON.stringify(saved))
  return saved
}

function storedGrant(): GitHubGrant | DesktopGrant | null {
  try {
    const grant = JSON.parse(peekSecret(grantKey()) ?? 'null') as DesktopGrant | null
    if (!grant || typeof grant.token !== 'string' || !grant.token) return null
    if (REMOTE_ENABLED) return grant
    if (!grant.clientId || grant.clientId !== desktopClientId() || typeof grant.refreshToken !== 'string' || !grant.refreshToken ||
        !Number.isFinite(Date.parse(grant.expiresAt)) || !Number.isFinite(Date.parse(grant.refreshExpiresAt))) return null
    return grant
  } catch {
    return null
  }
}

/**
 * Whether `grant` is still the stored one. A request that waited on the network may find that
 * sign-out, a new sign-in (even as another account) or a refresh replaced it meanwhile. What such
 * a request learned belongs to the credentials it started with, so it must neither save nor
 * delete anything: it reports what is stored now. Every await below is followed by this check.
 */
function isStored(grant: GitHubGrant): boolean {
  return storedGrant()?.token === grant.token
}

/** Refresh a token this long before it expires, so a call that starts now does not outlive it. */
const REFRESH_MARGIN_MS = 5 * 60_000
/** The refresh in flight, so calls made together share one. */
let refreshing: { token: string; result: Promise<GitHubGrant | null> } | undefined

/**
 * Trade the refresh token for a new grant through the service, which holds GitHub's client secret.
 * A refusal (400: GitHub no longer accepts it; 403: it is another account's) or a lost session ends
 * the GitHub sign-in; anything else (no network, a service error) keeps the old grant, which still
 * works until it expires. If the grant was replaced or cleared while the service answered, the
 * answer is dropped and the grant stored now is returned (null after a sign-out).
 */
async function refreshGrant(grant: GitHubGrant): Promise<GitHubGrant | null> {
  if (!grant.refreshToken) return grant
  try {
    const res = await serviceCall('/v1/auth/github/refresh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken: grant.refreshToken }),
      signal: AbortSignal.timeout(15_000),
      token: session()
    })
    const { github } = (await res.json()) as { github?: GitHubGrant }
    if (!isStored(grant)) return storedGrant()
    return github?.token ? saveGrant(github) : grant
  } catch (err) {
    if (!isStored(grant)) return storedGrant()
    const refused = err instanceof ServiceError && (err.status === 400 || err.status === 403)
    if (!refused && !(err instanceof SignInRequired)) return grant
    clearSecret('githubGrant')
    return null
  }
}

function desktopGrant(data: Record<string, unknown>): DesktopGrant {
  const { access_token, refresh_token, expires_in, refresh_token_expires_in } = data
  if (typeof access_token !== 'string' || !access_token || typeof refresh_token !== 'string' || !refresh_token ||
      typeof expires_in !== 'number' || !Number.isSafeInteger(expires_in) || expires_in <= 0 ||
      typeof refresh_token_expires_in !== 'number' || !Number.isSafeInteger(refresh_token_expires_in) || refresh_token_expires_in <= 0)
    throw new LoginError('Use a GitHub App with expiring user tokens and Device Flow enabled.')
  const now = Date.now()
  return {
    clientId: desktopClientId(), token: access_token, refreshToken: refresh_token,
    expiresAt: new Date(now + expires_in * 1000).toISOString(),
    refreshExpiresAt: new Date(now + refresh_token_expires_in * 1000).toISOString()
  }
}

async function rotateDesktopGrant(grant: DesktopGrant): Promise<GitHubGrant | null> {
  if (Date.parse(grant.refreshExpiresAt) <= Date.now()) {
    clearSecret('githubAppGrant')
    return null
  }
  try {
    const data = await githubOAuth('oauth/access_token', {
      grant_type: 'refresh_token', refresh_token: grant.refreshToken
    })
    if (!isStored(grant)) return null
    if (data.error === 'bad_refresh_token' || data.error === 'invalid_grant' || data.error === 'access_denied') {
      clearSecret('githubAppGrant')
      return null
    }
    if (!data.error) return saveGrant(desktopGrant(data))
  } catch {
    // Keep the encrypted pair on temporary failures. Never send an expired token.
  }
  return isStored(grant) && Date.parse(grant.expiresAt) > Date.now() ? grant : null
}

/** Rotate once even when board sync, Git and pull requests all need a token together. */
export async function githubToken(): Promise<string | null> {
  const grant = storedGrant()
  if (!grant) return null
  if (!grant.expiresAt || Date.parse(grant.expiresAt) - Date.now() > REFRESH_MARGIN_MS) return grant.token
  if (refreshing?.token !== grant.token) {
    const task = !REMOTE_ENABLED && 'clientId' in grant ? rotateDesktopGrant(grant) : refreshGrant(grant)
    const result = task.finally(() => {
      if (refreshing?.result === result) refreshing = undefined
    })
    refreshing = { token: grant.token, result }
  }
  return (await refreshing.result)?.token ?? null
}

const GITHUB_API = 'https://api.github.com'

/**
 * One GitHub API call as the signed-in user. Throws GitHubSignInRequired when there is no
 * usable token; a 401 means GitHub revoked it, so it is forgotten and the user signs in again.
 */
export async function githubFetch(path: string, init: RequestInit = {}): Promise<Response> {
  // The token goes only where `GITHUB_API` leads: a path cannot name another host.
  if (!/^\/[^/@\\]/.test(path)) throw new Error(`Not a GitHub API path: ${path}`)
  const token = await githubToken()
  if (!token) throw new GitHubSignInRequired()
  const res = await fetch(`${GITHUB_API}${path}`, {
    signal: AbortSignal.timeout(30_000),
    ...init,
    headers: {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'farol-desktop',
      ...init.headers,
      Authorization: `Bearer ${token}`
    }
  })
  if (res.status === 401) {
    // GitHub refuses this token. Forget it unless a refresh or a new sign-in replaced it while the request waited.
    if (isStored({ token })) clearSecret(grantKey())
    throw new GitHubSignInRequired()
  }
  return res
}

const AVATAR_HOST = 'avatars.githubusercontent.com'
const AVATAR_LIMIT = 512 * 1024
const avatars = new Map<string, string>()

/** A GitHub avatar as a `data:` URL, or undefined. Only GitHub's avatar host is fetched. */
async function avatarData(url: string | undefined): Promise<string | undefined> {
  if (!url) return undefined
  const cached = avatars.get(url)
  if (cached) return cached
  try {
    const src = new URL(url)
    if (src.protocol !== 'https:' || src.hostname !== AVATAR_HOST) return undefined
    src.searchParams.set('s', '64')
    const res = await fetch(src, { signal: AbortSignal.timeout(10_000) })
    const type = res.headers.get('content-type') ?? ''
    if (!res.ok || !/^image\/(png|jpeg|gif|webp)$/.test(type)) return undefined
    const bytes = Buffer.from(await res.arrayBuffer())
    if (bytes.length > AVATAR_LIMIT) return undefined
    const data = `data:${type};base64,${bytes.toString('base64')}`
    avatars.set(url, data)
    return data
  } catch {
    return undefined
  }
}

/** Hostname of the built-in service for quiet UI labels; never tokens or a full URL. */
function accountHost(): { host?: string } {
  const host = serviceHost(SERVICE_URL)
  return host ? { host } : {}
}

async function desktopAccount(): Promise<RemoteAccount> {
  try {
    const res = await githubFetch('/user')
    if (!res.ok) return { state: 'error', message: `GitHub replied HTTP ${res.status}. Try again.` }
    const user = (await res.json()) as { login?: unknown; name?: unknown }
    if (typeof user.login !== 'string' || !user.login) return { state: 'error', message: 'Could not read the GitHub account.' }
    return { state: 'signedIn', login: user.login, ...(typeof user.name === 'string' ? { displayName: user.name } : {}) }
  } catch (err) {
    if (err instanceof GitHubSignInRequired) return { state: 'signedOut' }
    return { state: 'error', message: 'Cannot reach GitHub. Check your connection and try again.' }
  }
}

export async function remoteAccount(): Promise<RemoteAccount> {
  if (!REMOTE_ENABLED) return desktopAccount()
  const host = accountHost()
  try {
    const res = await serviceCall('/v1/me', { signal: AbortSignal.timeout(15_000), token: session() })
    const me = (await res.json()) as { name?: string; displayName?: string; avatarUrl?: string }
    const avatar = await avatarData(me.avatarUrl)
    return {
      state: 'signedIn',
      login: me.name ?? '',
      ...(me.displayName ? { displayName: me.displayName } : {}),
      ...(avatar ? { avatar } : {}),
      ...host
    }
  } catch (err) {
    if (err instanceof SignInRequired) return { state: 'signedOut', ...host }
    return {
      state: 'error',
      message: 'Cannot reach the remote service. Check your connection and try again.',
      ...host
    }
  }
}

const GITHUB_ACCESS = { githubAccess: true }
export function githubSettingsPage(page: unknown): string | null {
  if (page === 'manage') return 'https://github.com/settings/installations'
  if (page === 'authorizations') return 'https://github.com/settings/apps/authorizations'
  const slug = import.meta.env.MAIN_VITE_GITHUB_APP_SLUG?.trim() || process.env.MAIN_VITE_GITHUB_APP_SLUG?.trim()
  if (page !== 'install' || !slug || !/^[a-z0-9][a-z0-9-]{0,99}$/i.test(slug)) return null
  return `https://github.com/apps/${slug}/installations/new`
}

const DEVICE_PAGE = 'https://github.com/login/device'
const CANCELLED = 'Sign-in cancelled.'

interface DeviceStart {
  deviceCode: string
  userCode: string
  verificationUri: string
  interval: number
  expiresIn: number
}

type DevicePoll = { status: 'pending'; interval?: number } | { status: 'ok'; github?: GitHubGrant; token?: string }

class LoginError extends Error {}

async function githubOAuth(path: 'device/code' | 'oauth/access_token', params: Record<string, string>, signal?: AbortSignal): Promise<Record<string, unknown>> {
  const clientId = desktopClientId()
  if (!clientId) throw new LoginError('GitHub login needs a GitHub App client ID. Set MAIN_VITE_GITHUB_CLIENT_ID and restart Farol.')
  const res = await fetch(`https://github.com/login/${path}`, {
    method: 'POST',
    redirect: 'error',
    headers: { Accept: 'application/json' },
    body: new URLSearchParams({ client_id: clientId, ...params }),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000)
  })
  if (res.status === 400 && params.grant_type === 'refresh_token') {
    const body = (await res.json()) as { error?: unknown }
    if (typeof body?.error === 'string') return { error: body.error }
  }
  if (!res.ok) throw new LoginError(`GitHub sign-in returned HTTP ${res.status}. Try again.`)
  return (await res.json()) as Record<string, unknown>
}

async function serviceDevice(path: string, body: object, signal: AbortSignal) {
  const res = await serviceCall(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...body, ...GITHUB_ACCESS }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)])
  })
  return (await res.json()) as Record<string, unknown>
}

async function beginDevice(signal: AbortSignal): Promise<DeviceStart> {
  if (REMOTE_ENABLED) {
    const data = await serviceDevice('/v1/auth/device', {}, signal)
    if (typeof data.deviceCode !== 'string' || typeof data.userCode !== 'string' || typeof data.verificationUri !== 'string')
      throw new LoginError('The service did not return a valid device code.')
    return {
      deviceCode: data.deviceCode, userCode: data.userCode, verificationUri: data.verificationUri,
      interval: Number(data.interval), expiresIn: Number(data.expiresIn)
    }
  }
  const data = await githubOAuth('device/code', {}, signal)
  if (data.error === 'device_flow_disabled') throw new LoginError('Enable Device Flow on the Farol GitHub App.')
  if (data.error === 'incorrect_client_credentials') throw new LoginError('GitHub rejected the configured GitHub App client ID.')
  if (typeof data.device_code !== 'string' || typeof data.user_code !== 'string' || data.verification_uri !== DEVICE_PAGE)
    throw new LoginError('GitHub did not return a valid device code.')
  return {
    deviceCode: data.device_code, userCode: data.user_code, verificationUri: DEVICE_PAGE,
    interval: Number(data.interval ?? 5), expiresIn: Number(data.expires_in)
  }
}

async function pollService(deviceCode: string, signal: AbortSignal): Promise<DevicePoll> {
  const data = await serviceDevice('/v1/auth/device/token', { deviceCode }, signal)
  if (data.status === 'pending') return { status: 'pending', interval: Number(data.interval) }
  if (data.status !== 'ok' || typeof data.token !== 'string' || !data.token) throw new LoginError('The service did not return a session.')
  const github = data.github as GitHubGrant | undefined
  if (github && (typeof github.token !== 'string' || !github.token ||
      (github.refreshToken !== undefined && typeof github.refreshToken !== 'string') ||
      (github.expiresAt !== undefined && typeof github.expiresAt !== 'string')))
    throw new LoginError('The service returned an invalid GitHub sign-in.')
  return { status: 'ok', token: data.token, github }
}

async function pollDevice(deviceCode: string, interval: number, signal: AbortSignal): Promise<DevicePoll> {
  if (REMOTE_ENABLED) return pollService(deviceCode, signal)
  const data = await githubOAuth('oauth/access_token', {
    device_code: deviceCode, grant_type: 'urn:ietf:params:oauth:grant-type:device_code'
  }, signal)
  switch (data.error) {
    case 'authorization_pending': return { status: 'pending' }
    case 'slow_down': return { status: 'pending', interval: Math.max(interval + 5, Number(data.interval) || 0) }
    case 'access_denied': throw new LoginError('GitHub sign-in was denied.')
    case 'expired_token':
    case 'incorrect_device_code': throw new LoginError('The sign-in code expired. Start again.')
  }
  if (typeof data.access_token !== 'string' || !data.access_token || data.error)
    throw new LoginError('GitHub did not approve the sign-in. Try again.')
  return { status: 'ok', github: desktopGrant(data) }
}

type PendingLogin = { abort: AbortController; device?: DeviceStart; expiresAt: number; waiting: boolean }
let pendingSignIn: PendingLogin | undefined

function loginFailure(err: unknown, signal: AbortSignal): { error: string } {
  if (signal.aborted) return { error: CANCELLED }
  if (err instanceof LoginError) return { error: err.message }
  if (err instanceof ServiceError) return { error: `Sign-in service replied HTTP ${err.status}.` }
  return { error: 'Could not complete GitHub sign-in. Check your connection and try again.' }
}

export async function startRemoteSignIn(): Promise<RemoteSignInStart> {
  cancelRemoteSignIn()
  const pending: PendingLogin = { abort: new AbortController(), expiresAt: 0, waiting: false }
  pendingSignIn = pending
  const { signal } = pending.abort
  try {
    const start = await beginDevice(signal)
    signal.throwIfAborted()
    if (start.verificationUri !== DEVICE_PAGE || !start.deviceCode || !start.userCode ||
        !Number.isSafeInteger(start.interval) || start.interval < 1 ||
        !Number.isSafeInteger(start.expiresIn) || start.expiresIn < 1 || start.expiresIn > 3600)
      throw new LoginError('Invalid GitHub device login response.')
    pending.expiresAt = Date.now() + start.expiresIn * 1000
    await shell.openExternal(DEVICE_PAGE)
    signal.throwIfAborted()
    pending.device = start
    return { userCode: start.userCode, verificationUri: DEVICE_PAGE }
  } catch (err) {
    if (pendingSignIn === pending) pendingSignIn = undefined
    return loginFailure(err, signal)
  }
}

export function cancelRemoteSignIn(): void {
  pendingSignIn?.abort.abort()
  pendingSignIn = undefined
}

function finishLogin(poll: Extract<DevicePoll, { status: 'ok' }>): void {
  if (poll.token) setSecret('remoteSession', poll.token)
  if (poll.github?.token) saveGrant(poll.github)
  else clearSecret(grantKey())
  if (!REMOTE_ENABLED) clearSecret('githubGrant')
}

function nextInterval(interval: number, next = interval): number {
  return Number.isSafeInteger(next) && next > interval ? next : interval
}

export async function waitRemoteSignIn(): Promise<{ error?: string }> {
  const pending = pendingSignIn
  if (!pending?.device || pending.waiting) return { error: 'Start signing in first.' }
  pending.waiting = true
  const { signal } = pending.abort
  const { deviceCode } = pending.device
  let interval = pending.device.interval
  try {
    while (Date.now() < pending.expiresAt) {
      await delay(Math.min(interval * 1000, pending.expiresAt - Date.now()), undefined, { signal })
      if (Date.now() >= pending.expiresAt) break
      const poll = await pollDevice(deviceCode, interval, signal)
      signal.throwIfAborted()
      if (Date.now() >= pending.expiresAt) break
      if (poll.status === 'pending') {
        interval = nextInterval(interval, poll.interval)
        continue
      }
      finishLogin(poll)
      return {}
    }
    return { error: 'The sign-in code expired. Start again.' }
  } catch (err) {
    return loginFailure(err, signal)
  } finally {
    if (pendingSignIn === pending) pendingSignIn = undefined
  }
}
