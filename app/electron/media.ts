import { randomUUID } from 'crypto'
import fs from 'fs'
import path from 'path'
import { Readable } from 'stream'
import { ByteLengthQueuingStrategy } from 'stream/web'
import { MEDIA_SCHEME, mediaKind, type MediaKind, type ProjectMedia } from '../shared/media'
import type { ProjectFsResult } from '../shared/types'
import { confineTo, isInside, pinFolder, type Confined, type PinnedFolder } from './confine'

/**
 * Images and videos of a project, for the Media pane. The renderer names a file once, over IPC, and gets an
 * opaque address back; the address carries no path, so a page cannot ask for a file that was not opened.
 */

/** Which file or folder something is on disk, whatever its path says. */
interface Identity {
  dev: bigint
  ino: bigint
}

const same = (a: Identity, b: Identity): boolean => a.dev === b.dev && a.ino === b.ino

interface OpenedMedia {
  /** The folder the file may be read from. */
  root: PinnedFolder
  file: string
  /** The file that was approved; another one at the same path is not. */
  id: Identity
  mime: string
  /** Aborted when access is taken back, which stops what is still being read. */
  ended: AbortController
}

const HEAD_BYTES = 4096
/** How much of a file waits in memory for a page that reads slowly, such as a paused video. */
const BUFFER_BYTES = 256 * 1024
/** Every live address. The pane that shows a file releases it; see also `revokeMedia` and `clearMedia`. */
const opened = new Map<string, OpenedMedia>()
/** Goes up whenever access is taken back, so an open that began before then gives out no address. */
let generation = 0

function end(id: string): void {
  opened.get(id)?.ended.abort()
  opened.delete(id)
}

const ascii = (head: Buffer, from: number, to: number): string => head.toString('latin1', from, to)

/** Each type by how its content starts, since an extension proves nothing. */
const SIGNATURES: { mime: string; matches: (head: Buffer) => boolean }[] = [
  { mime: 'image/png', matches: (h) => ascii(h, 0, 8) === '\x89PNG\r\n\x1a\n' },
  { mime: 'image/jpeg', matches: (h) => ascii(h, 0, 3) === '\xff\xd8\xff' },
  { mime: 'image/gif', matches: (h) => /^GIF8[79]a/.test(ascii(h, 0, 6)) },
  { mime: 'image/webp', matches: (h) => ascii(h, 0, 4) === 'RIFF' && ascii(h, 8, 12) === 'WEBP' },
  { mime: 'image/avif', matches: (h) => /^ftypavi[fs]/.test(ascii(h, 4, 12)) },
  // QuickTime files share MP4's container, and Chromium plays them only when told they are MP4.
  { mime: 'video/mp4', matches: (h) => /^(ftyp|moov|mdat|wide|free)/.test(ascii(h, 4, 8)) },
  { mime: 'video/webm', matches: (h) => ascii(h, 0, 4) === '\x1a\x45\xdf\xa3' },
  { mime: 'image/svg+xml', matches: (h) => /^\s*</.test(h.toString('utf8').replace(/^\uFEFF/, '')) && /<svg[\s>]/i.test(h.toString('utf8')) }
]

type FileHandle = fs.promises.FileHandle

async function mimeOf(handle: FileHandle): Promise<string | undefined> {
  const { bytesRead, buffer } = await handle.read(Buffer.alloc(HEAD_BYTES), 0, HEAD_BYTES, 0)
  const head = buffer.subarray(0, bytesRead)
  return SIGNATURES.find((type) => type.matches(head))?.mime
}

/** Never through a link, and never waiting on a pipe that carries a media name. */
const OPEN_FLAGS = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0)

/** Which file `handle` holds, when it is the one inside `root` at `file` and `root` is still the same folder. */
async function fileHeldInside(handle: FileHandle, root: PinnedFolder, file: string): Promise<Identity | undefined> {
  const held = await handle.stat({ bigint: true })
  const place = await confineTo([root.dir], file)
  // `confineTo` follows a link put in place of the root; `root.dir` is where the root really was.
  if (!held.isFile() || !place || !isInside(root.dir, place.dir)) return undefined
  const there = await fs.promises.lstat(place.dir, { bigint: true })
  const now = await pinFolder(root.dir)
  return same(there, held) && now && same(now, root) ? { dev: held.dev, ino: held.ino } : undefined
}

/**
 * Open `target` when it is a file inside `root`; the caller closes it. The check runs on the open file, and
 * only that file is read, so swapping a path for a link after a check cannot lead a read out of the project.
 */
async function openInside(root: PinnedFolder, target: string): Promise<{ handle: FileHandle; file: string; id: Identity } | undefined> {
  const place = await confineTo([root.dir], path.resolve(root.dir, target))
  if (!place) return undefined
  const handle = await fs.promises.open(place.dir, OPEN_FLAGS)
  try {
    const id = await fileHeldInside(handle, root, place.dir)
    if (id) return { handle, file: place.dir, id }
  } catch (error) {
    await handle.close()
    throw error
  }
  await handle.close()
  return undefined
}

