// HAM for Android talks to this: an HTTPS server that pairs phones and syncs
// accounts and their sessions to them (docs/mobile-plan.md, docs/mobile-protocol.md).
// Off until it's turned on in Settings › Phone.
//
// Who can connect: only connections on an allowed network (Tailscale, or LAN
// too), checked on the raw socket before TLS starts. Who's answered: phones
// holding a device token from pairing, which needs the desktop unlocked and a
// click on Pair. Sessions only leave while HAM is unlocked.
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { createServer, type Server } from 'node:https'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { networkInterfaces as osInterfaces, hostname } from 'node:os'
import type { Socket } from 'node:net'
import { PAIR_SCHEME, REMOTE_DEFAULT_PORT, REMOTE_VERSION, type PairReply, type PingReply, type RemoteCookie, type RemoteErrorCode, type SyncReply } from '@shared/remote'
import type { RemoteDevice, RemoteNetworks, RemoteState } from '@shared/types'
import type { StoredAccount } from '../store'
import { createIdentity, isValidIdentity, spkiFingerprint, type Identity } from './certs'
import { MAX_OUTBOX, applyOutbox, parseEdit, projectAccount, sessionCookies, type ElectronCookie, type OutboxTarget } from './sync'

/** What's saved in the store. */
export interface RemoteSettings {
  enabled: boolean
  networks: RemoteNetworks
  port: number
  worksWhileLocked: boolean
  keepRunning: boolean
  certPem: string
  /** The certificate's key, encrypted with safeStorage, base64. */
  keyEnc: string
  devices: StoredDevice[]
}

export interface StoredDevice extends RemoteDevice {
  /** SHA-256 of the device token, base64url. */
  tokenHash: string
}

export interface RemoteDeps {
  load(): RemoteSettings | null
  save(settings: RemoteSettings): void
  /** HAM's store is read-only (saved by a newer HAM, unreadable): nothing could be kept. */
  readOnly(): boolean
  /** safeStorage, or null when this computer can't encrypt (Linux without a keyring). */
  crypto: { encrypt(text: string): string; decrypt(data: string): string } | null
  accounts: OutboxTarget & {
    all(): StoredAccount[]
    refresh(id: string): Promise<unknown>
    cookies(partition: string): Promise<ElectronCookie[]>
  }
  isLocked(): boolean
  onChange(): void
  desktopName?: string
  interfaces?: () => ReturnType<typeof osInterfaces>
}

const PAIR_CODE_MS = 5 * 60_000
const PAIR_CONFIRM_MS = 2 * 60_000
const MAX_BODY = 1024 * 1024
const SEEN_EVERY_MS = 60_000

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: RemoteErrorCode,
    message: string
  ) {
    super(message)
  }
}

// --- addresses -------------------------------------------------------------

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.')
  if (parts.length !== 4) return null
  let n = 0
  for (const p of parts) {
    const v = Number(p)
    if (!/^\d{1,3}$/.test(p) || v > 255) return null
    n = n * 256 + v
  }
  return n
}

const normalise = (ip: string) => (ip.startsWith('::ffff:') && ip.includes('.') ? ip.slice(7) : ip).toLowerCase()

/** Tailscale's ranges: 100.64.0.0/10 and fd7a:115c:a1e0::/48. */
export function isTailscale(address: string): boolean {
  const ip = normalise(address)
  const n = ipv4ToInt(ip)
  if (n !== null) return n >>> 22 === (100 * 256 + 64) >>> 6
  return ip.startsWith('fd7a:115c:a1e0:')
}

const isLoopback = (address: string) => {
  const ip = normalise(address)
  return ip === '::1' || ip.startsWith('127.')
}

/** Whether a connection that arrived on this local address may go on. */
export function allowedLocal(address: string | undefined, networks: RemoteNetworks): boolean {
  if (!address) return false
  return networks === 'lan' || isLoopback(address) || isTailscale(address)
}

// --- the service -----------------------------------------------------------

const hashToken = (token: string) => createHash('sha256').update(token).digest('base64url')

