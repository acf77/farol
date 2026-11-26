import { createServer, type Server } from 'net'
import { afterEach, describe, expect, it } from 'vitest'
import { parseProbePort, probeLocalPort } from './port-probe'

let server: Server | null = null

afterEach(() => {
  server?.close()
  server = null
})

describe('parseProbePort', () => {
  it('accepts only whole ports from 1 to 65535', () => {
    expect(parseProbePort(5173)).toBe(5173)
    expect(parseProbePort(1)).toBe(1)
    expect(parseProbePort(65535)).toBe(65535)
    for (const bad of [0, 65536, -1, 80.5, NaN, '5173', null, undefined, {}]) expect(parseProbePort(bad)).toBeNull()
  })
})

describe('probeLocalPort', () => {
  it('is true for a listening loopback port and false once it closes', async () => {
    server = createServer()
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    const port = typeof address === 'object' && address ? address.port : 0
    expect(await probeLocalPort(port)).toBe(true)
    await new Promise<void>((resolve) => server!.close(() => resolve()))
    server = null
    expect(await probeLocalPort(port)).toBe(false)
  })

  it('refuses invalid ports without connecting', async () => {
    expect(await probeLocalPort(0)).toBe(false)
    expect(await probeLocalPort('80')).toBe(false)
    expect(await probeLocalPort(70000)).toBe(false)
  })
})
