import { useEffect, useState, type FormEvent } from 'react'
import * as AlertDialog from '@radix-ui/react-alert-dialog'
import type { LockStatus, McpApproval } from '@shared/types'
import { biometryName } from './LockScreen'

interface Props {
  request: McpApproval
  lock: LockStatus
  /** More requests waiting after this one. */
  more: number
}

/** How long a new request's buttons wait, so a click meant for the one before can't answer it. */
const ARM_MS = 600

/** An agent asked for an account's Slack tokens through the MCP server. With the app lock on, approving takes its password. */
export function McpApprovalDialog({ request, lock, more }: Props) {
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
    if (armed && !busy) void finish(() => window.ham.mcp.answer(request.id, true, password))
  }
  const deny = () => void finish(() => window.ham.mcp.answer(request.id, false))

  return (
    <AlertDialog.Root open onOpenChange={(o) => !o && !busy && deny()}>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="overlay" />
        <AlertDialog.Content className="sheet" aria-describedby={undefined}>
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
            {needsPassword && (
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
            <div className="dialog-actions">
              {bio && (
                <button type="button" className="btn" disabled={busy || !armed} onClick={() => void finish(() => window.ham.mcp.approveBiometric(request.id))}>
                  Use {bio}
                </button>
              )}
              <AlertDialog.Cancel className="btn" disabled={busy || !armed} onClick={(e) => (e.preventDefault(), deny())}>
                Deny
              </AlertDialog.Cancel>
              <button type="submit" className="btn btn-primary" disabled={busy || !armed || (needsPassword && !password)}>
                Give tokens
              </button>
            </div>
          </form>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  )
}
