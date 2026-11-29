// Turns accounts + view settings into the sidebar's rows: what each row says,
// the sort order, and grouping. Template values are rendered separately (in
// the sandbox) and passed in by account id.
import { ATTENTION_PARTS, NO_TAGS, type Account, type AccountFilter, type AccountGroup, type AttentionPart, type LineKind, type StatusFilter, type ViewSettings } from '@shared/types'
import { HCA_STATE, SLACK_STATE, STATUS_FILTER_LABELS } from './status'
import { accountName, bestName, displayName, emailName, nameless } from './util'

export const ATTEMPT_MS = 15 * 60 * 1000

export function mmss(ms: number): string {
  const t = Math.max(0, Math.ceil(ms / 1000))
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`
}

export function attemptLeft(a: Account, now: number): number {
  const started = a.pending?.startedAt ? Date.parse(a.pending.startedAt) : now
  // The renderer's clock may lag the moment the attempt started by a tick.
  return Math.min(ATTEMPT_MS, started + ATTEMPT_MS - now)
}

/** The status chip's label for an account that isn't simply signed in (its colour: StatusChip), or null. */
export function badgeFor(a: Account, inboxOn: boolean): { label: string } | null {
  switch (a.status) {
    case 'signed-out':
      return { label: HCA_STATE.signedOut }
    case 'sending':
    case 'waiting':
      return { label: inboxOn || a.pending?.autoCode ? HCA_STATE.autoCode : HCA_STATE.needsCode }
    case 'needs2fa':
      return { label: HCA_STATE.twoFactor }
    case 'queued':
      return { label: HCA_STATE.queued }
    case 'failed':
      return { label: a.pending?.message === 'no-account' ? HCA_STATE.noAccount : HCA_STATE.failed }
    case 'stuck':
      return { label: HCA_STATE.passkey }
    default:
      return null
  }
}

/** The second line for an account that's still being added. */
export function statusText(a: Account, inboxOn: boolean, now: number): string {
  const p = a.pending
  switch (a.status) {
    case 'sending':
      return 'Sending code…'
    case 'waiting':
      if (p?.autoCode) return 'Code found, signing in…'
      if (p?.expired && !inboxOn) return 'Code expired'
      return inboxOn ? 'Waiting for the email…' : `Enter the emailed code · ${mmss(attemptLeft(a, now))}`
    case 'needs2fa':
      if (p?.expired && !inboxOn) return 'Sign-in expired'
      return `2FA code needed · ${mmss(attemptLeft(a, now))}`
    case 'queued':
      return p?.startsAt && Date.parse(p.startsAt) > now ? `Starts in ${mmss(Date.parse(p.startsAt) - now)}` : 'Starting…'
    case 'failed':
      return p?.message === 'no-account' ? 'No account for this email' : 'Couldn’t sign in'
    case 'stuck':
      return 'Needs a passkey'
    default:
      return a.email
  }
}

export function lineValue(a: Account, kind: LineKind, tplValue: string | undefined): string {
  const hca = displayName(a)
  const sl = a.slack.profile
  switch (kind) {
    case 'email':
      return a.email
    case 'best':
      return bestName(a)
    case 'local':
      return accountName(a)
    case 'sfull':
      return sl.real_name || hca
    case 'sdisplay':
      return sl.display_name || hca
    case 'none':
      return ''
    case 'tpl':
      return tplValue ?? hca
    default:
      return hca
  }
}

export const STATUS_RANK: Record<Account['status'], number> = {
  failed: 0,
  stuck: 0,
  needs2fa: 1,
  waiting: 2,
  sending: 2,
  queued: 3,
  'signed-out': 4,
  'signed-in': 5
}

const GROUP_ORDER: Record<string, number> = {
  [HCA_STATE.attention]: 0,
  [HCA_STATE.needsCode]: 1,
  [HCA_STATE.signedOut]: 2,
  [HCA_STATE.signedIn]: 3,
  [SLACK_STATE.on]: 0,
  [SLACK_STATE.none]: 1
}

export function statusBucket(a: Account): StatusFilter {
  if (a.status === 'signed-in') return 'signed-in'
  if (a.status === 'signed-out') return 'signed-out'
  if (a.status === 'failed' || a.status === 'stuck' || a.status === 'needs2fa') return 'attention'
  return 'adding'
}

/** Which part of Needs attention an account is in, or null. */
export function attentionPart(a: Account): AttentionPart | null {
  switch (a.status) {
    case 'needs2fa':
      return 'needs2fa'
    case 'stuck':
      return 'passkey'
    case 'failed':
      return a.pending?.message === 'no-account' ? 'no-account' : 'failed'
    default:
      return null
  }
}

/** Whether an account needs you: one of the sign-in problems (not Signed out, which you may have chosen). */
export const needsAttention = (a: Account) => attentionPart(a) !== null

// The filter's top-level statuses; Needs attention lists its parts under it (ATTENTION_FILTERS), so it comes last.
export const STATUS_FILTERS: [StatusFilter, string][] = (['signed-in', 'signed-out', 'adding', 'attention'] as const).map((k) => [k, STATUS_FILTER_LABELS[k]])
export const ATTENTION_FILTERS: [AttentionPart, string][] = ATTENTION_PARTS.map((k) => [k, STATUS_FILTER_LABELS[k]])

/** The filter's statuses with 'attention' spelled out as its parts. */
const expandStatus = (list: StatusFilter[]): StatusFilter[] => (list.includes('attention') ? [...list.filter((s) => s !== 'attention'), ...ATTENTION_PARTS.filter((p) => !list.includes(p))] : list)

/** The filter's statuses with every part of Needs attention folded back into 'attention'. */
const foldStatus = (list: StatusFilter[]): StatusFilter[] =>
  ATTENTION_PARTS.every((p) => list.includes(p)) ? [...list.filter((s) => !(ATTENTION_PARTS as readonly string[]).includes(s)), 'attention'] : list

/** Whether Needs attention is ticked in a filter: all of its parts (true), some ('mixed') or none (false). */
export function attentionChecked(list: StatusFilter[]): boolean | 'mixed' {
  const on = expandStatus(list)
  const n = ATTENTION_PARTS.filter((p) => on.includes(p)).length
  return n === ATTENTION_PARTS.length ? true : n > 0 ? 'mixed' : false
}

/** Tick or untick one status. Needs attention ticks or unticks all of its parts. */
export function toggleStatus(list: StatusFilter[], s: StatusFilter): StatusFilter[] {
  if (s === 'attention') {
    const rest = list.filter((x) => x !== 'attention' && !(ATTENTION_PARTS as readonly string[]).includes(x))
    return attentionChecked(list) === true ? rest : [...rest, 'attention']
  }
  const open = expandStatus(list)
  return foldStatus(open.includes(s) ? open.filter((x) => x !== s) : [...open, s])
}

/** How many filter options are on. Tags that no longer exist don't count. */
export const filterCount = (f: AccountFilter, knownTags?: Set<string>) =>
  f.tags.filter((t) => t === NO_TAGS || !knownTags || knownTags.has(t)).length + f.status.length
export const filterActive = (f: AccountFilter, knownTags?: Set<string>) => filterCount(f, knownTags) > 0

/** Whether an account passes the sidebar filter. Tags that no longer exist are ignored. */
export function matchesFilter(a: Account, f: AccountFilter, knownTags?: Set<string>): boolean {
  if (f.status.length) {
    const part = attentionPart(a)
    if (!f.status.includes(statusBucket(a)) && !(part && f.status.includes(part))) return false
  }
  const own = knownTags ? a.tagIds.filter((t) => knownTags.has(t)) : a.tagIds
  const wanted = f.tags.filter((t) => t !== NO_TAGS && (!knownTags || knownTags.has(t)))
  const untagged = f.tags.includes(NO_TAGS)
  if (!wanted.length && !untagged) return true
  if (untagged && own.length === 0) return true
  if (!wanted.length) return false
  return f.tagMode === 'all' ? wanted.every((t) => own.includes(t)) : wanted.some((t) => own.includes(t))
}

export interface RowModel {
  account: Account
  title: string
  sub: string
}

export interface GroupModel {
  name: string
  key: string
  open: boolean
  rows: RowModel[]
  /** The Pinned section, always first. */
  pinned?: boolean
  /** With your own groups: the group's id, or null for the ungrouped section. */
  groupId?: string | null
}

export interface TemplateValues {
  line1: Map<string, string>
  line2: Map<string, string>
  group: Map<string, string>
}

export function buildView(
  accounts: Account[],
  view: ViewSettings,
  tv: TemplateValues,
  inboxOn: boolean,
  now: number,
  userGroups: AccountGroup[] = [],
  knownTags?: Set<string>,
  /** For a column sort (`col:<id>`): what to sort each account by; null (empty) always goes last. */
  colKey?: (a: Account) => string | number | null
) {
  const filtering = filterActive(view.filter, knownTags)
  const total = accounts.length
  if (filtering) accounts = accounts.filter((a) => matchesFilter(a, view.filter, knownTags))
  const titleOf = (a: Account) => (nameless(a) ? emailName(a.email) : lineValue(a, view.line1, tv.line1.get(a.id)))
  const subOf = (a: Account) => {
    if (a.status !== 'signed-in' && a.status !== 'signed-out') return statusText(a, inboxOn, now)
    const sub = lineValue(a, view.line2, tv.line2.get(a.id))
    // A line that falls back to the same text as the first (no local name, say) shows the email instead.
    return sub === titleOf(a) && view.line2 !== view.line1 ? a.email : sub
  }

  const position = new Map(accounts.map((a, i) => [a.id, i]))
  const key = (a: Account): string | number | null => {
    if (view.sortBy.startsWith('col:')) return colKey ? colKey(a) : null
    switch (view.sortBy) {
      case 'manual':
        return position.get(a.id) ?? 0
      case 'email':
        return a.email
      case 'sdisplay':
        return (a.slack.profile.display_name || displayName(a)).toLowerCase()
      case 'added':
        return Date.parse(a.addedAt) || 0
      case 'status':
        return STATUS_RANK[a.status]
      case 'line1':
        return titleOf(a).toLowerCase()
      default:
        return `${displayName(a)} ${a.email}`.toLowerCase()
    }
  }
  const dir = view.sortDir === 'desc' && view.sortBy !== 'manual' ? -1 : 1
  const sorted = [...accounts].sort((x, y) => {
    const kx = key(x)
    const ky = key(y)
    // Empty values stay at the bottom whichever way the sort goes.
    if (kx === null || ky === null) return kx === ky ? x.addedAt.localeCompare(y.addedAt) : kx === null ? 1 : -1
    const c = typeof kx === 'string' && typeof ky === 'string' ? kx.localeCompare(ky, undefined, { numeric: true, sensitivity: 'base' }) : kx < ky ? -1 : kx > ky ? 1 : 0
    return c * dir || x.addedAt.localeCompare(y.addedAt)
  })

  const groupOf = (a: Account): string => {
    switch (view.groupBy) {
      case 'status':
        return STATUS_FILTERS.find(([k]) => k === statusBucket(a))![1]
      case 'domain':
        return a.email.split('@')[1] ?? ''
      case 'slack':
        return a.slack.linked ? SLACK_STATE.on : SLACK_STATE.none
      case 'tpl': {
        const v = tv.group.get(a.id)
        return v === undefined ? '…' : v.trim() || '(empty)'
      }
      default:
        return ''
    }
  }

  const row = (a: Account): RowModel => ({ account: a, title: titleOf(a), sub: subOf(a) })
  const pinned = sorted.filter((a) => a.pinned)
  const others = sorted.filter((a) => !a.pinned)
  const groups: GroupModel[] = []
  if (view.groupBy === 'flat') {
    // No grouping: one list (under "Accounts" when Pinned is above it). Its group id is left unset, so a drag into it keeps the account's group.
    groups.push({ name: pinned.length ? 'Accounts' : '', key: '', open: pinned.length ? !view.collapsed['accounts'] : true, rows: others.map(row) })
  } else if (view.groupBy === 'none') {
    // Your own groups, in your order, then everything else.
    for (const ug of userGroups) {
      const gkey = `group:${ug.id}`
      groups.push({ name: ug.name, key: gkey, open: !view.collapsed[gkey], rows: others.filter((a) => a.groupId === ug.id).map(row), groupId: ug.id })
    }
    const known = new Set(userGroups.map((g) => g.id))
    const loose = others.filter((a) => !a.groupId || !known.has(a.groupId))
    const sectioned = pinned.length > 0 || userGroups.length > 0
    groups.push({
      name: !sectioned ? '' : userGroups.length ? 'Ungrouped' : 'Accounts',
      key: '',
      open: sectioned ? !view.collapsed['accounts'] : true,
      rows: loose.map(row),
      groupId: null
    })
  } else {
    const byName = new Map<string, GroupModel>()
    for (const a of others) {
      const name = groupOf(a)
      let g = byName.get(name)
      if (!g) {
        const gkey = `${view.groupBy}:${name}`
        g = { name, key: gkey, open: !view.collapsed[gkey], rows: [] }
        byName.set(name, g)
        groups.push(g)
      }
      g.rows.push({ account: a, title: titleOf(a), sub: subOf(a) })
    }
    const rank = (n: string) => GROUP_ORDER[n] ?? 50
    groups.sort((x, y) => rank(x.name) - rank(y.name) || x.name.localeCompare(y.name))
  }
  if (pinned.length) groups.unshift({ name: 'Pinned', key: 'pinned', open: !view.collapsed['pinned'], rows: pinned.map(row), pinned: true })
  // Visible order for shift-click ranges: skips collapsed groups.
  const order = groups.flatMap((g) => (g.open ? g.rows.map((r) => r.account.id) : []))
  // Every account the filter lets through, collapsed or not (for Select All).
  const visible = groups.flatMap((g) => g.rows.map((r) => r.account.id))
  return {
    groups,
    order,
    visible,
    total,
    filtering,
    showSub: view.line2 !== 'none',
    // A manual order can't be saved from a filtered list (hidden accounts have places too).
    draggable: (view.groupBy === 'none' || view.groupBy === 'flat') && !filtering
  }
}
