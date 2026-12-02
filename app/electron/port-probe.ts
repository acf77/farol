import { connect } from 'net'

const PROBE_TIMEOUT_MS = 400

/** A TCP port number, or null for anything else (strings, floats, 0, 65536, NaN). */
export function parseProbePort(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 65535 ? value : null
}

/**
 * Whether something accepts connections on this port of the loopback address. Only 127.0.0.1 is
 * ever dialled and no data is sent, so the renderer can ask "is a dev server up?" but cannot
 * scan other hosts. Invalid ports answer false without connecting.
 */
export function probeLocalPort(port: unknown, timeoutMs = PROBE_TIMEOUT_MS): Promise<boolean> {
  const valid = parseProbePort(port)
  if (valid === null) return Promise.resolve(false)
  return new Promise((resolve) => {
    const socket = connect({ host: '127.0.0.1', port: valid })
    const done = (answer: boolean): void => {
      socket.destroy()
      resolve(answer)
    }
    socket.setTimeout(timeoutMs)
    socket.once('connect', () => done(true))
    socket.once('timeout', () => done(false))
    socket.once('error', () => done(false))
  })
}
