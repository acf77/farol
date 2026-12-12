/**
 * @vitest-environment jsdom
 */
import { useState } from 'react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

beforeAll(() => {
  ;(window as unknown as { farol: unknown }).farol = {
    git: { info: async () => ({ isRepo: false }), onChanged: () => () => {} },
    proc: { snapshot: async () => null, onSnapshot: () => () => {} }
  }
})
afterEach(cleanup)

/** The rail as App holds it: collapsed state outside, set through onSetCollapsed. */
async function mount(initiallyCollapsed: boolean) {
  const { default: ProjectRail } = await import('./ProjectRail')
  const onSetCollapsed = vi.fn()
  const onOpenProject = vi.fn()
  const onFloatingChange = vi.fn()
  function Harness() {
    const [collapsed, setCollapsed] = useState(initiallyCollapsed)
    return (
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
          onSetCollapsed={(next) => {
            onSetCollapsed(next)
            setCollapsed(next)
          }}
          onOpenProject={onOpenProject}
          onFloatingChange={onFloatingChange}
        />
        {/* The workspace toolbar: a fixed drag bar across the title row, later in the page than the rail. */}
        <div data-testid="toolbar" style={{ position: 'fixed', top: 0, left: 0, right: 0, height: 52 }} />
      </>
    )
  }
  render(<Harness />)
  // Collapsing moves the aside into a wrapper, so it is a new element: look it up each time.
  const aside = (): HTMLElement => screen.getByRole('complementary', { name: 'Projects', hidden: true })
  return {
    onSetCollapsed,
    onOpenProject,
    onFloatingChange,
    hover: () => fireEvent.mouseEnter(aside().parentElement!),
    leave: () => fireEvent.mouseLeave(aside().parentElement!),
    /** Whether the full panel shows, rather than the slim rail. */
    panelShown: () => aside().firstElementChild!.getAttribute('aria-hidden') === 'true'
  }
}

const button = (name: string): Promise<HTMLElement> => screen.findByRole('button', { name })

describe('ProjectRail controls', () => {
  it('keep only Open project in the title row, after the toolbar so its drag area cannot take the click', async () => {
    const { onOpenProject } = await mount(false)
    const plus = await button('Open project')
    expect(screen.getByTestId('toolbar').compareDocumentPosition(plus) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(plus.closest('aside')).toBeNull()
    fireEvent.click(plus)
    expect(onOpenProject).toHaveBeenCalledTimes(1)
  })

  it('show collapse and pin once each, in the sidebar, open or collapsed', async () => {
    await mount(false)
    for (const name of ['Hide projects', 'Pin projects']) expect((await button(name)).closest('aside')).not.toBeNull()
    fireEvent.click(await button('Hide projects'))
    expect(screen.getAllByRole('button', { name: 'Show projects' })).toHaveLength(1)
    expect(screen.getAllByRole('button', { name: 'Pin projects' })).toHaveLength(1)
    expect((await button('Show projects')).closest('aside')).not.toBeNull()
  })

  it('collapse, then open only from the button: hovering does nothing unpinned', async () => {
    const rail = await mount(false)
    fireEvent.click(await button('Hide projects'))
    expect(rail.onSetCollapsed).toHaveBeenLastCalledWith(true)
    rail.hover()
    expect(rail.panelShown()).toBe(false)
    fireEvent.click(await button('Show projects'))
    expect(rail.onSetCollapsed).toHaveBeenLastCalledWith(false)
    expect(rail.panelShown()).toBe(true)
  })

  it('pin collapses the rail and shows it on hover; unpin opens it again', async () => {
    const rail = await mount(false)
    fireEvent.click(await button('Pin projects'))
    expect(rail.onSetCollapsed).toHaveBeenLastCalledWith(true)
    expect((await button('Pin projects')).getAttribute('aria-pressed')).toBe('true')
    expect(rail.panelShown()).toBe(false)
    rail.hover()
    expect(rail.panelShown()).toBe(true)
    // The floating panel is HTML; App hides the Browser's native page while it shows.
    expect(rail.onFloatingChange).toHaveBeenLastCalledWith(true)
    rail.leave()
    expect(rail.onFloatingChange).toHaveBeenLastCalledWith(false)
    rail.hover()
    fireEvent.click(await button('Pin projects'))
    expect(rail.onSetCollapsed).toHaveBeenLastCalledWith(false)
    expect((await button('Pin projects')).getAttribute('aria-pressed')).toBe('false')
  })
})
