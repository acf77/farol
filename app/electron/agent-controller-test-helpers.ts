import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'

export function makeTempGitRepo(prefix: string, files: Record<string, string>): string {
  const repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo })
  git('init', '-q')
  git('config', 'user.email', 't@example.com')
  git('config', 'user.name', 'T')
  for (const [file, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true })
    fs.writeFileSync(path.join(repo, file), content)
  }
  git('add', '.')
  git('commit', '-qm', 'init')
  return repo
}
