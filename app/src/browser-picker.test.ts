/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PICK_LIMITS, type PickedElement } from '@shared/browser'
import { CANCEL_PICK_SCRIPT, PICKER_SCRIPT } from '@shared/browser-picker'

/** Runs the picker the way the page does, with the mouse over `target`. */
function startPick(target: () => Element | null): Promise<PickedElement | null> {
  document.elementFromPoint = target
  return (0, eval)(PICKER_SCRIPT) as Promise<PickedElement | null>
}

const press = (key: string): boolean => window.dispatchEvent(new KeyboardEvent('keydown', { key, cancelable: true }))

beforeEach(() => {
  // jsdom has no CSS.escape; Chromium does.
  ;(globalThis as unknown as { CSS: unknown }).CSS = { escape: (value: string) => value.replace(/[^\w-]/g, (c) => `\\${c}`) }
  document.head.innerHTML = '<style>.card { padding: 8px } .card button.primary { color: red } .other { margin: 0 }</style>'
  document.body.innerHTML = '<main><div class="card"><span>a</span><button class="primary" style="width: 10px">Go</button><button>No</button></div></main>'
})
afterEach(() => {
  document.head.innerHTML = ''
  document.body.innerHTML = ''
})

describe('the Browser element picker', () => {
  it('outlines the element under the mouse and picks it on click, with its selector, HTML and matching CSS', async () => {
    const button = document.querySelector('button.primary')!
    const pageClick = vi.fn()
    button.addEventListener('click', pageClick)
    const picked = startPick(() => button)
    window.dispatchEvent(new MouseEvent('mousemove', { clientX: 5, clientY: 5 }))
    const box = document.querySelector<HTMLElement>('[aria-hidden="true"]')!
    expect(box.style.display).toBe('block')
    button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    const result = await picked
    expect(pageClick).not.toHaveBeenCalled()
    expect(result?.selector).toBe('body > main > div.card > button.primary:nth-of-type(1)')
    expect(result?.html).toBe('<button class="primary" style="width: 10px">Go</button>')
    expect(result?.css).toContain('.card button.primary { color: red; }')
    expect(result?.css).toContain('/* style attribute */ { width: 10px }')
    expect(result?.css).toContain('/* computed */')
    expect(result?.css).not.toContain('padding: 8px')
    expect(result?.css).not.toContain('.other')
    expect(document.querySelector('[aria-hidden="true"]')).toBeNull()
  })

  it('cancels with Escape, and Farol can cancel it', async () => {
    const first = startPick(() => document.body)
    expect(press('Escape')).toBe(false)
    expect(await first).toBeNull()
    const second = startPick(() => document.body)
    ;(0, eval)(CANCEL_PICK_SCRIPT)
    expect(await second).toBeNull()
    expect(press('Escape')).toBe(true) // No picker is listening any more.
  })

  it('ends an earlier pick when a new one starts', async () => {
    const first = startPick(() => document.body)
    const second = startPick(() => document.querySelector('span'))
    expect(await first).toBeNull()
    window.dispatchEvent(new MouseEvent('click', { cancelable: true }))
    expect((await second)?.html).toBe('<span>a</span>')
  })

  it('sends at most one character past each limit, so the parser can tell the text was cut', async () => {
    document.body.innerHTML = `<p>${'x'.repeat(PICK_LIMITS.html * 2)}</p>`
    const picked = startPick(() => document.querySelector('p'))
    window.dispatchEvent(new MouseEvent('click', { cancelable: true }))
    expect((await picked)?.html.length).toBe(PICK_LIMITS.html + 1)
  })
})