interface Pairing {
  token: string
  link: string
  expiresAt: number
  timer: NodeJS.Timeout
  confirming: { deviceName: string; decide(accept: boolean): void } | null
}

export class RemoteService {
  private server: Server | null = null
  private listening = false
  private error: string | null = null
  private pairing: Pairing | null = null
  private identity: Identity | null = null
  private sockets = new Set<Socket>()
  private refreshing = new Set<string>()
  readonly desktopName: string

  constructor(private readonly deps: RemoteDeps) {
    this.desktopName = deps.desktopName ?? hostname().replace(/\.local$/i, '')
  }

  private get settings(): RemoteSettings {
    return this.deps.load() ?? this.defaults()
  }

  private defaults(): RemoteSettings {
    return {
      enabled: false,
      // Tailscale only when it's set up here; LAN otherwise.
      networks: this.tailscaleAddresses().length ? 'tailscale' : 'lan',
      port: REMOTE_DEFAULT_PORT,
      worksWhileLocked: false,
      keepRunning: true,
      certPem: '',
      keyEnc: '',
      devices: []
    }
  }

  private update(patch: Partial<RemoteSettings>) {
    this.deps.save({ ...this.settings, ...patch })
  }

  private interfaces() {
    return (this.deps.interfaces ?? osInterfaces)()
  }

  private tailscaleAddresses(): string[] {
    return Object.values(this.interfaces())
      .flat()
      .filter((i) => i && !i.internal && i.family === 'IPv4' && isTailscale(i.address))
      .map((i) => i!.address)
  }

  /** Where a phone can reach this desktop now, best first. */
  addresses(): string[] {
    const tailscale = this.tailscaleAddresses()
    if (this.settings.networks === 'tailscale') return tailscale
    const lan = Object.values(this.interfaces())
      .flat()
      .filter((i) => i && !i.internal && i.family === 'IPv4' && !isTailscale(i.address) && !i.address.startsWith('169.254.'))
      .map((i) => i!.address)
    return [...tailscale, ...lan]
  }

  status(): RemoteState {
    const s = this.settings
    return {
      enabled: s.enabled,
      networks: s.networks,
      port: s.port,
      worksWhileLocked: s.worksWhileLocked,
      keepRunning: s.keepRunning,
      listening: this.listening,
      error: this.error,
      tailscale: this.tailscaleAddresses().length > 0,
      addresses: this.addresses(),
      devices: s.devices.map(({ id, name, pairedAt, lastSeenAt }) => ({ id, name, pairedAt, lastSeenAt })),
      pairing: this.pairing ? { link: this.pairing.link, expiresAt: new Date(this.pairing.expiresAt).toISOString(), confirming: this.pairing.confirming?.deviceName ?? null } : null
    }
  }

  // --- settings --------------------------------------------------------------

  /** Start listening if it's on (at launch). */
  async start(): Promise<void> {
    if (this.settings.enabled) await this.listen()
  }

  async setEnabled(on: boolean): Promise<void> {
    if (on) {
      if (this.deps.readOnly()) {
        this.error = 'HAM can’t save settings right now.'
        this.deps.onChange()
        return
      }
      if (!this.deps.crypto) {
        this.error = 'This computer can’t store HAM’s phone key securely.'
        this.deps.onChange()
        return
      }
      this.update({ enabled: true })
      await this.listen()
    } else {
      this.update({ enabled: false })
      await this.close()
    }
    this.deps.onChange()
  }

  async setNetworks(networks: RemoteNetworks): Promise<void> {
    this.update({ networks })
    // Connections on a network that's no longer allowed go now.
    for (const s of this.sockets) if (!allowedLocal(s.localAddress, networks)) s.destroy()
    this.deps.onChange()
  }

  async setPort(port: number): Promise<void> {
    if (!Number.isInteger(port) || port < 1024 || port > 65535) return
    this.update({ port })
    if (this.settings.enabled) await this.listen()
    this.deps.onChange()
  }

  setWorksWhileLocked(on: boolean) {
    this.update({ worksWhileLocked: on })
    this.deps.onChange()
  }

  setKeepRunning(on: boolean) {
    this.update({ keepRunning: on })
    this.deps.onChange()
  }

