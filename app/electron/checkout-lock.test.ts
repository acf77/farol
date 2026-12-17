import fs from 'fs'
import os from 'os'
import path from 'path'
import { describe, expect, it } from 'vitest'
import { awaitIdle, checkoutLocked, lockCheckout, repositoryOf, trackWork, unlockCheckout, withIdleCheckout } from './checkout-lock'

describe('checkout lock', () => {
  it('releases the checkout before failed removal recovery runs', async () => {
    const dir = '/mock/dirty-worktree'
    const result = await withIdleCheckout(dir, async () => null, async () => {
      expect(checkoutLocked(dir)).toBe(true)
      return { ok: false, dirty: true, message: 'Local changes' }
    })
    expect(result).toMatchObject({ ok: false, dirty: true })
    expect(checkoutLocked(dir)).toBe(false)
  })

  it('holds a folder for one delete and covers paths inside it', () => {
    const key = lockCheckout('/mock/repo-wt')!
    expect(lockCheckout('/mock/repo-wt')).toBeNull()
    expect(checkoutLocked('/mock/repo-wt/src/../src')).toBe(true)
    expect(checkoutLocked('/mock/other')).toBe(false)
    unlockCheckout(key)
    expect(checkoutLocked('/mock/repo-wt')).toBe(false)
  })

  it('refuses a folder that holds, or sits inside, a locked folder', () => {
    const parent = lockCheckout('/mock/repo')!
    expect(lockCheckout('/mock/repo/wt')).toBeNull()
    unlockCheckout(parent)

    const child = lockCheckout('/mock/repo/wt')!
    expect(lockCheckout('/mock/repo')).toBeNull()
    expect(lockCheckout('/mock/repo-other')).not.toBeNull()
    unlockCheckout(child)
    unlockCheckout('/mock/repo-other')
  })

  it('waits for tracked work inside the folder, and gives up after the timeout', async () => {
    let finish!: () => void
    const work = trackWork('/mock/repo-wt/sub', new Promise<void>((resolve) => (finish = resolve)))

    expect(await awaitIdle('/mock/repo-wt', 50)).toBe(false)
    expect(await awaitIdle('/mock/elsewhere', 50)).toBe(true)

    finish()
    await work
    expect(await awaitIdle('/mock/repo-wt', 50)).toBe(true)
  })
})

describe('repositoryOf', () => {
  it('names the repository for a folder inside it, a linked worktree, and a folder outside any', () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'farol-repo-of-')))
    try {
      fs.mkdirSync(path.join(root, 'repo', '.git'), { recursive: true })
      fs.mkdirSync(path.join(root, 'repo', 'a', 'deep'), { recursive: true })
      fs.mkdirSync(path.join(root, 'repo', 'b'))
      fs.mkdirSync(path.join(root, 'linked'))
      fs.writeFileSync(path.join(root, 'linked', '.git'), 'gitdir: ../repo/.git/worktrees/linked\n')
      fs.mkdirSync(path.join(root, 'plain'))

      // Sibling folders of one repository are one repository; a linked worktree is its own working copy.
      expect(repositoryOf(path.join(root, 'repo', 'a', 'deep'))).toBe(path.join(root, 'repo'))
      expect(repositoryOf(path.join(root, 'repo', 'b'))).toBe(path.join(root, 'repo'))
      expect(repositoryOf(path.join(root, 'repo'))).toBe(path.join(root, 'repo'))
      expect(repositoryOf(path.join(root, 'linked'))).toBe(path.join(root, 'linked'))
      expect(repositoryOf(path.join(root, 'plain'))).toBe(path.join(root, 'plain'))
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})
