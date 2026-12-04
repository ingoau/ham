// Persists accounts, settings and window state as JSON in the app's data
// folder. Session cookies never live here: Chromium keeps those (encrypted) in
// each account's partition. The only secrets are the linked inboxes' app
// passwords, each encrypted with safeStorage before it's written. The app
// lock's password is only kept as a salted scrypt hash.
import { app } from 'electron'
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { migrateTemplate } from '@shared/fields'
import { COLUMN_WIDTH, DEFAULT_COLUMNS, DEFAULT_VIEW, PANEL_SIZE, GROUP_BYS, LINE_KINDS, NO_TAGS, STATUS_FILTERS, isSortBy, TAG_COLORS, type Account, type AccountGroup, type AccountTag, type InboxProvider, type SlackFieldDef, type Theme, type ViewSettings } from '@shared/types'
import { INBOX_PROVIDERS, MCP_DEFAULT_PORT } from '@shared/types'
import { providerForHost } from './inbox-match'
import type { RemoteSettings, StoredDevice } from './remote/service'

export interface StoredAccount extends Account {
  /** Electron session partition holding this account's cookies. */
  partition: string
  /** The in-progress login attempt (e.g. "/login/AbC123"), so it survives a restart. */
  attemptPath: string | null
}

export interface WindowState {
  x?: number
  y?: number
  width: number
  height: number
  maximized?: boolean
}

export interface InboxSettings {
  id: string
  provider: InboxProvider
  email: string
  host: string
  port: number
  /** safeStorage-encrypted app password, base64. */
  passwordEnc: string
  /** Folders where Hack Club Auth mail has turned up (filters often move it out of INBOX). */
  folders: string[]
}

/** The app lock (see lock.ts). Null when it's off. */
export interface LockSettings {
  /** scrypt hash and salt of the password, base64, with the cost it was made with. */
  hash: string
  salt: string
  N: number
  r: number
  p: number
  /** Lock after this many minutes without input; 0 never does. */
  idleMinutes: number
  /** Unlock with Touch ID or Windows Hello as well as the password. */
  biometrics: boolean
  /** Wrong passwords in a row, and when the next try is allowed (ms since epoch). */
  failures: number
  retryAt: number
}

/** The newest file format this build reads and writes. */
/** v4: the app lock. v5: several linked inboxes. Older builds open it read-only rather than drop them. */
export const STORE_VERSION = 6
/** Changes come in bursts (a bulk tag, a queue tick): write once they settle. */
const WRITE_DELAY = 250

/** Why the saved accounts couldn't be used as they were. */
export type StoreProblem =
  /** Unreadable, so moved aside to `backup`. Restored from the last write's temp file, or started empty. */
  | { kind: 'corrupt'; backup: string; restored: boolean }
  /** Saved by a newer HAM, or unreadable and couldn't be moved aside: nothing is written over it. */
  | { kind: 'read-only'; reason: 'newer' | 'unreadable' }

/** The MCP server for agents. Off until it's turned on in Settings. */
export interface McpSettings {
  enabled: boolean
  port: number
  /** The bearer key agents send; made the first time the server is turned on. */
  key: string
  /** Ask in HAM before handing over Slack tokens. */
  approveTokens: boolean
}

export const validPort = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 1024 && (v as number) <= 65535

function mcpFrom(raw: unknown): McpSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  return {
    enabled: r.enabled === true,
    port: validPort(r.port) ? r.port : MCP_DEFAULT_PORT,
    key: typeof r.key === 'string' && /^[\w-]{32,128}$/.test(r.key) ? r.key : '',
    approveTokens: r.approveTokens !== false
  }
}

interface StoreFile {
  version: typeof STORE_VERSION
  accounts: StoredAccount[]
  groups: AccountGroup[]
  tags: AccountTag[]
  /** Hack Club Slack's own profile fields, as last read from Slack. */
  slackFields: SlackFieldDef[]
  window?: WindowState
  dismissedUpdate?: string
  theme: Theme
  view: ViewSettings
  /** Linked inboxes, in the order they were linked. */
  inboxes: InboxSettings[]
  /** Sign accounts on Slack in to Slack automatically. */
  autoSlack: boolean
  lock: LockSettings | null
  mcp: McpSettings
  /** HAM for Android (remote/service.ts). Null until Settings › Phone is first used. */
  remote: RemoteSettings | null
  /** Timestamps of recent POST /login and code checks, for the rate limits. */
  loginLog: number[]
  checkLog: number[]
}

