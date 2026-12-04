// What a paired phone gets, and how its edits to HAM-only fields are applied
// (docs/mobile-protocol.md). Pure apart from the Organizer calls it's given.
import { isPending, type AccountGroup, type AccountTag } from '@shared/types'
import type { OutboxEdit, RemoteAccount, RemoteCookie, SyncRejection } from '@shared/remote'
import type { StoredAccount } from '../store'

/**
 * One account for the phone. An explicit allowlist: a new field on Account
 * stays on the desktop until it's added here. Nothing from a sign-in in
 * progress (pending.autoCode is an inbox sign-in code), no partition.
 */
export function projectAccount(a: StoredAccount): RemoteAccount {
  return {
    id: a.id,
    email: a.email,
    localName: a.localName,
    firstName: a.firstName,
    lastName: a.lastName,
    phone: a.phone,
    hasLegalName: a.hasLegalName,
    status: a.status === 'signed-in' ? 'signed-in' : isPending(a.status) ? 'signing-in' : 'signed-out',
    expiresAt: a.expiresAt,
    pinned: a.pinned,
    groupId: a.groupId,
    tagIds: [...a.tagIds],
    slack: {
      linked: a.slack.linked,
      id: a.slack.id ?? null,
      session: a.slack.session,
      profile: { ...a.slack.profile },
      users: { ...(a.slack.users ?? {}) },
      fetchedAt: a.slack.fetchedAt ?? null
    }
  }
}

/** The cookie shape Electron's session.cookies.get returns (the parts used here). */
export interface ElectronCookie {
  name: string
  value: string
  domain?: string
  hostOnly?: boolean
  path?: string
  secure?: boolean
  httpOnly?: boolean
  session?: boolean
  expirationDate?: number
  sameSite?: 'unspecified' | 'no_restriction' | 'lax' | 'strict'
}

const HCA_HOST = 'auth.hackclub.com'
const isSlackDomain = (domain: string) => {
  const d = domain.replace(/^\./, '').toLowerCase()
  return d === 'slack.com' || d.endsWith('.slack.com')
}

/**
 * The cookies a phone needs from one partition: Hack Club Auth's session_token
 * (not the Rails session, which holds this desktop's CSRF token and flash) and
 * every Slack cookie.
 */
export function sessionCookies(cookies: ElectronCookie[]): RemoteCookie[] {
  const out: RemoteCookie[] = []
  for (const c of cookies) {
    const domain = (c.domain ?? '').toLowerCase()
    const hca = c.name === 'session_token' && domain.replace(/^\./, '') === HCA_HOST
    if (!hca && !isSlackDomain(domain)) continue
    out.push({
      name: c.name,
      value: c.value,
      domain,
      hostOnly: c.hostOnly ?? !domain.startsWith('.'),
      path: c.path || '/',
      expires: c.session || c.expirationDate === undefined ? null : Math.floor(c.expirationDate),
      secure: c.secure ?? false,
      httpOnly: c.httpOnly ?? false,
      sameSite: c.sameSite === 'lax' ? 'lax' : c.sameSite === 'strict' ? 'strict' : c.sameSite === 'no_restriction' ? 'none' : null
    })
  }
  return out
}

/** The Organizer calls an outbox needs. */
export interface OutboxTarget {
  find(id: string): StoredAccount | undefined
  groups: AccountGroup[]
  tags: AccountTag[]
  setLocalName(id: string, name: string): void
  setGroup(ids: string[], groupId: string | null): void
  setPinned(ids: string[], pinned: boolean): void
  setTag(ids: string[], tagId: string, on: boolean): void
}

/** How Organizer.setLocalName stores a name, so a resent edit is recognised as already applied. */
const cleanName = (name: string) => name.replace(/\s+/g, ' ').trim().slice(0, 60)

/** At most this many edits per sync: a phone that queued more sends the rest next time. */
export const MAX_OUTBOX = 500

