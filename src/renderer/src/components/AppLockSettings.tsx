import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ChevronDown } from 'lucide-react'
import { toast } from 'sonner'
import { IDLE_MINUTES, MIN_LOCK_PASSWORD, type LockResult, type LockStatus } from '@shared/types'
import { SHORTCUTS } from '../shortcuts'
import { biometryName } from './LockScreen'
import '../settings.css'

const idleLabel = (m: number) => (m === 0 ? 'Never' : m === 60 ? 'After 1 hour' : `After ${m} minute${m === 1 ? '' : 's'}`)

type Mode = null | 'enable' | 'change' | 'disable'

/** A shortcut's first key combination for aria-keyshortcuts: "Meta+L" or "Control+L". */
export function ariaKeys(id: string, mac: boolean): string | undefined {
  const sc = SHORTCUTS.flatMap((g) => g.shortcuts).find((x) => x.id === id)
  if (!sc) return undefined
  const name = (k: string) => (k === 'mod' ? (mac ? 'Meta' : 'Control') : k === 'shift' ? 'Shift' : k === 'alt' ? 'Alt' : k === 'ctrl' ? 'Control' : k)
  return sc.keys[0].map(name).join('+')
}

/** An on/off switch. `role="checkbox"` keeps the switch look for settings that are found as checkboxes. */
export function Switch({
  id,
  checked,
  onChange,
  disabled,
  role = 'switch'
}: {
  /** The row's label is `<label id="{id}-label" htmlFor={id}>`. */
  id: string
  checked: boolean
  onChange(checked: boolean): void
  disabled?: boolean
  role?: 'switch' | 'checkbox'
}) {
  return (
    <button
      type="button"
      id={id}
      role={role}
      aria-checked={checked}
      aria-labelledby={`${id}-label`}
      disabled={disabled}
      className="st-switch"
      onClick={() => onChange(!checked)}
    >
      <span className="st-switch-knob" aria-hidden />
    </button>
  )
}

function IdleSelect({ value, onChange }: { value: number; onChange(minutes: number): void }) {
  return (
    <span className="st-select-wrap">
      <select id="lock-idle" className="st-select" value={value} onChange={(e) => onChange(Number(e.target.value))}>
        {IDLE_MINUTES.map((m) => (
          <option key={m} value={m}>
            {idleLabel(m)}
          </option>
        ))}
      </select>
      <ChevronDown size={14} aria-hidden />
    </span>
  )
}

function PasswordField({
  id,
  label,
  value,
  onChange,
  autoFocus,
  autoComplete,
  onBlur,
  error
}: {
  id: string
  label: string
  value: string
  onChange(v: string): void
  autoFocus?: boolean
  autoComplete: string
  onBlur?(): void
  /** Shown right under the field, which turns red. */
  error?: string | null
}) {
  return (
    <div className="st-field">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        className="st-input"
        type="password"
        autoComplete={autoComplete}
        autoFocus={autoFocus}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onBlur={onBlur}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
      />
      {error && (
        <p className="st-error" id={`${id}-error`} role="alert">
          {error}
        </p>
      )}
    </div>
  )
}

