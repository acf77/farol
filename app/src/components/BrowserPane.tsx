import { useEffect, useRef, useState } from 'react'
import { MousePointerClick, Smartphone } from 'lucide-react'
import { describeLoadFailure, EMPTY_BROWSER_STATE, pickedElementPrompt, type BrowserState } from '@shared/browser'
import { C, ELLIPSIS, MONO, PANE } from '../theme'
import { Glyph, StatusGlyph } from './icons'

const api = window.farol

/** iPhone 15 logical viewport (pt). */
const IPHONE_W = 390
const IPHONE_H = 844
/** Room around the phone inside its dark stage. */
const STAGE_PAD = 20
const DEFAULT_PORT = 5173
const DEFAULT_ADDRESS = `localhost:${DEFAULT_PORT}`
/** Disabled toolbar glyphs. */
const DIM = '#F0F0EC2E'

function fitIphone(outerW: number, outerH: number): { width: number; height: number } {
  const scale = Math.min(1, (outerW - STAGE_PAD * 2) / IPHONE_W, (outerH - STAGE_PAD * 2) / IPHONE_H)
  return { width: Math.round(IPHONE_W * scale), height: Math.round(IPHONE_H * scale) }
}

/** `http://localhost:5173/docs` reads as the host, then the path in a quieter colour. */
function splitUrl(url: string): { host: string; rest: string } {
  const bare = url.replace(/^https?:\/\//, '')
  const cut = bare.search(/[/?#]/)
  return cut < 0 ? { host: bare, rest: '' } : { host: bare.slice(0, cut), rest: bare.slice(cut) }
}

const mono: React.CSSProperties = { fontFamily: MONO, fontSize: 12, lineHeight: '16px' }
const lightMuted: React.CSSProperties = { fontSize: 13, lineHeight: '20px', fontWeight: 300, color: C.textMuted }

/** A 28px toolbar button holding a 14px glyph. */
function ToolButton({
  label,
  onClick,
  disabled,
  pressed,
  children
}: {
  label: string
  onClick: () => void
  disabled?: boolean
  pressed?: boolean
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      disabled={disabled}
      onClick={onClick}
      className="bf-focus bf-hover-fill"
      style={{
        width: 28,
        height: 28,
        flex: 'none',
        padding: 0,
        border: 'none',
        borderRadius: 6,
        background: pressed ? C.sidebar : 'transparent',
        cursor: disabled ? 'default' : 'pointer',
        display: 'grid',
        placeItems: 'center'
      }}
    >
      {children}
    </button>
  )
}

/** Empty state: what to type, and a shortcut to the usual dev server port. */
function EmptyBody({ branch, onOpen }: { branch: string; onOpen: (address: string) => void }) {
  // The main process dials 127.0.0.1 for us; the chip stays plain until it answers.
  const [serverUp, setServerUp] = useState(false)
  useEffect(() => {
    let live = true
    api.browser
      .probe(DEFAULT_PORT)
      .then((up) => live && setServerUp(up === true))
      .catch(() => {})
    return () => {
      live = false
    }
  }, [])
  return (
    <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 16, padding: 32 }}>
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6, textAlign: 'center' }}>
        <div style={{ fontSize: 16, lineHeight: '24px', color: C.text }}>Open a local server or URL</div>
        <div style={lightMuted}>
          {branch && (
            <>
              Cookies stay isolated to <span style={{ ...mono, color: C.text }}>{branch}</span>.{' '}
            </>
          )}
          Type a port like <span style={{ ...mono, color: C.text }}>5173</span>.
        </div>
      </div>
      <button
        type="button"
        className="bf-focus bf-hover-fill"
        onClick={() => onOpen(DEFAULT_ADDRESS)}
        style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 14px', border: 'none', borderRadius: 8, background: C.sidebar, cursor: 'pointer' }}
      >
        {serverUp && <span aria-hidden style={{ width: 6, height: 6, flex: 'none', borderRadius: 3, background: C.green }} />}
        <span style={{ ...mono, color: C.text }}>{DEFAULT_ADDRESS}</span>
        {serverUp && <span style={{ fontSize: 12, lineHeight: '16px', color: C.faint }}>vite</span>}
        <span style={{ fontSize: 12, lineHeight: '16px', color: C.textMuted }}>→</span>
      </button>
    </div>
  )
}

function LoadingBody({ url }: { url: string }) {
  return (
    <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 12, padding: 32 }}>
      <StatusGlyph status="running" />
      <div style={lightMuted}>
        Loading <span style={{ ...mono, color: C.text }}>{splitUrl(url).host + splitUrl(url).rest}</span>
      </div>
    </div>
  )
}

