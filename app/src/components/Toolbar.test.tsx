/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { Project } from '@shared/types'
import type { View } from '../types'
import type { GitRailState } from '../git-rail'
import Toolbar from './Toolbar'

const PRESET = 'Chat · Browser'

function mount(view: View | null, project: Project | null = null) {
  const onView = vi.fn()
  render(
    <Toolbar
      project={project}
      view={view}
      onView={onView}
      focus="chat"
      surfaces={['chat']}
      onSplit={vi.fn()}
      onCloseSurface={vi.fn()}
      updateVersion={null}
      onInstallUpdate={vi.fn()}
      onOpenSettings={vi.fn()}
      onOpenCommands={vi.fn()}
    />
  )
  return onView
}

const checked = (label: string): string | null =>
  screen.getByRole('radio', { name: label }).getAttribute('aria-checked')

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('Toolbar view switcher', () => {
  it('displays the device code, cancellation and errors without remote pipelines', async () => {
    let cancel!: () => void
    const remote = {
      account: vi.fn(async () => ({ state: 'signedOut' })),
      signInStart: vi.fn().mockResolvedValueOnce({ userCode: 'ABCD-1234' }).mockResolvedValueOnce({ error: 'Device flow disabled' }),
      signInWait: () => new Promise((resolve) => { cancel = () => resolve({ error: 'Sign-in cancelled.' }) }),
      signInCancel: async () => cancel()
    }
    vi.stubGlobal('farol', { remote })
    mount('chat')
    fireEvent.click(screen.getByTitle('Account: not signed in'))
    fireEvent.click(screen.getByText('Sign in with GitHub'))
    expect(await screen.findByText('ABCD-1234')).toBeTruthy()
    fireEvent.click(screen.getByText('Cancel'))
    fireEvent.click(await screen.findByText('Sign in with GitHub'))
    expect(await screen.findByText('Device flow disabled')).toBeTruthy()
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('checks the active repository and delegates installation and revocation to GitHub', async () => {
    const remote = {
      account: vi.fn(async () => ({ state: 'signedIn', login: 'octo' })),
      repositoryAccess: vi.fn().mockResolvedValueOnce({ state: 'uninstalled', owner: 'team', repo: 'repo' })
        .mockResolvedValue({ state: 'connected', owner: 'team', repo: 'repo' }),
      githubSettings: vi.fn(async () => ({}))
    }
    vi.stubGlobal('farol', { remote })
    mount('chat', { name: 'repo', path: '/repo', display: '~/repo' })
    fireEvent.click(screen.getByTitle('Account: not signed in'))
    expect(await screen.findByText('team/repo')).toBeTruthy()
    expect(remote.repositoryAccess).toHaveBeenCalledWith('/repo')
    fireEvent.click(screen.getByText('Request access'))
    expect(remote.githubSettings).toHaveBeenCalledWith('install')
    fireEvent.focus(window)
    expect(await screen.findByText('Connected')).toBeTruthy()
    expect(screen.queryByText('Request access')).toBeNull()
    for (const [button, page] of [['Install on another account', 'install'], ['Manage repository access', 'manage'], ['Review GitHub authorization', 'authorizations']] as const) {
      fireEvent.click(screen.getByText(button))
      await waitFor(() => expect(remote.githubSettings).toHaveBeenLastCalledWith(page))
    }
    fireEvent.keyDown(document, { key: 'Escape' })
  })

  it('distinguishes a failed check from access that needs the owner’s approval', async () => {
    const remote = {
      account: vi.fn(async () => ({ state: 'signedIn', login: 'octo' })),
      repositoryAccess: vi.fn().mockRejectedValueOnce(new Error('Offline'))
        .mockResolvedValueOnce({ state: 'excluded', owner: 'team', repo: 'repo' })
        .mockResolvedValueOnce({ state: 'uninstalled', owner: 'Octo', repo: 'repo' }),
      githubSettings: vi.fn(async () => ({}))
    }
    vi.stubGlobal('farol', { remote })
    mount('chat', { name: 'repo', path: '/repo', display: '~/repo' })
    fireEvent.click(screen.getByRole('button', { name: /^Account:/ }))
    expect(await screen.findByText(/Couldn’t check access/)).toBeTruthy()
    expect(screen.queryByText('Request access')).toBeNull()
    fireEvent.click(screen.getByLabelText('Check repository access'))
    expect(await screen.findByText(/Ask the owner/)).toBeTruthy()
    fireEvent.click(screen.getByLabelText('Check repository access'))
    fireEvent.click(await screen.findByText('Install Farol'))
    expect(remote.githubSettings).toHaveBeenCalledWith('install')
    fireEvent.keyDown(document, { key: 'Escape' })
  })

  it('offers Chat · Browser right after Browser', () => {
    mount('chat')
    const labels = screen.getAllByRole('radio').map((el) => el.textContent)
    expect(labels).toEqual(['Chat', 'Code', 'Terminal', 'Browser', PRESET, 'Split', 'Board'])
  })

  it('requests the chat and browser layout when picked', () => {
    const onView = mount('chat')
    fireEvent.click(screen.getByRole('radio', { name: PRESET }))
    expect(onView).toHaveBeenCalledTimes(1)
    expect(onView).toHaveBeenCalledWith('chat-browser')

    fireEvent.keyDown(screen.getByRole('radio', { name: PRESET }), { key: 'Enter' })
    expect(onView).toHaveBeenLastCalledWith('chat-browser')
  })

  it('marks Chat · Browser active only for that layout', () => {
    mount('chat-browser')
    expect(checked(PRESET)).toBe('true')
    expect(checked('Browser')).toBe('false')
    expect(checked('Chat')).toBe('false')
    expect(checked('Split')).toBe('false')
    cleanup()

    for (const view of ['chat', 'code', 'terminal', 'browser', 'split', 'board', null] as const) {
      mount(view)
      expect(checked(PRESET)).toBe('false')
      cleanup()
    }
  })

  it('keeps ⌘4 on Browser and ⌘5 on Split, and puts Board on ⌘6', () => {
    const onView = mount('chat', { path: '/repo' } as Project)
    fireEvent.keyDown(window, { key: '4', metaKey: true })
    fireEvent.keyDown(window, { key: '5', metaKey: true })
    fireEvent.keyDown(window, { key: '6', metaKey: true })
    fireEvent.keyDown(window, { key: '7', metaKey: true })
    expect(onView.mock.calls).toEqual([['browser'], ['split'], ['board']])
  })
})

describe('Toolbar split menu', () => {
  it('opens over the browser and closes on Escape', () => {
    render(
      <Toolbar
        project={{ path: '/repo' } as Project}
        view="browser"
        onView={vi.fn()}
        focus="browser"
        surfaces={['browser']}
        onSplit={vi.fn()}
        onCloseSurface={vi.fn()}
        updateVersion={null}
        onInstallUpdate={vi.fn()}
        onOpenSettings={vi.fn()}
        onOpenCommands={vi.fn()}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: 'Configure split' }))
    expect(screen.getByRole('menu', { name: 'Split panel' })).toBeTruthy()
    fireEvent.keyDown(screen.getByRole('menu', { name: 'Split panel' }), { key: 'Escape' })
    expect(screen.queryByRole('menu', { name: 'Split panel' })).toBeNull()
  })
})

