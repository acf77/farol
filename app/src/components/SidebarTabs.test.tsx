/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { GitRailState } from '../git-rail'
import SidebarTabs, { panelId, tabId, type SidebarTab } from './SidebarTabs'

const state = (over: Partial<GitRailState> = {}): GitRailState => ({ changes: 0, conflicts: 0, ahead: 0, behind: 0, ...over })

function mount(tab: SidebarTab, git: GitRailState | null = null, idPrefix = ':r0:') {
  const onTab = vi.fn()
  render(<SidebarTabs tab={tab} onTab={onTab} git={git} idPrefix={idPrefix} />)
  return onTab
}

const changesTab = (): HTMLElement => screen.getByRole('tab', { name: /^Changes/ })

afterEach(cleanup)

describe('SidebarTabs', () => {
  it('lists Pipelines and Changes, marking the active one', () => {
    mount('changes')
    expect(screen.getByRole('tablist')).toBeTruthy()
    expect(screen.getAllByRole('tab').map((el) => el.textContent)).toEqual(['Pipelines', 'Changes', 'PRs'])
    expect(changesTab().getAttribute('aria-selected')).toBe('true')
    expect(screen.getByRole('tab', { name: 'Pipelines' }).getAttribute('aria-selected')).toBe('false')
  })

  it('draws the active tab in text colour over an accent line', () => {
    mount('pipelines')
    const active = screen.getByRole('tab', { name: 'Pipelines' })
    const idle = changesTab()
    expect(active.style.borderBottom).toContain('1px solid')
    expect(active.style.borderBottom).toMatch(/#CFB8FF|rgb\(207, 184, 255\)/i)
    expect(idle.style.borderBottom).toContain('transparent')
    expect(active.style.height).toBe('36px')
  })

  it('shows an amber count for changes', () => {
    mount('pipelines', state({ changes: 3, ahead: 16 }))
    const badge = changesTab().querySelector('[data-variant]') as HTMLElement
    expect(badge.textContent).toBe('3')
    expect(badge.dataset.variant).toBe('changes')
    expect(badge.style.color).toMatch(/#FFBE2E|rgb\(255, 190, 46\)/i)
  })

  it('shows a red conflict count in place of the change count', () => {
    mount('pipelines', state({ changes: 4, conflicts: 2 }))
    const badge = changesTab().querySelector('[data-variant]') as HTMLElement
    expect(badge.textContent).toBe('2')
    expect(badge.dataset.variant).toBe('conflicts')
  })

  it('has no badge when the checkout is clean', () => {
    mount('pipelines', state({ ahead: 3 }))
    expect(changesTab().querySelector('[data-variant]')).toBeNull()
    cleanup()
    mount('pipelines', null)
    expect(changesTab().querySelector('[data-variant]')).toBeNull()
  })

  it('switches tabs on click and with the arrow keys', () => {
    const onTab = mount('pipelines')
    fireEvent.click(changesTab())
    expect(onTab).toHaveBeenLastCalledWith('changes')
    fireEvent.keyDown(screen.getByRole('tablist'), { key: 'ArrowRight' })
    expect(onTab).toHaveBeenLastCalledWith('changes')
    fireEvent.keyDown(screen.getByRole('tablist'), { key: 'ArrowLeft' })
    expect(onTab).toHaveBeenCalledTimes(3)
  })

  it('moves focus to the sibling tab of its own tablist when several are mounted', () => {
    mount('pipelines', null, ':a:')
    const other = render(<SidebarTabs tab="pipelines" onTab={vi.fn()} git={null} idPrefix=":b:" />)
    const lists = screen.getAllByRole('tablist')
    fireEvent.keyDown(lists[0], { key: 'ArrowRight' })
    const mine = lists[0].querySelectorAll('[role="tab"]')[1]
    expect(document.activeElement).toBe(mine)
    expect(lists[1].contains(document.activeElement)).toBe(false)
    other.unmount()
  })

  it('namespaces tab and panel ids by prefix', () => {
    mount('pipelines', null, ':a:')
    expect(changesTab().id).toBe(tabId(':a:', 'changes'))
    expect(changesTab().getAttribute('aria-controls')).toBe(panelId(':a:', 'changes'))
  })

  it('keeps only the active tab in the tab order', () => {
    mount('changes')
    expect(changesTab().getAttribute('tabindex')).toBe('0')
    expect(screen.getByRole('tab', { name: 'Pipelines' }).getAttribute('tabindex')).toBe('-1')
  })
})