const EMPTY_PENDING = null

/** Bring an older store up to v6 (v2: pending accounts, v3: best-name first line, v4: app lock, v5: several inboxes, v6: None grouping and Needs attention without Signed out) and fill in newer fields. */
function migrate(raw: Record<string, unknown>): StoreFile {
  const version = typeof raw.version === 'number' ? raw.version : 1
  const view = withDefaults((raw.view as Partial<ViewSettings>) ?? {})
  // The first line's default moved from the Hack Club name to the best name.
  if (version < 3 && view.line1 === 'hca') view.line1 = 'best'
  // "My groups" with no groups to show looks just like no grouping, which now has its own choice (None): use it, so the
  // Group by menu says what the list shows. With groups, the views keep My groups.
  if (version < 6 && !(Array.isArray(raw.groups) && raw.groups.length)) {
    if (view.groupBy === 'none') view.groupBy = 'flat'
    view.savedViews = view.savedViews.map((s) => (s.groupBy === 'none' ? { ...s, groupBy: 'flat' } : s))
  }
  // Needs attention no longer takes in Signed out: a store left on that view with its old filter would still show signed-out accounts.
  const st = view.filter.status
  if (version < 6 && view.activeView === 'attention' && !view.filter.tags.length && st.length === 2 && st.includes('attention') && st.includes('signed-out'))
    view.filter = { ...view.filter, status: ['attention'] }
  const accounts = (Array.isArray(raw.accounts) ? raw.accounts : []) as (Partial<StoredAccount> | null)[]
  return {
    version: STORE_VERSION,
    // A row without these can't be shown or signed in: drop it rather than crash on it.
    accounts: accounts.filter(isUsable).map((a) => ({
      id: a.id!,
      email: a.email!,
      localName: a.localName ?? '',
      firstName: a.firstName ?? '',
      lastName: a.lastName ?? '',
      phone: a.phone ?? '',
      hasLegalName: a.hasLegalName ?? false,
      status: a.status ?? 'signed-out',
      fresh: a.fresh ?? false,
      pinned: a.pinned ?? false,
      groupId: a.groupId ?? null,
      tagIds: Array.isArray(a.tagIds) ? a.tagIds.filter((t) => typeof t === 'string') : [],
      expiresAt: a.expiresAt ?? null,
      addedAt: a.addedAt ?? new Date().toISOString(),
      pending: a.pending ?? EMPTY_PENDING,
      slack: a.slack ?? { linked: null, session: false, profile: {} },
      partition: a.partition!,
      attemptPath: a.attemptPath ?? null
    })),
    groups: Array.isArray(raw.groups) ? (raw.groups as AccountGroup[]).filter((g) => g && typeof g.id === 'string') : [],
    tags: Array.isArray(raw.tags)
      ? (raw.tags as AccountTag[])
          .filter((t) => t && typeof t.id === 'string')
          .map((t) => ({ id: t.id, name: String(t.name ?? ''), color: TAG_COLORS.includes(t.color) ? t.color : 'gray' }))
      : [],
    slackFields: Array.isArray(raw.slackFields) ? (raw.slackFields as SlackFieldDef[]).filter((f) => f && typeof f.id === 'string' && typeof f.key === 'string') : [],
    window: raw.window as WindowState | undefined,
    dismissedUpdate: raw.dismissedUpdate as string | undefined,
    theme: (raw.theme as Theme) ?? 'system',
    view: migrateView(view),
    // Up to v4 there was one linked inbox, as `inbox`.
    inboxes: Array.isArray(raw.inboxes) ? inboxesFrom(raw.inboxes) : inboxesFrom([raw.inbox]),
    autoSlack: raw.autoSlack === true,
    lock: lockFrom(raw.lock),
    mcp: mcpFrom(raw.mcp),
    remote: remoteFrom(raw.remote),
    loginLog: (raw.loginLog as number[]) ?? [],
    checkLog: (raw.checkLog as number[]) ?? []
  }
}

