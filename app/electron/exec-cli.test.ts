import { execFile } from 'child_process'
import { beforeEach, expect, it, vi } from 'vitest'
import { execCli } from './exec-cli'

vi.mock('child_process', async (importOriginal) => {
  const original = await importOriginal<typeof import('child_process')>()
  return { ...original, execFile: vi.fn(original.execFile) }
})

beforeEach(() => {
  vi.mocked(execFile).mockClear()
})

const run = (command: string, args: string[], signal: AbortSignal) => execCli(command, process.cwd(), args, 60_000, undefined, signal)

it('ends a running command when its signal aborts', async () => {
  const stop = new AbortController()
  const running = run('/bin/sleep', ['30'], stop.signal)
  setTimeout(() => stop.abort(), 50)
  expect((await running).code).not.toBe(0)
  expect(execFile).toHaveBeenCalledTimes(1)
})

it('starts no process once its signal has aborted', async () => {
  expect(await run('/bin/echo', ['ran'], AbortSignal.abort())).toMatchObject({ code: 1, out: '' })
  expect(execFile).not.toHaveBeenCalled()
  expect(await run('/bin/echo', ['ran'], new AbortController().signal)).toMatchObject({ code: 0, out: 'ran\n' })
})
