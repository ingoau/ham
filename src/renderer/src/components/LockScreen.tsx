import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Fingerprint, LockKeyhole } from 'lucide-react'
import type { BiometryKind, LockStatus } from '@shared/types'
import { forgetAvatars } from './Avatar'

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

  const unlockBiometric = async () => {
    setError(null)
    setAsking(true)
    try {
      const r = await window.ham.lock.unlockBiometric()
      if (!r.ok && r.message) setError(r.message)
      if (!r.ok) inputRef.current?.focus()
    } catch {
      // HAM unlocked some other way meanwhile, or the window is going.
    } finally {
      setAsking(false)
    }
  }

  // When HAM opens locked, ask once by itself, as soon as the system unlock is
  // known to be on (that check is async) and the window has focus.
  const prompted = useRef(false)
  useEffect(() => {
    if (!autoPrompt || !bio || prompted.current) return
    const ask = () => {
      if (prompted.current) return
      prompted.current = true
      void unlockBiometric()
    }
    if (document.hasFocus()) return ask()
    window.addEventListener('focus', ask, { once: true })
    return () => window.removeEventListener('focus', ask)
  }, [autoPrompt, bio])

  // The field is disabled while waiting: give it focus back when the wait ends.
  const waiting = wait > 0
  const wasWaiting = useRef(waiting)
  useEffect(() => {
    if (wasWaiting.current && !waiting) inputRef.current?.focus()
    wasWaiting.current = waiting
  }, [waiting])

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!password || busy || wait) return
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
    <div className="lock-screen">
      <div className="lock-drag" aria-hidden />
      <span className="brand lock-brand">HAM</span>
      {forgot ? (
        <div
          className="lock-panel"
          role="alertdialog"
          aria-labelledby="reset-title"
          aria-describedby="reset-body"
          onKeyDown={(e) => {
            if (e.key === 'Escape' && !resetting) setForgot(false)
          }}
        >
          <h1 id="reset-title">Reset the app lock?</h1>
          <p id="reset-body" className="lead">
            Every account signs out and the linked inbox is unlinked. Your account list, names, groups and tags stay.
          </p>
          <div className="form-actions">
            <button className="btn" autoFocus disabled={resetting} onClick={() => setForgot(false)}>
              Cancel
            </button>
            <button className="btn btn-danger" disabled={resetting} onClick={() => void reset()}>
              {resetting ? 'Signing out…' : 'Sign out and reset'}
            </button>
          </div>
        </div>
      ) : (
        <form className="lock-panel" onSubmit={submit}>
          <h1>
            <LockKeyhole size={18} className="lock-icon" aria-hidden />
            Locked
          </h1>
          <div className="field">
            <label htmlFor="lock-password">Password</label>
            <input
              id="lock-password"
              ref={inputRef}
              type="password"
              autoComplete="current-password"
              autoFocus
              value={password}
              aria-invalid={error ? true : undefined}
              disabled={wait > 0}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>
          {wait > 0 ? (
            <p className="error-text">
              <span role="alert">Too many tries.</span> Try again in <span role="timer">{clock(wait)}</span>.
            </p>
          ) : (
            error && (
              <p className="error-text" role="alert">
                {error}
              </p>
            )
          )}
          <button type="submit" className="btn btn-primary" disabled={!password || busy || wait > 0}>
            {busy ? 'Unlocking…' : 'Unlock'}
          </button>
          {bio && (
            <button type="button" className="btn" disabled={asking} onClick={() => void unlockBiometric()}>
              <Fingerprint size={16} aria-hidden />
              Unlock with {bio}
            </button>
          )}
          <button type="button" className="btn-link" onClick={() => setForgot(true)}>
            Forgot password?
          </button>
        </form>
      )}
    </div>
  )
}
