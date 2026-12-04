// Linked inboxes: IMAP connections (imapflow, TLS only) that fill in Hack Club
// login codes and find past Hack Club Auth recipients. Every connected inbox
// watches for every expected code. Mailboxes are only ever opened read-only
// (EXAMINE), so HAM never marks mail as read or changes anything. Each app
// password is stored with safeStorage.
import { randomUUID } from 'node:crypto'
import { safeStorage } from 'electron'
import { ImapFlow, type ListResponse } from 'imapflow'
import { INBOX_PROVIDERS, type FindResult, type ImapLinkInput, type InboxStatus, type LinkedInbox } from '@shared/types'
import {
  FoundSet,
  HCA_SENDER,
  SLACK_SEARCH,
  codeFromSubject,
  matchCodes,
  parseHostPort,
  providerForHost,
  recipientsOf,
  type CodeMail,
  type Expectation
} from './inbox-match'
import type { InboxSettings, Store } from './store'

const POLL_MS = 5_000
const DEBUG = process.env.HAM_DEBUG_INBOX === '1'
const debug = (...args: unknown[]) => {
  if (DEBUG) console.log('[inbox]', ...args)
}
const SKIP_SPECIAL = new Set(['\\Trash', '\\Drafts', '\\Sent', '\\All', '\\Flagged'])
const OFF: InboxStatus = { state: 'off', email: null, host: null, error: null }

type CodeListener = (accountId: string, code: string, messageKey: string) => void
type ConnState = Pick<InboxStatus, 'state' | 'error'>

function friendly(err: unknown): string {
  const e = err as { authenticationFailed?: boolean; code?: string; message?: string; responseText?: string }
  if (e?.authenticationFailed) return 'The email address or app password was rejected'
  if (e?.code === 'ENOTFOUND') return "Can't find that IMAP server"
  if (e?.code === 'ECONNREFUSED' || e?.code === 'ETIMEDOUT') return "Can't connect to that IMAP server"
  return e?.responseText || e?.message || 'Unknown IMAP error'
}

/** The link form's field an IMAP error points at, to mark it. */
function fieldOf(err: unknown): 'password' | 'host' | undefined {
  const e = err as { authenticationFailed?: boolean; code?: string }
  if (e?.authenticationFailed) return 'password'
  if (e?.code === 'ENOTFOUND' || e?.code === 'ECONNREFUSED' || e?.code === 'ETIMEDOUT') return 'host'
  return undefined
}

function makeClient(host: string, port: number, user: string, pass: string): ImapFlow {
  return new ImapFlow({ host, port, secure: true, auth: { user, pass }, logger: false, emitLogs: false })
}

/** What a connection needs from the service that owns it. */
interface Hub {
  readonly mock: boolean
  settings(id: string): InboxSettings | null
  saveFolders(id: string, folders: string[]): void
  expectations(): Expectation[]
  readonly used: Set<string>
  /** Message-IDs by message key, so a used email counts as used in every inbox. */
  readonly messageIds: Map<string, string>
  /** A code turned up (passed on unless another inbox got there first). */
  hit(accountId: string, code: string, key: string): void
  changed(): void
}

/** One linked inbox's IMAP session: connects, reconnects, watches for codes and searches. */
class InboxConnection {
  private client: ImapFlow | null = null
  private state: ConnState = { state: 'connecting', error: null }
  private pollTimer: NodeJS.Timeout | null = null
  private reconnectTimer: NodeJS.Timeout | null = null
  /** Bumped by every connect and disconnect, so a connect that finishes late drops its client. */
  private gen = 0
  private checking = false
  /** Bumped by every check, so one the watchdog gave up on can't clear a newer one's flag. */
  private checkRun = 0
  private checkStartedAt = 0
  private recheck = false
  private retryMs = 5_000
  private primary = 'INBOX'
  /** Set once unlinked: nothing reconnects. */
  private dead = false

