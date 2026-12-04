// The system's own unlock for the app lock: Touch ID on macOS (built in to
// Electron) and Windows Hello on Windows (a small Rust add-on, native/hello).
// Either only answers "is it the person?"; the password stays the real unlock.
import { join } from 'node:path'
import { app, systemPreferences, type BrowserWindow } from 'electron'
import type { Biometrics, BiometryReason } from './lock'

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

function loadHello(): HelloAddon | null {
  try {
    const mod = { exports: {} as HelloAddon }
    process.dlopen(mod, helloAddonPath())
    return typeof mod.exports.available === 'function' && typeof mod.exports.verify === 'function' ? mod.exports : null
  } catch (err) {
    console.warn('Windows Hello add-on not loaded:', (err as Error).message)
    return null
  }
}

/** macOS words it as "HAM is trying to <reason>." */
const TOUCH_ID_REASONS: Record<BiometryReason, string> = { unlock: 'unlock', 'turn-on': 'turn on Touch ID for HAM', 'approve-tokens': 'give an agent Slack tokens' }

function touchId(): Biometrics {
  return {
    kind: 'touch-id',
    available: async () => systemPreferences.canPromptTouchID(),
    verify: (reason) =>
      systemPreferences.promptTouchID(TOUCH_ID_REASONS[reason]).then(
        () => true,
        () => false
      )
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
  const bio = process.platform === 'darwin' ? touchId() : process.platform === 'win32' ? windowsHello(window) : null
  return bio && oneAtATime(bio)
}