/** Saved phone settings, or null if there are none (or they're unusable: then Phone starts over). */
function remoteFrom(raw: unknown): RemoteSettings | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Partial<RemoteSettings>
  const text = (v: unknown) => (typeof v === 'string' ? v : '')
  const devices = (Array.isArray(r.devices) ? r.devices : []).filter(
    (d): d is StoredDevice => !!d && typeof d.id === 'string' && typeof d.tokenHash === 'string' && !!d.tokenHash
  )
  return {
    enabled: r.enabled === true,
    networks: r.networks === 'lan' ? 'lan' : 'tailscale',
    port: typeof r.port === 'number' && Number.isInteger(r.port) && r.port >= 1024 && r.port <= 65535 ? r.port : 47173,
    worksWhileLocked: r.worksWhileLocked === true,
    keepRunning: r.keepRunning !== false,
    certPem: text(r.certPem),
    keyEnc: text(r.keyEnc),
    devices: devices.map((d) => ({ id: d.id, name: text(d.name) || 'Phone', tokenHash: d.tokenHash, pairedAt: text(d.pairedAt), lastSeenAt: text(d.lastSeenAt) }))
  }
}

const count = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : fallback)

/** A saved lock, or null if there's none (or it's unusable: then there's no password to check). */
function lockFrom(raw: unknown): LockSettings | null {
  if (!raw || typeof raw !== 'object') return null
  const l = raw as Partial<LockSettings>
  if (typeof l.hash !== 'string' || typeof l.salt !== 'string' || !l.hash || !l.salt) return null
  const [N, r, p] = [count(l.N, 0), count(l.r, 0), count(l.p, 0)]
  if (!N || !r || !p) return null
  return {
    hash: l.hash,
    salt: l.salt,
    N,
    r,
    p,
    idleMinutes: count(l.idleMinutes, 15),
    biometrics: l.biometrics === true,
    failures: count(l.failures, 0),
    retryAt: count(l.retryAt, 0)
  }
}

/** Saved inboxes that can be connected to, each with an id and a provider. */
function inboxesFrom(list: unknown[]): InboxSettings[] {
  const out: InboxSettings[] = []
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue
    const i = raw as Partial<InboxSettings>
    if (typeof i.email !== 'string' || !i.email || typeof i.host !== 'string' || !i.host || typeof i.passwordEnc !== 'string') continue
    const port = count(i.port, 993) || 993
    const id = typeof i.id === 'string' && i.id && !out.some((o) => o.id === i.id) ? i.id : randomUUID()
    out.push({
      id,
      provider: INBOX_PROVIDERS.includes(i.provider as InboxProvider) ? (i.provider as InboxProvider) : providerForHost(i.host),
      email: i.email,
      host: i.host,
      port,
      passwordEnc: i.passwordEnc,
      folders: Array.isArray(i.folders) ? i.folders.filter((f): f is string => typeof f === 'string') : []
    })
  }
  return out
}

function isUsable(a: Partial<StoredAccount> | null): a is Partial<StoredAccount> {
  return !!a && typeof a === 'object' && !!a.id && typeof a.id === 'string' && !!a.partition && typeof a.partition === 'string' && typeof a.email === 'string'
}

type ReadResult =
  | { kind: 'ok'; raw: Record<string, unknown> }
  | { kind: 'missing' }
  /** The file is there but couldn't be read (permissions, a disk error): it may be fine. */
  | { kind: 'unreadable'; error: unknown }
  /** Read, but not JSON or not a HAM accounts file. */
  | { kind: 'bad'; error: unknown }

