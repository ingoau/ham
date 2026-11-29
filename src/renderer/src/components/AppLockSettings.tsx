import { useState, type FormEvent } from 'react'
import { Lock } from 'lucide-react'
import { toast } from 'sonner'
import { IDLE_MINUTES, MIN_LOCK_PASSWORD, type LockResult, type LockStatus } from '@shared/types'
import { SHORTCUTS, shortcutText } from '../shortcuts'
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
    <select id="lock-idle" className="st-select" value={value} onChange={(e) => onChange(Number(e.target.value))}>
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
    <div className="st-field">
      <label htmlFor={id}>{label}</label>
      <input id={id} className="st-input" type="password" autoComplete={autoComplete} autoFocus={autoFocus} value={value} onChange={(e) => onChange(e.target.value)} />
    </div>
  )
}

export function AppLockSettings({ lock, mac = false }: { lock: LockStatus; mac?: boolean }) {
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

  const errorText = (text: string | null) =>
    text && (
      <p className="st-error" role="alert">
        {text}
      </p>
    )

  if (mode === 'enable' || mode === 'change') {
    return (
      <form
        className="st-group st-form"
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
          <div className="st-field">
            <label htmlFor="lock-idle">Lock when idle</label>
            <IdleSelect value={idle} onChange={setIdle} />
          </div>
        )}
        {errorText(formError)}
        <div className="st-form-actions">
          <button type="button" className="st-btn" onClick={() => open(null)}>
            Cancel
          </button>
          <button type="submit" className="st-btn st-btn-primary" disabled={busy || !newOk || (mode === 'change' && !current)}>
            {mode === 'enable' ? 'Turn on' : 'Change password'}
          </button>
        </div>
      </form>
    )
  }

  if (mode === 'disable') {
    return (
      <form className="st-group st-form" onSubmit={(e) => void run(e, () => window.ham.lock.disable(current), 'App lock off')}>
        <PasswordField id="lock-current" label="Current password" value={current} onChange={edit(setCurrent)} autoFocus autoComplete="current-password" />
        {errorText(formError)}
        <div className="st-form-actions">
          <button type="button" className="st-btn" onClick={() => open(null)}>
            Cancel
          </button>
          <button type="submit" className="st-btn st-btn-danger" disabled={busy || !current}>
            Turn off
          </button>
        </div>
      </form>
    )
  }

  if (!lock.enabled) {
    return (
      <div className="st-group">
        <div className="st-row">
          <span className="st-row-label">App lock</span>
          <span className="st-state">Off</span>
          <button type="button" className="st-btn" onClick={() => open('enable')}>
            Set a password
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="st-stack">
      <div className="st-group">
        <div className="st-row">
          <span className="st-row-label">App lock</span>
          <span className="st-state st-state-on">On</span>
          <button type="button" className="st-btn st-btn-danger" onClick={() => open('disable')}>
            Turn off
          </button>
        </div>
        <div className="st-row">
          <span className="st-row-label">Password</span>
          <button type="button" className="st-btn" onClick={() => open('change')}>
            Change password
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
      </div>
      {errorText(error)}
      <div className="st-inline">
        <button type="button" className="st-btn st-btn-primary" aria-keyshortcuts={ariaKeys('lock', mac)} onClick={() => void window.ham.lock.lock().catch(() => {})}>
          <Lock size={13} strokeWidth={2.2} aria-hidden />
          Lock now
        </button>
        <kbd className="st-kbd" aria-hidden>
          {shortcutText('lock', mac)}
        </kbd>
      </div>
    </div>
  )
}
