import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { confineTo, confineToProjects } from './confine'
import { byteRange, clearMedia, openProjectMedia, releaseMedia, revokeMedia, serveMedia } from './media'

const PNG = Buffer.from('\x89PNG\r\n\x1a\n0123456789', 'latin1')
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom-and-the-rest')])

let base: string
let root: string

beforeEach(() => {
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bf-media-')))
  root = path.join(base, 'repo')
  fs.mkdirSync(path.join(root, 'out'), { recursive: true })
  fs.writeFileSync(path.join(root, 'out', 'shot.png'), PNG)
  fs.writeFileSync(path.join(root, 'out', 'demo.mp4'), MP4)
  fs.writeFileSync(path.join(base, 'private.png'), PNG)
})

afterEach(() => {
  clearMedia()
  vi.restoreAllMocks()
  fs.rmSync(base, { recursive: true, force: true })
})

const open = (dir: string, target: string) => openProjectMedia(() => confineTo([dir], dir), target)

async function urlOf(target: string): Promise<string> {
  const media = await open(root, target)
  if (!media.ok) throw new Error(media.error)
  return media.url
}

/** A closed file handle, for its prototype. */
async function probe(): Promise<fs.promises.FileHandle> {
  const handle = await fs.promises.open(path.join(root, 'out', 'shot.png'))
  await handle.close()
  return handle
}

const get = (url: string, range?: string): Promise<Response> =>
  serveMedia(new Request(url, range ? { headers: { range } } : {}))

describe('openProjectMedia', () => {
  it('opens images and videos by relative or absolute path, with no path in the address', async () => {
    const image = await open(root, 'out/shot.png')
    expect(image).toMatchObject({ ok: true, kind: 'image' })
    expect(image.ok && image.url).not.toContain('shot')
    expect(await open(root, path.join(root, 'out', 'demo.mp4'))).toMatchObject({ ok: true, kind: 'video' })
  })

  it('refuses a file outside the project, also through a link', async () => {
    fs.symlinkSync(path.join(base, 'private.png'), path.join(root, 'link.png'))
    for (const target of ['../private.png', path.join(base, 'private.png'), 'link.png', 'missing.png']) {
      expect(await open(root, target)).toEqual({ ok: false, error: 'File not found in this project.' })
    }
  })

  it('opens the file of the worktree the chat works in, not its namesake in the main checkout', async () => {
    const worktree = path.join(base, 'repo-feature')
    const other = Buffer.concat([PNG, Buffer.from('feature')])
    fs.mkdirSync(path.join(worktree, 'out'), { recursive: true })
    fs.writeFileSync(path.join(worktree, 'out', 'shot.png'), other)
    const openFrom = (cwd: string, target: string) =>
      openProjectMedia(() => confineToProjects([root], async () => [worktree], cwd), target)

    for (const target of ['out/shot.png', path.join(worktree, 'out', 'shot.png')]) {
      const media = await openFrom(worktree, target)
      expect(media.ok && Buffer.from(await (await get(media.url)).arrayBuffer())).toEqual(other)
    }
    const main = await openFrom(root, 'out/shot.png')
    expect(main.ok && Buffer.from(await (await get(main.url)).arrayBuffer())).toEqual(PNG)
    expect((await openFrom(path.join(base, 'elsewhere'), 'out/shot.png')).ok).toBe(false)
  })

  it('starts a relative path at the folder the chat works in, and stays in its checkout', async () => {
    const openFrom = (target: string) =>
      openProjectMedia(() => confineTo([root], path.join(root, 'out')), target)
    fs.writeFileSync(path.join(root, 'top.png'), PNG)
    expect((await openFrom('shot.png')).ok).toBe(true)
    expect((await openFrom('../top.png')).ok).toBe(true)
    expect((await openFrom('../../private.png')).ok).toBe(false)
  })

  it('goes by the content, not the extension', async () => {
    fs.writeFileSync(path.join(root, 'fake.png'), 'SECRET=1')
    fs.mkdirSync(path.join(root, 'dir.png'))
    fs.writeFileSync(path.join(root, 'notes.txt'), PNG)
    fs.writeFileSync(path.join(root, 'logo.svg'), '<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"/>')
    expect((await open(root, 'fake.png')).ok).toBe(false)
    expect((await open(root, 'dir.png')).ok).toBe(false)
    expect((await open(root, 'notes.txt')).ok).toBe(false)
    expect(await open(root, 'logo.svg')).toMatchObject({ ok: true, kind: 'image' })
  })
})

