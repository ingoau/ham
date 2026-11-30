// The one status chip: Hack Club and Slack states (status.ts) in the grid, the
// palette, the bulk preview and the panel, each state in the same colour.
import type { ReactNode } from 'react'
import { HCA_STATE, SLACK_STATE } from '../status'

export type StatusTone = 'warn' | 'info' | 'ok' | 'violet' | 'neutral' | 'danger' | 'signed-in'

/**
 * The one colour map, by the state's label: green for signed in, amber for anything that needs
 * attention (as the toolbar's attention chip), grey otherwise. Red is for errors only.
 */
export const STATUS_TONES: Record<string, StatusTone> = {
  [HCA_STATE.signedIn]: 'signed-in',
  [HCA_STATE.signedOut]: 'warn',
  [HCA_STATE.needsCode]: 'warn',
  [HCA_STATE.autoCode]: 'neutral',
  [HCA_STATE.twoFactor]: 'warn',
  [HCA_STATE.noAccount]: 'warn',
  [HCA_STATE.passkey]: 'warn',
  [HCA_STATE.failed]: 'warn',
  [HCA_STATE.queued]: 'neutral',
  [HCA_STATE.attention]: 'warn',
  [SLACK_STATE.on]: 'signed-in',
  [SLACK_STATE.none]: 'neutral',
  [SLACK_STATE.signedOut]: 'warn',
  Expired: 'warn'
}

export const statusTone = (label: string): StatusTone => STATUS_TONES[label] ?? 'neutral'

interface Props {
  /** A state from status.ts (statusLabel, slackStateLabel, HCA_STATE, SLACK_STATE), or "Expired". */
  label: string
  /** Overrides the label's own colour. */
  tone?: StatusTone
  /** The tooltip; the label by default. */
  title?: string
  className?: string
  /** Shown in place of the label (a date, say); the colour still comes from `label`. */
  children?: ReactNode
}

export function StatusChip({ label, tone, title, className, children }: Props) {
  return (
    <span className={`badge status-chip tone-${tone ?? statusTone(label)}${className ? ` ${className}` : ''}`} title={title ?? label}>
      {children ?? label}
    </span>
  )
}
