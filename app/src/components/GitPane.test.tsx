/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { GitStatus, GitStatusFile } from '@shared/types'
import GitPane from './GitPane'

type Props = Parameters<typeof GitPane>[0]

const file = (path: string, kind: GitStatusFile['kind']): GitStatusFile => ({ path, kind, staged: kind !== 'untracked' })

function mount(status: GitStatus, extra: Partial<Props> = {}) {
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
    setConflictBase: vi.fn(),
    ...extra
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
    for (const section of sections) {
      for (const element of section.querySelectorAll<HTMLElement>('[style*="overflow"]')) {
        expect(element.style.overflowY || element.style.overflow).not.toMatch(/auto|scroll/)
      }
    }

    expect(within(sections[0]).getAllByRole('button', { name: 'Resolve' })).toHaveLength(2)
    for (const { path } of changes) expect(within(sections[1]).getByLabelText(`Include ${path} in the commit`)).toBeTruthy()
  })
})

describe('GitPane babysit row', () => {
  const clean: GitStatus = { clean: true, staged: [], unstaged: [], untracked: [], conflicts: [], ahead: 0, behind: 0, upstream: true }
  const pr = {
    number: 51,
    title: 'Watch pull requests from Chat',
    url: 'https://github.com/o/r/pull/51',
    state: 'OPEN',
    isDraft: false,
    baseRefName: 'main',
    headRefName: 'feat',
    checks: { state: 'pending', passed: 1, failed: 0, pending: 1, skipped: 0, neutral: 0, checks: [{ name: 'Lint', state: 'pending' }, { name: 'Unit tests', state: 'passed' }] }
  }
  const github = { available: true, prs: [pr] } as unknown as Props['github']
  const babysit = (over: Partial<NonNullable<Props['babysit']>> = {}): NonNullable<Props['babysit']> => ({
    budget: 3,
    turnRunning: false,
    onStart: vi.fn(async () => undefined),
    onStop: vi.fn(),
    onKeepGoing: vi.fn(),
    ...over
  })

  it('starts from the inline form with the budget and permissions chosen', async () => {
    const on = babysit()
    mount(clean, { github, babysit: on })
    fireEvent.click(screen.getByRole('button', { name: 'Pull request' }))
    fireEvent.click(screen.getByRole('button', { name: /Babysit in Chat/ }))
    fireEvent.click(screen.getByRole('radio', { name: '5' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Reply to reviewers' }))
    fireEvent.click(screen.getByRole('button', { name: 'Start babysitting' }))
    expect(on.onStart).toHaveBeenCalledWith({ budget: 5, push: true, reply: true })
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Start babysitting' })).toBeNull())
  })

  it("starts the form on the budget from Settings, offered beside the usual ones", () => {
    const on = babysit({ budget: 8 })
    mount(clean, { github, babysit: on })
    fireEvent.click(screen.getByRole('button', { name: 'Pull request' }))
    fireEvent.click(screen.getByRole('button', { name: /Babysit in Chat/ }))
    expect(screen.getAllByRole('radio').map((radio) => radio.textContent)).toEqual(['1', '3', '5', '8'])
    expect(screen.getByRole('radio', { name: '8' }).getAttribute('aria-checked')).toBe('true')
  })

  it('keeps the form open with the reason when it cannot start', async () => {
    mount(clean, { github, babysit: babysit({ onStart: vi.fn(async () => 'No pull request is open for feat.') }) })
    fireEvent.click(screen.getByRole('button', { name: 'Pull request' }))
    fireEvent.click(screen.getByRole('button', { name: /Babysit in Chat/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Start babysitting' }))
    expect((await screen.findByRole('alert')).textContent).toBe('No pull request is open for feat.')
  })

  it('shows the watch of this pull request with Stop', () => {
    const on = babysit({
      watch: { branch: 'feat', checkout: '/repo', pr: 51, state: { status: 'watching', wakes: 1, budget: 3, seen: [] }, push: true, reply: false, own: [] }
    })
    mount(clean, { github, babysit: on })
    fireEvent.click(screen.getByRole('button', { name: 'Pull request' }))
    expect(screen.getByText("Babysitting in this branch's chat")).toBeTruthy()
    expect(screen.getByText('1 of 3 fixes used')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
    expect(on.onStop).toHaveBeenCalledOnce()
  })

  it('cannot start from a chat in another worktree', () => {
    mount(clean, { github, babysit: babysit({ blocked: 'The chat in view works in another worktree. Run /babysit in its chat.' }) })
    fireEvent.click(screen.getByRole('button', { name: 'Pull request' }))
    expect((screen.getByRole('button', { name: /Babysit in Chat/ }) as HTMLButtonElement).disabled).toBe(true)
  })
})
