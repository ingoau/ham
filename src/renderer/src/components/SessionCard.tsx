import type { Account } from '@shared/types'
import { daysUntil, formatShortDate } from '../util'
import { statusLabel } from '../columns'
import { StatusChip } from './StatusChip'

const NONE = '—'

/** The same two rows in every state: Status (with Sign in again when signed out), and Expires (or Expired). */
export function SessionCard({ account, onSignInAgain }: { account: Account; onSignInAgain(): void }) {
  const days = daysUntil(account.expiresAt)
  const expired = days !== null && days < 0
  return (
    <section className="card" aria-labelledby="session-heading">
      <h2 id="session-heading">Session on this computer</h2>
      <dl className="facts rows">
        <div>
          <dt className="label">Status</dt>
          <dd className="value with-action">
            <StatusChip label={statusLabel(account)} />
            {account.status === 'signed-out' && (
              <button type="button" className="btn btn-primary btn-small" onClick={onSignInAgain}>
                Sign in again
              </button>
            )}
          </dd>
        </div>
        <div>
          <dt className="label">{expired ? 'Expired' : 'Expires'}</dt>
          <dd className="value">
            {days === null ? NONE : formatShortDate(account.expiresAt)}
            {account.status === 'signed-in' && days !== null && days <= 7 && days >= 0 && (
              <span className="warn-text"> · {days === 0 ? 'today' : `in ${days} day${days === 1 ? '' : 's'}`}</span>
            )}
          </dd>
        </div>
      </dl>
    </section>
  )
}
