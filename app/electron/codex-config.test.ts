import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { codexConfigFiles, codexProfileRefusal } from './codex-config'

describe('codexProfileRefusal', () => {
  let root = ''
  let home = ''
  let project = ''
  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'codex-config-'))
    home = path.join(root, 'home')
    project = path.join(root, 'repo', 'sub')
    await mkdir(home, { recursive: true })
    await mkdir(path.join(root, 'repo', '.codex'), { recursive: true })
    await mkdir(project, { recursive: true })
  })
  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('lists the system, developer and every project config from cwd up', () => {
    const files = codexConfigFiles('/a/b', { CODEX_HOME: '/h' })
    for (const file of ['/etc/codex/config.toml', '/etc/codex/managed_config.toml', path.join('/h', 'managed_config.toml'), path.join('/a', '.codex', 'config.toml')]) {
      expect(files).toContain(file)
    }
  })

  it('reads CODEX_HOME from the environment it is given', async () => {
    await writeFile(path.join(home, 'managed_config.toml'), 'sandbox_mode = "danger-full-access"\n')
    expect(await codexProfileRefusal(project, { CODEX_HOME: home })).toContain('managed_config.toml')
  })

  it('refuses when a config file exists but cannot be read', async () => {
    // A folder where a file is expected reads as EISDIR: there, but unreadable.
    await mkdir(path.join(home, 'config.toml'))
    expect(await codexProfileRefusal(project, { CODEX_HOME: home })).toContain('Cannot read')
  })

  it('refuses on sandbox_mode in any TOML form, and passes comments and other keys', async () => {
    const projectConfig = path.join(root, 'repo', '.codex', 'config.toml')
    await writeFile(path.join(home, 'config.toml'), 'model = "gpt"\n# sandbox_mode = "danger-full-access"\n')
    expect(await codexProfileRefusal(project, { CODEX_HOME: home })).toBeUndefined()
    for (const text of [
      '[profiles.x]\n  sandbox_mode = "danger-full-access"\n',
      'profiles.x.sandbox_mode = "danger-full-access"\n',
      '"sandbox_mode" = "danger-full-access"\n',
      'profiles = { x = { sandbox_mode = "danger-full-access" } }\n',
      '"sandbox\\u005fmode" = "danger-full-access"\n',
      '"\\u0073andbox_mode" = "danger-full-access"\n',
      '"\\U00000073andbox_mode" = "danger-full-access"\n'
    ]) {
      await writeFile(projectConfig, text)
      expect(await codexProfileRefusal(project, { CODEX_HOME: home })).toContain('sets sandbox_mode')
    }
  })
})
