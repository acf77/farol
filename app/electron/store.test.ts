import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'

const { userData } = vi.hoisted(() => ({ userData: { dir: '' } }))
vi.mock('electron', () => ({ app: { getPath: () => userData.dir }, safeStorage: {} }))

import { loadOpenProjects, saveOpenProjects } from './store'

beforeAll(() => {
  userData.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bf-store-'))
})
afterAll(() => fs.rmSync(userData.dir, { recursive: true, force: true }))

it('counts a project as open as soon as its save is asked for, and says which were open before', async () => {
  const [a, b] = ['a', 'b'].map((name) => path.join(userData.dir, name)) as [string, string]
  for (const dir of [a, b]) fs.mkdirSync(dir)
  const first = saveOpenProjects([a], a, new Map([[a, undefined]]))
  expect(await loadOpenProjects()).toEqual({ paths: [a], activePath: a })
  expect(await first).toEqual({ previous: [], current: [a] })
  const second = saveOpenProjects([a, b, path.join(userData.dir, 'never-opened')], b, new Map([[b, undefined]]))
  expect(await loadOpenProjects()).toEqual({ paths: [a, b], activePath: b })
  expect(await second).toEqual({ previous: [a], current: [a, b] })
})
