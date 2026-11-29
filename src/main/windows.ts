// Windows HAM makes that are never shown (hidden Slack sign-ins). Locking
// closes every other window but leaves these to finish.
import type { BrowserWindow } from 'electron'

const background = new WeakSet<BrowserWindow>()

export function markBackground(win: BrowserWindow): BrowserWindow {
  background.add(win)
  return win
}

export function isBackgroundWindow(win: BrowserWindow): boolean {
  return background.has(win)
}
