// An agent's request for Slack tokens in a small window of its own, for when it
// comes in while HAM isn't the app in front. It floats over whatever is, so the
// person can answer without HAM's main window jumping forward.
//
// It shows the same dialog as the main window (the renderer at #approval) and
// may only make the calls that answer a request (see APPROVAL_WINDOW in ipc.ts).
// Closing it denies what it was asking. HAM locking closes it with every other
// window (index.ts), after the requests are cancelled.
import { join } from 'node:path'
import { app, BrowserWindow, nativeTheme, screen, type WebContents } from 'electron'
import { IPC } from '@shared/ipc'
import type { HamEvent } from '@shared/types'

const WIDTH = 420
const MIN_HEIGHT = 160
const MAX_HEIGHT = 640

export class ApprovalWindow {
  private win: BrowserWindow | null = null
  /** Closed by HAM because nothing's waiting any more, rather than by the person. */
  private done = false

  constructor(
    private readonly url: () => string,
    /** It closed: `dismissed` when the person closed it (deny what's waiting), not HAM. */
    private readonly onClosed: (dismissed: boolean) => void
  ) {}

  get window(): BrowserWindow | null {
    return this.win && !this.win.isDestroyed() ? this.win : null
  }

  isOpen(): boolean {
    return this.window !== null
  }

  owns(contents: WebContents): boolean {
    return this.window?.webContents === contents
  }

  /** Open it in the middle of the screen the pointer is on, or bring it forward. */
  open() {
    const existing = this.window
    if (existing) {
      this.raise(existing)
      return
    }
    const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
    const height = 240
    const win = new BrowserWindow({
      width: WIDTH,
      height,
      x: Math.round(area.x + (area.width - WIDTH) / 2),
      y: Math.round(area.y + (area.height - height) / 3),
      useContentSize: true,
      show: false,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      alwaysOnTop: true,
      // No title bar or window controls: the whole window drags (styles.css), and Deny or Escape closes it.
      frame: false,
      title: 'HAM',
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#1c1917' : '#ffffff',
      webPreferences: {
        preload: join(__dirname, '../preload/index.js'),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        spellcheck: false
      }
    })
    // Over other apps' windows, as the system's own prompts are.
    win.setAlwaysOnTop(true, 'floating')
    win.webContents.on('will-navigate', (event) => event.preventDefault())
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.once('ready-to-show', () => this.raise(win))
    win.on('closed', () => {
      this.win = null
      const dismissed = !this.done
      this.done = false
      this.onClosed(dismissed)
    })
    this.win = win
    void win.loadURL(this.url())
  }

  private raise(win: BrowserWindow) {
    win.show()
    win.focus()
    if (process.platform === 'darwin') app.focus({ steal: true })
  }

  /** Fit the window to its content's height (CSS pixels). */
  fit(height: number) {
    const win = this.window
    if (!win || !Number.isFinite(height)) return
    const zoom = win.webContents.getZoomFactor()
    win.setContentSize(WIDTH, Math.round(Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, height * zoom))))
  }

  send(event: HamEvent) {
    this.window?.webContents.send(IPC.event, event)
  }

  /** Nothing's waiting any more: close without denying anything. */
  close() {
    const win = this.window
    if (!win) return
    this.done = true
    // At once (close() waits for the page): a request coming in meanwhile then opens a new window, not this one.
    win.destroy()
  }
}
