// Renders Jinja templates for the MCP server. Nunjucks compiles templates into
// code, so a template can run JavaScript: it never runs in the main process
// (which can read every account's cookies). It runs in the same sandbox page
// the app's own templates use, in an <iframe sandbox="allow-scripts"> (an
// opaque origin, as in the app) inside a hidden, sandboxed window with no
// preload, made when needed and closed after a minute without use.
import { BrowserWindow } from 'electron'
import type { TemplateContext } from '@shared/fields'
import { markBackground } from '../windows'

export interface TemplateJob {
  tpl: string
  ctx: TemplateContext
}

export type TemplateResult = { ok: true; value: string } | { ok: false; error: string }

const IDLE_MS = 60_000
const RENDER_MS = 10_000
const CHUNK = 200

export class TemplateWindow {
  private win: BrowserWindow | null = null
  private ready: Promise<BrowserWindow> | null = null
  private idle: NodeJS.Timeout | null = null
  private nextId = 1

  constructor(private readonly url: () => string) {}

  async render(jobs: TemplateJob[]): Promise<TemplateResult[]> {
    if (!jobs.length) return []
    const win = await this.open()
    const out: TemplateResult[] = []
    for (let i = 0; i < jobs.length; i += CHUNK) {
      this.touch()
      out.push(...(await this.run(win, jobs.slice(i, i + CHUNK))))
    }
    this.touch()
    return out
  }

  /** Close the window (only `which`, when given: a late timeout mustn't close a newer one). */
  close(which?: BrowserWindow) {
    if (which && which !== this.win) {
      if (!which.isDestroyed()) which.destroy()
      return
    }
    if (this.idle) clearTimeout(this.idle)
    this.idle = null
    const win = this.win
    this.win = null
    this.ready = null
    if (win && !win.isDestroyed()) win.destroy()
  }

  private touch() {
    if (this.idle) clearTimeout(this.idle)
    this.idle = setTimeout(() => this.close(), IDLE_MS)
    this.idle.unref?.()
  }

  private open(): Promise<BrowserWindow> {
    if (this.win && !this.win.isDestroyed() && this.ready) return this.ready
    const win = markBackground(
      new BrowserWindow({
        show: false,
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, spellcheck: false }
      })
    )
    this.win = win
    const wc = win.webContents
    wc.on('will-navigate', (e) => e.preventDefault())
    wc.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.on('closed', () => {
      if (this.win === win) {
        this.win = null
        this.ready = null
      }
    })
    // A blank page holding the sandbox page in a sandboxed iframe, ready once it says so.
    const frame = `new Promise((resolve, reject) => {
      const iframe = document.createElement('iframe')
      iframe.setAttribute('sandbox', 'allow-scripts')
      const onMessage = (event) => {
        if (event.source !== iframe.contentWindow || !event.data || event.data.ready !== true) return
        window.removeEventListener('message', onMessage)
        window.__hamFrame = iframe
        resolve(true)
      }
      window.addEventListener('message', onMessage)
      iframe.src = ${JSON.stringify(this.url())}
      document.body.appendChild(iframe)
      setTimeout(() => reject(new Error('The template sandbox didn’t load')), ${RENDER_MS})
    })`
    this.ready = win
      .loadURL('about:blank')
      .then(() => win.webContents.executeJavaScript(frame))
      .then(
        () => win,
        (err) => {
          this.close(win)
          throw err
        }
      )
    return this.ready
  }

  /** One round trip through the sandbox page's own message handler (see public/sandbox/sandbox.js). */
  private async run(win: BrowserWindow, jobs: TemplateJob[]): Promise<TemplateResult[]> {
    const id = this.nextId++
    const script = `new Promise((resolve) => {
      const id = ${id}
      const frame = window.__hamFrame
      const onMessage = (event) => {
        const data = event.data || {}
        if (event.source !== frame.contentWindow || data.id !== id || !Array.isArray(data.results)) return
        window.removeEventListener('message', onMessage)
        resolve(data.results)
      }
      window.addEventListener('message', onMessage)
      frame.contentWindow.postMessage({ id, jobs: ${JSON.stringify(jobs)} }, '*')
    })`
    let timer: NodeJS.Timeout | undefined
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        // A template that never finishes (a huge loop) keeps the page busy: start again next time.
        this.close(win)
        reject(new Error('Templates took too long'))
      }, RENDER_MS)
    })
    try {
      const results = (await Promise.race([win.webContents.executeJavaScript(script), timeout])) as unknown
      if (!Array.isArray(results) || results.length !== jobs.length) throw new Error('Templates didn’t render')
      return results.map((r: { ok?: unknown; value?: unknown; error?: unknown }) =>
        r && r.ok === true ? { ok: true as const, value: String(r.value ?? '') } : { ok: false as const, error: String(r?.error ?? 'Template error') }
      )
    } finally {
      clearTimeout(timer)
    }
  }
}
