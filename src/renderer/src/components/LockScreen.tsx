import { useEffect, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react'
import { ArrowRight, Fingerprint, LoaderCircle } from 'lucide-react'
import type { BiometryKind, LockStatus } from '@shared/types'
import { forgetAvatars } from './Avatar'
import { InlineTouchId, useInlineTouchId } from './InlineTouchId'
import '../lock.css'

export const biometryName = (kind: BiometryKind) => (kind === 'touch-id' ? 'Touch ID' : 'Windows Hello')

/** Ticks every second while `until` is in the future, so a countdown can show. */
function useNow(until: number | null): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    // A new deadline may already be past the last tick.
    setNow(Date.now())
    if (until === null || until <= Date.now()) return
    const t = setInterval(() => {
      setNow(Date.now())
      if (Date.now() >= until) clearInterval(t)
    }, 1000)
    return () => clearInterval(t)
  }, [until])
  return now
}

/** Under "HAM is locked": why. */
function lockedWhy(status: LockStatus): string {
  switch (status.reason) {
    case 'idle':
      return `Locked after ${status.idleMinutes} ${status.idleMinutes === 1 ? 'minute' : 'minutes'} idle`
    case 'manual':
      return 'You locked it'
    case 'screen':
      return 'Locked with your screen'
    case 'sleep':
      return 'Locked when your computer slept'
    default:
      return 'Unlock to see your accounts'
  }
}

