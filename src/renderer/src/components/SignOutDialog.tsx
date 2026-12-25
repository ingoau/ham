import { useState } from 'react'
import * as AlertDialog from '@radix-ui/react-alert-dialog'
import type { Account } from '@shared/types'
import { statusLabel } from '../status'

interface Props {
  open?: boolean
  /** One account, or several from the selection. */
  accounts: Account[]
  onConfirm(): Promise<void>
  onCancel(): void
}

/** Removing ends both sessions, and Slack's can outlive Hack Club's. */
const signsOut = (a: Account) => a.status === 'signed-in' || a.slack.session

function copy(accounts: Account[]) {
  if (accounts.length === 1) {
    const [a] = accounts
    return signsOut(a)
      ? { title: `Sign out and remove ${a.email}?`, action: 'Sign out and remove' }
      : { title: `Remove ${a.email}?`, action: 'Remove' }
  }
  const signingOut = accounts.some(signsOut)
  const n = accounts.length
  return {
    title: signingOut ? `Sign out and remove ${n} accounts?` : `Remove ${n} accounts?`,
    action: signingOut ? `Sign out and remove ${n} accounts` : `Remove ${n} accounts`
  }
}

export function SignOutDialog({ open = true, accounts, onConfirm, onCancel }: Props) {
  const [busy, setBusy] = useState(false)
  const { title, action } = copy(accounts)
  const many = accounts.length > 1
  const signingOut = accounts.some(signsOut)

  return (
    <AlertDialog.Root open={open} onOpenChange={(open) => !open && !busy && onCancel()}>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="overlay" />
        <AlertDialog.Content className="sheet" aria-describedby={undefined}>
          <div className="sheet-head">
            <AlertDialog.Title>{title}</AlertDialog.Title>
          </div>
          {many && (
            <ul className="signout-list" aria-label="Accounts">
              {accounts.map((a) => (
                <li key={a.id}>
                  <span className="email">{a.email}</span>
                  {a.status !== 'signed-in' && <span className="muted small">{statusLabel(a)}</span>}
                </li>
              ))}
            </ul>
          )}
          <div className="dialog-actions">
            <AlertDialog.Cancel className="btn" disabled={busy}>
              Cancel
            </AlertDialog.Cancel>
            <AlertDialog.Action
              className="btn btn-danger-solid"
              disabled={busy}
              onClick={async (e) => {
                // Keep the dialog open until the server answers.
                e.preventDefault()
                setBusy(true)
                try {
                  await onConfirm()
                } finally {
                  setBusy(false)
                }
              }}
            >
              {busy ? (signingOut ? 'Signing out…' : 'Removing…') : action}
            </AlertDialog.Action>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  )
}
