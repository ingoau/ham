import { isPending, type Account } from '@shared/types'

/** Slack's state for an account, worded the same everywhere (see status.ts). */
export { SLACK_STATE } from './status'

// Colors that keep white initials at 4.5:1 or better.
const AVATAR_COLORS = ['#2f6fb3', '#7a4fb0', '#2f7d5b', '#b4532a', '#3f5bb8', '#a63d6b', '#3d7a8a', '#6b6b2f']

export function avatarColor(id: string): string {
  let h = 0
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return AVATAR_COLORS[h % AVATAR_COLORS.length]
}

export function initials(a: Pick<Account, 'firstName' | 'lastName' | 'email'>): string {
  const s = `${a.firstName.trim().charAt(0)}${a.lastName.trim().charAt(0)}`.toUpperCase()
  return s || a.email.charAt(0).toUpperCase()
}

export function displayName(a: Pick<Account, 'firstName' | 'lastName' | 'email'>): string {
  return `${a.firstName} ${a.lastName}`.trim() || a.email
}

/** The local name if there is one, otherwise the Hack Club name. */
export function accountName(a: Pick<Account, 'localName' | 'firstName' | 'lastName' | 'email'>): string {
  return a.localName.trim() || displayName(a)
}

/** The most personal name there is: local name, Slack display name, Slack full name, then the Hack Club name. */
export function bestName(a: Pick<Account, 'localName' | 'firstName' | 'lastName' | 'email' | 'slack'>): string {
  const sl = a.slack.profile
  return a.localName.trim() || sl.display_name?.trim() || sl.real_name?.trim() || displayName(a)
}

/** The part of an email before the @: what stands in for the name of an account that has none yet. */
export const emailName = (email: string) => email.slice(0, email.lastIndexOf('@')) || email

/** An account still being added: it has no name yet, so lists show its email's local part, muted. */
export const nameless = (a: Pick<Account, 'fresh' | 'status'>) => a.fresh && isPending(a.status)

/** What the grid's Name column (and anything listing accounts) shows: the email's local part while it's still being added. */
export function gridName(a: Pick<Account, 'fresh' | 'status' | 'localName' | 'firstName' | 'lastName' | 'email' | 'slack'>): string {
  return nameless(a) ? emailName(a.email) : bestName(a)
}

export function formatDate(iso: string | null): string {
  if (!iso) return 'Unknown'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return 'Unknown'
  return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })
}

/** A date without the year when it's this year, for tight spots like grid cells. */
export function formatShortDate(iso: string | null): string {
  if (!iso) return 'Unknown'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return 'Unknown'
  const sameYear = d.getFullYear() === new Date().getFullYear()
  return d.toLocaleDateString(undefined, sameYear ? { month: 'short', day: 'numeric' } : { year: 'numeric', month: 'short', day: 'numeric' })
}

export function daysUntil(iso: string | null): number | null {
  if (!iso) return null
  const ms = Date.parse(iso) - Date.now()
  return Number.isNaN(ms) ? null : Math.ceil(ms / 86_400_000)
}

/** Small per-computer choices, kept in localStorage under `ham.<key>`. Storage can be unavailable: reads then give null and writes do nothing. */
export const remembered = {
  get: (key: string) => {
    try {
      return localStorage.getItem(`ham.${key}`)
    } catch {
      return null
    }
  },
  set: (key: string, value: string | null) => {
    try {
      if (value === null) localStorage.removeItem(`ham.${key}`)
      else localStorage.setItem(`ham.${key}`, value)
    } catch {
      // storage unavailable: not worth failing over
    }
  }
}