  removeDevice(id: string) {
    this.update({ devices: this.settings.devices.filter((d) => d.id !== id) })
    this.deps.onChange()
  }

  /** The app lock was reset: no phone stays paired. */
  forgetDevices() {
    this.cancelPairing()
    if (this.deps.load()) this.update({ devices: [] })
    this.deps.onChange()
  }

  /** HAM locked: a pairing in progress ends. */
  onLock() {
    this.cancelPairing()
  }

  // --- listening -------------------------------------------------------------

  private loadIdentity(): Identity | null {
    const crypto = this.deps.crypto
    if (!crypto) return null
    const s = this.settings
    if (s.certPem && s.keyEnc) {
      try {
        const id = { certPem: s.certPem, keyPem: crypto.decrypt(s.keyEnc) }
        if (isValidIdentity(id)) return id
      } catch {
        // Unreadable (a new keyring, say): make a new one. Paired phones will need pairing again.
      }
    }
    const id = createIdentity()
    // A new key means a new pin: phones paired with the old one can't connect anyway.
    this.update({ certPem: id.certPem, keyEnc: crypto.encrypt(id.keyPem), devices: [] })
    return id
  }

  /** The pin phones check, once listening. */
  fingerprint(): string | null {
    return this.identity ? spkiFingerprint(this.identity.certPem) : null
  }

  private async listen(): Promise<void> {
    await this.close()
    this.identity = this.loadIdentity()
    if (!this.identity) {
      this.error = 'This computer can’t store HAM’s phone key securely.'
      return
    }
    const server = createServer({ key: this.identity.keyPem, cert: this.identity.certPem, minVersion: 'TLSv1.3' }, (req, res) => void this.handle(req, res))
    server.headersTimeout = 10_000
    server.requestTimeout = 30_000
    server.keepAliveTimeout = 5_000
    // Pairing holds a request open while the desktop asks.
    server.setTimeout(PAIR_CONFIRM_MS + 15_000)
    server.on('connection', (socket: Socket) => {
      // Before TLS: nothing on a network that isn't allowed gets a handshake.
      if (!allowedLocal(socket.localAddress, this.settings.networks)) {
        socket.destroy()
        return
      }
      this.sockets.add(socket)
      socket.on('close', () => this.sockets.delete(socket))
    })
    server.on('tlsClientError', (_err, socket) => socket.destroy())
    const port = this.settings.port
    this.error = null
    try {
      await new Promise<void>((resolve, reject) => {
        const onError = (err: NodeJS.ErrnoException) => {
          server.off('listening', onListening)
          reject(err)
        }
        const onListening = () => {
          server.off('error', onError)
          resolve()
        }
        server.once('error', onError)
        server.once('listening', onListening)
        // '::' takes IPv4 too on every desktop OS HAM runs on.
        server.listen({ port, host: '::', ipv6Only: false })
      })
      this.server = server
      this.listening = true
      server.on('error', (err) => console.error('[remote] server error', err))
    } catch (err) {
      const e = err as NodeJS.ErrnoException
      this.error = e.code === 'EADDRINUSE' ? `Port ${port} is in use.` : `Couldn’t listen on port ${port}.`
      this.listening = false
    }
  }

  async close(): Promise<void> {
    this.cancelPairing()
    const server = this.server
    this.server = null
    this.listening = false
    if (!server) return
    for (const s of this.sockets) s.destroy()
    this.sockets.clear()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }

  /** The port actually listened on (tests listen on 0). */
  port(): number | null {
    const a = this.server?.address()
    return a && typeof a === 'object' ? a.port : null
  }

  // --- pairing ---------------------------------------------------------------

