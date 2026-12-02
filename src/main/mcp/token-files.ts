// Slack tokens for agents go in a file, not in the MCP answer, so they stay
// out of the agent's context (and its logs) unless it reads the file. Each file
// sits in its own private temp folder (0700, the file 0600) and is deleted after
// a few minutes, when HAM quits, or on the next start if HAM didn't get to it.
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

export class TokenFiles {
  private readonly live = new Map<string, NodeJS.Timeout>()

  constructor(
    private readonly ttlMs: number,
    private readonly root: string = tmpdir(),
    private readonly now: () => number = Date.now
  ) {}

  write(tokens: SlackTokens): TokenFile {
    const rows = tokenRows(tokens)
    const dir = mkdtempSync(join(this.root, TOKEN_DIR_PREFIX))
    const path = join(dir, TOKEN_FILE_NAME)
    try {
      writeFileSync(path, `${toEnv(rows)}\n`, { mode: 0o600, flag: 'wx' })
    } catch (err) {
      rmSync(dir, { recursive: true, force: true })
      throw err
    }
    const timer = setTimeout(() => this.remove(dir), this.ttlMs)
    timer.unref?.()
    this.live.set(dir, timer)
    return { path, expiresAt: this.now() + this.ttlMs, keys: rows.map((r) => r.key) }
  }

  private remove(dir: string) {
    clearTimeout(this.live.get(dir))
    this.live.delete(dir)
    rmSync(dir, { recursive: true, force: true })
  }

  /** Delete every file this run made (HAM is quitting). */
  removeAll() {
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
        if (this.now() - statSync(dir).mtimeMs >= this.ttlMs) rmSync(dir, { recursive: true, force: true })
      } catch {
        // Someone else's, or already gone.
      }
    }
  }
}
