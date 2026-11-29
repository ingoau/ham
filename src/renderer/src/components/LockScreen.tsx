import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Fingerprint, LockKeyhole } from 'lucide-react'
import type { BiometryKind, LockStatus } from '@shared/types'

export const biometryName = (kind: BiometryKind) => (kind === 'touch-id' ? 'Touch ID' : 'Windows Hello')

/** Ticks every second while `until` is in the future, so a countdown can show. */
function useNow(until: number | null): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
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
  const inputRef = useRef<HTMLInputElement>(null)
  const now = useNow(status.retryAt)
  const wait = status.retryAt !== null && status.retryAt > now ? status.retryAt - now : 0
  const bio = status.biometrics && status.biometry ? biometryName(status.biometry) : null

  const unlockBiometric = async () => {
    setError(null)
    const r = await window.ham.lock.unlockBiometric()
    if (!r.ok && r.message) setError(r.message)
    if (!r.ok) inputRef.current?.focus()
  }

  const prompted = useRef(false)
  useEffect(() => {
    if (!autoPrompt || !bio || prompted.current || !document.hasFocus()) return
    prompted.current = true
    void unlockBiometric()
    // Once, when the lock screen first shows.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!password || busy || wait) return
    setBusy(true)
    setError(null)
    try {
      const r = await window.ham.lock.unlock(password)
      if (!r.ok) {
        setError(r.message)
        setPassword('')
        inputRef.current?.focus()
      }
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
        <div className="lock-panel" role="alertdialog" aria-labelledby="reset-title" aria-describedby="reset-body">
          <h1 id="reset-title">Reset the app lock?</h1>
          <p id="reset-body" className="lead">
            Every account signs out and the linked inbox is unlinked. Your account list, names, groups and tags stay.
          </p>
          <div className="form-actions">
            <button className="btn" disabled={resetting} onClick={() => setForgot(false)}>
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
            <p className="error-text" role="alert">
              Too many tries. Try again in {clock(wait)}.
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
            <button type="button" className="btn" onClick={() => void unlockBiometric()}>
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
