import { readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

/**
 * The `sandbox_mode` key in any TOML form: bare, dotted, quoted or in an inline table. Matched anywhere after
 * `\u` and `\U` escapes are decoded (a quoted key may spell any letter that way), a string value included.
 */
const SANDBOX_MODE = /sandbox_mode/

const ESCAPE = /\\u([0-9a-fA-F]{4})|\\U([0-9a-fA-F]{8})/g

/** `text` with its `\u` and `\U` escapes decoded; one that is no character stays as written. */
function unescaped(text: string): string {
  return text.replace(ESCAPE, (escape, short: string | undefined, long: string | undefined) => {
    const point = parseInt(short ?? long ?? '', 16)
    return point <= 0x10ffff ? String.fromCodePoint(point) : escape
  })
}

/** A config file's text: '' when it does not exist, undefined when it exists but cannot be read. */
async function configText(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, 'utf8')
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    return code === 'ENOENT' || code === 'ENOTDIR' ? '' : undefined
  }
}

/** Whole-line comments, which cannot hold a key. A `#` later in a line may sit in a string, so it stays. */
const COMMENT_LINE = /^\s*#.*$/gm

/**
 * The Codex config files a run in `cwd` may load: the system config and managed config, the developer's
 * (`$CODEX_HOME`, its managed config included) and a project's `.codex/config.toml` in `cwd` or any folder above.
 */
export function codexConfigFiles(cwd: string, env: Record<string, string | undefined>): string[] {
  const home = env.CODEX_HOME || path.join(os.homedir(), '.codex')
  const files = [
    '/etc/codex/config.toml',
    '/etc/codex/managed_config.toml',
    path.join(home, 'config.toml'),
    path.join(home, 'managed_config.toml')
  ]
  for (let dir = path.resolve(cwd); ; dir = path.dirname(dir)) {
    files.push(path.join(dir, '.codex', 'config.toml'))
    if (path.dirname(dir) === dir) return files
  }
}

/**
 * Why the Codex chat agent must not build in `cwd`, or undefined. Codex ignores a permission profile when any
 * loaded config sets `sandbox_mode`, and the chat agent's Build sandbox is one (CODEX_CHAT_BUILD in shared/ai.ts).
 * `env` is the environment Codex is started with, so `CODEX_HOME` is the one Codex reads.
 */
export async function codexProfileRefusal(cwd: string, env: Record<string, string | undefined>): Promise<string | undefined> {
  for (const file of codexConfigFiles(cwd, env)) {
    const text = await configText(file)
    // Codex may load a file Farol cannot read, so that refuses too.
    if (text === undefined) return `Cannot read ${file}, so Farol cannot tell whether Codex would ignore the sandbox it gives Chat. Use Plan.`
    if (SANDBOX_MODE.test(unescaped(text.replace(COMMENT_LINE, '')))) {
      return `${file} sets sandbox_mode, so Codex would ignore the sandbox Farol gives Chat. Remove it, or use Plan.`
    }
  }
  return undefined
}