function readRaw(file: string): ReadResult {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { kind: 'missing' }
    return { kind: 'unreadable', error: err }
  }
  try {
    const raw = JSON.parse(text) as Record<string, unknown> | null
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { kind: 'bad', error: new Error('Not a HAM accounts file') }
    // A newer HAM may store accounts differently: open it read-only rather than judge its shape.
    if (typeof raw.version === 'number' && raw.version > STORE_VERSION) return { kind: 'ok', raw }
    if (Array.isArray(raw.accounts)) return { kind: 'ok', raw }
    return { kind: 'bad', error: new Error('Not a HAM accounts file') }
  } catch (err) {
    return { kind: 'bad', error: err }
  }
}

function migrateView(view: ViewSettings): ViewSettings {
  const v = {
    ...view,
    groupTpl: migrateTemplate(view.groupTpl),
    line1Tpl: migrateTemplate(view.line1Tpl),
    line2Tpl: migrateTemplate(view.line2Tpl)
  }
  return linesToColumns(v)
}

/**
 * The list's template lines became the grid's template columns: carry a template
 * first or second line over as a template column (once), so it isn't lost.
 */
export function linesToColumns(view: ViewSettings): ViewSettings {
  const lines: { id: string; name: string; tpl: string; on: boolean }[] = [
    { id: 'line1', name: 'First line', tpl: view.line1Tpl, on: view.line1 === 'tpl' },
    { id: 'line2', name: 'Second line', tpl: view.line2Tpl, on: view.line2 === 'tpl' }
  ]
  const add = lines.filter((l) => l.on && !view.tplColumns.some((c) => c.id === l.id)).slice(0, Math.max(0, MAX_TPL_COLUMNS - view.tplColumns.length))
  if (!add.length) return view.line1 === 'tpl' ? { ...view, line1: 'best' } : view
  return {
    ...view,
    line1: view.line1 === 'tpl' ? 'best' : view.line1,
    line2: view.line2 === 'tpl' ? 'email' : view.line2,
    templateColumns: true,
    tplColumns: [...view.tplColumns, ...add.map(({ id, name, tpl }) => ({ id, name, tpl }))],
    columns: [...view.columns, ...add.map((l) => `t:${l.id}`).filter((c) => !view.columns.includes(c))]
  }
}

/** The longest template kept. */
const MAX_TEMPLATE = 2000
const MAX_COLLAPSED = 1000

const oneOf = <T>(v: unknown, allowed: readonly T[], fallback: T): T => (allowed.includes(v as T) ? (v as T) : fallback)
const tpl = (v: unknown, fallback: string) => (typeof v === 'string' ? v.slice(0, MAX_TEMPLATE) : fallback)

