/** Files Chat opens in the Media pane, and the address the renderer loads them from. */

export type MediaKind = 'image' | 'video'

/** Served by the main process (electron/media.ts), one opaque address for each file opened. */
export const MEDIA_SCHEME = 'farol-media'

export interface ProjectMedia {
  /** What an `<img>` or `<video>` loads. */
  url: string
  kind: MediaKind
}

const KINDS: Record<MediaKind, RegExp> = {
  image: /\.(png|jpe?g|gif|webp|avif|svg)$/i,
  video: /\.(mp4|m4v|mov|webm)$/i
}

/** What a path's extension says it is; null when the Media pane does not open it. */
export function mediaKind(path: string): MediaKind | null {
  if (KINDS.image.test(path)) return 'image'
  return KINDS.video.test(path) ? 'video' : null
}

function decoded(text: string): string {
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}

/** The local image or video a Markdown link points at; null for a web address or any other file. */
export function mediaLinkPath(href: string): string | null {
  const bare = href.trim().replace(/^<(.*)>$/, '$1').replace(/^file:\/\/(?=\/)/i, '')
  if (/^([a-z][a-z\d+.-]*:|\/\/)/i.test(bare)) return null
  const path = decoded(bare)
  return mediaKind(path) ? path : null
}

/** The same for inline code, where text with a space or a wildcard is a command or a pattern, not a path. */
export function mediaCodePath(code: string): string | null {
  return /[\s*?{}$]/.test(code) ? null : mediaLinkPath(code)
}
