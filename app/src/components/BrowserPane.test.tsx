/** @vitest-environment jsdom */
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { EMPTY_BROWSER_STATE, type BrowserEvent } from '@shared/browser'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('keeps one guest through overlays, navigation, a failed load and retry', async () => {
  let update!: (event: BrowserEvent) => void
  vi.stubGlobal('farol', {
    browser: {
      probe: async () => false,
      onState: (cb: typeof update) => {
        update = cb
        return () => {}
      }
    }
  })
  const { default: BrowserPane } = await import('./BrowserPane')
  const pane = (menu: boolean) => (
    <>
      <BrowserPane checkout="/repo" branch="main" active />
      {menu && <div role="menu" />}
    </>
  )
  const { container, rerender } = render(pane(false))
  const guest = { partition: 'farol-browser-test', src: 'http://localhost:5173/' }
  const navigate = (url: string, failure = '') => act(() => {
    update({ checkout: '/repo', state: { ...EMPTY_BROWSER_STATE, guest, url, failure } })
  })
  navigate(guest.src)
  const page = container.querySelector<HTMLElement>('webview')!
  expect(page.getAttribute('partition')).toBe(guest.partition)
  rerender(pane(true))
  expect(container.querySelector('webview')).toBe(page)
  expect(page.style.display).toBe('flex')
  rerender(pane(false))
  navigate(guest.src + 'docs', 'ERR_CONNECTION_REFUSED')
  expect(page.style.display).toBe('none')
  navigate(guest.src + 'docs')
  expect(container.querySelector('webview')).toBe(page)
  expect(page.style.display).toBe('flex')
  expect(page.getAttribute('src')).toBe(guest.src)
})

it('wraps the same guest in the iPhone frame without reloading it', async () => {
  let update!: (event: BrowserEvent) => void
  vi.stubGlobal('farol', {
    browser: { probe: async () => false, onState: (cb: typeof update) => ((update = cb), () => {}) }
  })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ width: 800, height: 1000 } as DOMRect)
  vi.resetModules()
  const { default: BrowserPane } = await import('./BrowserPane')
  const { container, getByLabelText } = render(<BrowserPane checkout="/repo" branch="main" active />)
  const guest = { partition: 'farol-browser-test', src: 'http://localhost:5173/' }
  act(() => update({ checkout: '/repo', state: { ...EMPTY_BROWSER_STATE, guest, url: guest.src } }))
  const page = container.querySelector<HTMLElement>('webview')!
  expect(container.querySelector('img')).toBeNull()
  act(() => getByLabelText('iPhone size').click())
  expect(container.querySelector('webview')).toBe(page)
  const frame = container.querySelector<HTMLElement>('img')!
  expect(frame.parentElement!.style.pointerEvents).toBe('none')
  expect(page.style.width).toBe('390px')
  act(() => getByLabelText('Full width').click())
  expect(container.querySelector('webview')).toBe(page)
  expect(container.querySelector('img')).toBeNull()
})