/** An outbox edit from the wire, or null if it isn't one. */
export function parseEdit(raw: unknown): OutboxEdit | null {
  if (!raw || typeof raw !== 'object') return null
  const e = raw as Record<string, unknown>
  const id = typeof e.id === 'string' && e.id.length > 0 && e.id.length <= 100 ? e.id : null
  const accountId = typeof e.accountId === 'string' && e.accountId.length <= 100 ? e.accountId : null
  if (!id || !accountId) return null
  if (e.kind === 'tag') {
    return typeof e.tagId === 'string' && typeof e.on === 'boolean' ? { id, accountId, kind: 'tag', tagId: e.tagId, on: e.on } : null
  }
  if (e.kind !== 'field') return null
  switch (e.field) {
    case 'localName':
      return typeof e.base === 'string' && typeof e.value === 'string' && e.value.length <= 200 ? { id, accountId, kind: 'field', field: 'localName', base: e.base, value: e.value } : null
    case 'groupId': {
      const ok = (v: unknown) => v === null || typeof v === 'string'
      return ok(e.base) && ok(e.value) ? { id, accountId, kind: 'field', field: 'groupId', base: e.base as string | null, value: e.value as string | null } : null
    }
    case 'pinned':
      return typeof e.base === 'boolean' && typeof e.value === 'boolean' ? { id, accountId, kind: 'field', field: 'pinned', base: e.base, value: e.value } : null
    default:
      return null
  }
}

/**
 * Apply a phone's edits, oldest first. A field edit applies if its base matches
 * the account before this batch or as it is now, mid-batch: a group change unpins,
 * which mustn't make a pin edit in the same batch look stale, whichever way the
 * phone modelled it. An edit already in place counts as applied: that's the phone
 * resending after a lost reply.
 */
export function applyOutbox(edits: OutboxEdit[], target: OutboxTarget): { applied: string[]; rejected: SyncRejection[] } {
  const before = new Map<string, StoredAccount>()
  for (const e of edits) {
    const a = target.find(e.accountId)
    if (a && !before.has(a.id)) before.set(a.id, a)
  }
  const applied: string[] = []
  const rejected: SyncRejection[] = []
  for (const e of edits) {
    const was = before.get(e.accountId)
    const now = target.find(e.accountId)
    if (!was || !now) {
      rejected.push({ id: e.id, reason: 'not-found', current: null })
      continue
    }
    if (e.kind === 'tag') {
      if (!target.tags.some((t) => t.id === e.tagId)) {
        rejected.push({ id: e.id, reason: 'not-found', current: null })
        continue
      }
      target.setTag([now.id], e.tagId, e.on)
      applied.push(e.id)
      continue
    }
    switch (e.field) {
      case 'localName': {
        const value = cleanName(e.value)
        if (now.localName === value) applied.push(e.id)
        else if (was.localName === e.base || now.localName === e.base) {
          target.setLocalName(now.id, value)
          applied.push(e.id)
        } else rejected.push({ id: e.id, reason: 'changed', current: now.localName })
        break
      }
      case 'groupId': {
        if (e.value !== null && !target.groups.some((g) => g.id === e.value)) rejected.push({ id: e.id, reason: 'not-found', current: now.groupId })
        else if (now.groupId === e.value) applied.push(e.id)
        else if (was.groupId === e.base || now.groupId === e.base) {
          target.setGroup([now.id], e.value)
          applied.push(e.id)
        } else rejected.push({ id: e.id, reason: 'changed', current: now.groupId })
        break
      }
      case 'pinned': {
        if (now.pinned === e.value) applied.push(e.id)
        else if (was.pinned === e.base || now.pinned === e.base) {
          target.setPinned([now.id], e.value)
          applied.push(e.id)
        } else rejected.push({ id: e.id, reason: 'changed', current: now.pinned })
        break
      }
    }
  }
  return { applied, rejected }
}