/** Only the named view settings, each checked; anything missing or odd (from an older version or a bad caller) gets its default. */
export function withDefaults(view: Partial<ViewSettings>): ViewSettings {
  const v = view as Record<string, unknown>

  const collapsed: Record<string, boolean> = {}
  if (v.collapsed && typeof v.collapsed === 'object' && !Array.isArray(v.collapsed)) {
    for (const [k, on] of Object.entries(v.collapsed).slice(0, MAX_COLLAPSED)) if (on === true && k.length <= 500) collapsed[k] = true
  }
  const tplColumns = list(v.tplColumns, MAX_TPL_COLUMNS).flatMap((c) =>
    isObj(c) && typeof c.id === 'string' && c.id && typeof c.name === 'string' && typeof c.tpl === 'string'
      ? [{ id: c.id.slice(0, 100), name: c.name.slice(0, MAX_NAME), tpl: c.tpl.slice(0, MAX_TEMPLATE) }]
      : []
  )
  const savedViews = list(v.savedViews, MAX_SAVED_VIEWS).flatMap((s) =>
    isObj(s) && typeof s.id === 'string' && s.id && typeof s.name === 'string'
      ? [
          {
            id: s.id.slice(0, 100),
            name: s.name.slice(0, MAX_NAME),
            filter: filterOf(s.filter),
            sortBy: isSortBy(s.sortBy) ? s.sortBy : DEFAULT_VIEW.sortBy,
            sortDir: oneOf(s.sortDir, ['asc', 'desc'] as const, DEFAULT_VIEW.sortDir),
            groupBy: oneOf(s.groupBy, GROUP_BYS, DEFAULT_VIEW.groupBy),
            groupTpl: tpl(s.groupTpl, DEFAULT_VIEW.groupTpl),
            columns: columnsOf(s.columns),
            ...(isObj(s.colWidths) ? { colWidths: widthsOf(s.colWidths) } : {})
          }
        ]
      : []
  )
  return {
    sortBy: isSortBy(v.sortBy) ? v.sortBy : DEFAULT_VIEW.sortBy,
    sortDir: oneOf(v.sortDir, ['asc', 'desc'] as const, DEFAULT_VIEW.sortDir),
    groupBy: oneOf(v.groupBy, GROUP_BYS, DEFAULT_VIEW.groupBy),
    groupTpl: tpl(v.groupTpl, DEFAULT_VIEW.groupTpl),
    line1: oneOf(v.line1, LINE_KINDS.filter((l) => l !== 'none') as Exclude<ViewSettings['line1'], 'none'>[], DEFAULT_VIEW.line1),
    line1Tpl: tpl(v.line1Tpl, DEFAULT_VIEW.line1Tpl),
    line2: oneOf(v.line2, LINE_KINDS, DEFAULT_VIEW.line2),
    line2Tpl: tpl(v.line2Tpl, DEFAULT_VIEW.line2Tpl),
    collapsed,
    filter: filterOf(v.filter),
    columns: columnsOf(v.columns),
    colWidths: widthsOf(v.colWidths),
    density: oneOf(v.density, ['compact', 'comfortable'] as const, DEFAULT_VIEW.density),
    panel: oneOf(v.panel, ['right', 'bottom'] as const, DEFAULT_VIEW.panel),
    panelWidth: size(v.panelWidth, PANEL_SIZE, DEFAULT_VIEW.panelWidth),
    panelHeight: v.panelHeight === 0 ? 0 : size(v.panelHeight, PANEL_SIZE, DEFAULT_VIEW.panelHeight),
    // On unless turned off.
    templateColumns: v.templateColumns !== false,
    tplColumns,
    savedViews,
    activeView: typeof v.activeView === 'string' && v.activeView.length <= 100 ? v.activeView : DEFAULT_VIEW.activeView
  }
}

const MAX_COLUMNS = 100
const MAX_TPL_COLUMNS = 50
const MAX_SAVED_VIEWS = 100
const MAX_NAME = 200

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const list = (v: unknown, max: number): unknown[] => (Array.isArray(v) ? v.slice(0, max) : [])

function filterOf(raw: unknown): ViewSettings['filter'] {
  const f = (isObj(raw) ? raw : {}) as Partial<Record<keyof ViewSettings['filter'], unknown>>
  return {
    tags: Array.isArray(f.tags) ? f.tags.filter((t): t is string => typeof t === 'string') : [],
    tagMode: f.tagMode === 'all' ? 'all' : 'any',
    status: Array.isArray(f.status) ? f.status.filter((s): s is ViewSettings['filter']['status'][number] => STATUS_FILTERS.includes(s)) : []
  }
}

/** A whole number of px within limits, or the fallback. */
function size(v: unknown, limits: { min: number; max: number }, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? Math.round(Math.min(limits.max, Math.max(limits.min, v))) : fallback
}

/** Column widths by column id: sizes only, within limits. */
function widthsOf(raw: unknown): Record<string, number> {
  const out: Record<string, number> = {}
  if (!isObj(raw)) return out
  // The newest widths win once there are too many (older ones are often for columns that are gone).
  for (const [id, w] of Object.entries(raw).slice(-MAX_COLUMNS)) {
    if (id.length <= 200 && typeof w === 'number' && Number.isFinite(w)) out[id] = size(w, COLUMN_WIDTH, 0)
  }
  return out
}

/** A column list: strings, no repeats, always starting with the name. Missing: the default columns. */
function columnsOf(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [...DEFAULT_COLUMNS]
  const cols = [...new Set(raw.slice(0, MAX_COLUMNS).filter((c): c is string => typeof c === 'string' && c.length > 0 && c.length <= 200))]
  return ['name', ...cols.filter((c) => c !== 'name')]
}