  /** Open pairing: a one-time code for the QR code. */
  pairStart(): { ok: true; link: string } | { ok: false; message: string } {
    if (!this.listening) return { ok: false, message: this.error ?? 'Turn on Phone first.' }
    if (this.deps.isLocked()) return { ok: false, message: 'HAM is locked.' }
    this.cancelPairing()
    const token = randomBytes(32).toString('base64url')
    const params = new URLSearchParams({
      h: this.addresses().join(','),
      p: String(this.port() ?? this.settings.port),
      fp: this.fingerprint() ?? '',
      t: token,
      n: this.desktopName
    })
    const link = `${PAIR_SCHEME}:${REMOTE_VERSION}?${params.toString().replace(/%2C/g, ',')}`
    const timer = setTimeout(() => this.cancelPairing(), PAIR_CODE_MS)
    timer.unref?.()
    this.pairing = { token, link, expiresAt: Date.now() + PAIR_CODE_MS, timer, confirming: null }
    this.deps.onChange()
    return { ok: true, link }
  }

  /** The user's answer to "Pair <device>?". */
  pairDecide(accept: boolean) {
    this.pairing?.confirming?.decide(accept)
  }

  cancelPairing() {
    const p = this.pairing
    if (!p) return
    this.pairing = null
    clearTimeout(p.timer)
    p.confirming?.decide(false)
    this.deps.onChange()
  }

