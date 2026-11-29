import { useState, type FormEvent } from 'react'
import { Check } from 'lucide-react'
import { toast } from 'sonner'
import { IDLE_MINUTES, MIN_LOCK_PASSWORD, type LockResult, type LockStatus } from '@shared/types'
import { biometryName } from './LockScreen'

const idleLabel = (m: number) => (m === 0 ? 'Never' : m === 60 ? 'After 1 hour' : `After ${m} minute${m === 1 ? '' : 's'}`)

type Mode = null | 'enable' | 'change' | 'disable'

function IdleSelect({ value, onChange }: { value: number; onChange(minutes: number): void }) {
  return (
    <select id="lock-idle" className="select" value={value} onChange={(e) => onChange(Number(e.target.value))}>
      {IDLE_MINUTES.map((m) => (
        <option key={m} value={m}>
          {idleLabel(m)}
        </option>
      ))}
    </select>
  )
}

function PasswordField({
  id,
  label,
  value,
  onChange,
  autoFocus,
  autoComplete
}: {
  id: string
  label: string
  value: string
  onChange(v: string): void
  autoFocus?: boolean
  autoComplete: string
}) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input id={id} type="password" autoComplete={autoComplete} autoFocus={autoFocus} value={value} onChange={(e) => onChange(e.target.value)} />
    </div>
  )
}

export function AppLockSettings({ lock }: { lock: LockStatus }) {
  const [mode, setMode] = useState<Mode>(null)
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [confirm, setConfirm] = useState('')
  const [idle, setIdle] = useState(lock.idleMinutes)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [asking, setAsking] = useState(false)
  // Typing again clears the last error from the main process.
  const edit = (set: (v: string) => void) => (v: string) => {
    set(v)
    setError(null)
  }
  const bio = lock.biometry ? biometryName(lock.biometry) : null

  const open = (m: Mode) => {
    setMode(m)
    setCurrent('')
    setNext('')
    setConfirm('')
    setError(null)
  }

  const run = async (e: FormEvent, fn: () => Promise<LockResult>, done: string) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const r = await fn()
      if (r.ok) {
        open(null)
        toast.success(done)
      } else setError(r.message || null)
    } catch {
      setError('Something went wrong. Try again.')
    } finally {
      setBusy(false)
    }
  }

  const newOk = next.length >= MIN_LOCK_PASSWORD && next === confirm
  const mismatch = confirm.length > 0 && next !== confirm ? 'The passwords don’t match.' : null
  const shortNew = next.length > 0 && next.length < MIN_LOCK_PASSWORD ? `Use at least ${MIN_LOCK_PASSWORD} characters.` : null
  const formError = error ?? (mode !== 'disable' ? (shortNew ?? mismatch) : null)

  const toggleBiometrics = async () => {
    setError(null)
    setAsking(true)
    try {
      const r = await window.ham.lock.setBiometrics(!lock.biometrics)
      if (!r.ok && r.message) setError(r.message)
    } catch {
      // HAM locked meanwhile.
    } finally {
      setAsking(false)
    }
  }

  if (mode === 'enable' || mode === 'change') {
    return (
      <form
        className="lock-form"
        onSubmit={(e) =>
          void run(
            e,
            () => (mode === 'enable' ? window.ham.lock.enable(next, idle) : window.ham.lock.changePassword(current, next)),
            mode === 'enable' ? 'App lock on' : 'Password changed'
          )
        }
      >
        {mode === 'change' && <PasswordField id="lock-current" label="Current password" value={current} onChange={edit(setCurrent)} autoFocus autoComplete="current-password" />}
        <PasswordField id="lock-new" label={mode === 'change' ? 'New password' : 'Password'} value={next} onChange={edit(setNext)} autoFocus={mode === 'enable'} autoComplete="new-password" />
        <PasswordField id="lock-confirm" label="Confirm password" value={confirm} onChange={edit(setConfirm)} autoComplete="new-password" />
        {mode === 'enable' && (
          <div className="field">
            <label htmlFor="lock-idle">Lock when idle</label>
            <IdleSelect value={idle} onChange={setIdle} />
          </div>
        )}
        {formError && (
          <p className="error-text" role="alert">
            {formError}
          </p>
        )}
        <div className="form-actions">
          <button type="button" className="btn" onClick={() => open(null)}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy || !newOk || (mode === 'change' && !current)}>
            {mode === 'enable' ? 'Turn on' : 'Change password'}
          </button>
        </div>
      </form>
    )
  }

  if (mode === 'disable') {
    return (
      <form className="lock-form" onSubmit={(e) => void run(e, () => window.ham.lock.disable(current), 'App lock off')}>
        <PasswordField id="lock-current" label="Current password" value={current} onChange={edit(setCurrent)} autoFocus autoComplete="current-password" />
        {formError && (
          <p className="error-text" role="alert">
            {formError}
          </p>
        )}
        <div className="form-actions">
          <button type="button" className="btn" onClick={() => open(null)}>
            Cancel
          </button>
          <button type="submit" className="btn btn-danger" disabled={busy || !current}>
            Turn off
          </button>
        </div>
      </form>
    )
  }

  if (!lock.enabled) {
    return (
      <div className="form-actions start">
        <button className="btn" onClick={() => open('enable')}>
          Set a password
        </button>
      </div>
    )
  }

  return (
    <div className="lock-form">
      <div className="lock-row">
        <label htmlFor="lock-idle">Lock when idle</label>
        <IdleSelect value={lock.idleMinutes} onChange={(m) => void window.ham.lock.setIdle(m).catch(() => {})} />
      </div>
      {bio && (
        <button className="setting-check" role="checkbox" aria-checked={lock.biometrics} disabled={asking} onClick={() => void toggleBiometrics()}>
          <span className={`checkbox${lock.biometrics ? ' on' : ''}`} aria-hidden>
            {lock.biometrics && <Check size={12} strokeWidth={3} />}
          </span>
          Unlock with {bio}
        </button>
      )}
      {error && (
        <p className="error-text" role="alert">
          {error}
        </p>
      )}
      <div className="lock-actions">
        <button className="btn" onClick={() => void window.ham.lock.lock().catch(() => {})}>
          Lock now
        </button>
        <button className="btn" onClick={() => open('change')}>
          Change password
        </button>
        <button className="btn btn-danger" onClick={() => open('disable')}>
          Turn off
        </button>
      </div>
    </div>
  )
}