  constructor(
    readonly id: string,
    private readonly hub: Hub
  ) {}

  get connected(): boolean {
    return this.state.state === 'connected'
  }

  get status(): ConnState {
    return this.state
  }

  private get saved(): InboxSettings | null {
    return this.dead ? null : this.hub.settings(this.id)
  }

  private setState(next: Partial<ConnState>) {
    this.state = { ...this.state, ...next }
    this.hub.changed()
  }

  /** Message keys name the inbox, so the same uid in two inboxes stays apart. */
  private key(path: string, uid: number) {
    return `${this.id}/${path}:${uid}`
  }

  // --- connecting ----------------------------------------------------------

  async connect() {
    const settings = this.saved
    if (!settings) return
    const gen = ++this.gen
    const stale = () => gen !== this.gen
    if (this.hub.mock) {
      this.setState({ state: 'connected', error: null })
      this.schedulePoll()
      return
    }
    let password: string
    try {
      password = safeStorage.decryptString(Buffer.from(settings.passwordEnc, 'base64'))
    } catch {
      this.setState({ state: 'error', error: "Couldn't read the saved password. Link the inbox again." })
      return
    }
    const client = makeClient(settings.host, settings.port, settings.email, password)
    client.on('error', () => {})
    client.on('close', () => {
      if (this.client !== client) return
      this.client = null
      if (this.saved) {
        this.setState({ state: 'connecting' })
        this.scheduleReconnect()
      }
    })
    // New mail in the IDLEd mailbox: look for codes straight away.
    client.on('exists', () => {
      if (this.client === client) void this.check()
    })
    try {
      await client.connect()
      // Unlinked, relinked or reconnected meanwhile: this session isn't wanted.
      if (stale()) {
        client.close()
        return
      }
      this.client = client
      this.primary = settings.folders[0] ?? 'INBOX'
      this.setState({ state: 'connected', error: null })
      if (settings.folders.length === 0) void this.discoverFolders(client)
      try {
        await this.idleOnPrimary(client)
      } catch (err) {
        // A remembered folder that's gone (deleted or renamed): forget it and watch INBOX instead.
        // Only when the server said no to it: a dropped connection or a timeout says nothing about the folder.
        const refused = (err as { responseStatus?: string }).responseStatus === 'NO' && client.usable
        if (this.primary === 'INBOX' || !refused) throw err
        debug(this.id, 'folder gone', this.primary, err)
        this.hub.saveFolders(this.id, settings.folders.filter((f) => f !== this.primary))
        this.primary = 'INBOX'
        await this.idleOnPrimary(client)
      }
      if (stale()) return
      // Only a working session resets the backoff, so a failure after login can't reconnect in a tight loop.
      this.retryMs = 5_000
      this.schedulePoll()
      void this.check()
    } catch (err) {
      if (this.client === client) this.client = null
      client.close()
      if (stale()) return
      this.setState({ state: 'error', error: friendly(err) })
      this.scheduleReconnect()
    }
  }

