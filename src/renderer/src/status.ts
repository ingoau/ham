// The one glossary for account states: Hack Club sign-in states and Slack
// states, worded the same in pills, filters, group headers, cards and bulk skips.
import type { Account, StatusFilter } from '@shared/types'

/** Hack Club sign-in states. */
export const HCA_STATE = {
  signedIn: 'Signed in',
  signedOut: 'Signed out',
  /** Waiting on the emailed code (and the steps around it: queued, sending). */
  needsCode: 'Needs code',
  /** The inbox fills the code in. */
  autoCode: 'Auto code',
  twoFactor: '2FA',
  noAccount: 'No account',
  passkey: 'Passkey',
  failed: 'Failed',
  queued: 'Queued',
  /** The umbrella for 2FA, Passkey, No account and Failed (the toolbar chip, the view, filters and group headers). Not Signed out. */
  attention: 'Needs attention'
} as const

/** Slack states. */
export const SLACK_STATE = {
  on: 'On Slack',
  /** No Slack account. */
  none: 'Not on Slack',
  /** A Slack account, but HAM has no Slack session for it. */
  signedOut: 'Slack signed out'
} as const

/** An account's sign-in state, as the Status column and the session card word it. */
export function statusLabel(a: Pick<Account, 'status' | 'pending'>): string {
  switch (a.status) {
    case 'signed-in':
      return HCA_STATE.signedIn
    case 'signed-out':
      return HCA_STATE.signedOut
    case 'needs2fa':
      return HCA_STATE.twoFactor
    case 'failed':
      return a.pending?.message === 'no-account' ? HCA_STATE.noAccount : HCA_STATE.failed
    case 'stuck':
      return HCA_STATE.passkey
    case 'queued':
      return HCA_STATE.queued
    default:
      return HCA_STATE.needsCode
  }
}

/** Whether removing the account signs it out of anything: Hack Club, or Slack, whose session can outlive it. */
export const hasSession = (a: Pick<Account, 'status' | 'slack'>): boolean => a.status === 'signed-in' || a.slack.session

/** Slack's state for an account, or null while it's unknown. */
export function slackStateLabel(a: Pick<Account, 'slack'>): string | null {
  if (a.slack.session) return SLACK_STATE.on
  if (a.slack.linked === false) return SLACK_STATE.none
  if (a.slack.linked === null) return null
  return SLACK_STATE.signedOut
}

/** The status filter's options and the Group by Status headers. The parts of Needs attention are worded as their grid pills. */
export const STATUS_FILTER_LABELS: Record<StatusFilter, string> = {
  'signed-in': HCA_STATE.signedIn,
  'signed-out': HCA_STATE.signedOut,
  attention: HCA_STATE.attention,
  adding: HCA_STATE.needsCode,
  needs2fa: HCA_STATE.twoFactor,
  passkey: HCA_STATE.passkey,
  'no-account': HCA_STATE.noAccount,
  failed: HCA_STATE.failed
}
