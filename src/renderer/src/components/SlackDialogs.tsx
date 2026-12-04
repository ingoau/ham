import * as AlertDialog from '@radix-ui/react-alert-dialog'
import type { Account } from '@shared/types'
import { gridName, nameless } from '../util'
import { slackStateLabel } from '../status'
import { StatusChip } from './StatusChip'

interface LaunchProps {
  open: boolean
  account: Account
  onClose(): void
  onLaunch(account: Account): void
}

/** Before launching Slack on an account that might not be on Slack yet. */
export function SlackLaunchDialog({ open, account, onClose, onLaunch }: LaunchProps) {
  return (
    <AlertDialog.Root open={open} onOpenChange={(o) => !o && onClose()}>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="overlay" />
        <AlertDialog.Content className="sheet" aria-describedby={undefined}>
          <div className="sheet-head">
            <AlertDialog.Title>{account.slack.linked === false ? `Create a Slack account for ${account.email}?` : `Open Slack for ${account.email}?`}</AlertDialog.Title>
          </div>
          <div className="dialog-actions">
            <AlertDialog.Cancel className="btn">Cancel</AlertDialog.Cancel>
            <AlertDialog.Action
              className="btn btn-primary"
              onClick={() => {
                onLaunch(account)
                onClose()
              }}
            >
              {account.slack.linked === false ? 'Create and open Slack' : 'Open Slack'}
            </AlertDialog.Action>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  )
}

interface BulkProps {
  open: boolean
  accounts: Account[]
  onClose(): void
  onSignIn(accounts: Account[]): void
}

/** Before signing several accounts in to Slack when some might not be on it yet. */
export function SlackBulkDialog({ open, accounts, onClose, onSignIn }: BulkProps) {
  const on = accounts.filter((a) => a.slack.linked === true)
  // Labelled by outcome: accounts not on Slack get one created; the ones not checked yet just sign in.
  const create = accounts.filter((a) => a.slack.linked === false).length
  const all = create === 0 ? 'Sign in' : `Sign in and create Slack ${create === 1 ? 'account' : 'accounts'}`
  const run = (list: Account[]) => () => {
    onSignIn(list)
    onClose()
  }
  return (
    <AlertDialog.Root open={open} onOpenChange={(o) => !o && onClose()}>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="overlay" />
        <AlertDialog.Content className="sheet" aria-describedby={undefined}>
          <div className="sheet-head">
            <AlertDialog.Title>
              Sign in {accounts.length} {accounts.length === 1 ? 'account' : 'accounts'} to Slack?
            </AlertDialog.Title>
          </div>
          <ul className="signout-list" aria-label="Accounts">
            {accounts.map((a) => (
              <li key={a.id}>
                <span className={nameless(a) ? 'email muted' : 'email'} title={a.email}>
                  {gridName(a)}
                </span>
                <StatusChip label={slackStateLabel(a) ?? '—'} title={slackStateLabel(a) ?? 'Unknown'} />
              </li>
            ))}
          </ul>
          <div className="dialog-actions">
            <AlertDialog.Cancel className="btn">Cancel</AlertDialog.Cancel>
            {on.length > 0 && on.length < accounts.length && (
              <AlertDialog.Action className="btn" onClick={run(on)}>
                Sign in only
              </AlertDialog.Action>
            )}
            <AlertDialog.Action className="btn btn-primary" onClick={run(accounts)}>
              {all}
            </AlertDialog.Action>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  )
}

interface SignOutAllProps {
  open: boolean
  accounts: Account[]
  onClose(): void
  onSignOut(accounts: Account[]): void
}

/** Before signing every account signed in to Slack out of it. */
export function SlackSignOutAllDialog({ open, accounts, onClose, onSignOut }: SignOutAllProps) {
  const n = accounts.length
  const what = `${n} ${n === 1 ? 'account' : 'accounts'}`
  return (
    <AlertDialog.Root open={open} onOpenChange={(o) => !o && onClose()}>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="overlay" />
        <AlertDialog.Content className="sheet" aria-describedby={undefined}>
          <div className="sheet-head">
            <AlertDialog.Title>Sign {what} out of Slack?</AlertDialog.Title>
          </div>
          <ul className="signout-list" aria-label="Accounts">
            {accounts.map((a) => (
              <li key={a.id}>
                <span className={nameless(a) ? 'email muted' : 'email'} title={a.email}>
                  {gridName(a)}
                </span>
              </li>
            ))}
          </ul>
          <div className="dialog-actions">
            <AlertDialog.Cancel className="btn">Cancel</AlertDialog.Cancel>
            <AlertDialog.Action
              className="btn btn-danger-solid"
              onClick={() => {
                onSignOut(accounts)
                onClose()
              }}
            >
              Sign out of Slack
            </AlertDialog.Action>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  )
}
