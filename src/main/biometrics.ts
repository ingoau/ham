// The system's own unlock for the app lock: Touch ID on macOS (built in to
// Electron) and Windows Hello on Windows (a small Rust add-on, native/hello).
// Either only answers "is it the person?"; the password stays the real unlock.
//
// On macOS a second add-on (native/touchid) can also ask for Touch ID inside
// HAM's own window: the approval dialog draws the request and the system draws
// only the fingerprint, where the dialog says, instead of its own sheet on top.
import { join } from 'node:path'
import { app, systemPreferences, type BrowserWindow } from 'electron'
import type { Bounds } from '@shared/types'
import type { Biometrics, BiometryReason, InlineBiometrics } from './lock'

/** The Windows Hello add-on's exports (native/hello/src/lib.rs). */
interface HelloAddon {
  available(): Promise<boolean>
  /** "verified", "canceled", or why it couldn't check. */
  verify(hwnd: Buffer, message: string): Promise<string>
}

/** Where the add-on for this build's architecture is: next to the app once packaged, in native/hello/dist in development. */
export function helloAddonPath(packaged = app.isPackaged, arch = process.arch): string {
  const file = `hello-win32-${arch}.node`
  return packaged ? join(process.resourcesPath, 'hello', file) : join(app.getAppPath(), 'native', 'hello', 'dist', file)
}

/** The Touch ID add-on's exports (native/touchid/touchid.m). Positions are points from the top left of the window's content view. */
interface TouchIdAddon {
  available(): boolean
  begin(view: Buffer, x: number, y: number, width: number, height: number, reason: string): Promise<string>
  place(x: number, y: number, width: number, height: number): void
  end(): void
}

/** Where the Touch ID add-on is: next to the app once packaged, in native/touchid/dist in development. */
export function touchIdAddonPath(packaged = app.isPackaged): string {
  const file = 'touchid-darwin.node'
  return packaged ? join(process.resourcesPath, 'touchid', file) : join(app.getAppPath(), 'native', 'touchid', 'dist', file)
}

function loadAddon<T>(path: string, exports: (keyof T)[], name: string): T | null {
  try {
    const mod = { exports: {} as T }
    process.dlopen(mod, path)
    return exports.every((e) => typeof mod.exports[e] === 'function') ? mod.exports : null
  } catch (err) {
    console.warn(`${name} add-on not loaded:`, (err as Error).message)
    return null
  }
}

const loadHello = () => loadAddon<HelloAddon>(helloAddonPath(), ['available', 'verify'], 'Windows Hello')

/** macOS words it as "HAM is trying to <reason>." */
const TOUCH_ID_REASONS: Record<BiometryReason, string> = { unlock: 'unlock', 'turn-on': 'turn on Touch ID for HAM', 'approve-tokens': 'give an agent Slack tokens' }

function touchId(window: () => BrowserWindow | null): Biometrics {
  return {
    kind: 'touch-id',
    available: async () => systemPreferences.canPromptTouchID(),
    verify: (reason) =>
      systemPreferences.promptTouchID(TOUCH_ID_REASONS[reason]).then(
        () => true,
        () => false
      ),
    inline: inlineTouchId(window) ?? undefined
  }
}

/** Touch ID's fingerprint inside HAM's window, or null without the add-on (or before macOS 12). */
function inlineTouchId(window: () => BrowserWindow | null): InlineBiometrics | null {
  const addon = loadAddon<TouchIdAddon>(touchIdAddonPath(), ['available', 'begin', 'place', 'end'], 'Touch ID')
  if (!addon?.available()) return null
  // The renderer measures in CSS pixels; the window's view is in points, which differ when zoomed.
  const points = (win: BrowserWindow, spot: Bounds): [number, number, number, number] => {
    const zoom = win.webContents.getZoomFactor()
    return [spot.x * zoom, spot.y * zoom, spot.width * zoom, spot.height * zoom]
  }
  // The window the fingerprint is in: it stays there, and goes when that window does.
  let host: BrowserWindow | null = null
  return {
    verify: async (reason, spot) => {
      const win = window()
      if (!win || win.isDestroyed()) return 'canceled'
      // Its page can't stop the check once the window's gone, so stop it here (a touch then would unlock HAM unseen).
      const end = () => addon.end()
      win.once('closed', end)
      host = win
      try {
        return await addon.begin(win.getNativeWindowHandle(), ...points(win, spot), TOUCH_ID_REASONS[reason])
      } finally {
        if (!win.isDestroyed()) win.removeListener('closed', end)
        if (host === win) host = null
      }
    },
    place: (spot) => {
      if (host && !host.isDestroyed()) addon.place(...points(host, spot))
    },
    cancel: () => addon.end()
  }
}

const HELLO_MESSAGES: Record<BiometryReason, string> = { unlock: 'Unlock HAM', 'turn-on': 'Turn on Windows Hello for HAM', 'approve-tokens': 'Give an agent Slack tokens' }

function windowsHello(window: () => BrowserWindow | null): Biometrics | null {
  const hello = loadHello()
  if (!hello) return null
  return {
    kind: 'windows-hello',
    available: () => hello.available(),
    // The prompt belongs to HAM's window, so it opens in front of it.
    verify: async (reason) => {
      const win = window()
      if (!win || win.isDestroyed()) return false
      const result = await hello.verify(win.getNativeWindowHandle(), HELLO_MESSAGES[reason])
      return result === 'verified'
    }
  }
}

/**
 * One prompt at a time: a second ask while one is open shares its answer. (A
 * second Windows Hello request would fail as busy, and each open one holds a
 * libuv worker thread until it's answered.)
 */
export function oneAtATime(bio: Biometrics): Biometrics {
  let open: Promise<boolean> | null = null
  return {
    ...bio,
    verify: (reason) => {
      open ??= bio.verify(reason).finally(() => (open = null))
      return open
    }
  }
}

/** This platform's system unlock, or null where HAM has none (Linux, or Windows without the add-on). */
export function systemBiometrics(window: () => BrowserWindow | null): Biometrics | null {
  const bio = process.platform === 'darwin' ? touchId(window) : process.platform === 'win32' ? windowsHello(window) : null
  return bio && oneAtATime(bio)
}