describe('Toolbar source control toggle', () => {
  function mountToggle(git: GitRailState | null, open = false, withToggle = true) {
    const onToggle = vi.fn()
    render(
      <Toolbar
        project={null}
        view="chat"
        onView={vi.fn()}
        focus="chat"
        surfaces={['chat']}
        onSplit={vi.fn()}
        onCloseSurface={vi.fn()}
        updateVersion={null}
        onInstallUpdate={vi.fn()}
        onOpenSettings={vi.fn()}
        onOpenCommands={vi.fn()}
        git={git}
        sourceControlOpen={open}
        onToggleSourceControl={withToggle ? onToggle : undefined}
      />
    )
    return onToggle
  }
  const toggle = (): HTMLElement => screen.getByRole('button', { name: 'Source control' })
  const state = (over: Partial<GitRailState> = {}): GitRailState => ({ changes: 0, conflicts: 0, ahead: 0, behind: 0, ...over })

  it('is labelled with its shortcut and sits before Commands', () => {
    mountToggle(null)
    expect(toggle().getAttribute('title')).toBe('Source control (⌘⇧G)')
    const buttons = screen.getAllByRole('button')
    expect(buttons.indexOf(toggle())).toBeLessThan(buttons.findIndex((b) => b.textContent?.startsWith('Commands')))
  })

  it('is not drawn without a repository', () => {
    mountToggle(null, false, false)
    expect(screen.queryByRole('button', { name: 'Source control' })).toBeNull()
  })

  it('toggles on click and reflects the open panel', () => {
    const onToggle = mountToggle(state(), true)
    expect(toggle().getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(toggle())
    expect(onToggle).toHaveBeenCalledTimes(1)
  })

  it('shows the amber change count, the red conflict count, and none when clean', () => {
    mountToggle(state({ changes: 3 }))
    expect(toggle().textContent).toBe('3')
    expect(toggle().querySelector('span')?.style.color).toMatch(/#FFBE2E|rgb\(255, 190, 46\)/i)
    cleanup()
    mountToggle(state({ changes: 3, conflicts: 2 }))
    expect(toggle().textContent).toBe('2')
    expect(toggle().querySelector('span')?.style.color).toMatch(/#FF625A|rgb\(255, 98, 90\)/i)
    cleanup()
    mountToggle(state())
    expect(toggle().textContent).toBe('')
    expect(toggle().getAttribute('aria-pressed')).toBe('false')
  })
})
