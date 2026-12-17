import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { MousePointerClick, Smartphone } from 'lucide-react'
import { describeLoadFailure, EMPTY_BROWSER_STATE, pickedElementPrompt, type BrowserState } from '@shared/browser'
import { C, ELLIPSIS, MONO, PANE } from '../theme'
import { Glyph } from './icons'
import iphoneFrame from '../assets/iphone-frame.png'

const api = window.farol

/** The frame picture is 388 × 800 px; its see-through screen sits at (17, 14), 354 × 772. */
const FRAME = { w: 388, h: 800, x: 17, y: 14, sw: 354, sh: 772 }
/** The page sees a 390 pt wide screen, so the picture is drawn at this multiple of its own size. */
const IPHONE_W = 390
const K = IPHONE_W / FRAME.sw
const PHONE = { w: FRAME.w * K, h: FRAME.h * K, x: FRAME.x * K, y: FRAME.y * K, sh: FRAME.sh * K }
/** Status bar strip above the page, inside the screen (pt). */
const STATUS_H = 47
/** The screen's corner radius in the frame picture is about 55 px. */
const SCREEN_R = Math.round(55 * K)
const IPHONE_H = Math.round(PHONE.sh - STATUS_H)
/** Room around the phone inside its dark stage. */
const STAGE_PAD = 20
const DEFAULT_PORT = 5173
const DEFAULT_ADDRESS = `localhost:${DEFAULT_PORT}`
/** Disabled toolbar glyphs. */
const DIM = '#F0F0EC2E'

/** Scale that fits the whole phone in the stage, never above life size. */
function fitIphone(outerW: number, outerH: number): number {
  return Math.max(0.05, Math.min(1, (outerW - STAGE_PAD * 2) / PHONE.w, (outerH - STAGE_PAD * 2) / PHONE.h))
}

/** Clock and signal icons on the white strip beside the Dynamic Island. */
function StatusBar() {
  return (
    <div style={{ position: 'absolute', left: PHONE.x, top: PHONE.y, width: IPHONE_W, height: STATUS_H, background: '#fff', borderRadius: '44px 44px 0 0', display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '8px 30px 0', boxSizing: 'border-box', pointerEvents: 'none' }}>
      <span style={{ fontSize: 15, fontWeight: 600, color: '#000', lineHeight: 1 }}>9:41</span>
      <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <svg width="18" height="12" viewBox="0 0 18 12" fill="#000"><rect x="0" y="8" width="3" height="4" rx="1" /><rect x="5" y="5.5" width="3" height="6.5" rx="1" /><rect x="10" y="3" width="3" height="9" rx="1" /><rect x="15" y="0" width="3" height="12" rx="1" /></svg>
        <svg width="16" height="12" viewBox="0 0 16 12" fill="none" stroke="#000" strokeWidth="1.8" strokeLinecap="round"><path d="M1.5 4.2a9.5 9.5 0 0 1 13 0M4 7a6 6 0 0 1 8 0" /><circle cx="8" cy="10" r="1" fill="#000" stroke="none" /></svg>
        <svg width="27" height="13" viewBox="0 0 27 13" fill="none"><rect x="0.5" y="0.5" width="22" height="12" rx="3.5" stroke="#000" opacity=".45" /><rect x="2" y="2" width="19" height="9" rx="2.2" fill="#000" /><path d="M24 4.5v4c.8-.3 1.5-1.1 1.5-2s-.7-1.7-1.5-2z" fill="#000" opacity=".5" /></svg>
      </span>
    </div>
  )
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

/** The guest stays in the DOM under menus and dialogs, including during a failed load and retry. */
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
  const [state, setState] = useState<BrowserState>(EMPTY_BROWSER_STATE)
  const [draft, setDraft] = useState<string | null>(null)
  const [refused, setRefused] = useState(false)
  const [iphone, setIphone] = useState(false)
  const [outerSize, setOuterSize] = useState({ width: 0, height: 0 })
  const [picking, setPicking] = useState(false)

  useEffect(() => api.browser.onState((e) => e.checkout === checkout && setState(e.state)), [checkout])

  const failed = !!state.failure
  const showPage = !!state.guest && !failed
  const frame =
    iphone && showPage && outerSize.width > 0 && outerSize.height > 0 ? fitIphone(outerSize.width, outerSize.height) : null

  useLayoutEffect(() => {
    const outer = outerRef.current
    if (!outer || !iphone || !showPage || !active) return
    const measure = (): void => {
      const { width, height } = outer.getBoundingClientRect()
      setOuterSize((old) => (old.width === width && old.height === height ? old : { width, height }))
    }
    // Layout effect, not a plain one: the first paint already needs the pane size, or the page flashes full width.
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(outer)
    return () => observer.disconnect()
  }, [active, iphone, showPage])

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
    }
  }

  const phoneLeft = frame ? (outerSize.width - PHONE.w * frame) / 2 : 0
  const phoneTop = frame ? (outerSize.height - PHONE.h * frame) / 2 : 0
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
          position: 'relative',
          overflow: 'hidden',
          background: frame ? '#111110' : undefined
        }}
      >
        {failed && <UnreachableBody url={state.url} failure={state.failure} onReload={reloadOrStop} />}
        {active && !state.guest && <EmptyBody branch={branch} onOpen={(address) => void open(address)} />}
        {frame && (
          <div aria-hidden style={{ position: 'absolute', left: phoneLeft + (PHONE.x - 2) * frame, top: phoneTop + (PHONE.y + STATUS_H) * frame, width: IPHONE_W + 4, height: IPHONE_H + 2, background: '#fff', borderRadius: `0 0 ${SCREEN_R + 2}px ${SCREEN_R + 2}px`, transformOrigin: '0 0', transform: `scale(${frame})` }} />
        )}
        {state.guest && (
          <webview
            partition={state.guest.partition}
            src={state.guest.src}
            style={{
              display: failed ? 'none' : 'flex',
              minWidth: 0,
              minHeight: 0,
              ...(frame
                ? { position: 'absolute', left: phoneLeft + PHONE.x * frame, top: phoneTop + (PHONE.y + STATUS_H) * frame, width: IPHONE_W, height: IPHONE_H, flex: 'none', transformOrigin: '0 0', transform: `scale(${frame})`, borderRadius: `0 0 ${SCREEN_R}px ${SCREEN_R}px`, clipPath: `inset(0 round 0 0 ${SCREEN_R}px ${SCREEN_R}px)` }
                : { flex: 1, alignSelf: 'stretch' })
            }}
          />
        )}
        {frame && (
          <div aria-hidden style={{ position: 'absolute', left: phoneLeft, top: phoneTop, width: PHONE.w, height: PHONE.h, transformOrigin: '0 0', transform: `scale(${frame})`, pointerEvents: 'none' }}>
            <StatusBar />
            <img src={iphoneFrame} alt="" draggable={false} style={{ position: 'absolute', inset: 0, width: PHONE.w, height: PHONE.h }} />
          </div>
        )}
      </div>
    </section>
  )
}
