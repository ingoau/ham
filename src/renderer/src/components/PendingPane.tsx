import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Clock, ExternalLink, KeyRound, Loader2, RotateCw, Settings2, Smartphone } from 'lucide-react'
import type { Account, InboxStatus } from '@shared/types'
import { attemptLeft, mmss } from '../view'
import { CodeField } from './CodeField'
import { Ticking } from './Ticking'

interface Props {
  account: Account
  inbox: InboxStatus
  onOpenSettings(): void
}

/** The inline sign-in for an account that's still being added (or signing in again). */
export function PendingPane({ account: a, inbox, onOpenSettings }: Props) {
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [backup, setBackup] = useState(a.pending?.second === 'backup')
  const inputRef = useRef<HTMLInputElement>(null)
  const p = a.pending
  const inboxOn = inbox.state === 'connected'
  // Only the countdown text ticks, not the whole pane.
  const left = <Ticking>{(now) => mmss(attemptLeft(a, now))}</Ticking>
  const timer = (
    <span className="timer-chip" title="Time left to sign in">
      <Clock size={12} aria-hidden />
      <span className="visually-hidden">Expires in </span>
      {left}
    </span>
  )
  const expired = !!p?.expired && !inboxOn

  const startOnBackup = a.pending?.second === 'backup'
  useEffect(() => {
    setCode('')
    setError(null)
    setBackup(startOnBackup)
  }, [a.id, a.status, startOnBackup])

  useEffect(() => {
    if ((a.status === 'waiting' && !inboxOn) || a.status === 'needs2fa') inputRef.current?.focus()
  }, [a.id, a.status, inboxOn])

  // A wrong code clears the boxes; once they're enabled again, put the caret back in the first one.
  useEffect(() => {
    if (error && !busy) inputRef.current?.focus()
  }, [error, busy])

  const submit = async (value = code) => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const r =
        a.status === 'needs2fa'
          ? await window.ham.accounts.submitSecondFactor(a.id, backup ? 'backup' : 'totp', value)
          : await window.ham.accounts.submitCode(a.id, value)
      if (!r.ok) {
        setError(r.message)
        setCode('')
      }
    } finally {
      setBusy(false)
    }
  }

  const onSubmit = (e: FormEvent) => {
    e.preventDefault()
    void submit()
  }

  const restart = () => void window.ham.accounts.restart(a.id)

  let body: ReactNode
  switch (a.status) {
    case 'queued':
      body = (
        <div className="pending-head">
          <h2>Queued</h2>
          <p className="muted">
            <Ticking>{(now) => (p?.startsAt && Date.parse(p.startsAt) > now ? `Starts in ${mmss(Date.parse(p.startsAt) - now)}.` : 'Starting…')}</Ticking>
          </p>
        </div>
      )
      break
    case 'sending':
      body = (
        <div className="pending-head">
          <h2>
            <Loader2 size={14} className="spin" aria-hidden /> Sending a sign-in code…
          </h2>
          <p className="muted">Asking auth.hackclub.com to email {a.email}.</p>
        </div>
      )
      break
    case 'waiting':
      body = expired ? (
        <div className="pending-head">
          <h2>This code expired</h2>
          <div className="form-actions start">
            <button className="btn btn-primary" onClick={restart}>
              Send a new code
            </button>
          </div>
        </div>
      ) : inboxOn && p?.autoCode ? (
        <div className="pending-head">
          <h2>Code found, signing in…</h2>
          <p className="muted">Watching {inbox.email} for the email from Hack Club Auth.</p>
          <div className="field">
            <label htmlFor="auto-code">From your inbox</label>
            <CodeField id="auto-code" value={p.autoCode} onChange={() => {}} disabled />
          </div>
        </div>
      ) : inboxOn ? (
        <form className="pending-head" onSubmit={onSubmit}>
          <h2>Waiting for the sign-in email…</h2>
          <p className="muted">Watching {inbox.email} for the email from Hack Club Auth.</p>
          <div className="field">
            <CodeField id="pending-code" label="Sign-in code" inputRef={inputRef} value={code} disabled={busy} invalid={!!error} onChange={(v) => (setCode(v), setError(null))} onComplete={(v) => void submit(v)} />
          </div>
          {(error || p?.message) && <p className="error-text" role="alert">{error ?? p?.message}</p>}
        </form>
      ) : (
        <form className="pending-head" onSubmit={onSubmit}>
          <div className="pending-title">
            <h2>Email code</h2>
            {timer}
          </div>
          <div className="code-row">
            <CodeField id="pending-code" label="Sign-in code" inputRef={inputRef} value={code} disabled={busy} invalid={!!error} onChange={(v) => (setCode(v), setError(null))} onComplete={(v) => void submit(v)} />
            <button type="submit" className="btn btn-primary" disabled={busy || code.length !== 6}>
              {busy ? 'Checking…' : 'Sign in'}
            </button>
          </div>
          {error && <p className="error-text" role="alert">{error}</p>}
          <div className="pending-links">
            <button type="button" className="btn btn-ghost" onClick={restart}>
              <RotateCw size={14} aria-hidden />
              Resend code
            </button>
            <button type="button" className="btn btn-ghost" onClick={onOpenSettings}>
              <Settings2 size={14} aria-hidden />
              Fill codes in automatically
            </button>
          </div>
        </form>
      )
      break
    case 'needs2fa':
      body = expired ? (
        <div className="pending-head">
          <h2>This sign-in expired</h2>
          <div className="form-actions start">
            <button className="btn btn-primary" onClick={restart}>
              Start again
            </button>
          </div>
        </div>
      ) : (
        <form className="pending-head" onSubmit={onSubmit}>
          <div className="pending-title">
            <h2>Two-factor code</h2>
            {timer}
          </div>
          <div className="code-row">
            {backup ? (
              <input ref={inputRef} id="pending-2fa" aria-label="Backup code" placeholder="Backup code" autoComplete="one-time-code" aria-invalid={!!error || undefined} value={code} onChange={(e) => (setCode(e.target.value.slice(0, 32)), setError(null))} />
            ) : (
              <CodeField id="pending-2fa" label="Authenticator code" inputRef={inputRef} value={code} disabled={busy} invalid={!!error} onChange={(v) => (setCode(v), setError(null))} onComplete={(v) => void submit(v)} />
            )}
            <button type="submit" className="btn btn-primary" disabled={busy || (backup ? code.trim().length < 6 : code.length !== 6)}>
              {busy ? 'Checking…' : 'Sign in'}
            </button>
          </div>
          {error && <p className="error-text" role="alert">{error}</p>}
          <div className="pending-links">
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => {
                setBackup(!backup)
                setCode('')
                setError(null)
                // The other input mounts in this one's place: keep the caret in it.
                requestAnimationFrame(() => inputRef.current?.focus())
              }}
            >
              {backup ? <Smartphone size={14} aria-hidden /> : <KeyRound size={14} aria-hidden />}
              {backup ? 'Use the authenticator app instead' : 'Use a backup code instead'}
            </button>
          </div>
        </form>
      )
      break
    case 'failed':
      body =
        p?.message === 'no-account' ? (
          <div className="pending-head">
            <h2>No Hack Club account for this email</h2>
            <div className="form-actions start">
              <button className="btn" onClick={() => void window.ham.openExternal('https://auth.hackclub.com')}>
                <ExternalLink size={14} aria-hidden />
                Create a Hack Club account
              </button>
              <button className="btn btn-primary" onClick={restart}>
                Try again
              </button>
            </div>
          </div>
        ) : (
          <div className="pending-head">
            <h2>Couldn’t sign in</h2>
            {p?.message && <p className="muted">{p.message}</p>}
            <div className="form-actions start">
              <button className="btn btn-primary" onClick={restart}>
                Try again
              </button>
            </div>
          </div>
        )
      break
    case 'stuck':
      body = (
        <div className="pending-head">
          <h2>Passkey-only account</h2>
          <div className="form-actions start">
            <button className="btn" onClick={() => void window.ham.openExternal('https://auth.hackclub.com/security')}>
              <ExternalLink size={14} aria-hidden />
              Add an authenticator app
            </button>
            <button className="btn btn-primary" onClick={restart}>
              Try again
            </button>
          </div>
        </div>
      )
      break
    default:
      body = null
  }

  return (
    <section className="card pending" aria-live="polite">
      {body}
    </section>
  )
}