describe('serveMedia', () => {
  it('serves the whole file with its type', async () => {
    const res = await get(await urlOf('out/shot.png'))
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('image/png')
    expect(Buffer.from(await res.arrayBuffer())).toEqual(PNG)
  })

  it('serves the byte range a video seek asks for', async () => {
    const url = await urlOf('out/demo.mp4')
    const res = await get(url, 'bytes=4-7')
    expect(res.status).toBe(206)
    expect(res.headers.get('content-range')).toBe(`bytes 4-7/${MP4.length}`)
    expect(await res.text()).toBe('ftyp')
    expect((await get(url, 'bytes=9999-')).status).toBe(416)
    const ignored = await get(url, 'lines=1-2')
    expect(ignored.status).toBe(200)
    expect(ignored.headers.get('content-range')).toBeNull()
    expect(Buffer.from(await ignored.arrayBuffer())).toEqual(MP4)
  })

  it('reads only a little ahead of a page that stopped reading, and closes the file when it leaves', async () => {
    fs.writeFileSync(path.join(root, 'long.mp4'), Buffer.concat([MP4, Buffer.alloc(16 * 1024 * 1024)]))
    const url = await urlOf('long.mp4')
    const createReadStream = vi.spyOn(Object.getPrototypeOf(await probe()), 'createReadStream')
    const reader = (await get(url)).body!.getReader()
    await reader.read()
    const stream = createReadStream.mock.results[0].value as fs.ReadStream
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(stream.bytesRead).toBeLessThan(1024 * 1024)
    await reader.cancel()
    await vi.waitFor(() => expect(stream.closed).toBe(true))
  })

  it('refuses an unknown address, and a file swapped for a link out of the project', async () => {
    expect((await get('farol-media://file/nope')).status).toBe(404)
    const url = await urlOf('out/shot.png')
    fs.rmSync(path.join(root, 'out', 'shot.png'))
    expect((await get(url)).status).toBe(404)
    fs.symlinkSync(path.join(base, 'private.png'), path.join(root, 'out', 'shot.png'))
    expect((await get(url)).status).toBe(404)
  })
})

describe('a path swapped between its check and its opening', () => {
  /** Run `swap` once, right before the file is opened. */
  function beforeOpen(swap: () => void): void {
    const openFile = fs.promises.open
    vi.spyOn(fs.promises, 'open').mockImplementationOnce((...args) => {
      swap()
      return openFile(...args)
    })
  }

  it('does not follow a link put in place of the file', async () => {
    const url = await urlOf('out/shot.png')
    beforeOpen(() => {
      fs.rmSync(path.join(root, 'out', 'shot.png'))
      fs.symlinkSync(path.join(base, 'private.png'), path.join(root, 'out', 'shot.png'))
    })
    expect((await get(url)).status).toBe(404)
  })

  it('does not serve a file reached through a swapped folder, even when the folder is put back', async () => {
    const url = await urlOf('out/shot.png')
    const out = path.join(root, 'out')
    const elsewhere = path.join(base, 'elsewhere')
    fs.mkdirSync(elsewhere)
    fs.writeFileSync(path.join(elsewhere, 'shot.png'), PNG)
    const swap = (): void => {
      fs.renameSync(out, path.join(root, 'kept'))
      fs.symlinkSync(elsewhere, out)
    }
    beforeOpen(swap)
    expect((await get(url)).status).toBe(404)

    fs.rmSync(out)
    fs.renameSync(path.join(root, 'kept'), out)
    const openFile = fs.promises.open
    vi.spyOn(fs.promises, 'open').mockImplementationOnce(async (...args) => {
      swap()
      const handle = await openFile(...args)
      fs.rmSync(out)
      fs.renameSync(path.join(root, 'kept'), out)
      return handle
    })
    expect((await get(url)).status).toBe(404)
    expect((await get(url)).status).toBe(200)
  })
})

