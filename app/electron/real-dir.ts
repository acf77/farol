import fs from 'fs'
import path from 'path'

/**
 * Make `rel` under `root` and return its path. Every folder on the way must be a real one: a link would send what is
 * written there outside `root`, so it is refused.
 */
export function ensureRealDir(root: string, rel: string): string {
  let dir = root
  for (const part of rel.split('/')) {
    dir = path.join(dir, part)
    fs.mkdirSync(dir, { recursive: true })
    if (!fs.lstatSync(dir).isDirectory()) throw new Error(`${path.relative(root, dir)} must be a real folder, not a link`)
  }
  return dir
}

/** Whether a link is at `file`; false when nothing is there. */
export function isLink(file: string): boolean {
  return fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink() ?? false
}