export class Store {
  private data: StoreFile
  private readonly file: string
  private writable = true
  private dirty = false
  private timer: NodeJS.Timeout | null = null
  private loadProblem: StoreProblem | null = null

  constructor(
    file = join(app.getPath('userData'), 'accounts.json'),
    private readonly writeDelay = WRITE_DELAY
  ) {
    this.file = file
    this.data = this.load()
  }

  /** Set when the saved file couldn't be used as it was. */
  get problem(): StoreProblem | null {
    return this.loadProblem
  }

  /** Nothing is written this session (see StoreProblem). */
  get readOnly(): boolean {
    return !this.writable
  }

  private load(): StoreFile {
    const main = readRaw(this.file)
    if (main.kind === 'ok') return this.open(main.raw)
    // A write cut short before its rename leaves the newest data in the temp file.
    const tmp = readRaw(`${this.file}.tmp`)
    if (main.kind === 'missing') return tmp.kind === 'ok' ? this.open(tmp.raw) : migrate({})
    if (main.kind === 'unreadable') {
      // Likely a passing problem with a good file: leave it alone and don't write this session.
      console.warn('[store] couldn’t read', this.file, main.error)
      this.writable = false
      this.loadProblem = { kind: 'read-only', reason: 'unreadable' }
      return tmp.kind === 'ok' ? migrate(tmp.raw) : migrate({})
    }
    console.error('[store] unreadable', this.file, main.error)
    // Move it aside so the next write can't destroy it.
    const backup = `${this.file}.corrupt-${new Date().toISOString().replace(/[:.]/g, '-')}`
    try {
      renameSync(this.file, backup)
    } catch {
      this.writable = false
      this.loadProblem = { kind: 'read-only', reason: 'unreadable' }
      return tmp.kind === 'ok' ? migrate(tmp.raw) : migrate({})
    }
    this.loadProblem = { kind: 'corrupt', backup, restored: tmp.kind === 'ok' }
    if (tmp.kind !== 'ok') return migrate({})
    const data = this.open(tmp.raw)
    // Restored: write it back as the real file.
    this.save()
    return data
  }

  private open(raw: Record<string, unknown>): StoreFile {
    if (typeof raw.version === 'number' && raw.version > STORE_VERSION) {
      this.writable = false
      this.loadProblem = { kind: 'read-only', reason: 'newer' }
    }
    return migrate(raw)
  }

  /** Write soon. */
  private save() {
    if (!this.writable) return
    this.dirty = true
    if (this.timer) return
    this.timer = setTimeout(() => this.flush(), this.writeDelay)
    this.timer.unref?.()
  }

  /** Write any unsaved changes now (on quit). */
  flush() {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    if (!this.dirty || !this.writable) return
    try {
      mkdirSync(dirname(this.file), { recursive: true })
      const tmp = `${this.file}.tmp`
      const fd = openSync(tmp, 'w')
      try {
        writeFileSync(fd, JSON.stringify(this.data, null, 2))
        fsyncSync(fd)
      } finally {
        closeSync(fd)
      }
      renameSync(tmp, this.file)
      this.dirty = false
    } catch (err) {
      // Still dirty: the next change (or quitting) tries again.
      console.error("[store] couldn't save", err)
    }
  }

  get accounts(): StoredAccount[] {
    return this.data.accounts
  }

  find(id: string): StoredAccount | undefined {
    return this.data.accounts.find((a) => a.id === id)
  }

  findByEmail(email: string): StoredAccount | undefined {
    const lower = email.trim().toLowerCase()
    return this.data.accounts.find((a) => a.email.toLowerCase() === lower)
  }

  upsert(account: StoredAccount) {
    const i = this.data.accounts.findIndex((a) => a.id === account.id)
    if (i === -1) this.data.accounts.push(account)
    else this.data.accounts[i] = account
    this.save()
  }

  /** Put accounts in the given order (manual sort). Ids not listed keep their place at the end. */
  reorder(ids: string[]) {
    const byId = new Map(this.data.accounts.map((a) => [a.id, a]))
    const listed = ids.map((id) => byId.get(id)).filter((a): a is StoredAccount => !!a)
    const rest = this.data.accounts.filter((a) => !ids.includes(a.id))
    this.data.accounts = [...listed, ...rest]
    this.save()
  }