  private scheduleReconnect() {
    if (this.reconnectTimer || !this.saved) return
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      if (this.saved && !this.client) void this.connect()
    }, this.retryMs)
    this.retryMs = Math.min(this.retryMs * 2, 120_000)
  }

  /** Close the session; `forGood` once it's unlinked. */
  async disconnect(forGood = false) {
    if (forGood) this.dead = true
    this.gen++
    if (this.pollTimer) clearInterval(this.pollTimer)
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    this.pollTimer = null
    this.reconnectTimer = null
    const c = this.client
    this.client = null
    if (c) {
      try {
        await c.logout()
      } catch {
        c.close()
      }
    }
  }

  // --- folders -------------------------------------------------------------

  private async folders(client: ImapFlow): Promise<ListResponse[]> {
    const all = (await client.list()) ?? []
    return all.filter((f) => !f.flags?.has('\\Noselect') && !(f.specialUse && SKIP_SPECIAL.has(f.specialUse)))
  }

  /** Mailboxes to watch: INBOX, Junk, and any folder Hack Club Auth mail has landed in. */
  private async candidates(client: ImapFlow): Promise<string[]> {
    const saved = this.saved?.folders ?? []
    const list = await this.folders(client)
    const junk = list.filter((f) => f.specialUse === '\\Junk').map((f) => f.path)
    const exists = new Set(list.map((f) => f.path))
    const paths = [...new Set(['INBOX', ...saved, ...junk])].filter((p) => p === 'INBOX' || exists.has(p))
    // Check the primary (IDLE) mailbox last so it stays selected afterwards.
    return [...paths.filter((p) => p !== this.primary), this.primary]
  }

  private async idleOnPrimary(client: ImapFlow) {
    const lock = await client.getMailboxLock(this.primary, { readOnly: true })
    lock.release() // stays selected; imapflow IDLEs on it while nothing else runs
  }

  private rememberFolder(path: string) {
    const saved = this.saved
    if (!saved || saved.folders[0] === path) return
    // Most recent hit first: it becomes the IDLE mailbox.
    this.hub.saveFolders(this.id, [path, ...saved.folders.filter((f) => f !== path)].slice(0, 8))
    this.primary = path
  }

  private async searchFolder(client: ImapFlow, path: string, since?: Date): Promise<{ uids: number[] }> {
    const lock = await client.getMailboxLock(path, { readOnly: true })
    try {
      const query = since ? { from: HCA_SENDER, since } : { from: HCA_SENDER }
      const uids = (await client.search(query, { uid: true })) || []
      return { uids }
    } finally {
      lock.release()
    }
  }

  private async discoverFolders(client: ImapFlow) {
    try {
      const since = new Date(Date.now() - 90 * 86_400_000)
      for (const f of await this.folders(client)) {
        const { uids } = await this.searchFolder(client, f.path, since)
        if (this.client !== client) return
        if (uids.length > 0 && f.path !== 'INBOX') this.rememberFolder(f.path)
      }
      await this.idleOnPrimary(client)
    } catch {
      // best effort
    }
  }

  // --- codes ---------------------------------------------------------------

  schedulePoll() {
    if (this.pollTimer) return
    this.pollTimer = setInterval(() => {
      // Watchdog: a check stuck on a dead connection resets it, and the
      // connection's close handler reconnects.
      if (this.checking && Date.now() - this.checkStartedAt > 60_000) {
        debug(this.id, 'check stuck; reconnecting')
        this.checking = false
        this.checkRun++
        this.client?.close()
        return
      }
      if (this.hub.expectations().length > 0) void this.check()
    }, POLL_MS)
  }

  async check() {
    const client = this.client
    if (this.hub.mock || !client || this.hub.expectations().length === 0) return
    if (this.checking) {
      this.recheck = true
      return
    }
    this.checking = true
    const run = ++this.checkRun
    this.checkStartedAt = Date.now()
    try {
      const exps = this.hub.expectations()
      debug(this.id, 'check', exps.length, 'expectations')
      const earliest = Math.min(...exps.map((e) => e.since))
      // IMAP SEARCH SINCE is by date, so look back a day and filter precisely below.
      const since = new Date(earliest - 86_400_000)
      const mails: CodeMail[] = []
      const pathOf = new Map<string, string>()
      const paths = await this.candidates(client)
      debug(this.id, 'folders', paths)
      for (const path of paths) {
        const lock = await client.getMailboxLock(path, { readOnly: true })
        try {
          const uids = (await client.search({ from: HCA_SENDER, since }, { uid: true })) || []
          debug(this.id, path, uids.length, 'HCA messages since', since.toISOString())
          const fresh = uids.filter((u) => !this.hub.used.has(this.key(path, u))).slice(-50)
          if (fresh.length === 0) continue
          for await (const msg of client.fetch(
            fresh,
            { uid: true, envelope: true, internalDate: true, headers: ['delivered-to', 'x-original-to'] },
            { uid: true }
          )) {
            const code = codeFromSubject(msg.envelope?.subject)
            if (!code) continue
            const at = msg.internalDate ? new Date(msg.internalDate).getTime() : 0
            if (at < earliest - 120_000) continue
            const key = this.key(path, msg.uid)
            // The same email in another inbox (a forwarded copy) shares its Message-ID: once used, it's used everywhere.
            const mid = msg.envelope?.messageId
            if (mid && this.hub.used.has(`mid:${mid}`)) {
              // Remembered by its own key too, so it isn't fetched again on every poll.
              this.hub.used.add(key)
              continue
            }
            if (mid) this.hub.messageIds.set(key, mid)
            pathOf.set(key, path)
            mails.push({ key, code, recipients: recipientsOf(msg.envelope, msg.headers?.toString('utf8') ?? ''), receivedAt: at })
          }
        } finally {
          lock.release()
        }
      }
      debug(this.id, 'mails', mails.length, mails.map((m) => [m.key, m.receivedAt]))
      // The connection was dropped or replaced meanwhile.
      if (this.client !== client) return
      // Only what's still expected: another inbox may have found some codes meanwhile.
      for (const hit of matchCodes(mails, this.hub.expectations(), this.hub.used)) {
        const path = pathOf.get(hit.key) ?? 'INBOX'
        if (path !== 'INBOX') this.rememberFolder(path)
        this.hub.hit(hit.accountId, hit.code, hit.key)
      }
    } catch (err) {
      // A dropped connection reconnects on its own; try again next poll.
      debug(this.id, 'check failed', err)
    } finally {
      if (run === this.checkRun) {
        this.checking = false
        if (this.recheck) {
          this.recheck = false
          void this.check()
        }
      }
    }
  }

  // --- finding accounts ----------------------------------------------------

  /** Add the addresses Hack Club Auth and Slack mail went to; a message if this inbox couldn't be searched. */
  async collect(found: FoundSet): Promise<string | null> {
    const client = this.client
    if (!client) return this.state.error ?? 'The inbox isn’t connected right now'
    try {
      for (const f of await this.folders(client)) {
        const lock = await client.getMailboxLock(f.path, { readOnly: true })
        try {
          // Hack Club Auth mail, then Hack Club Slack mail. Only envelopes and two headers are fetched.
          for (const [source, query] of [
            ['hca', { from: HCA_SENDER }],
            ['slack', SLACK_SEARCH]
          ] as const) {
            const uids = (await client.search(query, { uid: true })) || []
            if (uids.length === 0) continue
            if (source === 'hca' && f.path !== 'INBOX' && this.client === client) this.rememberFolder(f.path)
            for await (const msg of client.fetch(
              uids.slice(-2000),
              { uid: true, envelope: true, headers: ['delivered-to', 'x-original-to'] },
              { uid: true }
            )) {
              found.add(recipientsOf(msg.envelope, msg.headers?.toString('utf8') ?? ''), source)
            }
          }
        } finally {
          lock.release()
        }
      }
      if (this.client === client) await this.idleOnPrimary(client)
      return null
    } catch (err) {
      return friendly(err)
    }
  }
}