function UnreachableBody({ url, failure, onReload }: { url: string; failure: string; onReload: () => void }) {
  return (
    <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 14, padding: 24 }}>
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6, textAlign: 'center' }}>
        <div style={{ fontSize: 15, lineHeight: '22px', color: C.text }}>Couldn&apos;t reach {splitUrl(url).host}</div>
        <div style={lightMuted}>{describeLoadFailure(url, failure)}</div>
      </div>
      <button
        type="button"
        className="bf-focus bf-hover-fill"
        onClick={onReload}
        style={{ padding: '6px 14px', border: 'none', borderRadius: 8, background: C.sidebar, color: C.text, fontFamily: 'inherit', fontSize: 13, lineHeight: '20px', cursor: 'pointer' }}
      >
        Reload
      </button>
    </div>
  )
}

/**
 * A minimal browser. The page is a native view that the main process lays over this pane's body:
 * the pane only reports where that body is, and hides the view whenever it should not show
 * (and for a failed load, so the pane's own words show instead of Chromium's error page).
 * With `onAddToChat`, the developer can pick an element of the page and add its HTML and CSS to the chat.
 */
export default function BrowserPane({
  checkout,
  branch,
  active,
  onAddToChat
}: {
  checkout: string
  branch: string
  active: boolean
  onAddToChat?: (text: string) => void
}) {
  const outerRef = useRef<HTMLDivElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const [state, setState] = useState<BrowserState>(EMPTY_BROWSER_STATE)
  const [draft, setDraft] = useState<string | null>(null)
  const [refused, setRefused] = useState(false)
  const [iphone, setIphone] = useState(false)
  /** An address was sent before the page reported a URL: the view must exist to load it. */
  const [opened, setOpened] = useState(false)
  const [outerSize, setOuterSize] = useState({ width: 0, height: 0 })
  const [picking, setPicking] = useState(false)

  useEffect(() => api.browser.onState((e) => e.checkout === checkout && setState(e.state)), [checkout])

  const failed = !!state.failure
  const showPage = (opened || !!state.url) && !failed
  const frame =
    iphone && showPage && outerSize.width > 0 && outerSize.height > 0 ? fitIphone(outerSize.width, outerSize.height) : null

  useEffect(() => {
    const outer = outerRef.current
    const body = bodyRef.current
    if (!active || !showPage || !outer || !body) {
      if (active) void api.browser.hide(checkout)
      return
    }
    let live = true
    const place = (): void => {
      const outerRect = outer.getBoundingClientRect()
      setOuterSize({ width: outerRect.width, height: outerRect.height })
      const r = body.getBoundingClientRect()
      void api.browser
        .show(checkout, { x: r.left, y: r.top, width: r.width, height: r.height })
        .then((s) => live && s && setState(s))
    }
    place()
    const observer = new ResizeObserver(place)
    observer.observe(outer)
    observer.observe(body)
    window.addEventListener('resize', place)
    return () => {
      live = false
      observer.disconnect()
      window.removeEventListener('resize', place)
      void api.browser.hide(checkout)
    }
  }, [active, checkout, iphone, showPage])

  // A pick ends when the page stops showing here, so it never waits on a page nobody sees.
  useEffect(() => {
    if (!picking) return
    const cancel = (): void => void api.browser.cancelPick(checkout)
    if (!active || !showPage) cancel()
    return cancel
  }, [picking, active, showPage, checkout])

  const pick = async (): Promise<void> => {
    if (picking) return void api.browser.cancelPick(checkout)
    setPicking(true)
    try {
      const picked = await api.browser.pick(checkout)
      if (picked) onAddToChat?.(pickedElementPrompt(state.url, picked))
    } finally {
      setPicking(false)
    }
  }

  const open = async (address: string): Promise<void> => {
    const ok = await api.browser.navigate(checkout, address)
    setRefused(!ok)
    if (ok) {
      setDraft(null)
      setOpened(true)
    }
  }

  const reloadOrStop = (): void => void api.browser.reload(checkout)
  const { host, rest } = splitUrl(state.url)
  const editing = draft !== null

  return (
    <section aria-label="Browser" style={{ ...PANE, flex: 1 }}>
      <div style={{ flex: 'none', display: 'flex', flexDirection: 'column', gap: 8, padding: refused ? '12px 14px 14px' : '12px 14px', borderBottom: `1px solid ${C.hair}`, position: 'relative' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 2, flex: 'none' }}>
            <ToolButton label="Back" disabled={!state.canGoBack} onClick={() => void api.browser.back(checkout)}>
              <Glyph block={false} fill="none" strokeWidth={1.2} strokeLinecap="round" strokeLinejoin="round" stroke={state.canGoBack ? C.textMuted : DIM}><path d="M8.5 3.5L5 7l3.5 3.5" /></Glyph>
            </ToolButton>
            <ToolButton label="Forward" disabled={!state.canGoForward} onClick={() => void api.browser.forward(checkout)}>
              <Glyph block={false} fill="none" strokeWidth={1.2} strokeLinecap="round" strokeLinejoin="round" stroke={state.canGoForward ? C.textMuted : DIM}><path d="M5.5 3.5L9 7l-3.5 3.5" /></Glyph>
            </ToolButton>
            <ToolButton label={state.loading ? 'Stop' : 'Reload'} disabled={!state.url} onClick={reloadOrStop}>
              {state.loading ? (
                <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden><rect x="4" y="4" width="6" height="6" rx="1" fill={C.text} /></svg>
              ) : (
                <Glyph block={false} fill="none" strokeWidth={1.1} strokeLinecap="round" strokeLinejoin="round" stroke={state.url ? C.textMuted : DIM}>
                  <path d="M11.5 7a4.5 4.5 0 1 1-1.4-3.2" />
                  <path d="M10.5 1.8v2.4H8.1" />
                </Glyph>
              )}
            </ToolButton>
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              if (draft !== null) void open(draft)
            }}
            style={{
              flex: 1,
              minWidth: 0,
              height: 32,
              display: 'flex',
              alignItems: 'center',
              borderRadius: 8,
              background: C.sidebar,
              boxShadow: refused ? `inset 0 0 0 1px ${C.red}` : 'none'
            }}
          >
            {editing || !state.url ? (
              <input
                aria-label="Address"
                aria-invalid={refused}
                spellCheck={false}
                autoFocus={editing}
                placeholder="Enter an address, such as localhost:3000"
                value={draft ?? ''}
                onFocus={(e) => {
                  if (draft === null) setDraft(state.url)
                  e.currentTarget.select()
                }}
                onChange={(e) => {
                  setDraft(e.target.value)
                  setRefused(false)
                }}
                onBlur={() => setDraft(null)}
                className="bf-focus"
                style={{
                  flex: 1,
                  minWidth: 0,
                  height: '100%',
                  padding: '0 12px',
                  border: 'none',
                  borderRadius: 8,
                  background: 'transparent',
                  color: C.text,
                  userSelect: 'text',
                  ...(draft ? mono : { fontFamily: 'inherit', fontSize: 13, lineHeight: '20px', fontWeight: 300 }),
                  ...ELLIPSIS
                }}
              />
            ) : (
              <button
                type="button"
                aria-label="Address"
                title={state.url}
                onClick={() => setDraft(state.url)}
                className="bf-focus"
                style={{ flex: 1, minWidth: 0, height: '100%', padding: '0 12px', border: 'none', borderRadius: 8, background: 'transparent', textAlign: 'left', cursor: 'text', ...mono, color: C.text, ...ELLIPSIS }}
              >
                {host}
                <span style={{ color: C.faint }}>{rest}</span>
              </button>
            )}
          </form>
          {frame && (
            <span style={{ flex: 'none', paddingLeft: 2, ...mono, fontSize: 11, color: C.faint }}>
              {IPHONE_W} × {IPHONE_H}
            </span>
          )}
          {onAddToChat && (
            <ToolButton label={picking ? 'Cancel selecting' : 'Select an element to add to the chat'} pressed={picking} disabled={!showPage || !state.url} onClick={() => void pick()}>
              <MousePointerClick size={14} strokeWidth={picking ? 1.3 : 1.1} color={picking ? C.text : showPage && state.url ? C.textMuted : DIM} aria-hidden />
            </ToolButton>
          )}
          <ToolButton label={iphone ? 'Full width' : 'iPhone size'} pressed={iphone} onClick={() => setIphone((v) => !v)}>
            <Smartphone size={14} strokeWidth={iphone ? 1.3 : 1.1} color={iphone ? C.text : C.textMuted} aria-hidden />
          </ToolButton>
        </div>
        {refused && (
          <div role="alert" style={{ display: 'flex', alignItems: 'center', gap: 6, paddingLeft: 96, fontSize: 12, lineHeight: '16px', color: C.red }}>
            <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden style={{ flex: 'none' }}>
              <path d="M3 3l6 6M9 3l-6 6" fill="none" stroke={C.red} strokeWidth="1.2" strokeLinecap="round" />
            </svg>
            Only http and https addresses open here.
          </div>
        )}
        {picking && (
          <div role="status" style={{ paddingLeft: 96, fontSize: 12, lineHeight: '16px', color: C.textMuted }}>
            Click an element in the page to add its HTML and CSS to the chat. Esc cancels.
          </div>
        )}
        {state.loading && <span className="bf-browser-progress" aria-hidden />}
      </div>

      <div
        ref={outerRef}
        style={{
          flex: 1,
          minHeight: 0,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: frame ? STAGE_PAD : 0,
          background: frame ? '#111110' : undefined
        }}
      >
        {failed ? (
          <UnreachableBody url={state.url} failure={state.failure} onReload={reloadOrStop} />
        ) : !showPage ? (
          <EmptyBody branch={branch} onOpen={(address) => void open(address)} />
        ) : (
          <div
            ref={bodyRef}
            style={
              frame
                ? { width: frame.width, height: frame.height, flex: 'none', borderRadius: 22, overflow: 'hidden', boxShadow: '0 8px 32px #00000073' }
                : { flex: 1, alignSelf: 'stretch', minHeight: 0 }
            }
          >
            {state.loading && !frame && state.url && <LoadingBody url={state.url} />}
          </div>
        )}
      </div>
    </section>
  )
}