  get groups(): AccountGroup[] {
    return this.data.groups
  }
  set groups(groups: AccountGroup[]) {
    this.data.groups = groups
    // Accounts in a group that no longer exists become ungrouped.
    const ids = new Set(groups.map((g) => g.id))
    this.data.accounts = this.data.accounts.map((a) => (a.groupId && !ids.has(a.groupId) ? { ...a, groupId: null } : a))
    this.save()
  }

  get tags(): AccountTag[] {
    return this.data.tags
  }
  set tags(tags: AccountTag[]) {
    this.data.tags = tags
    // A deleted tag comes off every account and out of the filter.
    const ids = new Set(tags.map((t) => t.id))
    this.data.accounts = this.data.accounts.map((a) => (a.tagIds.every((t) => ids.has(t)) ? a : { ...a, tagIds: a.tagIds.filter((t) => ids.has(t)) }))
    this.data.view = this.pruneFilter(this.data.view)
    this.save()
  }

  /** Drop deleted tags from a view's filter ("No tags" too, once there are none). */
  pruneFilter(view: ViewSettings): ViewSettings {
    const ids = new Set(this.data.tags.map((t) => t.id))
    const keep = (t: string) => (t === NO_TAGS ? ids.size > 0 : ids.has(t))
    const prune = <T extends { filter: ViewSettings['filter'] }>(v: T): T => (v.filter.tags.every(keep) ? v : { ...v, filter: { ...v.filter, tags: v.filter.tags.filter(keep) } })
    // Saved views too: otherwise switching to one would always look edited.
    const savedViews = view.savedViews.some((s) => !s.filter.tags.every(keep)) ? view.savedViews.map(prune) : view.savedViews
    const pruned = prune(view)
    return pruned === view && savedViews === view.savedViews ? view : { ...pruned, savedViews }
  }

  remove(id: string) {
    this.data.accounts = this.data.accounts.filter((a) => a.id !== id)
    this.save()
  }

  get slackFields(): SlackFieldDef[] {
    return this.data.slackFields
  }
  set slackFields(fields: SlackFieldDef[]) {
    this.data.slackFields = fields
    this.save()
  }

  get window(): WindowState | undefined {
    return this.data.window
  }
  set window(state: WindowState | undefined) {
    this.data.window = state
    this.save()
  }

  get dismissedUpdate(): string | undefined {
    return this.data.dismissedUpdate
  }
  set dismissedUpdate(version: string | undefined) {
    this.data.dismissedUpdate = version
    this.save()
  }

  get theme(): Theme {
    return this.data.theme
  }
  set theme(theme: Theme) {
    this.data.theme = theme
    this.save()
  }

  get view(): ViewSettings {
    return this.data.view
  }
  set view(view: ViewSettings) {
    this.data.view = view
    this.save()
  }

  get inboxes(): InboxSettings[] {
    return this.data.inboxes
  }
  set inboxes(inboxes: InboxSettings[]) {
    this.data.inboxes = inboxes
    this.save()
  }

  get autoSlack(): boolean {
    return this.data.autoSlack
  }
  set autoSlack(on: boolean) {
    this.data.autoSlack = on
    this.save()
  }

  get mcp(): McpSettings {
    return this.data.mcp
  }
  set mcp(mcp: McpSettings) {
    this.data.mcp = mcp
    this.save()
  }

  get lock(): LockSettings | null {
    return this.data.lock
  }
  set lock(lock: LockSettings | null) {
    this.data.lock = lock
    this.save()
  }

  get remote(): RemoteSettings | null {
    return this.data.remote
  }
  set remote(remote: RemoteSettings | null) {
    this.data.remote = remote
    this.save()
  }

  get loginLog(): number[] {
    return this.data.loginLog
  }
  get checkLog(): number[] {
    return this.data.checkLog
  }
  saveLogs(loginLog: number[], checkLog: number[]) {
    this.data.loginLog = loginLog
    this.data.checkLog = checkLog
    this.save()
  }
}
