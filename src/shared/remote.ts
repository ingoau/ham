// The protocol between HAM on the desktop and HAM for Android (docs/mobile-protocol.md).
// The Android app mirrors these types in android/app/src/main/java/com/ingoau/ham/sync/Protocol.kt,
// and both sides test against the examples in tests/fixtures/remote/.

import type { AccountGroup, AccountTag, SlackFieldDef, SlackProfile } from './types'

export const REMOTE_VERSION = 1
export const REMOTE_DEFAULT_PORT = 47173
/** The QR code's scheme: `ham-pair:1?h=<host>,<host>&p=<port>&fp=<spki>&t=<token>&n=<desktop name>`. */
export const PAIR_SCHEME = 'ham-pair'

/** Where an account is, as the phone needs it. Every sign-in in progress is `signing-in`. */
export type RemoteStatus = 'signed-in' | 'signed-out' | 'signing-in'

export interface RemoteSlack {
  linked: boolean | null
  id: string | null
  /** The desktop holds a working Slack session for it. */
  session: boolean
  profile: SlackProfile
  users: Record<string, string>
  fetchedAt: string | null
}

/** One account, as the phone sees it. An allowlist: nothing from a sign-in in progress, no partition. */
export interface RemoteAccount {
  id: string
  email: string
  localName: string
  firstName: string
  lastName: string
  phone: string
  hasLegalName: boolean
  status: RemoteStatus
  expiresAt: string | null
  pinned: boolean
  groupId: string | null
  tagIds: string[]
  slack: RemoteSlack
}

/** A cookie from an account's partition. `expires` is Unix seconds, null for a session cookie. */
export interface RemoteCookie {
  name: string
  value: string
  domain: string
  hostOnly: boolean
  path: string
  expires: number | null
  secure: boolean
  httpOnly: boolean
  sameSite: 'lax' | 'strict' | 'none' | null
}

export type OutboxField = 'localName' | 'groupId' | 'pinned'

/** An edit to a HAM-only field, made on the phone. */
export type OutboxEdit =
  | { id: string; accountId: string; kind: 'field'; field: 'localName'; base: string; value: string }
  | { id: string; accountId: string; kind: 'field'; field: 'groupId'; base: string | null; value: string | null }
  | { id: string; accountId: string; kind: 'field'; field: 'pinned'; base: boolean; value: boolean }
  | { id: string; accountId: string; kind: 'tag'; tagId: string; on: boolean }

export interface PairRequest {
  token: string
  deviceName: string
}

export interface PairReply {
  v: number
  deviceId: string
  /** The phone's bearer token for every later request. */
  deviceToken: string
  desktopName: string
}

export interface SyncRequest {
  outbox: OutboxEdit[]
  /** Accounts the phone saved on Hack Club Auth or Slack, or saw signed out, since the last sync. */
  touched: string[]
}

export interface SyncRejection {
  id: string
  /** `malformed`: the edit couldn't be read. */
  reason: 'changed' | 'not-found' | 'malformed'
  /** The desktop's value now (for a field edit), or null. */
  current: string | boolean | null
}

export interface SyncReply {
  v: number
  desktopName: string
  syncedAt: string
  /** HAM is locked on the desktop, so `sessions` was left out. */
  locked: boolean
  applied: string[]
  rejected: SyncRejection[]
  /** In the desktop's order. */
  accounts: RemoteAccount[]
  groups: AccountGroup[]
  tags: AccountTag[]
  slackFields: SlackFieldDef[]
  /** Per account id: its auth.hackclub.com `session_token` and every .slack.com cookie. Absent while locked. */
  sessions?: Record<string, RemoteCookie[]>
  /** Where the phone can reach the desktop now. */
  addresses: string[]
  port: number
}

export interface PingReply {
  v: number
  desktopName: string
  locked: boolean
}

export type RemoteErrorCode =
  | 'bad-request'
  | 'unpaired' // no or unknown device token
  | 'locked' // HAM is locked and sync while locked is off
  | 'expired' // pairing code timed out or was used
  | 'declined' // pairing was cancelled on the desktop
  | 'busy' // another pairing is waiting for confirmation
  | 'not-found'
  | 'too-large'
  | 'unavailable' // HAM's store is read-only

export interface RemoteError {
  error: { code: RemoteErrorCode; message: string }
}
