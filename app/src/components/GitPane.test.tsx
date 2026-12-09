/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import type { GitStatus, GitStatusFile } from '@shared/types'
import GitPane from './GitPane'

type Props = Parameters<typeof GitPane>[0]

const file = (path: string, kind: GitStatusFile['kind']): GitStatusFile => ({ path, kind, staged: kind !== 'untracked' })

function mount(status: GitStatus) {
  const props = {
    branch: 'feat',
    branches: ['main', 'feat'],
    remotes: ['origin'],
    provider: 'claude',
    status,
    commits: [],
    github: null,
    hooks: null,
    loading: false,
    gitAction: null,
    draft: { message: '', skipped: [] },
    prDraft: null,
    mergedPr: null,
    selectedFiles: [],
    log: [],
    refreshError: null,
    setConflictBase: vi.fn()
  } as unknown as Props
  render(<GitPane {...props} />)
}

afterEach(cleanup)

describe('GitPane changes list', () => {
  it('stacks conflicts above changes in one scroll area, so neither covers the other', () => {
    const conflicts = [file('src/a.ts', 'conflict'), file('src/b.ts', 'conflict')]
    const changes = Array.from({ length: 30 }, (_, index) => file(`src/merged-${index}.ts`, 'modified'))
    mount({ clean: false, staged: changes, unstaged: [], untracked: [], conflicts, ahead: 0, behind: 0, upstream: true })

    const list = screen.getByRole('region', { name: 'Working changes' })
    expect(list.style.overflowY).toBe('auto')

    const sections = within(list).getAllByRole('region')
    expect(sections.map((section) => section.getAttribute('aria-label'))).toEqual(['2 conflicts', 'Changes'])
    for (const section of sections) expect(section.querySelector('[style*="overflow"]')).toBeNull()

    expect(within(sections[0]).getAllByRole('button', { name: 'Resolve' })).toHaveLength(2)
    for (const { path } of changes) expect(within(sections[1]).getByLabelText(`Include ${path} in the commit`)).toBeTruthy()
  })
})
