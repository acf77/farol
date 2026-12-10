/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

beforeAll(() => {
  ;(window as unknown as { farol: unknown }).farol = {
    git: { info: async () => ({ isRepo: false }), onChanged: () => () => {} },
    proc: { snapshot: async () => null, onSnapshot: () => () => {} }
  }
})
afterEach(cleanup)

async function mount(collapsed: boolean) {
  const { default: ProjectRail } = await import('./ProjectRail')
  const onSetCollapsed = vi.fn()
  const onOpenProject = vi.fn()
  render(
    <>
      <ProjectRail
        projects={[]}
        activePath={null}
        onSelect={vi.fn()}
        onClose={vi.fn()}
        onDelete={vi.fn()}
        onNewBranch={vi.fn()}
        onNewChat={vi.fn()}
        collapsed={collapsed}
        onSetCollapsed={onSetCollapsed}
        onOpenProject={onOpenProject}
      />
      {/* The workspace toolbar: a fixed drag bar across the title row, later in the page than the rail. */}
      <div data-testid="toolbar" style={{ position: 'fixed', top: 0, left: 0, right: 0, height: 52 }} />
    </>
  )
  return { onSetCollapsed, onOpenProject }
}

describe('ProjectRail title-row buttons', () => {
  it('come after the workspace toolbar in the page, so its drag area cannot take their clicks', async () => {
    await mount(false)
    const toolbar = screen.getByTestId('toolbar')
    for (const name of ['Hide projects', 'Open project']) {
      const button = await screen.findByRole('button', { name })
      expect(toolbar.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    }
  })

  it('collapse and expand the rail', async () => {
    const { onSetCollapsed } = await mount(false)
    fireEvent.click(await screen.findByRole('button', { name: 'Hide projects' }))
    expect(onSetCollapsed).toHaveBeenCalledWith(true)
    cleanup()
    const expanded = await mount(true)
    fireEvent.click((await screen.findAllByRole('button', { name: 'Show projects' })).at(-1)!)
    expect(expanded.onSetCollapsed).toHaveBeenCalledWith(false)
  })

  it('open a project with the plus button', async () => {
    const { onOpenProject } = await mount(false)
    fireEvent.click(await screen.findByRole('button', { name: 'Open project' }))
    expect(onOpenProject).toHaveBeenCalledTimes(1)
  })
})
