import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import * as AlertDialog from '@radix-ui/react-alert-dialog'
import { Fingerprint } from 'lucide-react'
import type { Bounds, LockResult, LockStatus, McpApproval } from '@shared/types'
import { biometryName } from './LockScreen'

interface Props {
  request: McpApproval
  lock: LockStatus
  /** More requests waiting after this one. */
  more: number
  /** In the approval window of its own (HAM wasn't in front): the dialog is the whole window. */
  standalone?: boolean
}

/** How long a new request's buttons wait, so a click meant for the one before can't answer it. */
const ARM_MS = 600
/** When inline Touch ID starts: once the sheet has risen into place, so the fingerprint lands where it stays. */
const TOUCH_START_MS = 220

/** Where an element is, in CSS pixels from the window's top left. */
function spotOf(el: HTMLElement): Bounds {
  const r = el.getBoundingClientRect()
  return { x: r.left, y: r.top, width: r.width, height: r.height }
}

/**
 * An agent asked for an account's Slack tokens through the MCP server. With the app lock on, approving takes its
 * password, or Touch ID or Windows Hello. On macOS Touch ID asks right in the dialog, without the system's sheet: it
 * starts by itself and the system draws its fingerprint over a slot in the footer. The password is then a click away,
 * and shows by itself if Touch ID gives up.
 */
export function McpApprovalDialog({ request, lock, more, standalone }: Props) {
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [armed, setArmed] = useState(false)
  useEffect(() => {
    const t = setTimeout(() => setArmed(true), ARM_MS)
    return () => clearTimeout(t)
  }, [])
  const needsPassword = lock.enabled
  const bio = needsPassword && lock.biometrics && lock.biometry ? biometryName(lock.biometry) : null
  // With inline Touch ID it's the way to approve, and the password is hidden until asked for.
  const inline = !!bio && lock.biometryInline
  const [usePassword, setUsePassword] = useState(!inline)
  const touch = inline && !usePassword

  const finish = async (run: () => Promise<{ ok: true } | { ok: false; message: string }>) => {
    setBusy(true)
    setError(null)
    try {
      const r = await run()
      if (!r.ok && r.message) setError(r.message)
    } catch (err) {
      setError((err as Error).message || 'Something went wrong')
    } finally {
      setBusy(false)
    }
  }
  const approve = (e: FormEvent) => {
    e.preventDefault()
    if (armed && !busy && !touch) void finish(() => window.ham.mcp.answer(request.id, true, password))
  }
  const deny = () => void finish(() => window.ham.mcp.answer(request.id, false))

  // Inline Touch ID asks until it's stopped: if the system called it off, it waits to be asked again; if it gave up
  // (a wrong finger too often, locked out), the password takes over.
  const slot = useRef<HTMLSpanElement>(null)
  const [stopped, setStopped] = useState(false)
  const [tries, setTries] = useState(0)
  const retry = useCallback(() => {
    setError(null)
    setStopped(false)
    setTries((n) => n + 1)
  }, [])
  const switchTo = (password: boolean) => {
    setError(null)
    setStopped(false)
    setUsePassword(password)
  }
  useEffect(() => {
    if (!touch) return
    let live = true
    let ended = false
    const start = setTimeout(() => {
      if (!slot.current) return
      window.ham.mcp
        .approveBiometric(request.id, spotOf(slot.current))
        .catch((err: Error): LockResult => ({ ok: false, message: err.message || 'Touch ID didn’t work' }))
        .then((r) => {
          ended = true
          if (!live || r.ok) return
          setStopped(true)
          if (r.message) {
            setError(r.message)
            setUsePassword(true)
          }
        })
    }, TOUCH_START_MS)
    const place = () => {
      if (!ended && slot.current) void window.ham.mcp.placeBiometric(spotOf(slot.current))
    }
    window.addEventListener('resize', place)
    return () => {
      live = false
      clearTimeout(start)
      window.removeEventListener('resize', place)
      void window.ham.mcp.cancelBiometric()
    }
  }, [touch, request.id, tries])
  // macOS calls Touch ID off when HAM loses focus: ask again once it's back.
  useEffect(() => {
    if (!touch || !stopped) return
    window.addEventListener('focus', retry)
    return () => window.removeEventListener('focus', retry)
  }, [touch, stopped, retry])

  const portal = (children: ReactNode) =>
    standalone ? (
      children
    ) : (
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="overlay" />
        {children}
      </AlertDialog.Portal>
    )

  return (
    <AlertDialog.Root open onOpenChange={(o) => !o && !busy && deny()}>
      {portal(
        <AlertDialog.Content className={standalone ? 'sheet sheet-standalone' : 'sheet'} aria-describedby={undefined}>
          <form className="mcp-approval" onSubmit={approve}>
            <div className="sheet-head">
              <AlertDialog.Title className="mcp-approval-title">Give Slack tokens to {request.client}?</AlertDialog.Title>
            </div>
            <dl className="mcp-approval-facts">
              <dt>Account</dt>
              <dd>{request.email}</dd>
              <dt>Agent</dt>
              <dd>{request.client}</dd>
              {more > 0 && (
                <>
                  <dt>Waiting</dt>
                  <dd>{more} more</dd>
                </>
              )}
            </dl>
            {needsPassword && !touch && (
              <div className="field">
                <label htmlFor="mcp-approve-password">App lock password</label>
                <input
                  id="mcp-approve-password"
                  type="password"
                  autoComplete="current-password"
                  autoFocus
                  value={password}
                  aria-invalid={error ? true : undefined}
                  onChange={(e) => (setPassword(e.target.value), setError(null))}
                />
              </div>
            )}
            {error && (
              <p className="mcp-error" role="alert">
                {error}
              </p>
            )}
            <div className="mcp-approval-footer">
              <div className="mcp-approval-footer-start">
                <AlertDialog.Cancel className="btn" disabled={busy || !armed} onClick={(e) => (e.preventDefault(), deny())}>
                  Deny
                </AlertDialog.Cancel>
                {inline && (
                  <button type="button" className="btn-link" onClick={() => switchTo(touch)}>
                    {touch ? 'Use password' : 'Use Touch ID'}
                  </button>
                )}
              </div>
              {touch ? (
                <div className="mcp-touchid">
                  <span>
                    Authorize with <strong>Touch ID</strong>
                  </span>
                  {/* The system draws the fingerprint over this while it's asking. */}
                  <span ref={slot} className="mcp-touchid-slot">
                    {stopped && (
                      <button type="button" className="mcp-touchid-retry" aria-label="Try Touch ID again" title="Try Touch ID again" onClick={retry}>
                        <Fingerprint size={24} strokeWidth={1.75} />
                      </button>
                    )}
                  </span>
                </div>
              ) : (
                <div className="mcp-approval-footer-end">
                  {bio && !inline && (
                    <button type="button" className="btn" disabled={busy || !armed} onClick={() => void finish(() => window.ham.mcp.approveBiometric(request.id))}>
                      Use {bio}
                    </button>
                  )}
                  <button type="submit" className="btn btn-primary" disabled={busy || !armed || (needsPassword && !password)}>
                    Give tokens
                  </button>
                </div>
              )}
            </div>
          </form>
        </AlertDialog.Content>
      )}
    </AlertDialog.Root>
  )
}
