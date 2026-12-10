import { describe, expect, it } from 'vitest'
import { providerFailure, usageLimit } from './provider-failure'

describe('usageLimit', () => {
  const now = Date.UTC(2026, 11, 10, 12, 0, 0)

  it("reads Claude's reset time from the epoch after the banner", () => {
    expect(usageLimit('Claude AI usage limit reached|1893456000', now)).toEqual({ reason: 'usage limit', resetsAt: 1893456000 * 1000 })
  })

  it("reads Codex's relative reset time", () => {
    expect(usageLimit("You've hit your usage limit. Try again in 1 day 2 hours 5 minutes.", now)).toEqual({
      reason: 'usage limit',
      resetsAt: now + 86_400_000 + 2 * 3_600_000 + 5 * 60_000
    })
  })

  it('leaves the reset time out when the CLI gives none', () => {
    expect(usageLimit('quota exceeded for this model; try again later', now)).toEqual({ reason: 'quota exceeded' })
    expect(usageLimit('5-hour limit reached', now)).toEqual({ reason: '5-hour limit reached' })
  })

  it('does not count a transient rate limit as a usage limit', () => {
    expect(usageLimit('Error: rate limit reached', now)).toBeNull()
    expect(usageLimit('429 RESOURCE_EXHAUSTED', now)).toBeNull()
  })
})

describe('providerFailure', () => {
  it("catches Antigravity's sign-in and quota errors", () => {
    expect(providerFailure('Error: authentication required. Run agy to sign in.')).toBe('authentication required. Run')
    expect(providerFailure('code 429 RESOURCE_EXHAUSTED')).toBe('code 429')
    expect(providerFailure('RESOURCE_EXHAUSTED: try later')).toBe('RESOURCE_EXHAUSTED')
  })

  it('ignores a proxy asking for authentication in tool output', () => {
    expect(providerFailure('HTTP/1.1 407 Proxy Authentication Required')).toBeNull()
  })
})