/** Demo mode's finds: the first inbox has the full set, others one more each plus one the first has too. */
function mockFinds(found: FoundSet, index: number, email: string) {
  if (index === 0) {
    found.add(Array.from({ length: 8 }, (_, i) => `hc-alt${i + 1}@example.com`).concat(['fiona.leads@example.org', '2fa.robotics@example.com']), 'hca')
    found.add(['fiona.leads@example.org', 'orpheus.slack@example.com', 'no.account@example.com'], 'slack')
    return
  }
  const [user, domain] = email.split('@')
  found.add([`${user}+hc@${domain}`, '2fa.robotics@example.com'], 'hca')
}

/** Every linked inbox. Signing in only sees one inbox hook: connected if any inbox is. */
export class InboxService {
  private readonly conns = new Map<string, InboxConnection>()
  private readonly expecting = new Map<string, Expectation>()
  private readonly hub: Hub

  /** Bumped by unlinkAll, so a link in progress knows to give up. */
  private resets = 0

  constructor(
    private readonly store: Store,
    private readonly onCode: CodeListener,
    private readonly onStatus: () => void,
    private readonly mock: boolean
  ) {
    this.hub = {
      mock,
      used: new Set<string>(),
      messageIds: new Map<string, string>(),
      settings: (id) => this.store.inboxes.find((i) => i.id === id) ?? null,
      saveFolders: (id, folders) => {
        this.store.inboxes = this.store.inboxes.map((i) => (i.id === id ? { ...i, folders } : i))
      },
      expectations: () => [...this.expecting.values()],
      hit: (accountId, code, key) => {
        // Two inboxes can both have the code (a forwarded copy): pass it on once.
        if (!this.expecting.delete(accountId)) return
        this.onCode(accountId, code, key)
      },
      changed: () => this.onStatus()
    }
  }