const clock = (ms: number) => {
  const s = Math.ceil(ms / 1000)
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/**
 * Shows the app (`children`) only while HAM is unlocked. Locking unmounts it,
 * so nothing about the accounts stays in the window; unlocking mounts it
 * afresh and it asks the main process for everything again.
 */
export function LockGate({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<LockStatus | null>(null)
  // Only ask for Touch ID or Windows Hello by itself when HAM opens locked, not each time it locks.
  const [wasUnlocked, setWasUnlocked] = useState(false)
  useEffect(() => {
    let live = true
    const take = (s: LockStatus) => {
      setStatus(s)
      if (!s.locked) setWasUnlocked(true)
      // Profile pictures are cached for the session: drop them with the rest.
      else forgetAvatars()
    }
    // An event that comes before the answer is newer than it.
    let evented = false
    const off = window.ham.onEvent((event) => {
      if (event.type !== 'lock') return
      evented = true
      take(event.status)
    })
    void window.ham.lock.status().then((s) => {
      if (live && !evented) take(s)
    })
    return () => {
      live = false
      off()
    }
  }, [])
  if (!status) return null
  if (status.locked) return <LockScreen status={status} autoPrompt={!wasUnlocked} />
  return <>{children}</>
}

// ---------- the scrambled backdrop ----------

const LETTERS = 'abcdefghijklmnopqrstuvwxyz'
const BACKDROP_ROWS = 22
const pick = (n: number) => Math.floor(Math.random() * n)
const between = (min: number, max: number) => min + pick(max - min + 1)
const letters = (min: number, max: number) => Array.from({ length: between(min, max) }, () => LETTERS[pick(26)]).join('')
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

interface ScrambledRow {
  hue: number
  initials: string
  name: string
  handle: string
  group: string
  tagHue: number
  tag: string
  note: string
}

/**
 * Made-up rows for the blurred grid behind the lock card. They are random
 * letters, never anything from `window.ham`, so revealing the backdrop shows nothing.
 */
function scramble(count: number): ScrambledRow[] {
  return Array.from({ length: count }, () => {
    const first = capital(letters(3, 8))
    const last = capital(letters(4, 10))
    return {
      hue: pick(360),
      initials: `${first[0]}${last[0]}`,
      name: `${first} ${last}`,
      handle: `${letters(4, 9)}.${letters(3, 8)}`,
      group: capital(letters(4, 9)),
      tagHue: pick(360),
      tag: letters(3, 7),
      note: `${letters(2, 6)} ${letters(3, 8)}`
    }
  })
}

const hue = (h: number) => ({ '--lf-hue': h }) as CSSProperties

/** A blurred stand-in for the account grid. New gibberish each time the lock screen mounts. */
function LockBackdrop() {
  const [rows] = useState(() => scramble(BACKDROP_ROWS))
  const [heads] = useState(() => [letters(3, 6), letters(4, 7), letters(3, 6), letters(2, 5), letters(3, 6)])
  const [pane] = useState(() => scramble(4))
  return (
    <div className="lf-backdrop" aria-hidden="true" inert>
      <div className="lf-bd-toolbar">
        <span className="lf-bd-block lf-bd-mark" />
        <span className="lf-bd-block lf-bd-search" />
        <span className="lf-bd-grow" />
        <span className="lf-bd-block lf-bd-filter" />
        <span className="lf-bd-block lf-bd-icon" />
        <span className="lf-bd-block lf-bd-icon" />
      </div>
      <div className="lf-bd-body">
        <div className="lf-bd-grid">
          <div className="lf-bd-row lf-bd-head">
            <span />
            {heads.map((h, i) => (
              <span key={i}>{h}</span>
            ))}
          </div>
          {rows.map((r, i) => (
            <div className="lf-bd-row" key={i}>
              <span className="lf-bd-avatar" style={hue(r.hue)}>
                {r.initials}
              </span>
              <span className="lf-bd-name">{r.name}</span>
              <span>{r.handle}</span>
              <span>{r.group}</span>
              <span>
                <span className="lf-bd-tag" style={hue(r.tagHue)}>
                  {r.tag}
                </span>
              </span>
              <span>{r.note}</span>
            </div>
          ))}
        </div>
        <div className="lf-bd-pane">
          <span className="lf-bd-pane-title">{pane[0].name}</span>
          {pane.map((r, i) => (
            <span className="lf-bd-pane-line" key={i}>
              {r.handle}
            </span>
          ))}
        </div>
      </div>
    </div>
  )
}

// ---------- the lock screen ----------

export function LockScreen({ status, autoPrompt = false }: { status: LockStatus; autoPrompt?: boolean }) {
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [forgot, setForgot] = useState(false)
  const [resetting, setResetting] = useState(false)
  const [asking, setAsking] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const now = useNow(status.retryAt)
  const wait = status.retryAt !== null && status.retryAt > now ? status.retryAt - now : 0
  const bio = status.biometrics && status.biometry ? biometryName(status.biometry) : null
  // Touch ID inside the card asks by itself whenever the lock screen is up, alongside the password.
  const inline = !!bio && status.biometryInline
  // Not while "Forgot password?" is asking, which takes the card (and the fingerprint's slot) away.
  const touchId = useInlineTouchId(
    inline && !forgot,
    (spot) => window.ham.lock.unlockBiometric(spot),
    setError,
    () => setError(null)
  )

  const unlockBiometric = async () => {
    setError(null)
    setAsking(true)
    try {
      const r = await window.ham.lock.unlockBiometric()
      if (!r.ok && r.message) setError(r.message)
    } catch {
      // HAM unlocked some other way meanwhile, or the window is going.
    } finally {
      setAsking(false)
    }
  }

  // The system's prompt: when HAM opens locked, ask once by itself, as soon as
  // the system unlock is known to be on (that check is async) and the window has focus.
  const prompted = useRef(false)
  useEffect(() => {
    if (!autoPrompt || !bio || inline || prompted.current) return
    const ask = () => {
      if (prompted.current) return
      prompted.current = true
      void unlockBiometric()
    }
    if (document.hasFocus()) return ask()
    window.addEventListener('focus', ask, { once: true })
    return () => window.removeEventListener('focus', ask)
  }, [autoPrompt, bio, inline])

  // The field is disabled while waiting out too many tries and while Touch ID
  // or Windows Hello is asking: give it focus back when that ends.
  const fieldOff = wait > 0 || asking
  const wasOff = useRef(fieldOff)
  useEffect(() => {
    if (wasOff.current && !fieldOff) inputRef.current?.focus()
    wasOff.current = fieldOff
  }, [fieldOff])

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!password || busy || fieldOff) return
    setBusy(true)
    setError(null)
    try {
      const r = await window.ham.lock.unlock(password)
      if (!r.ok) {
        // A wait shows its own countdown, which shouldn't come back as an error when it ends.
        setError(r.retryAt ? null : r.message)
        setPassword('')
        inputRef.current?.focus()
      }
    } catch {
      setError('Couldn’t unlock. Try again.')
    } finally {
      setBusy(false)
    }
  }

  const reset = async () => {
    setResetting(true)
    try {
      await window.ham.lock.reset()
    } catch {
      setError('Couldn’t reset the app lock. Try again.')
      setForgot(false)
    } finally {
      setResetting(false)
    }
  }

  return (
    <div className="lf-screen">
      <LockBackdrop />
      <div className="lf-dim" aria-hidden="true" />
      <div className="lf-drag" aria-hidden="true" />
      <div className="lf-stage" data-bio={bio ? '' : undefined}>
        {forgot ? (
          // In place of the unlock card, from the same top edge.
          <div
            className="lf-card lf-confirm"
            role="alertdialog"
            aria-labelledby="reset-title"
            onKeyDown={(e) => {
              if (e.key === 'Escape' && !resetting) setForgot(false)
            }}
          >
            <h1 id="reset-title" className="lf-confirm-title">
              Sign out of all accounts and reset app lock?
            </h1>
            <div className="lf-confirm-actions">
              <button type="button" className="lf-btn" autoFocus disabled={resetting} onClick={() => setForgot(false)}>
                Cancel
              </button>
              <button type="button" className="lf-btn btn-danger-solid" disabled={resetting} onClick={() => void reset()}>
                {resetting ? 'Signing out…' : 'Sign out and reset'}
              </button>
            </div>
          </div>
        ) : (
          <form className="lf-card lf-unlock" onSubmit={submit}>
            <div className="lf-head">
              <span className="lf-tile" aria-hidden="true">
                HAM
              </span>
              <div className="lf-heading">
                <h1 className="lf-title">HAM is locked</h1>
                <p className="lf-why">{lockedWhy(status)}</p>
              </div>
            </div>
            <div className="lf-field">
              <label htmlFor="lock-password">Password</label>
              <div className="lf-input">
                <input
                  id="lock-password"
                  ref={inputRef}
                  type="password"
                  autoComplete="current-password"
                  autoFocus
                  value={password}
                  aria-invalid={error ? true : undefined}
                  aria-describedby={error && wait <= 0 ? 'lock-error' : undefined}
                  disabled={fieldOff}
                  onChange={(e) => setPassword(e.target.value)}
                />
                <button
                  type="submit"
                  className="lf-go"
                  aria-label="Unlock"
                  aria-busy={busy || undefined}
                  disabled={!password || busy || fieldOff}
                >
                  {busy ? <LoaderCircle size={15} className="lf-spin" aria-hidden /> : <ArrowRight size={15} strokeWidth={2.2} aria-hidden />}
                </button>
              </div>
              {/* The card's top stays put (.lf-stage), so an error only pushes what's under it down. */}
              {wait > 0 ? (
                <p className="lf-error">
                  <span role="alert">Too many tries.</span> Try again in <span role="timer">{clock(wait)}</span>.
                </p>
              ) : (
                error && (
                  <p className="lf-error" id="lock-error" role="alert">
                    {error}
                  </p>
                )
              )}
            </div>
            <div className="lf-foot">
              <button type="button" className="text-action" onClick={() => setForgot(true)}>
                Forgot password?
              </button>
              {inline ? (
                <InlineTouchId verb="Unlock" state={touchId} />
              ) : (
                bio && (
                  <button
                    type="button"
                    className="lf-btn lf-bio"
                    disabled={asking}
                    aria-busy={asking || undefined}
                    onClick={() => void unlockBiometric()}
                  >
                    {asking ? <LoaderCircle size={15} className="lf-spin" aria-hidden /> : <Fingerprint size={15} aria-hidden />}
                    Unlock with {bio}
                  </button>
                )
              )}
            </div>
          </form>
        )}
      </div>
    </div>
  )
}
