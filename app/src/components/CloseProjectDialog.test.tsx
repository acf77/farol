/**
 * @vitest-environment jsdom
 */
import { renderToString } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import CloseProjectDialog, { tildify } from './CloseProjectDialog'

/** Server rendering splits adjacent text nodes with comment markers. */
function text(html: string): string {
  return html.replace(/<!-- -->/g, '').replace(/<[^>]+>/g, '')
}

function render(props: Partial<Parameters<typeof CloseProjectDialog>[0]> = {}): string {
  return renderToString(
    <CloseProjectDialog
      branch="feat-x"
      path="/work/repo-feat-x"
      canDelete
      busy={false}
      onCancel={vi.fn()}
      onClose={vi.fn()}
      onDelete={vi.fn()}
      {...props}
    />
  )
}

describe('CloseProjectDialog', () => {
  it('asks about the branch and offers delete, cancel and close', () => {
    const html = render()
    expect(html).toContain('role="alertdialog"')
    expect(html).toContain('Close feat-x?')
    expect(text(html)).toContain(
      'Closing keeps the worktree folder and its chat. Deleting removes the folder at /work/repo-feat-x. The branch stays.'
    )
    for (const label of ['Delete worktree', 'Cancel', 'Close']) expect(html).toContain(`>${label}</button>`)
    expect(html.indexOf('>Delete worktree<')).toBeLessThan(html.indexOf('>Cancel<'))
    expect(html.indexOf('>Cancel<')).toBeLessThan(html.indexOf('>Close</button>'))
  })

  it('shortens the home folder to ~', () => {
    expect(text(render({ path: '/Users/me/farol-worktrees/ui-polish' }))).toContain('~/farol-worktrees/ui-polish')
    expect(tildify('/home/me')).toBe('~')
    expect(tildify('C:\\Users\\me\\wt')).toBe('~\\wt')
    expect(tildify('/work/repo')).toBe('/work/repo')
  })

  it('hides delete for the main checkout', () => {
    const html = render({ canDelete: false })
    expect(html).not.toContain('Delete')
    expect(html).not.toContain('cannot be deleted')
    expect(html).toContain('>Close</button>')
  })

  it('warns when an agent is working', () => {
    expect(render({ busy: true })).toContain('An agent is working here.')
    expect(render()).not.toContain('An agent is working here.')
  })
})
