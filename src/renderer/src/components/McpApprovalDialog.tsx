import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import * as AlertDialog from '@radix-ui/react-alert-dialog'
import { agentFor } from '@shared/agents'
import type { Account, LockResult, LockStatus, McpApproval } from '@shared/types'
import { AgentIcon } from './AgentIcon'
import { Avatar } from './Avatar'
import { InlineTouchId, useInlineTouchId } from './InlineTouchId'
import { biometryName } from './LockScreen'

interface Props {
  request: McpApproval
  /** The account asked for, if HAM still has it (for its picture). */
  account?: Account
  lock: LockStatus
  /** More requests waiting after this one. */
  more: number
  /** In the approval window of its own (HAM wasn't in front): the dialog is the whole window. */
  standalone?: boolean
}

/** How long a new request's buttons wait, so a click meant for the one before can't answer it. */
const ARM_MS = 600

/**
 * An agent asked for an account's Slack tokens through the MCP server. With the app lock on, approving takes its
 * password, or Touch ID or Windows Hello. On macOS Touch ID asks right in the dialog, without the system's sheet: it
 * starts by itself and the system draws its fingerprint in the footer. The password is then a click away, and shows by
 * itself if Touch ID gives up.
 */
export function McpApprovalDialog({ request, account, lock, more, standalone }: Props) {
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
  const agent = agentFor(request.client)

  const finish = async (run: () => Promise<LockResult>) => {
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

  // Not before the buttons arm, so a touch meant for the request before can't answer this one.
  const touchId = useInlineTouchId(
    touch && armed,
    (spot) => window.ham.mcp.approveBiometric(request.id, spot),
    (message) => {
      setError(message)
      setUsePassword(true)
    },
    () => setError(null)
  )
  const switchTo = (password: boolean) => {
    setError(null)
    setUsePassword(password)
  }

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
            <div className="mcp-approval-head">
              <AgentIcon agent={agent} size={40} />
              <div className="mcp-approval-heading">
                <AlertDialog.Title className="mcp-approval-title">
                  {agent.name} wants Slack tokens
                </AlertDialog.Title>
                {/* The friendly name is only HAM's guess from the name the client gave: show that too. */}
                <span className="mcp-approval-via">{agent.name === request.client ? 'via HAM’s MCP server' : `${request.client} · via HAM’s MCP server`}</span>
              </div>
            </div>
            <dl className="mcp-approval-facts">
              <dt>Account</dt>
              <dd>
                {account && <Avatar account={account} size={18} />}
                <span className="mcp-approval-email">{request.email}</span>
              </dd>
              {request.reason && (
                <>
                  <dt className="mcp-approval-reason-label">Reason</dt>
                  <dd className="mcp-approval-reason" tabIndex={0}>{request.reason}</dd>
                </>
              )}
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
                <InlineTouchId verb="Authorize" state={touchId} />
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
