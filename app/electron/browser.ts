import { createHash } from 'crypto'
import { session } from 'electron'
import { EMPTY_BROWSER_STATE, normalizeBrowserUrl, parsePickedElement, type BrowserState, type PickedElement } from '../shared/browser'
import { CANCEL_PICK_SCRIPT, PICKER_SCRIPT, PICKER_WORLD } from '../shared/browser-picker'
import { secureBrowserContents } from './browser-security'

const MAX_VIEWS = 16

/** The renderer positions the webview. The main process owns its session and navigation. */
export class BrowserManager {
  private readonly views = new Map<string, Electron.WebContents>()
  private readonly guests = new Map<string, NonNullable<BrowserState['guest']>>()
  private readonly failures = new WeakMap<Electron.WebContents, string>()

  constructor(private readonly emit: (checkout: string, state: BrowserState) => void) {}

  watch(host: Electron.WebContents): void {
    host.on('will-attach-webview', (event, prefs, params) => {
      const entry = [...this.guests].find(([, guest]) => guest.partition === params.partition)
      if (!entry || this.views.has(entry[0]) || entry[1].src !== params.src || params.webpreferences || params.preload || params.allowpopups) {
        event.preventDefault()
        return
      }
      delete prefs.preload
      Object.assign(prefs, {
        sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: false,
        nodeIntegrationInWorker: false, webviewTag: false, webSecurity: true, allowRunningInsecureContent: false
      })
    })
    host.on('did-attach-webview', (_event, wc) => {
      const entry = [...this.guests].find(([, guest]) => session.fromPartition(guest.partition) === wc.session)
      if (!entry || this.views.has(entry[0])) return wc.close()
      this.attach(entry[0], wc, entry[1])
    })
    host.once('destroyed', () => this.disposeAll())
  }

  navigate(checkout: string, input: unknown): boolean {
    const url = normalizeBrowserUrl(input)
    if (!url) return false
    const wc = this.views.get(checkout)
    if (wc) {
      void wc.loadURL(url).catch(() => {}) // Failures show through did-fail-load.
    } else {
      if (!this.guests.has(checkout) && this.guests.size >= MAX_VIEWS) return false
      const partition = `farol-browser-${createHash('sha1').update(checkout).digest('hex').slice(0, 16)}`
      const guest = { partition, src: url }
      this.guests.set(checkout, guest)
      this.emit(checkout, { ...EMPTY_BROWSER_STATE, guest, url, loading: true })
    }
    return true
  }

  back(checkout: string): void {
    const history = this.views.get(checkout)?.navigationHistory
    if (history?.canGoBack()) history.goBack()
  }

  forward(checkout: string): void {
    const history = this.views.get(checkout)?.navigationHistory
    if (history?.canGoForward()) history.goForward()
  }

  reload(checkout: string): void {
    const wc = this.views.get(checkout)
    if (!wc) return
    if (wc.isLoading()) wc.stop()
    else wc.reload()
  }

  /**
   * Lets the developer pick one element of the checkout's page. Null when cancelled, or when the page
   * navigates, closes or crashes first: a pick never outlives the page it began on.
   */
  async pick(checkout: string): Promise<PickedElement | null> {
    const wc = this.views.get(checkout)
    if (!wc || wc.isDestroyed() || !wc.getURL()) return null
    wc.focus() // So Escape reaches the picker.
    let stop = (): void => {}
    const gone = new Promise<null>((resolve) => {
      const end = (): void => resolve(null)
      wc.once('did-navigate', end)
      wc.once('render-process-gone', end)
      wc.once('destroyed', end)
      stop = () => {
        wc.removeListener('did-navigate', end)
        wc.removeListener('render-process-gone', end)
        wc.removeListener('destroyed', end)
      }
    })
    try {
      return parsePickedElement(await Promise.race([wc.executeJavaScriptInIsolatedWorld(PICKER_WORLD, [{ code: PICKER_SCRIPT }], true), gone]))
    } catch {
      return null
    } finally {
      stop()
    }
  }

  /** Ends a pick in progress on the checkout's page, which then answers null. */
  cancelPick(checkout: string): void {
    const wc = this.views.get(checkout)
    if (wc && !wc.isDestroyed()) void wc.executeJavaScriptInIsolatedWorld(PICKER_WORLD, [{ code: CANCEL_PICK_SCRIPT }]).catch(() => {})
  }

  dispose(checkout: string): void {
    this.guests.delete(checkout)
    const wc = this.views.get(checkout)
    this.views.delete(checkout)
    if (wc && !wc.isDestroyed()) wc.close()
  }

  disposeAll(): void {
    for (const checkout of this.guests.keys()) this.dispose(checkout)
  }

  private read(wc: Electron.WebContents): BrowserState {
    return {
      url: wc.getURL(),
      title: wc.getTitle(),
      loading: wc.isLoading(),
      canGoBack: wc.navigationHistory.canGoBack(),
      canGoForward: wc.navigationHistory.canGoForward(),
      failure: this.failures.get(wc) ?? ''
    }
  }

  private attach(checkout: string, wc: Electron.WebContents, guest: NonNullable<BrowserState['guest']>): void {
    this.views.set(checkout, wc)
    // A page asks for nothing: no camera, location, notifications, or downloads.
    secureBrowserContents(wc)
    const refuseDownload = (event: Electron.Event): void => event.preventDefault()
    wc.session.on('will-download', refuseDownload)
    const partition = wc.session
    wc.once('destroyed', () => {
      partition.removeListener('will-download', refuseDownload)
      if (this.views.get(checkout) === wc) {
        this.views.delete(checkout)
        this.guests.delete(checkout)
      }
    })
    const push = (): void => {
      if (!wc.isDestroyed() && this.views.get(checkout) === wc) this.emit(checkout, { ...this.read(wc), guest })
    }
    wc.on('did-start-loading', () => this.failures.delete(wc))
    wc.on('did-fail-load', (_event, errorCode, errorDescription, _url, isMainFrame) => {
      if (!isMainFrame || errorCode === -3) return // -3 is a load the user or a redirect cancelled.
      this.failures.set(wc, errorDescription)
      push()
    })
    wc.on('did-start-loading', push)
    wc.on('did-stop-loading', push)
    wc.on('did-navigate', push)
    wc.on('did-navigate-in-page', push)
    wc.on('page-title-updated', push)
  }
}
