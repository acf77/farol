/** Pure helpers and shapes for the Browser panel. */

export interface BrowserState {
  url: string
  title: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  /** Chromium's name for why the last page load failed, such as `ERR_CONNECTION_REFUSED`; empty when it did not. */
  failure: string
}

export interface BrowserBounds {
  x: number
  y: number
  width: number
  height: number
}

export interface BrowserEvent {
  checkout: string
  state: BrowserState
}

export const EMPTY_BROWSER_STATE: BrowserState = {
  url: '',
  title: '',
  loading: false,
  canGoBack: false,
  canGoForward: false,
  failure: ''
}

/** The second line of the Unreachable state, in plain words. */
export function describeLoadFailure(url: string, failure: string): string {
  if (failure === 'ERR_CONNECTION_REFUSED') {
    const port = /:(\d{2,5})(?:\/|$)/.exec(url)?.[1]
    return port ? `Nothing is listening on port ${port}. Start the server and reload.` : 'Nothing is listening at this address. Start the server and reload.'
  }
  if (failure === 'ERR_NAME_NOT_RESOLVED') return 'This address does not exist. Check the spelling and reload.'
  if (failure === 'ERR_INTERNET_DISCONNECTED') return 'The network is off. Connect and reload.'
  return 'The page did not load. Check the address and reload.'
}

const MAX_BOUND = 20000

/** True when `url` parses as http or https. */
export function isHttpUrl(url: string): boolean {
  try {
    const protocol = new URL(url).protocol
    return protocol === 'http:' || protocol === 'https:'
  } catch {
    return false
  }
}

/** An http(s) URL from what a person typed, or null. `localhost:3000` and `3000` open on this machine. */
export function normalizeBrowserUrl(input: unknown): string | null {
  if (typeof input !== 'string') return null
  const text = input.trim()
  if (!text || /\s/.test(text)) return null
  const withScheme = /^\d{2,5}$/.test(text)
    ? `http://localhost:${text}`
    : /^[a-z][a-z0-9+.-]*:\/\//i.test(text)
      ? text
      : /^(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/i.test(text)
        ? `http://${text}`
        : `https://${text}`
  try {
    const url = new URL(withScheme)
    return isHttpUrl(url.href) ? url.href : null
  } catch {
    return null
  }
}

/** Whole-pixel bounds, or null when any number is missing, not finite, or out of range. */
export function parseBrowserBounds(raw: unknown): BrowserBounds | null {
  if (!raw || typeof raw !== 'object') return null
  const { x, y, width, height } = raw as Record<string, unknown>
  const values = [x, y, width, height]
  if (!values.every((v) => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= MAX_BOUND)) return null
  const [rx, ry, rw, rh] = (values as number[]).map(Math.round)
  return { x: rx, y: ry, width: Math.max(0, rw), height: Math.max(0, rh) }
}