describe('the project folder itself replaced', () => {
  it.each([
    ['a link', (other: string) => fs.symlinkSync(other, root)],
    ['another folder', (other: string) => fs.renameSync(other, root)]
  ])('refuses %s put in its place right after it was checked', async (_what, replace) => {
    const other = path.join(base, 'other')
    fs.mkdirSync(path.join(other, 'out'), { recursive: true })
    fs.writeFileSync(path.join(other, 'out', 'shot.png'), PNG)
    for (const target of ['out/shot.png', path.join(other, 'out', 'shot.png')]) {
      const media = await openProjectMedia(async () => {
        const place = await confineTo([root], root)
        fs.renameSync(root, path.join(base, 'kept'))
        replace(other)
        return place
      }, target)
      expect(media.ok).toBe(false)
      if (fs.lstatSync(root).isSymbolicLink()) fs.rmSync(root)
      else fs.renameSync(root, other)
      fs.renameSync(path.join(base, 'kept'), root)
    }
  })

  it('refuses a link or another folder in its place, and works again once it is back', async () => {
    const url = await urlOf('out/shot.png')
    const kept = path.join(base, 'kept')
    const other = path.join(base, 'other')
    fs.mkdirSync(path.join(other, 'out'), { recursive: true })
    fs.writeFileSync(path.join(other, 'out', 'shot.png'), PNG)
    fs.renameSync(root, kept)

    fs.symlinkSync(other, root)
    expect((await get(url)).status).toBe(404)
    fs.rmSync(root)
    fs.renameSync(other, root)
    expect((await get(url)).status).toBe(404)

    fs.renameSync(root, other)
    fs.renameSync(kept, root)
    expect((await get(url)).status).toBe(200)
  })
})

describe('taking access back', () => {
  it('asks again for each folder a file came from, not only the project folder', async () => {
    const whole = await urlOf('out/shot.png')
    const sub = await open(path.join(root, 'out'), 'shot.png')
    const asked: string[] = []
    await revokeMedia(async (dir) => {
      asked.push(dir)
      return dir === root
    })
    expect(asked.sort()).toEqual([root, path.join(root, 'out')])
    expect(sub.ok && (await get(sub.url)).status).toBe(404)
    expect((await get(whole)).status).toBe(200)
    await revokeMedia(() => Promise.reject(new Error('git failed')))
    expect((await get(whole)).status).toBe(404)
  })

  it.each([
    ['a project closes', () => revokeMedia(async () => true)],
    ['the page goes', () => clearMedia()]
  ])('gives out no address for a file that was still opening when %s', async (_when, takeBack) => {
    const pending = openProjectMedia(async () => {
      await takeBack()
      return confineTo([root], root)
    }, 'out/shot.png')
    expect(await pending).toMatchObject({ ok: false, error: expect.stringContaining('Open it again') })
  })

  it('stops a file that is being sent, and one about to be', async () => {
    fs.writeFileSync(path.join(root, 'long.mp4'), Buffer.concat([MP4, Buffer.alloc(4 * 1024 * 1024)]))
    const url = await urlOf('long.mp4')
    const reader = (await get(url)).body!.getReader()
    expect((await reader.read()).done).toBe(false)
    releaseMedia(url)
    await expect((async () => {
      while (!(await reader.read()).done);
    })()).rejects.toThrow()

    const next = await urlOf('long.mp4')
    const openFile = fs.promises.open
    vi.spyOn(fs.promises, 'open').mockImplementationOnce(async (...args) => {
      const handle = await openFile(...args)
      releaseMedia(next)
      return handle
    })
    expect((await get(next)).status).toBe(404)
  })

  it('opens nothing without permission', async () => {
    expect((await openProjectMedia(async () => undefined, 'out/shot.png')).ok).toBe(false)
  })

  it('keeps an address until it is released, however many are opened after it', async () => {
    const first = await urlOf('out/shot.png')
    for (let i = 0; i < 80; i++) await urlOf('out/demo.mp4')
    expect((await get(first)).status).toBe(200)
    releaseMedia(first)
    expect((await get(first)).status).toBe(404)
  })
})

describe('a file replaced after it was opened', () => {
  it('serves neither another file nor other content under the old address', async () => {
    const file = path.join(root, 'out', 'shot.png')
    const replaced = await urlOf('out/shot.png')
    fs.renameSync(file, path.join(root, 'old.png'))
    fs.writeFileSync(file, PNG)
    expect((await get(replaced)).status).toBe(404)

    const rewritten = await urlOf('out/shot.png')
    fs.writeFileSync(file, 'SECRET=1')
    expect((await get(rewritten)).status).toBe(404)
  })
})

describe('byteRange', () => {
  it('reads open, closed and suffix ranges', () => {
    expect(byteRange(null, 10)).toEqual({ start: 0, end: 9, partial: false })
    expect(byteRange('bytes=2-', 10)).toEqual({ start: 2, end: 9, partial: true })
    expect(byteRange('bytes=2-99', 10)).toEqual({ start: 2, end: 9, partial: true })
    expect(byteRange('bytes=-3', 10)).toEqual({ start: 7, end: 9, partial: true })
    expect(byteRange('bytes=10-', 10)).toBeNull()
  })
})
