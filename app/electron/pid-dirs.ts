import fs from 'fs'
import path from 'path'

function alive(pid: string): boolean {
  try {
    process.kill(Number(pid), 0)
    return true
  } catch (error) {
    // EPERM: it runs, as another user.
    return (error as { code?: string }).code === 'EPERM'
  }
}

/**
 * `base` holds one folder for each app process, named by its pid. Remove those of processes that are gone
 * (and anything else left there): never this process's own, nor a live one's.
 */
export function clearDeadPidDirs(base: string, pid = process.pid): void {
  for (const name of fs.existsSync(base) ? fs.readdirSync(base) : []) {
    if (name !== String(pid) && !(/^\d+$/.test(name) && alive(name))) fs.rmSync(path.join(base, name), { recursive: true, force: true })
  }
}
