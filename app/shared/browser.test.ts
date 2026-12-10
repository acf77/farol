import { describe, expect, it } from 'vitest'
import { describeLoadFailure, isHttpUrl, normalizeBrowserUrl, parseBrowserBounds, parsePickedElement, pickedElementPrompt, PICK_LIMITS } from './browser'

describe('isHttpUrl', () => {
  it('allows http and https only', () => {
    expect(isHttpUrl('https://example.com')).toBe(true)
    expect(isHttpUrl('http://localhost:3000')).toBe(true)
    expect(isHttpUrl('file:///tmp/x')).toBe(false)
    expect(isHttpUrl('not a url')).toBe(false)
  })
})

describe('normalizeBrowserUrl', () => {
  it('keeps http and https links', () => {
    expect(normalizeBrowserUrl('https://example.com/a')).toBe('https://example.com/a')
    expect(normalizeBrowserUrl(' http://example.com ')).toBe('http://example.com/')
  })

  it('opens local addresses over http', () => {
    expect(normalizeBrowserUrl('localhost:3000')).toBe('http://localhost:3000/')
    expect(normalizeBrowserUrl('5173')).toBe('http://localhost:5173/')
    expect(normalizeBrowserUrl('127.0.0.1:8080/x')).toBe('http://127.0.0.1:8080/x')
  })

  it('uses https for a bare host', () => {
    expect(normalizeBrowserUrl('example.com')).toBe('https://example.com/')
  })

  it('refuses other schemes and bad input', () => {
    for (const bad of ['file:///etc/passwd', 'javascript:alert(1)', 'data:text/html,x', 'a b', '', 42, null]) {
      expect(normalizeBrowserUrl(bad)).toBeNull()
    }
  })
})

describe('parseBrowserBounds', () => {
  it('rounds to whole pixels', () => {
    expect(parseBrowserBounds({ x: 1.4, y: 2.6, width: 100.2, height: 50.5 })).toEqual({
      x: 1,
      y: 3,
      width: 100,
      height: 51
    })
  })

  it('refuses bad numbers', () => {
    expect(parseBrowserBounds({ x: 0, y: 0, width: Infinity, height: 1 })).toBeNull()
    expect(parseBrowserBounds({ x: 0, y: 0, width: 1e9, height: 1 })).toBeNull()
    expect(parseBrowserBounds({ x: 0, y: 0, width: 1 })).toBeNull()
    expect(parseBrowserBounds(null)).toBeNull()
  })
})

describe('describeLoadFailure', () => {
  it('names the port when a dev server stopped', () => {
    expect(describeLoadFailure('http://localhost:5173/docs', 'ERR_CONNECTION_REFUSED')).toBe(
      'Nothing is listening on port 5173. Start the server and reload.'
    )
  })

  it('falls back to a plain line for other failures', () => {
    expect(describeLoadFailure('http://x.test', 'ERR_NAME_NOT_RESOLVED')).toContain('does not exist')
    expect(describeLoadFailure('http://x.test', 'ERR_FAILED')).toBe('The page did not load. Check the address and reload.')
  })
})

describe('parsePickedElement', () => {
  it('keeps strings and refuses anything else', () => {
    expect(parsePickedElement({ selector: 'a', html: '<a></a>', css: '' })).toEqual({ selector: 'a', html: '<a></a>', css: '' })
    expect(parsePickedElement(null)).toBeNull()
    expect(parsePickedElement('<a></a>')).toBeNull()
    expect(parsePickedElement({ selector: 'a', html: 1, css: '' })).toBeNull()
    expect(parsePickedElement({ selector: 'a', html: '', css: '' })).toBeNull()
  })

  it('cuts text past its limit and says so', () => {
    const picked = parsePickedElement({ selector: 'a', html: 'x'.repeat(PICK_LIMITS.html + 1), css: '' })
    expect(picked?.html.startsWith('x'.repeat(PICK_LIMITS.html))).toBe(true)
    expect(picked?.html).toContain(`cut at ${PICK_LIMITS.html} characters`)
  })
})

describe('pickedElementPrompt', () => {
  it('names the page and selector, then gives the HTML and CSS as code blocks', () => {
    const text = pickedElementPrompt('http://localhost:5173/', { selector: 'div.card', html: '<div class="card"></div>', css: '.card { padding: 8px }' })
    expect(text).toBe(
      'Element from the Browser (http://localhost:5173/): `div.card`\n\n```html\n<div class="card"></div>\n```\n\n```css\n.card { padding: 8px }\n```'
    )
  })

  it('fences markup that holds backticks with a longer fence', () => {
    const text = pickedElementPrompt('', { selector: 'pre', html: '<pre>```js</pre>', css: '' })
    expect(text).toContain('````html\n<pre>```js</pre>\n````')
    expect(text).not.toContain('css')
  })
})
