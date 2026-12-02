// Slack tokens for agents go in a file, not in the MCP answer, so they stay
// out of the agent's context (and its logs) unless it reads the file. Each file
// sits in its own private temp folder (0700, the file 0600) and is deleted after
// a few minutes, when HAM quits, or by the next start if HAM didn't get to it.
import { mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { tokenRows, toEnv, type TokenKey } from '@shared/slack-env'
import type { SlackTokens } from '@shared/types'

export const TOKEN_DIR_PREFIX = 'ham-slack-tokens-'
export const TOKEN_FILE_NAME = 'slack-tokens.env'

export interface TokenFile {
  path: string
  /** When it's deleted (ms since the epoch). */
  expiresAt: number
  keys: TokenKey[]
}

/** Delete a folder, never throwing: on Windows a scanner or another program may hold the file for a moment. */
function removeDir(dir: string): boolean {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 })
    return true
  } catch {
    return false
  }
}

export class TokenFiles {
  private readonly live = new Map<string, NodeJS.Timeout>()
  /** HAM is quitting: no more files. */
  private closed = false

  constructor(
    private readonly ttlMs: number,
    private readonly root: string = tmpdir(),
    private readonly now: () => number = Date.now
  ) {}

  write(tokens: SlackTokens): TokenFile {
    if (this.closed) throw new Error('HAM is quitting')
    const rows = tokenRows(tokens)
    const dir = mkdtempSync(join(this.root, TOKEN_DIR_PREFIX))
    const path = join(dir, TOKEN_FILE_NAME)
    try {
      writeFileSync(path, `${toEnv(rows)}\n`, { mode: 0o600, flag: 'wx' })
    } catch (err) {
      removeDir(dir)
      throw err
    }
    this.schedule(dir, this.ttlMs)
    return { path, expiresAt: this.now() + this.ttlMs, keys: rows.map((r) => r.key) }
  }

  private schedule(dir: string, ms: number) {
    clearTimeout(this.live.get(dir))
    const timer = setTimeout(() => this.remove(dir), ms)
    timer.unref?.()
    this.live.set(dir, timer)
  }

  private remove(dir: string) {
    clearTimeout(this.live.get(dir))
    this.live.delete(dir)
    // Still held: try again in a minute (or the next start's sweep gets it).
    if (!removeDir(dir) && !this.closed) this.schedule(dir, 60_000)
  }

  /** Delete every file this run made, and make no more (HAM is quitting). */
  removeAll() {
    this.closed = true
    for (const dir of [...this.live.keys()]) this.remove(dir)
  }

  /** Delete files a run that ended early left behind, once they're past their time. */
  sweep() {
    let names: string[]
    try {
      names = readdirSync(this.root)
    } catch {
      return
    }
    for (const name of names) {
      if (!name.startsWith(TOKEN_DIR_PREFIX)) continue
      const dir = join(this.root, name)
      if (this.live.has(dir)) continue
      try {
        const age = this.now() - statSync(dir).mtimeMs
        // A file from a run that ended early: gone when it would have been.
        if (age >= this.ttlMs) removeDir(dir)
        else this.schedule(dir, this.ttlMs - age)
      } catch {
        // Someone else's, or already gone.
      }
    }
  }
}
