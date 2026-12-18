// Slack tokens as .env lines, with the names and quoting hc-slack-auth uses
// (github.com/ingoau/hc-slack-auth), so either tool's output drops into the same .env.
import type { SlackTokens } from './types'

export type TokenKey = 'SLACK_XOXD' | 'SLACK_TEAM_XOXC' | 'SLACK_ENTERPRISE_XOXC'

export interface TokenRow {
  key: TokenKey
  label: string
  /** The workspace or org id the token belongs to. */
  id?: string
  value: string
}

/** The tokens in .env order, leaving out any Slack didn't give. */
export function tokenRows(t: SlackTokens): TokenRow[] {
  const rows: TokenRow[] = [{ key: 'SLACK_XOXD', label: 'xoxd', value: t.xoxd }]
  if (t.team) rows.push({ key: 'SLACK_TEAM_XOXC', label: 'xoxc · workspace', id: t.team.id, value: t.team.token })
  if (t.enterprise) rows.push({ key: 'SLACK_ENTERPRISE_XOXC', label: 'xoxc · enterprise', id: t.enterprise.id, value: t.enterprise.token })
  return rows
}

/** A double-quoted .env value. */
export const envValue = (v: string) => `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`

/** Every row as KEY="value" lines. */
export const toEnv = (rows: TokenRow[]) => rows.map((r) => `${r.key}=${envValue(r.value)}`).join('\n')

/** The first five and last four characters: enough to tell tokens apart. */
export const maskToken = (v: string) => (v.length > 12 ? `${v.slice(0, 5)}…${v.slice(-4)}` : '…')

/** A column of the bulk export: one value per account. */
export type TokenColumn = 'team' | 'enterprise' | 'xoxd' | 'user'

export const TOKEN_COLUMNS: { id: TokenColumn; label: string }[] = [
  { id: 'team', label: 'Workspace xoxc' },
  { id: 'enterprise', label: 'Enterprise xoxc' },
  { id: 'xoxd', label: 'xoxd' },
  { id: 'user', label: 'User ID' }
]

export const DEFAULT_TOKEN_COLUMNS: TokenColumn[] = ['team', 'xoxd']

/** One account's value for a column; empty when Slack didn't give that token. */
export function tokenCell(t: SlackTokens, column: TokenColumn): string {
  switch (column) {
    case 'team':
      return t.team?.token ?? ''
    case 'enterprise':
      return t.enterprise?.token ?? ''
    case 'xoxd':
      return t.xoxd
    case 'user':
      return t.userId
  }
}

/** One line per account, its columns joined by commas. `cell` can reword each value (to mask it, say). */
export const toTokenLines = (list: SlackTokens[], columns: TokenColumn[], cell: (value: string, column: TokenColumn) => string = (v) => v) =>
  list.map((t) => columns.map((c) => cell(tokenCell(t, c), c)).join(',')).join('\n')

/** Saved columns, or null if they aren't a usable list (known columns, each once). */
export function parseTokenColumns(raw: unknown): TokenColumn[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null
  const ids = new Set<string>(TOKEN_COLUMNS.map((c) => c.id))
  return raw.every((c) => typeof c === 'string' && ids.has(c)) && new Set(raw).size === raw.length ? (raw as TokenColumn[]) : null
}