  private async pair(body: unknown): Promise<PairReply> {
    const b = (body ?? {}) as { token?: unknown; deviceName?: unknown }
    const token = typeof b.token === 'string' ? b.token : ''
    const deviceName = typeof b.deviceName === 'string' ? b.deviceName.replace(/\s+/g, ' ').trim().slice(0, 60) || 'Phone' : 'Phone'
    const p = this.pairing
    if (this.deps.isLocked()) throw new HttpError(423, 'locked', 'HAM is locked on the desktop.')
    if (!p || Date.now() > p.expiresAt || !safeEqual(token, p.token)) throw new HttpError(410, 'expired', 'This pairing code has expired.')
    if (p.confirming) throw new HttpError(409, 'busy', 'Another phone is pairing.')
    const accepted = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), PAIR_CONFIRM_MS)
      p.confirming = {
        deviceName,
        decide: (accept) => {
          clearTimeout(timer)
          resolve(accept)
        }
      }
      this.deps.onChange()
    })
    // One code, one try: it's used up either way.
    if (this.pairing === p) {
      this.pairing = null
      clearTimeout(p.timer)
      this.deps.onChange()
    }
    if (!accepted || this.deps.isLocked()) throw new HttpError(403, 'declined', 'Pairing was cancelled on the desktop.')
    const deviceToken = randomBytes(32).toString('base64url')
    const now = new Date().toISOString()
    const device: StoredDevice = { id: randomUUID(), name: deviceName, pairedAt: now, lastSeenAt: now, tokenHash: hashToken(deviceToken) }
    this.update({ devices: [...this.settings.devices, device] })
    this.deps.onChange()
    return { v: REMOTE_VERSION, deviceId: device.id, deviceToken, desktopName: this.desktopName }
  }

  // --- requests --------------------------------------------------------------

  private device(req: IncomingMessage): StoredDevice {
    const auth = req.headers.authorization ?? ''
    const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : ''
    if (token) {
      const hash = hashToken(token)
      const device = this.settings.devices.find((d) => safeEqual(d.tokenHash, hash))
      if (device) return device
    }
    throw new HttpError(401, 'unpaired', 'This phone isn’t paired with HAM.')
  }

  private seen(device: StoredDevice) {
    if (Date.now() - Date.parse(device.lastSeenAt) < SEEN_EVERY_MS) return
    const lastSeenAt = new Date().toISOString()
    this.update({ devices: this.settings.devices.map((d) => (d.id === device.id ? { ...d, lastSeenAt } : d)) })
    this.deps.onChange()
  }

  private async handle(req: IncomingMessage, res: ServerResponse) {
    try {
      const path = (req.url ?? '').split('?')[0]
      const route = `${req.method} ${path}`
      if (route === 'POST /v1/pair') return send(res, 200, await this.pair(await readJson(req)))
      if (route !== 'GET /v1/ping' && route !== 'POST /v1/sync') throw new HttpError(404, 'not-found', 'Not found.')
      const device = this.device(req)
      if (route === 'GET /v1/ping') {
        this.seen(device)
        return send(res, 200, { v: REMOTE_VERSION, desktopName: this.desktopName, locked: this.deps.isLocked() } satisfies PingReply)
      }
      const body = await readJson(req)
      if (this.deps.isLocked() && !this.settings.worksWhileLocked) throw new HttpError(423, 'locked', 'HAM is locked on the desktop.')
      // Removed or unpaired while the body arrived.
      this.device(req)
      this.seen(device)
      send(res, 200, await this.sync(body))
    } catch (err) {
      if (err instanceof HttpError) return send(res, err.status, { error: { code: err.code, message: err.message } })
      console.error('[remote] request failed', err)
      send(res, 500, { error: { code: 'bad-request', message: 'Something went wrong on the desktop.' } })
    }
  }

  private async sync(body: unknown): Promise<SyncReply> {
    const b = (body ?? {}) as { outbox?: unknown; touched?: unknown }
    if (!Array.isArray(b.outbox ?? []) || !Array.isArray(b.touched ?? [])) throw new HttpError(400, 'bad-request', 'Malformed sync.')
    const raw = (b.outbox as unknown[] | undefined) ?? []
    const edits = raw.slice(0, MAX_OUTBOX).map(parseEdit)
    if (edits.some((e) => e === null)) throw new HttpError(400, 'bad-request', 'Malformed outbox edit.')
    if (this.deps.readOnly() && edits.length) throw new HttpError(503, 'unavailable', 'HAM can’t save changes right now.')
    const { applied, rejected } = applyOutbox(edits as NonNullable<(typeof edits)[number]>[], this.deps.accounts)

    // The desktop's own refresh decides what happened: a phone can't mark accounts signed out.
    const touched = ((b.touched as unknown[] | undefined) ?? []).filter((id): id is string => typeof id === 'string').slice(0, 200)
    for (const id of new Set(touched)) {
      if (!this.deps.accounts.find(id) || this.refreshing.has(id)) continue
      this.refreshing.add(id)
      void this.deps.accounts
        .refresh(id)
        .catch(() => undefined)
        .finally(() => this.refreshing.delete(id))
    }

    const all = this.deps.accounts.all()
    let sessions: Record<string, RemoteCookie[]> | undefined
    if (!this.deps.isLocked()) {
      sessions = {}
      for (const a of all) {
        if (a.status !== 'signed-in' && !a.slack.session) continue
        const cookies = sessionCookies(await this.deps.accounts.cookies(a.partition).catch(() => []))
        if (cookies.length) sessions[a.id] = cookies
      }
      // Locked while the cookies were read: they stay here.
      if (this.deps.isLocked()) sessions = undefined
    }
    return {
      v: REMOTE_VERSION,
      desktopName: this.desktopName,
      syncedAt: new Date().toISOString(),
      locked: sessions === undefined,
      applied,
      rejected,
      accounts: all.map(projectAccount),
      groups: this.deps.accounts.groups.map((g) => ({ ...g })),
      tags: this.deps.accounts.tags.map((t) => ({ ...t })),
      slackFields: this.slackFields(),
      ...(sessions ? { sessions } : {}),
      addresses: this.addresses(),
      port: this.port() ?? this.settings.port
    }
  }

  private slackFieldsSource: () => SyncReply['slackFields'] = () => []
  /** Where the Slack field list comes from (the store). */
  setSlackFields(source: () => SyncReply['slackFields']) {
    this.slackFieldsSource = source
  }
  private slackFields() {
    return this.slackFieldsSource().map((f) => ({ ...f }))
  }
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

function send(res: ServerResponse, status: number, body: unknown) {
  const text = JSON.stringify(body)
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(text), 'Cache-Control': 'no-store' })
  res.end(text)
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const declared = Number(req.headers['content-length'] ?? 0)
  if (declared > MAX_BODY) throw new HttpError(413, 'too-large', 'Request too large.')
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += (chunk as Buffer).length
    if (size > MAX_BODY) throw new HttpError(413, 'too-large', 'Request too large.')
    chunks.push(chunk as Buffer)
  }
  if (!size) return {}
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new HttpError(400, 'bad-request', 'Malformed JSON.')
  }
}
