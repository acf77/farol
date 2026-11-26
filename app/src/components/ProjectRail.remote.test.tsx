/**
 * @vitest-environment jsdom
 */
import { renderToString } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import ProjectRail, { RemoteRow, remoteRowStatus } from './ProjectRail'

function rail(props: Partial<Parameters<typeof ProjectRail>[0]> = {}): string {
  return renderToString(
    <ProjectRail
      projects={[]}
      activePath={null}
      onSelect={vi.fn()}
      onClose={vi.fn()}
      onDelete={vi.fn()}
      onNewBranch={vi.fn()}
      onNewChat={vi.fn()}
      collapsed={false}
      onSetCollapsed={vi.fn()}
      {...props}
    />
  )
}

describe('ProjectRail remote footer', () => {
  it('hides the Remote row when remote is not passed', () => {
    const html = rail()
    expect(html).not.toContain('Remote')
    expect(html).not.toContain('farol.example')
  })

  it('shows the host and signed-in state when enabled', () => {
    const html = rail({
      remote: { host: 'farol.example', status: 'signedIn' },
      onOpenRemote: vi.fn()
    })
    expect(html).toContain('>Remote<')
    expect(html).toContain('farol.example')
    expect(html).toContain('aria-label="Remote · signed in"')
  })

  it('shows signed-out state label', () => {
    const html = renderToString(<RemoteRow host="localhost" status="signedOut" />)
    expect(html).toContain('aria-label="Remote · signed out"')
    expect(html).toContain('localhost')
  })
})

describe('remoteRowStatus', () => {
  it('maps account and payment into row status', () => {
    expect(remoteRowStatus(null, false)).toBe('unknown')
    expect(remoteRowStatus({ state: 'signedIn' }, false)).toBe('signedIn')
    expect(remoteRowStatus({ state: 'signedOut' }, false)).toBe('signedOut')
    expect(remoteRowStatus({ state: 'signedIn' }, true)).toBe('payment')
    expect(remoteRowStatus({ state: 'error' }, false)).toBe('unknown')
  })
})

describe('ProjectRail git link', () => {
  const project = { name: 'farol', path: '/work/farol', display: '~/work/farol' }
  const withGit = (state: { changes: number; conflicts: number; ahead: number; behind: number }): string =>
    rail({
      projects: [project],
      activePath: project.path,
      gitStates: new Map([[project.path, state]]),
      onOpenChanges: vi.fn()
    })

  it('has no source control row in the footer', () => {
    const html = withGit({ changes: 3, conflicts: 0, ahead: 16, behind: 0 })
    expect(html).not.toContain('Open Source Control')
    expect(html).not.toContain('Pull current branch')
  })

  it('turns the status line into an underlined muted link', () => {
    const html = withGit({ changes: 3, conflicts: 0, ahead: 16, behind: 0 })
    expect(html).toContain('>3 changes · 16 ahead</button>')
    expect(html).toContain('text-decoration:underline')
    expect(html).toContain('text-decoration-color:#777772')
    expect(html).toContain('color:#A1A19A')
  })

  it('draws conflicts in red with a red underline', () => {
    const html = withGit({ changes: 0, conflicts: 2, ahead: 0, behind: 4 })
    expect(html).toContain('>2 conflicts · 4 behind</button>')
    expect(html).toContain('text-decoration-color:#FF625A66')
  })

  it('omits the line for a clean checkout', () => {
    const html = withGit({ changes: 0, conflicts: 0, ahead: 0, behind: 0 })
    expect(html).not.toContain('title="Open source control"')
  })
})
