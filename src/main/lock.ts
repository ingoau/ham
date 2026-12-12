// The app lock: a password (and optionally Touch ID or Windows Hello) between
// the person at the computer and HAM's signed-in accounts.
//
// It's a gate, not encryption. Sessions stay encrypted on disk with the OS
// keychain as before (see electronFuses); the lock stops someone at an unlocked
// computer from using them through HAM. While locked, the main process answers
// only the lock's own IPC calls and sends the window nothing but lock events,
// and every window showing an account is closed (see index.ts).
//
// One exception, which the user turns on: Sync while HAM is locked (Settings ›
// Phone) lets paired phones get account data and send their edits while locked.
// Sessions never go to a phone while HAM is locked (remote/service.ts).
import { randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from 'node:crypto'
import { IDLE_MINUTES, MIN_LOCK_PASSWORD, type BiometryKind, type LockReason, type LockResult, type LockStatus, type Bounds } from '@shared/types'
import type { LockSettings, Store } from './store'

/** scrypt's cost: 64 MB and about a tenth of a second per check. */
export const KDF = { N: 2 ** 16, r: 8, p: 1 }
const KEY_BYTES = 32
/** Wrong passwords allowed before each further try has to wait. */
export const FREE_TRIES = 5
const FIRST_WAIT = 30_000
const LONGEST_WAIT = 15 * 60_000
export const DEFAULT_IDLE_MINUTES = 15

export type BiometryReason = 'unlock' | 'turn-on' | 'approve-tokens'

export interface Biometrics {
  kind: BiometryKind
  /** Whether it's set up on this computer now. */
  available(): Promise<boolean>
  /** Ask the system to check it's the person (to unlock, or to turn this on); true once they pass. */
  verify(reason: BiometryReason): Promise<boolean>
  /** Asking inside HAM's own window instead of the system's prompt, where the platform can (Touch ID). */
  inline?: InlineBiometrics
}

/**
 * How an inline check went: "verified", "canceled" (by the person, HAM or the system),
 * "failed" (too many wrong tries), "lockout", "unavailable", or why it couldn't check.
 */
export type InlineOutcome = 'verified' | 'canceled' | 'failed' | 'lockout' | 'unavailable' | (string & {})

export interface InlineBiometrics {
  /** Show the fingerprint at `spot` and ask. One at a time: a new ask cancels the one before. */
  verify(reason: BiometryReason, spot: Bounds): Promise<InlineOutcome>
  /** Move the fingerprint (the window resized). */
  place(spot: Bounds): void
  /** Stop asking and take the fingerprint away; verify resolves "canceled". */
  cancel(): void
}

const INLINE_MESSAGES: Record<string, string> = {
  failed: 'Touch ID didn’t recognize you. Try again, or use your password.',
  lockout: 'Touch ID is locked after too many tries. Use your password.',
  unavailable: 'Touch ID isn’t available right now. Use your password.'
}

export interface LockHooks {
  /** HAM just locked: close everything that shows an account. */
  onLock(): void
  /** The lock's status changed (tell the window). */
  onChange(): void
  /** The password was forgotten: sign every account out and unlink every inbox. */
  forget(): Promise<void>
}

type Kdf = typeof KDF

function derive(password: string, salt: Buffer, kdf: Kdf): Promise<Buffer> {
  const options: ScryptOptions = { ...kdf, maxmem: 256 * kdf.N * kdf.r }
  return new Promise((resolve, reject) =>
    scrypt(password.normalize('NFC'), salt, KEY_BYTES, options, (err, key) => (err ? reject(err) : resolve(key)))
  )
}

export async function hashPassword(password: string, kdf: Kdf = KDF): Promise<Pick<LockSettings, 'hash' | 'salt' | 'N' | 'r' | 'p'>> {
  const salt = randomBytes(16)
  const key = await derive(password, salt, kdf)
  return { hash: key.toString('base64'), salt: salt.toString('base64'), ...kdf }
}

export async function checkPassword(password: string, saved: Pick<LockSettings, 'hash' | 'salt' | 'N' | 'r' | 'p'>): Promise<boolean> {
  const expected = Buffer.from(saved.hash, 'base64')
  try {
    const key = await derive(password, Buffer.from(saved.salt, 'base64'), { N: saved.N, r: saved.r, p: saved.p })
    return key.length === expected.length && timingSafeEqual(key, expected)
  } catch {
    // Bad saved parameters: no password matches.
    return false
  }
}

/** How long to wait after this many wrong passwords in a row: nothing at first, then 30 s doubling up to 15 min. */
export function retryDelay(failures: number): number {
  if (failures < FREE_TRIES) return 0
  return Math.min(FIRST_WAIT * 2 ** (failures - FREE_TRIES), LONGEST_WAIT)
}

const validIdle = (minutes: unknown): minutes is number => (IDLE_MINUTES as readonly unknown[]).includes(minutes)

export class LockService {
  private locked: boolean
  private reason: LockReason = 'start'
  private biometryAvailable = false
  /** Password checks run one at a time, so a burst of guesses can't all start before the first is counted. */
  private checks: Promise<unknown> = Promise.resolve()

  constructor(
    private readonly store: Store,
    private readonly biometrics: Biometrics | null,
    private readonly hooks: LockHooks,
    private readonly options: { kdf?: Kdf; now?: () => number } = {}
  ) {
    // With a password set, HAM starts locked.
    this.locked = store.lock !== null
  }

  private now(): number {
    return this.options.now?.() ?? Date.now()
  }

  get enabled(): boolean {
    return this.store.lock !== null
  }

  isLocked(): boolean {
    return this.locked
  }

  /** Check whether Touch ID or Windows Hello is set up (it can change while HAM runs). */
  async refreshBiometry(): Promise<void> {
    const available = this.biometrics ? await this.biometrics.available().catch(() => false) : false
    if (available === this.biometryAvailable) return
    this.biometryAvailable = available
    this.hooks.onChange()
  }

  status(): LockStatus {
    const saved = this.store.lock
    const biometry = this.biometrics && this.biometryAvailable ? this.biometrics.kind : null
    return {
      enabled: saved !== null,
      locked: this.locked,
      reason: this.locked ? this.reason : null,
      biometry,
      biometrics: !!saved?.biometrics && biometry !== null,
      biometryInline: biometry !== null && !!this.biometrics?.inline,
      idleMinutes: saved?.idleMinutes ?? DEFAULT_IDLE_MINUTES,
      retryAt: saved && saved.retryAt > this.now() ? saved.retryAt : null
    }
  }

  /** Lock now, if there's a password. */
  lock(reason: LockReason = 'manual'): boolean {
    if (!this.enabled || this.locked) return false
    this.locked = true
    this.reason = reason
    this.biometrics?.inline?.cancel()
    this.hooks.onLock()
    this.hooks.onChange()
    return true
  }

  /** Lock once the computer has had no input for the chosen time. */
  idleCheck(idleSeconds: number) {
    const minutes = this.store.lock?.idleMinutes
    if (minutes && idleSeconds >= minutes * 60) this.lock('idle')
  }

  private open() {
    this.locked = false
    this.hooks.onChange()
  }

  /** Check the password, counting wrong ones. With `andUnlock`, a right one also unlocks. */
  private verify(password: string, andUnlock: boolean): Promise<LockResult> {
    const run = this.checks.then(() => this.verifyNow(password, andUnlock))
    this.checks = run.catch(() => undefined)
    return run
  }

  private async verifyNow(password: string, andUnlock: boolean): Promise<LockResult> {
    const saved = this.store.lock
    if (!saved) return { ok: false, message: 'There’s no app lock password' }
    if (saved.retryAt > this.now()) return { ok: false, message: 'Too many tries. Wait, then try again.', retryAt: saved.retryAt }
    const right = await checkPassword(password, saved)
    // The settings may have changed while scrypt ran (another check, a reset).
    const current = this.store.lock
    if (!current) return { ok: false, message: 'There’s no app lock password' }
    if (right) {
      if (current.failures || current.retryAt) this.store.lock = { ...current, failures: 0, retryAt: 0 }
      if (andUnlock && this.locked) this.open()
      return { ok: true }
    }
    const failures = current.failures + 1
    const wait = retryDelay(failures)
    const retryAt = wait ? this.now() + wait : 0
    this.store.lock = { ...current, failures, retryAt }
    // Written now, so quitting straight after a wrong try doesn't lose it.
    this.store.flush()
    this.hooks.onChange()
    return { ok: false, message: wait ? 'Wrong password. Too many tries: wait, then try again.' : 'Wrong password', retryAt: retryAt || null }
  }

  unlock(password: string): Promise<LockResult> {
    return this.verify(password, true)
  }

  /** Unlock with Touch ID or Windows Hello. With `spot`, and where it can, Touch ID asks inside HAM's window. */
  async unlockWithBiometrics(spot?: Bounds): Promise<LockResult> {
    if (!this.locked) return { ok: true }
    if (!this.status().biometrics || !this.biometrics) return { ok: false, message: 'Unlock with your password' }
    const checked = await this.checkBiometrics('unlock', spot)
    if (checked.ok && this.locked && this.enabled) this.open()
    return checked
  }

  /** Ask Touch ID or Windows Hello: inline at `spot` where it can, else the system's prompt. A cancel has an empty message. */
  private async checkBiometrics(reason: BiometryReason, spot?: Bounds): Promise<LockResult> {
    const inline = spot && this.biometrics?.inline
    if (inline) {
      const outcome = await inline.verify(reason, spot).catch((err: Error) => err.message || 'Touch ID didn’t work')
      if (outcome === 'verified') return { ok: true }
      return { ok: false, message: outcome === 'canceled' ? '' : (INLINE_MESSAGES[outcome] ?? outcome) }
    }
    const passed = await this.biometrics!.verify(reason).catch(() => false)
    return passed ? { ok: true } : { ok: false, message: '' }
  }

  /**
   * Check it's the person before something sensitive (handing Slack tokens to an agent), without
   * unlocking anything. Wrong passwords count towards the wait, like unlocking. Always passes with no lock.
   */
  confirm(password: string): Promise<LockResult> {
    if (!this.enabled) return Promise.resolve({ ok: true })
    return this.verify(password, false)
  }

  /**
   * Like confirm, with Touch ID or Windows Hello. A cancel comes back with an empty message.
   * With `spot`, and where it can, Touch ID asks inside HAM's window with its fingerprint there.
   */
  async confirmWithBiometrics(spot?: Bounds): Promise<LockResult> {
    if (!this.enabled) return { ok: true }
    if (!this.status().biometrics || !this.biometrics) return { ok: false, message: 'Enter your password' }
    return this.checkBiometrics('approve-tokens', spot)
  }

  /** Move the fingerprint of an inline check (the window resized). */
  placeBiometrics(spot: Bounds) {
    this.biometrics?.inline?.place(spot)
  }

  /** Stop an inline check (what was asking closed, or the person chose their password). */
  cancelBiometrics() {
    this.biometrics?.inline?.cancel()
  }

  /** Turn the lock on with a new password. HAM stays unlocked until it next locks. */
  async enable(password: string, idleMinutes: number): Promise<LockResult> {
    if (this.enabled) return { ok: false, message: 'The app lock is already on' }
    if (password.length < MIN_LOCK_PASSWORD) return { ok: false, message: `Use at least ${MIN_LOCK_PASSWORD} characters` }
    // It wouldn't be saved, so HAM wouldn't be locked next time.
    if (this.store.problem?.kind === 'read-only') return { ok: false, message: 'HAM can’t save its settings, so it can’t keep a password' }
    const hashed = await hashPassword(password, this.options.kdf)
    if (this.enabled) return { ok: false, message: 'The app lock is already on' }
    this.store.lock = { ...hashed, idleMinutes: validIdle(idleMinutes) ? idleMinutes : DEFAULT_IDLE_MINUTES, biometrics: false, failures: 0, retryAt: 0 }
    this.hooks.onChange()
    return { ok: true }
  }

  async changePassword(current: string, next: string): Promise<LockResult> {
    if (next.length < MIN_LOCK_PASSWORD) return { ok: false, message: `Use at least ${MIN_LOCK_PASSWORD} characters` }
    const checked = await this.verify(current, false)
    if (!checked.ok) return checked
    const hashed = await hashPassword(next, this.options.kdf)
    const saved = this.store.lock
    if (!saved) return { ok: false, message: 'There’s no app lock password' }
    this.store.lock = { ...saved, ...hashed, failures: 0, retryAt: 0 }
    this.hooks.onChange()
    return { ok: true }
  }

  async disable(current: string): Promise<LockResult> {
    const checked = await this.verify(current, false)
    if (!checked.ok) return checked
    this.store.lock = null
    this.locked = false
    this.hooks.onChange()
    return { ok: true }
  }

  setIdle(minutes: unknown) {
    const saved = this.store.lock
    if (!saved || !validIdle(minutes)) return
    this.store.lock = { ...saved, idleMinutes: minutes }
    this.hooks.onChange()
  }

  /** Turning it on asks for Touch ID or Windows Hello once, so it's known to work. */
  async setBiometrics(on: boolean): Promise<LockResult> {
    const saved = this.store.lock
    if (!saved) return { ok: false, message: 'Set a password first' }
    if (on) {
      await this.refreshBiometry()
      if (!this.biometrics || !this.biometryAvailable) return { ok: false, message: 'This computer can’t unlock HAM that way' }
      if (!(await this.biometrics.verify('turn-on').catch(() => false))) return { ok: false, message: '' }
    }
    const current = this.store.lock
    if (!current) return { ok: false, message: 'Set a password first' }
    this.store.lock = { ...current, biometrics: on }
    this.hooks.onChange()
    return { ok: true }
  }

  /** Forgot the password: every account signs out and every inbox unlinks, then the lock is off. */
  async reset(): Promise<void> {
    const reset = this.store.lock
    if (!reset) return
    await this.hooks.forget()
    // Only the password that was forgotten: not one set while accounts signed out.
    if (this.store.lock?.hash !== reset.hash) return
    this.store.lock = null
    this.locked = false
    this.hooks.onChange()
  }
}