  /** Each linked inbox and its connection, in the order they were linked. */
  list(): LinkedInbox[] {
    return this.store.inboxes.map((i) => {
      const s = this.conns.get(i.id)?.status ?? { state: 'connecting' as const, error: null }
      return { id: i.id, provider: i.provider, email: i.email, host: `${i.host}:${i.port}`, state: s.state, error: s.error }
    })
  }

  /** All inboxes summed up: connected if any is (with every connected address), else connecting, else the first error. */
  status(): InboxStatus {
    const list = this.list()
    if (list.length === 0) return OFF
    const on = list.filter((i) => i.state === 'connected')
    if (on.length > 0) return { state: 'connected', email: on.map((i) => i.email).join(', '), host: on.length === 1 ? on[0].host : null, error: null }
    const pick = list.find((i) => i.state === 'connecting') ?? list.find((i) => i.state === 'error') ?? list[0]
    return { state: pick.state, email: pick.email, host: pick.host, error: pick.error }
  }

  get connected(): boolean {
    for (const c of this.conns.values()) if (c.connected) return true
    return false
  }

  // --- linking -------------------------------------------------------------

  async start() {
    await Promise.all(this.store.inboxes.map((i) => this.open(i.id)))
  }

  private async open(id: string) {
    await this.conns.get(id)?.disconnect(true)
    const conn = new InboxConnection(id, this.hub)
    this.conns.set(id, conn)
    this.onStatus()
    await conn.connect()
  }

  /** Link another inbox; the same address again replaces its password and server. */
  async link(input: ImapLinkInput): Promise<{ ok: true; id: string } | { ok: false; message: string; field?: 'password' | 'host' }> {
    const hp = parseHostPort(input.host)
    if (!hp) return { ok: false, message: 'Enter a server like imap.example.com:993', field: 'host' }
    if (!this.mock && !safeStorage.isEncryptionAvailable()) {
      return { ok: false, message: "This computer can't encrypt the password, so HAM won't store it" }
    }
    const email = input.email.trim().toLowerCase()
    const resets = this.resets
    if (this.mock) {
      if (input.password === 'wrong') return { ok: false, message: 'The email address or app password was rejected', field: 'password' }
    } else {
      // Test the credentials before saving anything.
      const probe = makeClient(hp.host, hp.port, email, input.password)
      try {
        await probe.connect()
        const lock = await probe.getMailboxLock('INBOX', { readOnly: true })
        lock.release()
        await probe.logout()
      } catch (err) {
        probe.close()
        return { ok: false, message: friendly(err), field: fieldOf(err) }
      }
    }
    // Everything was unlinked (a lock reset) while the password was being checked.
    if (resets !== this.resets) return { ok: false, message: 'Linking was cancelled' }
    const before = this.store.inboxes.find((i) => i.email === email)
    const settings: InboxSettings = {
      id: before?.id ?? randomUUID(),
      provider: input.provider && INBOX_PROVIDERS.includes(input.provider) ? input.provider : providerForHost(hp.host),
      email,
      host: hp.host,
      port: hp.port,
      passwordEnc: this.mock ? '' : safeStorage.encryptString(input.password).toString('base64'),
      // Same server: the folders Hack Club mail turns up in are still right.
      folders: before && before.host === hp.host ? before.folders : []
    }
    await this.conns.get(settings.id)?.disconnect(true)
    if (resets !== this.resets) return { ok: false, message: 'Linking was cancelled' }
    this.store.inboxes = before ? this.store.inboxes.map((i) => (i.id === before.id ? settings : i)) : [...this.store.inboxes, settings]
    await this.open(settings.id)
    return { ok: true, id: settings.id }
  }

