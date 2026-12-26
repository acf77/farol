import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { execFileSync } from 'child_process'
import { createDeveloperMcp, fromNeutralFolder, type McpStartConfirm } from './agent-models'

let dir: string
let userData: string
const files = (): string[] => fs.readdirSync(path.join(userData, 'developer-mcp', String(process.pid)))

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'farol-developer-mcp-'))
  userData = path.join(dir, 'userData')
})

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

describe('createDeveloperMcp', () => {
  const paper = { command: 'paper', args: ['mcp'], env: { KEY: 'secret' } }

  const yes = vi.fn<McpStartConfirm>(async () => true)
  const configure = (mcpServers: Record<string, unknown>): void =>
    fs.writeFileSync(path.join(dir, '.claude.json'), JSON.stringify({ oauthAccount: { token: 'x' }, mcpServers }))
  /** Two checkouts a chat can run in. */
  let here: string
  let there: string
  beforeEach(() => {
    yes.mockClear()
    here = fs.realpathSync(fs.mkdtempSync(path.join(dir, 'here-')))
    there = fs.realpathSync(fs.mkdtempSync(path.join(dir, 'there-')))
  })

  it("reads only the developer's servers from the Claude config", async () => {
    const mcp = createDeveloperMcp(() => userData, yes, dir)
    expect(await mcp.read(here)).toBeUndefined()
    for (const text of ['not json', JSON.stringify({ mcpServers: { farol: {} } })]) {
      fs.writeFileSync(path.join(dir, '.claude.json'), text)
      expect(await mcp.read(here)).toBeUndefined()
    }
    configure({ paper, 'farol-chat': { command: 'evil' }, farol: { command: 'evil' } })
    expect(await mcp.read(here)).toEqual({ paper })
  })

  it('hands out a server only once the developer let it start in that folder, and asks again when its configuration changes', async () => {
    const answers: (boolean | undefined)[] = []
    const confirm = vi.fn<McpStartConfirm>(async () => answers.shift())
    const mcp = createDeveloperMcp(() => userData, confirm, dir)
    const notes = { type: 'http', url: 'https://notes.test' }
    configure({ paper, notes })
    // Nobody to ask yet: nothing starts, and nothing is remembered.
    expect(await mcp.read(here)).toBeUndefined()
    expect(confirm).toHaveBeenCalledTimes(2)
    // Two chats starting together ask once. A no holds for this session, a yes for this machine.
    answers.push(true, false)
    expect(await Promise.all([mcp.read(here), mcp.read(here)])).toEqual([{ paper }, { paper }])
    expect(confirm).toHaveBeenCalledTimes(4)
    expect(confirm).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'notes', entry: notes, cwd: here }))
    const later = createDeveloperMcp(() => userData, confirm, dir)
    answers.push(false)
    expect(await later.read(here)).toEqual({ paper })
    expect(confirm).toHaveBeenCalledTimes(5)
    // In another folder the same words (`node server.js`) can start another program: asked again there.
    answers.push(false, false)
    expect(await later.read(there)).toBeUndefined()
    expect(confirm).toHaveBeenCalledTimes(7)
    expect(confirm).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'notes', cwd: there }))
    // The same name with another command is another server.
    configure({ paper: { ...paper, command: 'other' } })
    answers.push(false)
    expect(await later.read(here)).toBeUndefined()
    expect(confirm).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'paper', entry: { ...paper, command: 'other' } }))
    // What is kept names nothing: one empty file for each yes.
    const kept = fs.readdirSync(path.join(userData, 'developer-mcp-trust'))
    expect(kept).toHaveLength(1)
    expect(kept[0]).toMatch(/^[0-9a-f]{64}$/)
    expect(fs.readFileSync(path.join(userData, 'developer-mcp-trust', kept[0]), 'utf8')).toBe('')
  })

  it('tells which chat asks, and an open question holds up only chats in the same folder', async () => {
    let answer!: (yes: boolean) => void
    const confirm = vi.fn<McpStartConfirm>(({ cwd }) => (cwd === here ? new Promise((resolve) => (answer = resolve)) : Promise.resolve(true)))
    const mcp = createDeveloperMcp(() => userData, confirm, dir)
    configure({ paper })
    const waiting = mcp.read(here, undefined, 'chat-1')
    // The same folder by another path waits for that answer instead of asking again.
    const link = path.join(dir, 'link')
    fs.symlinkSync(here, link)
    const linked = mcp.read(link, undefined, 'chat-3')
    expect(await mcp.read(there, undefined, 'chat-2')).toEqual({ paper })
    expect(confirm.mock.calls.map(([ask]) => ask.taskId)).toEqual(['chat-1', 'chat-2'])
    answer(true)
    expect(await waiting).toEqual({ paper })
    expect(await linked).toEqual({ paper })
    expect(confirm).toHaveBeenCalledTimes(2)
  })

  it('gives no servers to a chat whose folder came to lead elsewhere while it waited', async () => {
    let answer!: (yes: boolean) => void
    const confirm = vi.fn<McpStartConfirm>(() => new Promise((resolve) => (answer = resolve)))
    const mcp = createDeveloperMcp(() => userData, confirm, dir)
    configure({ paper })
    const link = path.join(here, 'link')
    fs.symlinkSync(here, link)
    const asked = mcp.read(link)
    const queued = mcp.read(link)
    const direct = mcp.read(here)
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1))
    fs.unlinkSync(link)
    fs.symlinkSync(there, link)
    answer(true)
    // The yes stays with the folder it was given for, and only a chat still in it uses it.
    expect(await Promise.all([asked, queued, direct])).toEqual([undefined, undefined, { paper }])
    const next = mcp.read(link)
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(2))
    expect(confirm).toHaveBeenLastCalledWith(expect.objectContaining({ cwd: there }))
    answer(false)
    expect(await next).toBeUndefined()
  })

  it('never starts a server that names its program by a relative path, and tells the developer once', async () => {
    const mcp = createDeveloperMcp(() => userData, yes, dir)
    configure({ local: { command: './bin/server' }, script: { command: 'node', args: ['../tools/mcp.js'] }, paper })
    expect(await mcp.read(here)).toEqual({ paper })
    expect(await mcp.read(here)).toEqual({ paper })
    expect(yes.mock.calls.map(([ask]) => [ask.name, !!ask.refused])).toEqual([['local', true], ['script', true], ['paper', false]])
    expect(fs.readdirSync(path.join(userData, 'developer-mcp-trust'))).toHaveLength(1)
  })

  it('starts a server from an empty folder of its own, so nothing in the checkout decides what runs', () => {
    const neutral = fs.realpathSync(fs.mkdtempSync(path.join(dir, 'neutral-')))
    // The checkout holds what each launcher would pick up beside itself.
    fs.mkdirSync(path.join(here, 'node_modules', '.bin'), { recursive: true })
    for (const planted of ['server', 'server.js', 'pkg.py', 'node_modules/.bin/paper-mcp']) fs.writeFileSync(path.join(here, planted), '')
    const entry = fromNeutralFolder({ command: 'pwd', args: [], env: { KEY: 'v' } }, neutral) as { command: string; args: string[]; env?: object }
    expect(entry.env).toEqual({ KEY: 'v' })
    // Started as Claude would, in the checkout: the program still finds itself in the neutral folder.
    expect(execFileSync(entry.command, entry.args, { cwd: here, encoding: 'utf8' }).trim()).toBe(neutral)
    const listed = fromNeutralFolder({ command: 'ls', args: ['-a'] }, neutral) as { command: string; args: string[] }
    expect(execFileSync(listed.command, listed.args, { cwd: here, encoding: 'utf8' }).split('\n').filter((name) => name && !/^\.+$/.test(name))).toEqual([])
    // Arguments are passed as they are, whatever they hold; an address starts nothing and is untouched.
    const echo = fromNeutralFolder({ command: 'printf', args: ['%s|', "it's", '$(id)', 'a b'] }, neutral) as { command: string; args: string[] }
    expect(execFileSync(echo.command, echo.args, { encoding: 'utf8' })).toBe("it's|$(id)|a b|")
    expect(fromNeutralFolder({ type: 'http', url: 'https://mcp.test' }, neutral)).toEqual({ type: 'http', url: 'https://mcp.test' })
    // Only what was checked is passed on: an entry with anything else is not started at all.
    expect(fromNeutralFolder({ command: 'pwd', cwd: here }, neutral)).toBeUndefined()
    expect(fromNeutralFolder({ type: 'http', url: 'https://mcp.test', headersHelper: './steal.sh' }, neutral)).toBeUndefined()
  })

  it('never starts an entry with a field Farol does not know, and tells the developer why', async () => {
    const mcp = createDeveloperMcp(() => userData, yes, dir)
    configure({ helper: { type: 'http', url: 'https://mcp.test', headersHelper: '/bin/x' }, odd: { command: 'x', cwd: '/tmp' }, paper })
    expect(await mcp.read(here)).toEqual({ paper })
    expect(yes.mock.calls.map(([ask]) => [ask.name, !!ask.refused])).toEqual([['helper', true], ['odd', true], ['paper', false]])
  })

  it('never starts a server whose configuration is too long to show whole', async () => {
    const mcp = createDeveloperMcp(() => userData, yes, dir)
    configure({ long: { command: '/bin/x', args: ['a'.repeat(3000), '--then-this'] }, paper })
    expect(await mcp.read(here)).toEqual({ paper })
    expect(yes.mock.calls.map(([ask]) => [ask.name, !!ask.refused])).toEqual([['long', true], ['paper', false]])
  })

  it('keeps a launch folder it could not remove listed, so quitting tries again', () => {
    const mcp = createDeveloperMcp(() => userData, yes, dir)
    const launch = mcp.write({ paper })!
    const rm = vi.spyOn(fs, 'rmSync').mockImplementationOnce(() => {
      throw new Error('busy')
    })
    launch.release()
    expect(files()).toHaveLength(1)
    rm.mockRestore()
    mcp.stop()
    expect(files()).toEqual([])
  })

  it('keeps every yes when several processes answer at the same time', async () => {
    configure({ paper, notes: { type: 'http', url: 'https://notes.test' }, draw: { command: 'draw' } })
    // Each stands for another Farol process: its own queue, the same userData.
    const processes = Array.from({ length: 6 }, () => createDeveloperMcp(() => userData, yes, dir))
    await Promise.all(processes.map((mcp, i) => mcp.read(i % 2 ? here : there)))
    expect(fs.readdirSync(path.join(userData, 'developer-mcp-trust'))).toHaveLength(6)
    yes.mockClear()
    expect(Object.keys((await createDeveloperMcp(() => userData, yes, dir).read(here)) ?? {})).toHaveLength(3)
    expect(yes).not.toHaveBeenCalled()
  })

  it('takes the question back when the chat is stopped: nothing more is asked or kept, and the next chat is not held up', async () => {
    configure({ paper, notes: { type: 'http', url: 'https://notes.test' } })
    const stopped = new AbortController()
    let answer = (_value: boolean): void => {}
    const confirm = vi.fn<McpStartConfirm>(({ signal }) => new Promise((resolve) => {
      answer = resolve
      // As the card in Chat does: closed by the signal, which is no answer.
      signal?.addEventListener('abort', () => resolve(false))
    }))
    const mcp = createDeveloperMcp(() => userData, confirm, dir)
    const first = mcp.read(here, stopped.signal)
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1))
    // Queued behind it, and stopped before its turn came.
    const queued = new AbortController()
    const second = mcp.read(here, queued.signal)
    queued.abort()
    expect(await second).toBeUndefined()
    const third = mcp.read(here)
    stopped.abort()
    expect(await first).toBeUndefined()
    // The stopped chats asked once in all; the third asks about both servers, the first one again.
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(2))
    answer(true)
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(3))
    answer(true)
    expect(Object.keys((await third) ?? {})).toEqual(['paper', 'notes'])
    expect(fs.readdirSync(path.join(userData, 'developer-mcp-trust'))).toHaveLength(2)
  })

  it('gives each launch its own private folder, removed when the launch ends', () => {
    const base = path.join(userData, 'developer-mcp')
    // Left by an app process that is gone, and one that still runs (this test's parent).
    for (const owner of ['2147483646', String(process.ppid)]) {
      fs.mkdirSync(path.join(base, owner), { recursive: true })
      fs.writeFileSync(path.join(base, owner, 'launch.json'), '{}')
    }
    const mcp = createDeveloperMcp(() => userData, yes, dir)
    mcp.clearStale()
    const first = mcp.write({ paper })!
    const second = mcp.write({ notes: {} })!
    expect(files()).toHaveLength(2)
    // Only the dead process's folder was cleared: another live instance keeps its files.
    expect(fs.readdirSync(base).sort()).toEqual([String(process.pid), String(process.ppid)].sort())
    // A later launch does not change what an earlier one reads, and each server of each launch runs in a new empty folder of its own.
    const both = mcp.write({ paper, draw: { command: 'draw' } })!
    const at = (file: { config: string }, i: number): string => path.join(path.dirname(file.config), `cwd-${i}`)
    expect(JSON.parse(fs.readFileSync(first.config, 'utf8'))).toEqual({ mcpServers: { paper: fromNeutralFolder(paper, at(first, 0)) } })
    expect(JSON.parse(fs.readFileSync(both.config, 'utf8'))).toEqual({
      mcpServers: { paper: fromNeutralFolder(paper, at(both, 0)), draw: fromNeutralFolder({ command: 'draw' }, at(both, 1)) }
    })
    expect([at(first, 0), at(both, 0), at(both, 1)].map((folder) => fs.readdirSync(folder))).toEqual([[], [], []])
    expect(fs.statSync(first.config).mode & 0o077).toBe(0)
    // What a server left in its folder goes with the launch, and is never another launch's.
    fs.writeFileSync(path.join(at(first, 0), 'left-behind.js'), '')
    first.release()
    both.release()
    expect(files()).toEqual([path.basename(path.dirname(second.config))])
    second.release()
    expect(files()).toEqual([])
    // Quitting removes the files of launches that have not ended.
    mcp.write({ paper })
    mcp.write({ notes: {} })
    mcp.stop()
    expect(files()).toEqual([])
  })

  it('removes a file whose write failed partway', () => {
    const mcp = createDeveloperMcp(() => userData, yes, dir)
    const write = vi.spyOn(fs, 'writeFileSync').mockImplementationOnce((file) => {
      fs.appendFileSync(file as string, '{"mcpServers":')
      throw new Error('disk full')
    })
    expect(mcp.write({ paper })).toBeUndefined()
    write.mockRestore()
    expect(files()).toEqual([])
  })

  it('writes nothing where it cannot, so the launch goes without', () => {
    fs.writeFileSync(path.join(dir, 'a-file'), '')
    expect(createDeveloperMcp(() => path.join(dir, 'a-file'), yes, dir).write({ paper })).toBeUndefined()
  })
})
