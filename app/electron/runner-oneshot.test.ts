import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Pipeline, RunEvent } from '../shared/types'

// Real processes; without a login shell every step runs as a one-shot command.
vi.mock('node-pty', () => ({ spawn: vi.fn() }))
vi.mock('./session', () => ({
  PtySession: class {
    whenReady = vi.fn().mockResolvedValue(false)
    kill = vi.fn()
  },
  defaultShell: vi.fn(() => '/bin/sh'),
  pipelineEnv: vi.fn(() => ({ PATH: process.env.PATH }))
}))

import { PipelineRunner } from './runner'

let cwd: string
beforeEach(() => {
  cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'farol-oneshot-'))
})
afterEach(() => fs.rmSync(cwd, { recursive: true, force: true }))

function runShell(cmd: string, events: RunEvent[] = []) {
  const pipeline: Pipeline = { id: 'p', name: 'P', nodes: [{ id: 's', name: 'S', type: 'shell', cmd, after: [], x: 0, y: 0 }] }
  return new PipelineRunner((event) => events.push(event)).run(pipeline, cwd, 'main')
}

describe('one-shot shell steps', () => {
  it('ends the input of a step that reads stdin', async () => {
    const result = await runShell('cat; echo done')
    expect(result.ok).toBe(true)
    expect(result.steps[0].output).toContain('done')
  })

  it('keeps a character whole when it arrives in two reads', async () => {
    const result = await runShell("printf 'caf\\303'; sleep 0.3; printf '\\251\\n'")
    expect(result.steps[0].output).toContain('café')
    expect(result.steps[0].output).not.toContain('\uFFFD')
  })

  it('still reads stdout and stderr, and reports the exit code', async () => {
    const result = await runShell('echo out; echo err >&2; exit 3')
    expect(result.steps[0]).toMatchObject({ ok: false, code: 3 })
    expect(result.steps[0].output).toContain('out')
    expect(result.steps[0].output).toContain('err')
  })
})