  async unlink(id: string) {
    const conn = this.conns.get(id)
    this.conns.delete(id)
    await conn?.disconnect(true)
    this.store.inboxes = this.store.inboxes.filter((i) => i.id !== id)
    this.onStatus()
  }

  /** Unlink every inbox (the app lock's forgotten password). */
  async unlinkAll() {
    // A link still testing its password mustn't save after this.
    this.resets++
    const conns = [...this.conns.values()]
    this.conns.clear()
    await Promise.all(conns.map((c) => c.disconnect(true)))
    this.store.inboxes = []
    this.hub.messageIds.clear()
    this.onStatus()
  }

  // --- codes ---------------------------------------------------------------

  expect(accountId: string, email: string, since: number) {
    this.expecting.set(accountId, { accountId, email, since })
    for (const c of this.conns.values()) c.schedulePoll()
    if (this.mock && this.connected) {
      setTimeout(() => {
        const exp = this.expecting.get(accountId)
        if (exp && exp.since === since) this.hub.hit(accountId, '684629', `mock:${accountId}:${since}`)
      }, 1600 + Math.floor(Math.random() * 1200))
      return
    }
    for (const c of this.conns.values()) void c.check()
  }

  forget(accountId: string) {
    this.expecting.delete(accountId)
  }

  markUsed(key: string) {
    this.hub.used.add(key)
    const mid = this.hub.messageIds.get(key)
    if (mid) this.hub.used.add(`mid:${mid}`)
    this.hub.messageIds.delete(key)
  }

  // --- finding accounts ----------------------------------------------------

  /** Search the chosen inboxes (every linked one when left out) and merge the addresses. */
  async findAddresses(ids?: string[]): Promise<FindResult> {
    const linked = this.store.inboxes
    const chosen = ids ? linked.filter((i) => ids.includes(i.id)) : linked
    if (chosen.length === 0) return { ok: false, message: linked.length ? 'Choose an inbox to search' : 'Link an inbox first' }
    const found = new FoundSet()
    if (this.mock) {
      await new Promise((r) => setTimeout(r, 900))
      for (const i of chosen) mockFinds(found, linked.indexOf(i), i.email)
      return { ok: true, addresses: found.list() }
    }
    const results = await Promise.all(
      chosen.map(async (i) => {
        const conn = this.conns.get(i.id)
        const message = conn ? await conn.collect(found) : 'The inbox isn’t connected right now'
        return { email: i.email, message }
      })
    )
    const failed = results.filter((r): r is { email: string; message: string } => r.message !== null)
    if (failed.length === chosen.length) {
      return { ok: false, message: failed.length === 1 ? failed[0].message : failed.map((f) => `${f.email}: ${f.message}`).join('\n') }
    }
    return failed.length ? { ok: true, addresses: found.list(), failed } : { ok: true, addresses: found.list() }
  }

  async stop() {
    await Promise.all([...this.conns.values()].map((c) => c.disconnect()))
  }
}
