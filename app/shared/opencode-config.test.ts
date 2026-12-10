import { describe, expect, it } from 'vitest'
import { opencodeConfigContent, opencodeRunConfig } from './opencode-config'

describe('opencode run config', () => {
  it('denies shell in Plan, whatever else is asked', () => {
    expect(opencodeRunConfig('plan', false)).toEqual({ agent: { plan: { permission: { bash: 'deny' } } } })
    expect(opencodeRunConfig('plan', true)).toEqual({ agent: { plan: { permission: { bash: 'deny' } } } })
  })

  it('makes edits, shell and fetches ask in Build when asking first, and adds nothing otherwise', () => {
    expect(opencodeRunConfig('build', true)).toEqual({ permission: { edit: 'ask', bash: 'ask', webfetch: 'ask' } })
    expect(opencodeRunConfig('build', false)).toBeUndefined()
  })

  it('denies the shell in every mode for a subagent, which has none', () => {
    expect(opencodeRunConfig('build', false, false, true)).toEqual({ permission: { bash: 'deny' } })
    expect(opencodeRunConfig('plan', false, false, true)).toEqual({
      agent: { plan: { permission: { bash: 'deny' } } },
      permission: { bash: 'deny' }
    })
  })

  it('denies every tool but reading files and the web for a Plan subagent, so no configured external tool can write', () => {
    const rules = { '*': 'deny', read: 'allow', grep: 'allow', glob: 'allow', list: 'allow', webfetch: 'allow', websearch: 'allow' }
    const config = opencodeRunConfig('plan', false, false, true, true)
    expect(config).toEqual({
      agent: { plan: { permission: { bash: 'deny', ...rules } } },
      permission: { bash: 'deny', ...rules }
    })
    expect(Object.keys(config!.permission as object).indexOf('*')).toBeLessThan(
      Object.keys(config!.permission as object).indexOf('read')
    )
  })

  it('lets MCP calls wait as long as a delegate runs when Farol’s server rides along', () => {
    expect(opencodeRunConfig('build', false, true)).toEqual({ experimental: { mcp_timeout: 86_400_000 } })
    expect(opencodeRunConfig('plan', true, true)).toEqual({
      agent: { plan: { permission: { bash: 'deny' } } },
      experimental: { mcp_timeout: 86_400_000 }
    })
  })

  it('merges over the developer’s own config content, Farol’s rules winning', () => {
    const existing = JSON.stringify({ model: 'x/y', permission: { bash: 'allow', read: 'allow' } })
    expect(JSON.parse(opencodeConfigContent(existing, { permission: { bash: 'ask' } }))).toEqual({
      model: 'x/y',
      permission: { bash: 'ask', read: 'allow' }
    })
    expect(JSON.parse(opencodeConfigContent('not json', { a: 1 }))).toEqual({ a: 1 })
    expect(JSON.parse(opencodeConfigContent(undefined, { a: 1 }))).toEqual({ a: 1 })
  })
})