export function AppLockSettings({ lock }: { lock: LockStatus }) {
  const [mode, setMode] = useState<Mode>(null)
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [confirm, setConfirm] = useState('')
  /** Confirm was left or the form submitted: only then say the passwords differ. */
  const [confirmDone, setConfirmDone] = useState(false)
  const [idle, setIdle] = useState(lock.idleMinutes)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  /** The main process turned down the current password (not some other failure). */
  const [currentWrong, setCurrentWrong] = useState(false)
  const [asking, setAsking] = useState(false)
  // Typing again clears the last error from the main process.
  const edit = (set: (v: string) => void) => (v: string) => {
    set(v)
    setError(null)
    setCurrentWrong(false)
  }
  const bio = lock.biometry ? biometryName(lock.biometry) : null

  // Closing a form puts focus back on what opened it: the switch, or Change….
  const opener = useRef<string | null>(null)
  useEffect(() => {
    if (mode !== null || !opener.current) return
    document.getElementById(opener.current)?.focus()
    opener.current = null
  }, [mode])

  const open = (m: Mode) => {
    if (m === null && mode !== null) opener.current = mode === 'change' ? 'lock-change' : 'lock-on'
    setMode(m)
    setCurrent('')
    setNext('')
    setConfirm('')
    setConfirmDone(false)
    setError(null)
    setCurrentWrong(false)
  }

  const run = async (e: FormEvent, fn: () => Promise<LockResult>, done: string) => {
    e.preventDefault()
    setConfirmDone(true)
    setBusy(true)
    setError(null)
    setCurrentWrong(false)
    try {
      const r = await fn()
      if (r.ok) {
        open(null)
        toast.success(done)
      } else {
        setError(r.message || null)
        setCurrentWrong(!!r.message && mode !== 'enable')
      }
    } catch {
      setError('Something went wrong. Try again.')
    } finally {
      setBusy(false)
    }
  }

  const newOk = next.length >= MIN_LOCK_PASSWORD && next === confirm
  const mismatch = confirmDone && confirm.length > 0 && next !== confirm ? 'The passwords don’t match' : null
  const shortNew = next.length > 0 && next.length < MIN_LOCK_PASSWORD ? `Use at least ${MIN_LOCK_PASSWORD} characters` : null
  // Each error sits under its own field; the rest go above the buttons.
  const currentError = currentWrong ? error : null
  const formError = currentWrong ? null : error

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

  const errorText = (text: string | null) =>
    text && (
      <p className="st-error" role="alert">
        {text}
      </p>
    )

  if (mode === 'enable') {
    return (
      <form className="st-group st-form" aria-labelledby="lock-enable-heading" onSubmit={(e) => void run(e, () => window.ham.lock.enable(next, idle), 'App lock on')}>
        <h3 className="st-form-title" id="lock-enable-heading">
          Set a password
        </h3>
        <PasswordField id="lock-new" label="Password" value={next} onChange={edit(setNext)} autoFocus autoComplete="new-password" error={shortNew} />
        <PasswordField id="lock-confirm" label="Confirm password" value={confirm} onChange={edit(setConfirm)} onBlur={() => setConfirmDone(true)} autoComplete="new-password" error={mismatch} />
        <div className="st-row st-form-row">
          <label className="st-row-label" htmlFor="lock-idle">
            Lock when idle
          </label>
          <IdleSelect value={idle} onChange={setIdle} />
        </div>
        {errorText(formError)}
        <div className="st-form-actions">
          <button type="button" className="st-btn" onClick={() => open(null)}>
            Cancel
          </button>
          <button type="submit" className="st-btn st-btn-primary" disabled={busy || !newOk}>
            Turn on
          </button>
        </div>
      </form>
    )
  }

  if (mode === 'disable') {
    return (
      <form className="st-group st-form" aria-labelledby="lock-disable-heading" onSubmit={(e) => void run(e, () => window.ham.lock.disable(current), 'App lock off')}>
        <h3 className="st-form-title" id="lock-disable-heading">
          Turn off app lock
        </h3>
        <PasswordField id="lock-current" label="Current password" value={current} onChange={edit(setCurrent)} autoFocus autoComplete="current-password" error={currentError} />
        {errorText(formError)}
        <div className="st-form-actions">
          <button type="button" className="st-btn" onClick={() => open(null)}>
            Cancel
          </button>
          <button type="submit" className="st-btn btn-danger-solid" disabled={busy || !current}>
            Turn off
          </button>
        </div>
      </form>
    )
  }

  if (mode === 'change') {
    return (
      <form className="st-group st-form" aria-labelledby="lock-change-heading" onSubmit={(e) => void run(e, () => window.ham.lock.changePassword(current, next), 'Password changed')}>
        <h3 className="st-form-title" id="lock-change-heading">
          Change password
        </h3>
        <PasswordField id="lock-current" label="Current password" value={current} onChange={edit(setCurrent)} autoFocus autoComplete="current-password" error={currentError} />
        <PasswordField id="lock-new" label="New password" value={next} onChange={edit(setNext)} autoComplete="new-password" error={shortNew} />
        <PasswordField id="lock-confirm" label="Confirm password" value={confirm} onChange={edit(setConfirm)} onBlur={() => setConfirmDone(true)} autoComplete="new-password" error={mismatch} />
        {errorText(formError)}
        <div className="st-form-actions">
          <button type="button" className="st-btn" onClick={() => open(null)}>
            Cancel
          </button>
          <button type="submit" className="st-btn st-btn-primary" disabled={busy || !newOk || !current}>
            Change password
          </button>
        </div>
      </form>
    )
  }

  // The switch shows the saved state; while a form sets or removes the password, the form stands in for it.
  return (
    <div className="st-stack">
      <div className="st-group">
        <div className="st-row">
          <label className="st-row-label" id="lock-on-label" htmlFor="lock-on">
            Require password
          </label>
          <Switch id="lock-on" checked={lock.enabled} disabled={busy} onChange={() => open(lock.enabled ? 'disable' : 'enable')} />
        </div>
        {lock.enabled && (
          <>
            <div className="st-row">
              <span className="st-row-label">Password</span>
              <button type="button" id="lock-change" className="st-btn" onClick={() => open('change')}>
                Change…
              </button>
            </div>
            <div className="st-row">
              <label className="st-row-label" htmlFor="lock-idle">
                Lock when idle
              </label>
              <IdleSelect value={lock.idleMinutes} onChange={(m) => void window.ham.lock.setIdle(m).catch(() => {})} />
            </div>
            {bio && (
              <div className="st-row">
                <label className="st-row-label" id="lock-bio-label" htmlFor="lock-bio">
                  Unlock with {bio}
                </label>
                <Switch id="lock-bio" checked={lock.biometrics} disabled={asking} onChange={() => void toggleBiometrics()} />
              </div>
            )}
          </>
        )}
      </div>
      {errorText(error)}
    </div>
  )
}