const NOT_FOUND = { ok: false, error: 'File not found in this project.' } as const

/**
 * Give the file at `target` an address the renderer can load. `authorize` answers with the real `dir` a relative
 * `target` starts from and the very folder it checked, which the file may not leave; undefined when it allows none.
 */
export async function openProjectMedia(
  authorize: () => Promise<Pick<Confined, 'dir' | 'root'> | undefined>,
  target: string
): Promise<ProjectFsResult<ProjectMedia>> {
  if (!mediaKind(target)) return { ok: false, error: 'Only images and videos open here.' }
  const began = generation
  try {
    const place = await authorize()
    if (!place) return NOT_FOUND
    const { root } = place
    const media = await openInside(root, path.resolve(place.dir, target))
    if (!media) return NOT_FOUND
    const { handle, file, id } = media
    const mime = await mimeOf(handle).finally(() => handle.close())
    if (!mime) return { ok: false, error: 'This file is not an image or video Farol can show.' }
    // Nothing is awaited from here on, so access cannot be taken back in between.
    if (began !== generation) return { ok: false, error: 'A project closed while this file was opening. Open it again.' }
    const key = randomUUID()
    opened.set(key, { root, file, id, mime, ended: new AbortController() })
    return { ok: true, url: `${MEDIA_SCHEME}://file/${key}`, kind: mime.split('/')[0] as MediaKind }
  } catch {
    return { ok: false, error: 'Could not read this file.' }
  }
}

const idOf = (url: string): string => url.slice(url.lastIndexOf('/') + 1)

/** End one address, when the pane that shows it is done with it. */
export function releaseMedia(url: string): void {
  end(idOf(url))
}

/** End every address, when the page that holds them goes. */
export function clearMedia(): void {
  generation++
  for (const id of opened.keys()) end(id)
}

/**
 * End the addresses `allowed` no longer allows, after a project closed. It is the check that opened them, so a
 * file from a subfolder or a linked worktree goes with its project, unless another open project still holds it.
 */
export async function revokeMedia(allowed: (dir: string) => Promise<boolean>): Promise<void> {
  generation++
  await Promise.all(
    [...opened].map(async ([id, { root }]) => {
      if (!(await allowed(root.dir).catch(() => false))) end(id)
    })
  )
}

export interface ByteRange {
  start: number
  /** The last byte, included. */
  end: number
  /** False for the whole file: no range was asked for, or one HTTP says to ignore. */
  partial: boolean
}

/** The bytes a `Range` header asks for; null when the file has none of them. */
export function byteRange(header: string | null, size: number): ByteRange | null {
  const [, from, to] = /^bytes=(\d*)-(\d*)$/.exec(header ?? '') ?? []
  if (!from && !to) return { start: 0, end: size - 1, partial: false }
  const start = from ? Number(from) : Math.max(0, size - Number(to))
  const end = from && to ? Math.min(Number(to), size - 1) : size - 1
  return start <= end ? { start, end, partial: true } : null
}

const refuse = (status: number, headers?: Record<string, string>): Response =>
  new Response(null, { status, ...(headers ? { headers } : {}) })

async function respond(media: OpenedMedia, range: string | null): Promise<Response> {
  // Checked again on every read: the file may have been replaced since.
  const inside = await openInside(media.root, media.file)
  if (!inside) return refuse(404)
  const { handle } = inside
  try {
    // The same file with the same kind of content as when it was opened, and still allowed.
    if (!same(inside.id, media.id) || (await mimeOf(handle)) !== media.mime || media.ended.signal.aborted) {
      await handle.close()
      return refuse(404)
    }
    const { size } = await handle.stat()
    const part = byteRange(range, size)
    if (!part) {
      await handle.close()
      return refuse(416, { 'Content-Range': `bytes */${size}` })
    }
    // Closes the file when it ends, fails, the page stops reading or access is taken back.
    const stream = handle.createReadStream({ start: part.start, end: part.end, signal: media.ended.signal })
    const body = Readable.toWeb(stream, {
      strategy: new ByteLengthQueuingStrategy({ highWaterMark: BUFFER_BYTES })
    }) as ReadableStream<Uint8Array>
    return new Response(body, {
      status: part.partial ? 206 : 200,
      headers: {
        'Content-Type': media.mime,
        'Content-Length': String(part.end - part.start + 1),
        'Accept-Ranges': 'bytes',
        ...(part.partial ? { 'Content-Range': `bytes ${part.start}-${part.end}/${size}` } : {}),
        // An SVG is a document: whatever it holds, it runs and loads nothing.
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store'
      }
    })
  } catch (error) {
    await handle.close().catch(() => undefined)
    throw error
  }
}

/** Answer one request for an address `openProjectMedia` gave out. Video seeks by asking for byte ranges. */
export async function serveMedia(request: Request): Promise<Response> {
  const media = opened.get(idOf(request.url))
  if (!media || request.method !== 'GET') return refuse(404)
  try {
    return await respond(media, request.headers.get('range'))
  } catch {
    return refuse(404)
  }
}
