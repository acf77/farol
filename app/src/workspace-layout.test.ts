import { describe, expect, it } from 'vitest'
import { computeLayout } from './layout'
import {
  closeSurface,
  defaultLayout,
  focusSurface,
  parseLayout,
  resizeSplit,
  revealSurface,
  showView,
  splitFocused,
  splitPartner,
  surfacesOf,
  viewOf
} from './workspace-layout'

describe('workspace layout', () => {
  it('matches the toolbar presets and reports custom arrangements as null', () => {
    const chat = defaultLayout()
    expect(viewOf(chat.root)).toBe('chat')
    expect(viewOf(showView(chat, 'split').root)).toBe('split')
    expect(viewOf(splitFocused(chat, 'col', 'code').root)).toBeNull()
  })

  it('shows the browser alone, and beside chat when a link opens', () => {
    const browser = showView(defaultLayout(), 'browser')
    expect(viewOf(browser.root)).toBe('browser')
    expect(surfacesOf(revealSurface(defaultLayout(), 'browser').root).sort()).toEqual(['browser', 'chat'])
  })

  it('shows the board alone, beside chat when a card opens it, and keeps it across restarts', () => {
    const board = showView(defaultLayout(), 'board')
    expect(viewOf(board.root)).toBe('board')
    expect(board.focus).toBe('board')
    const beside = revealSurface(defaultLayout(), 'board')
    expect(surfacesOf(beside.root)).toEqual(['chat', 'board'])
    expect(beside.focus).toBe('board')
    expect(parseLayout(JSON.parse(JSON.stringify(beside)))).toEqual(beside)
  })

  it('opens media beside the chat, and gives the space back when it closes', () => {
    const beside = revealSurface(defaultLayout(), 'media')
    expect(surfacesOf(beside.root)).toEqual(['chat', 'media'])
    expect(surfacesOf(closeSurface(beside, 'media').root)).toEqual(['chat'])
  })

  it('puts chat on the left and the browser on the right for the Chat · Browser preset', () => {
    const l = showView(showView(defaultLayout(), 'code'), 'chat-browser')
    expect(computeLayout(l.root).panes).toEqual([
      { id: 'chat', x: 0, y: 0, w: 50, h: 100 },
      { id: 'browser', x: 50, y: 0, w: 50, h: 100 }
    ])
    expect(l.focus).toBe('chat')
    expect(showView({ ...l, focus: 'browser' }, 'chat-browser').focus).toBe('browser')
    expect(parseLayout(JSON.parse(JSON.stringify(l)))).toEqual(l)
  })

  it('reports Chat · Browser only when exactly chat and the browser are showing', () => {
    const preset = showView(defaultLayout(), 'chat-browser')
    expect(viewOf(preset.root)).toBe('chat-browser')
    expect(viewOf(revealSurface(defaultLayout(), 'browser').root)).toBe('chat-browser')
    expect(viewOf(splitFocused(showView(defaultLayout(), 'browser'), 'col', 'chat').root)).toBe('chat-browser')

    expect(viewOf(showView(preset, 'browser').root)).toBe('browser')
    expect(viewOf(showView(preset, 'split').root)).toBe('split')
    expect(viewOf(closeSurface(preset, 'browser').root)).toBe('chat')
    expect(viewOf(revealSurface(preset, 'terminal').root)).toBe('split')
    expect(viewOf(revealSurface(showView(defaultLayout(), 'code'), 'browser').root)).toBeNull()
  })

  it('keeps a dragged preset highlighted', () => {
    const split = showView(defaultLayout(), 'split')
    expect(viewOf(resizeSplit(split, 'w1', 70).root)).toBe('split')
  })

  it('splits any focused surface with any other, in either direction', () => {
    const code = showView(defaultLayout(), 'code')
    const withTerminal = splitFocused(code, 'col', 'terminal')
    expect(withTerminal.focus).toBe('terminal')
    expect(computeLayout(withTerminal.root).panes).toEqual([
      { id: 'code', x: 0, y: 0, w: 100, h: 50 },
      { id: 'terminal', x: 0, y: 50, w: 100, h: 50 }
    ])
  })

  it('moves a surface that is already showing instead of duplicating it', () => {
    const split = showView(defaultLayout(), 'split')
    const moved = splitFocused({ ...split, focus: 'chat' }, 'col', 'terminal')
    expect(surfacesOf(moved.root).sort()).toEqual(['chat', 'terminal'])
    expect(computeLayout(moved.root).panes).toEqual([
      { id: 'chat', x: 0, y: 0, w: 100, h: 50 },
      { id: 'terminal', x: 0, y: 50, w: 100, h: 50 }
    ])
  })

  it('gives every split a unique id across repeated splits and moves', () => {
    let l = defaultLayout()
    l = splitFocused(l, 'row', 'terminal')
    l = splitFocused(l, 'col', 'code')
    l = splitFocused({ ...l, focus: 'chat' }, 'col', 'terminal')
    const ids = computeLayout(l.root).dividers.map((d) => d.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(surfacesOf(l.root).sort()).toEqual(['chat', 'code', 'terminal'])
  })

  it('reveals a hidden surface beside the current layout and focuses it', () => {
    const l = revealSurface(showView(defaultLayout(), 'code'), 'terminal')
    expect(surfacesOf(l.root)).toEqual(['code', 'terminal'])
    expect(l.focus).toBe('terminal')
    const again = revealSurface(l, 'terminal')
    expect(again).toBe(l)
  })

  it('swaps a hidden surface into a split instead of adding a pane, keeping the pane in use', () => {
    const split = resizeSplit({ ...showView(defaultLayout(), 'split'), focus: 'chat' }, 'w1', 70)
    const l = revealSurface(split, 'board')
    expect(computeLayout(l.root).panes).toEqual([
      { id: 'chat', x: 0, y: 0, w: 70, h: 100 },
      { id: 'board', x: 70, y: 0, w: 30, h: 100 }
    ])
    expect(l.focus).toBe('board')
    expect(surfacesOf(revealSurface({ ...split, focus: 'terminal' }, 'code').root)).toEqual(['code', 'terminal'])
  })

  it('closes a surface into its sibling but never the last one', () => {
    const split = showView(defaultLayout(), 'split')
    const closed = closeSurface({ ...split, focus: 'terminal' }, 'terminal')
    expect(surfacesOf(closed.root)).toEqual(['chat'])
    expect(closed.focus).toBe('chat')
    expect(closeSurface(closed, 'chat')).toBe(closed)
  })

  it('prefers the terminal as a split partner, then chat, then code', () => {
    expect(splitPartner(['code'])).toBe('terminal')
    expect(splitPartner(['chat', 'terminal'])).toBe('code')
    expect(splitPartner(['terminal', 'code'])).toBe('chat')
    expect(splitPartner(['chat', 'code', 'terminal'])).toBeUndefined()
  })

  it('only focuses surfaces that are showing', () => {
    const l = defaultLayout()
    expect(focusSurface(l, 'code')).toBe(l)
  })

  it('round-trips a saved layout and rejects damaged ones', () => {
    const l = splitFocused(defaultLayout(), 'col', 'code')
    expect(parseLayout(JSON.parse(JSON.stringify(l)))).toEqual(l)
    expect(parseLayout(null)).toBeNull()
    expect(parseLayout({ root: { t: 'leaf', id: 'notes' }, focus: 'chat' })).toBeNull()
    const twice = { t: 'split', id: 'w1', dir: 'row', size: 50, a: { t: 'leaf', id: 'chat' }, b: { t: 'leaf', id: 'chat' } }
    expect(parseLayout({ root: twice, focus: 'chat' })).toBeNull()
  })

  it('clamps saved sizes and repairs a stale focus', () => {
    const raw = {
      root: { t: 'split', id: 'w1', dir: 'row', size: 500, a: { t: 'leaf', id: 'chat' }, b: { t: 'leaf', id: 'code' } },
      focus: 'terminal'
    }
    const parsed = parseLayout(raw)
    expect(parsed?.focus).toBe('chat')
    expect(parsed?.root).toMatchObject({ size: 85 })
  })
})
