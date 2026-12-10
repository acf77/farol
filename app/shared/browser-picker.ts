import { PICK_LIMITS } from './browser'

/** The isolated world the picker runs in: a fixed id, apart from the page's own scripts, which cannot see or call it. */
export const PICKER_WORLD = 1919

/**
 * The Browser panel's element picker, as the source the page runs. It outlines the element under the mouse;
 * a click picks it and Escape cancels. While it runs, clicks and presses go to the picker, not the page.
 * It resolves with the element's selector, markup and CSS (the rules that match it, its style attribute and
 * a few computed values), each cut just past `PICK_LIMITS`, or null when cancelled. Plain JavaScript: shared
 * code compiles without DOM types, and `src/browser-picker.test.ts` runs it in a DOM.
 */
export const PICKER_SCRIPT = `((limits) => {
  window.__farolPickCancel?.()
  const box = document.createElement('div')
  box.setAttribute('aria-hidden', 'true')
  Object.assign(box.style, {
    position: 'fixed', zIndex: '2147483647', pointerEvents: 'none', boxSizing: 'border-box',
    border: '2px solid #4C8DFF', background: 'rgba(76, 141, 255, 0.15)', borderRadius: '2px', display: 'none'
  })
  document.documentElement.appendChild(box)
  const SHOWN = ['display', 'position', 'box-sizing', 'width', 'height', 'margin', 'padding', 'border', 'border-radius',
    'color', 'background-color', 'font-family', 'font-size', 'font-weight', 'line-height', 'gap', 'flex-direction',
    'align-items', 'justify-content', 'grid-template-columns']
  const SWALLOWED = ['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'auxclick', 'contextmenu']

  const step = (el) => {
    if (el.id) return '#' + CSS.escape(el.id)
    const classes = [...el.classList].slice(0, 2).map((name) => '.' + CSS.escape(name)).join('')
    const twins = el.parentElement ? [...el.parentElement.children].filter((child) => child.tagName === el.tagName) : []
    return el.tagName.toLowerCase() + classes + (twins.length > 1 ? ':nth-of-type(' + (twins.indexOf(el) + 1) + ')' : '')
  }
  const selectorOf = (el) => {
    const parts = []
    for (let node = el; node && node !== document.documentElement && parts.length < 5; node = node.parentElement) {
      parts.unshift(step(node))
      if (node.id) break
    }
    return parts.join(' > ')
  }
  const matched = (el, rules, out) => {
    for (const rule of [...rules]) {
      if (rule instanceof CSSStyleRule) {
        try { if (el.matches(rule.selectorText)) out.push(rule.cssText) } catch {} // e.g. a pseudo-element selector
      } else if (rule instanceof CSSMediaRule) {
        if (matchMedia(rule.conditionText).matches) matched(el, rule.cssRules, out)
      } else if (rule.cssRules) {
        matched(el, rule.cssRules, out)
      }
    }
  }
  const cssOf = (el) => {
    const rules = []
    for (const sheet of [...document.styleSheets]) {
      try { matched(el, sheet.cssRules, rules) } catch {} // a stylesheet from another origin cannot be read
    }
    const inline = el.getAttribute('style')
    if (inline) rules.push('/* style attribute */ { ' + inline + ' }')
    const style = getComputedStyle(el)
    rules.push('/* computed */ {\\n' + SHOWN.map((name) => '  ' + name + ': ' + style.getPropertyValue(name) + ';').join('\\n') + '\\n}')
    return rules.join('\\n').slice(0, limits.css + 1)
  }

  let current = null
  const under = (event) => document.elementFromPoint(event.clientX, event.clientY) || current
  const outline = (el) => {
    current = el
    if (!el) return void (box.style.display = 'none')
    const rect = el.getBoundingClientRect()
    Object.assign(box.style, { display: 'block', left: rect.left + 'px', top: rect.top + 'px', width: rect.width + 'px', height: rect.height + 'px' })
  }

  return new Promise((resolve) => {
    const swallow = (event) => {
      event.preventDefault()
      event.stopImmediatePropagation()
    }
    const move = (event) => outline(under(event))
    const click = (event) => {
      swallow(event)
      finish(under(event))
    }
    const key = (event) => {
      if (event.key !== 'Escape') return
      swallow(event)
      finish(null)
    }
    const listen = (on) => {
      const method = on ? 'addEventListener' : 'removeEventListener'
      window[method]('mousemove', move, true)
      window[method]('click', click, true)
      window[method]('keydown', key, true)
      for (const name of SWALLOWED) window[method](name, swallow, true)
    }
    const finish = (el) => {
      listen(false)
      box.remove()
      delete window.__farolPickCancel
      // One character over a limit tells parsePickedElement the text was cut.
      resolve(el ? { selector: selectorOf(el).slice(0, limits.selector + 1), html: el.outerHTML.slice(0, limits.html + 1), css: cssOf(el) } : null)
    }
    listen(true)
    window.__farolPickCancel = () => finish(null)
  })
})(${JSON.stringify(PICK_LIMITS)})`

/** The source that cancels a pick in progress, run in `PICKER_WORLD`. */
export const CANCEL_PICK_SCRIPT = 'window.__farolPickCancel?.()'
