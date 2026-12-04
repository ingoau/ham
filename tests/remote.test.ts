// HAM for Android's desktop side: certificates, the sync rules, and the real
// HTTPS server (pairing, auth, the lock, what a reply may contain).
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { Server, request } from 'node:https'
import type { ListenOptions } from 'node:net'
import { networkInterfaces } from 'node:os'
import { join } from 'node:path'
import { connect } from 'node:tls'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp' } }))

const { createIdentity, isValidIdentity, spkiFingerprint } = await import('../src/main/remote/certs')
const { applyOutbox, parseEdit, projectAccount, sessionCookies } = await import('../src/main/remote/sync')
const { RemoteService, allowedConnection, isTailscale } = await import('../src/main/remote/service')
const { Store } = await import('../src/main/store')
const { Organizer } = await import('../src/main/organizer')
const { account, removeTempDirs, tempFile } = await import('./main-helpers')
type RemoteSettings = import('../src/main/remote/service').RemoteSettings
type StoredAccount = import('../src/main/store').StoredAccount

const FIXTURES = join(__dirname, 'fixtures/remote')
const fixture = (name: string) => JSON.parse(readFileSync(join(FIXTURES, name), 'utf8'))

describe('certs', () => {
  it('makes a certificate that belongs to its key, with a stable pin', () => {
    const id = createIdentity()
    expect(isValidIdentity(id)).toBe(true)
    expect(spkiFingerprint(id.certPem)).toMatch(/^[\w-]{43}$/)
    expect(spkiFingerprint(id.certPem)).toBe(spkiFingerprint(id.certPem))
    const other = createIdentity()
    expect(isValidIdentity({ keyPem: other.keyPem, certPem: id.certPem })).toBe(false)
  })
})

describe('addresses', () => {
  it('knows Tailscale’s ranges', () => {
    expect(isTailscale('100.64.0.1')).toBe(true)
    expect(isTailscale('100.127.255.254')).toBe(true)
    expect(isTailscale('::ffff:100.101.102.103')).toBe(true)
    expect(isTailscale('100.128.0.1')).toBe(false)
    expect(isTailscale('192.168.1.2')).toBe(false)
    expect(isTailscale('fd7a:115c:a1e0::1')).toBe(true)
  })

  it('allows only Tailscale and loopback, at both ends, in Tailscale-only mode', () => {
    expect(allowedConnection('100.100.1.1', '100.90.2.3', 'tailscale')).toBe(true)
    expect(allowedConnection('::ffff:100.100.1.1', '::ffff:100.90.2.3', 'tailscale')).toBe(true)
    expect(allowedConnection('fd7a:115c:a1e0::1', 'fd7a:115c:a1e0::2', 'tailscale')).toBe(true)
    expect(allowedConnection('127.0.0.1', '127.0.0.1', 'tailscale')).toBe(true)
    expect(allowedConnection('::1', '::1', 'tailscale')).toBe(true)
    expect(allowedConnection('192.168.1.2', '192.168.1.3', 'tailscale')).toBe(false)
    // Arrived on the Tailscale address, but not from the tailnet (a LAN host routing to 100.x).
    expect(allowedConnection('100.100.1.1', '192.168.1.3', 'tailscale')).toBe(false)
    expect(allowedConnection('::ffff:100.100.1.1', '::ffff:192.168.1.3', 'tailscale')).toBe(false)
    expect(allowedConnection('100.100.1.1', undefined, 'tailscale')).toBe(false)
    expect(allowedConnection('192.168.1.2', '192.168.1.3', 'lan')).toBe(true)
    expect(allowedConnection(undefined, '192.168.1.3', 'lan')).toBe(false)
  })
})

describe('projectAccount', () => {
  it('keeps sign-in codes, partitions and attempts on the desktop', () => {
    const a = account('a', {
      status: 'waiting',
      pending: { startedAt: null, startsAt: null, autoCode: '123456', second: 'totp', message: null, expired: false },
      attemptPath: '/login/abc'
    })
    const p = projectAccount(a)
    const text = JSON.stringify(p)
    expect(text).not.toContain('123456')
    expect(text).not.toContain('p-a')
    expect(text).not.toContain('/login/abc')
    expect(p.status).toBe('signing-in')
    expect(projectAccount(account('b', { status: 'stuck' })).status).toBe('signing-in')
    expect(projectAccount(account('c', { status: 'signed-out' })).status).toBe('signed-out')
  })

  it('has exactly the fields in the protocol fixture', () => {
    const want = fixture('sync-reply.json').accounts[0]
    const got = projectAccount(account('a', { slack: { linked: true, id: 'U1', session: true, profile: {}, users: {}, fetchedAt: 'x' } }))
    expect(Object.keys(got).sort()).toEqual(Object.keys(want).sort())
    expect(Object.keys(got.slack).sort()).toEqual(Object.keys(want.slack).sort())
  })
})

describe('sessionCookies', () => {
  it('sends Hack Club Auth’s session_token and Slack’s cookies only', () => {
    const out = sessionCookies([
      { name: 'session_token', value: 's', domain: 'auth.hackclub.com', hostOnly: true, path: '/', secure: true, httpOnly: true, expirationDate: 1798970400.5, sameSite: 'lax' },
      { name: '_identity_vault_session_v2', value: 'rails', domain: 'auth.hackclub.com', hostOnly: true, path: '/' },
      { name: 'session_token', value: 'other', domain: 'evil.example', hostOnly: true, path: '/' },
      { name: 'd', value: 'xoxd-1', domain: '.slack.com', hostOnly: false, path: '/', secure: true, httpOnly: true, expirationDate: 1830506400, sameSite: 'no_restriction' },
      { name: 'x', value: '1', domain: 'app.slack.com', hostOnly: true, path: '/', session: true },
      { name: 'y', value: '1', domain: '.notslack.com', path: '/' }
    ])
    expect(out.map((c) => `${c.domain} ${c.name}`)).toEqual(['auth.hackclub.com session_token', '.slack.com d', 'app.slack.com x'])
    expect(out[0]).toMatchObject({ hostOnly: true, expires: 1798970400, sameSite: 'lax' })
    expect(out[1]).toMatchObject({ hostOnly: false, sameSite: 'none' })
    expect(out[2].expires).toBeNull()
  })
})

// --- outbox ------------------------------------------------------------------

function organized(accounts: StoredAccount[]) {
  const store = new Store(tempFile(), 0)
  for (const a of accounts) store.upsert(a)
  store.groups = [{ id: 'g1', name: 'Personal' }]
  store.tags = [{ id: 't1', name: 'Alt', color: 'teal' }]
  const org = new Organizer(store, () => {})
  const target = {
    find: (id: string) => store.find(id),
    get groups() {
      return store.groups
    },
    get tags() {
      return store.tags
    },
    setLocalName: (id: string, n: string) => org.setLocalName(id, n),
    setGroup: (ids: string[], g: string | null) => org.setGroup(ids, g),
    setPinned: (ids: string[], p: boolean) => org.setPinned(ids, p),
    setTag: (ids: string[], t: string, on: boolean) => org.setTag(ids, t, on)
  }
  return { store, target }
}

describe('applyOutbox', () => {
  afterEach(removeTempDirs)

  it('applies edits whose base matches, and rejects stale ones with the current value', () => {
    const { store, target } = organized([account('a', { localName: 'Work' }), account('b')])
    const r = applyOutbox(
      [
        { id: 'e1', accountId: 'a', kind: 'field', field: 'localName', base: 'Old', value: 'Phone' },
        { id: 'e2', accountId: 'b', kind: 'field', field: 'localName', base: '', value: '  Club   leads ' }
      ],
      target
    )
    expect(r.applied).toEqual(['e2'])
    expect(r.rejected).toEqual([{ id: 'e1', reason: 'changed', current: 'Work' }])
    expect(store.find('a')!.localName).toBe('Work')
    expect(store.find('b')!.localName).toBe('Club leads')
  })

  it('counts a resent edit that is already in place as applied', () => {
    const { target } = organized([account('a', { localName: 'Phone' })])
    const r = applyOutbox([{ id: 'e1', accountId: 'a', kind: 'field', field: 'localName', base: '', value: 'Phone' }], target)
    expect(r).toEqual({ applied: ['e1'], rejected: [] })
  })

  it('applies a group change and a pin in one batch, however the phone modelled the unpin', () => {
    for (const pinBase of [true, false]) {
      const { store, target } = organized([account('a', { pinned: true })])
      const r = applyOutbox(
        [
          { id: 'e1', accountId: 'a', kind: 'field', field: 'groupId', base: null, value: 'g1' },
          { id: 'e2', accountId: 'a', kind: 'field', field: 'pinned', base: pinBase, value: true }
        ],
        target
      )
      expect(r.applied).toEqual(['e1', 'e2'])
      expect(store.find('a')).toMatchObject({ groupId: 'g1', pinned: true })
    }
  })

  it('applies tag ops without a base, and rejects unknown ids', () => {
    const { store, target } = organized([account('a')])
    const r = applyOutbox(
      [
        { id: 'e1', accountId: 'a', kind: 'tag', tagId: 't1', on: true },
        { id: 'e2', accountId: 'a', kind: 'tag', tagId: 't1', on: true },
        { id: 'e3', accountId: 'a', kind: 'tag', tagId: 'nope', on: true },
        { id: 'e4', accountId: 'gone', kind: 'tag', tagId: 't1', on: true },
        { id: 'e5', accountId: 'a', kind: 'field', field: 'groupId', base: null, value: 'nope' }
      ],
      target
    )
    expect(r.applied).toEqual(['e1', 'e2'])
    expect(r.rejected.map((x) => [x.id, x.reason])).toEqual([
      ['e3', 'not-found'],
      ['e4', 'not-found'],
      ['e5', 'not-found']
    ])
    expect(store.find('a')!.tagIds).toEqual(['t1'])
  })

  it('parses the protocol fixture’s outbox and refuses malformed edits', () => {
    for (const e of fixture('sync-request.json').outbox) expect(parseEdit(e)).toEqual(e)
    expect(parseEdit({ id: 'x', accountId: 'a', kind: 'field', field: 'pinned', base: 'no', value: true })).toBeNull()
    expect(parseEdit({ id: 'x', accountId: 'a', kind: 'field', field: 'email', base: '', value: '' })).toBeNull()
    expect(parseEdit({ id: '', accountId: 'a', kind: 'tag', tagId: 't', on: true })).toBeNull()
  })
})

// --- the server --------------------------------------------------------------

interface Reply {
  status: number
  body: Record<string, unknown>
}

/** Call the server the way the phone does: pinned to the key, not the certificate's name. */
function call(port: number, pin: string, method: string, path: string, body?: unknown, token?: string): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body)
    const req = request(
      {
        host: '127.0.0.1',
        port,
        method,
        path,
        rejectUnauthorized: false,
        minVersion: 'TLSv1.3',
        headers: { 'Content-Type': 'application/json', ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) }
      },
      (res) => {
        const cert = (res.socket as import('node:tls').TLSSocket).getPeerX509Certificate()
        const der = cert?.publicKey.export({ type: 'spki', format: 'der' })
        const got = der ? createHash('sha256').update(der).digest('base64url') : ''
        if (got !== pin) return reject(new Error('pin mismatch'))
        let text = ''
        res.on('data', (c) => (text += c))
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: JSON.parse(text || '{}') }))
      }
    )
    req.on('error', reject)
    req.end(data)
  })
}

describe('RemoteService', () => {
  let settings: RemoteSettings | null
  let locked: boolean
  let store: InstanceType<typeof Store>
  let refreshed: string[]
  let readOnly: boolean
  let refresh: (id: string) => Promise<unknown>
  let service: InstanceType<typeof RemoteService>
  let changes: number

  beforeEach(async () => {
    settings = null
    locked = false
    refreshed = []
    readOnly = false
    refresh = async (id) => void refreshed.push(id)
    changes = 0
    const o = organized([
      account('a', {
        localName: 'Work',
        slack: { linked: true, id: 'U1', session: true, profile: { real_name: 'A' } },
        pending: null
      }),
      account('b', { status: 'signed-out' }),
      account('c', {
        status: 'waiting',
        pending: { startedAt: null, startsAt: null, autoCode: '654321', second: 'totp', message: null, expired: false },
        attemptPath: '/login/xyz'
      })
    ])
    store = o.store
    service = new RemoteService({
      load: () => settings,
      save: (s) => (settings = s),
      readOnly: () => readOnly,
      crypto: { encrypt: (t) => `enc:${t}`, decrypt: (d) => d.slice(4) },
      accounts: {
        ...o.target,
        get groups() {
          return o.target.groups
        },
        get tags() {
          return o.target.tags
        },
        all: () => store.accounts,
        refresh: (id) => refresh(id),
        cookies: async (partition) => [
          { name: 'session_token', value: `tok-${partition}`, domain: 'auth.hackclub.com', hostOnly: true, path: '/', secure: true, httpOnly: true, expirationDate: 1798970400 },
          { name: '_identity_vault_session_v2', value: 'rails', domain: 'auth.hackclub.com', hostOnly: true, path: '/' },
          { name: 'd', value: `xoxd-${partition}`, domain: '.slack.com', hostOnly: false, path: '/', secure: true, httpOnly: true, expirationDate: 1830506400 }
        ]
      },
      isLocked: () => locked,
      onChange: () => void changes++,
      desktopName: 'Test desktop',
      interfaces: () => ({ lo: [{ address: '127.0.0.1', netmask: '255.0.0.0', family: 'IPv4', mac: '', internal: true, cidr: null }] })
    })
    service.setSlackFields(() => [])
    // Port 0: tests listen on any free port.
    settings = { enabled: false, networks: 'lan', port: 0, worksWhileLocked: false, keepRunning: true, certPem: '', keyEnc: '', devices: [] }
    await service.setEnabled(true)
  })

  afterEach(async () => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    await service.close()
    removeTempDirs()
  })

  const port = () => service.port()!
  const pin = () => service.fingerprint()!

  function pairToken(): string {
    const start = service.pairStart()
    if (!start.ok) throw new Error(start.message)
    return new URLSearchParams(start.link.split('?')[1]).get('t')!
  }

  async function pairPhone(): Promise<string> {
    const token = pairToken()
    const reply = call(port(), pin(), 'POST', '/v1/pair', { token, deviceName: 'Pixel 8' })
    await vi.waitFor(() => expect(service.status().pairing?.confirming).toBe('Pixel 8'))
    service.pairDecide(true)
    const r = await reply
    expect(r.status).toBe(200)
    return r.body.deviceToken as string
  }

  it('stores the key encrypted and puts the pin, port and token in the pairing link', () => {
    expect(settings!.keyEnc.startsWith('enc:')).toBe(true)
    const start = service.pairStart()
    expect(start.ok).toBe(true)
    const link = (start as { link: string }).link
    expect(link.startsWith('ham-pair:1?')).toBe(true)
    const q = new URLSearchParams(link.split('?')[1])
    expect(q.get('fp')).toBe(pin())
    expect(q.get('p')).toBe(String(port()))
    expect(q.get('t')).toMatch(/^[\w-]{43}$/)
    expect(q.get('n')).toBe('Test desktop')
  })

  it('pairs once a phone shows the code and the desktop says Pair', async () => {
    const token = await pairPhone()
    expect(token).toMatch(/^[\w-]{43}$/)
    expect(settings!.devices).toHaveLength(1)
    expect(settings!.devices[0].name).toBe('Pixel 8')
    // Only the hash is kept.
    expect(JSON.stringify(settings)).not.toContain(token)
    expect(service.status().pairing).toBeNull()
  })

  it('refuses a wrong, reused or declined pairing code', async () => {
    const start = service.pairStart()
    const token = new URLSearchParams((start as { link: string }).link.split('?')[1]).get('t')!
    expect((await call(port(), pin(), 'POST', '/v1/pair', { token: 'wrong', deviceName: 'X' })).status).toBe(410)
    const reply = call(port(), pin(), 'POST', '/v1/pair', { token, deviceName: 'X' })
    await vi.waitFor(() => expect(service.status().pairing?.confirming).toBe('X'))
    service.pairDecide(false)
    expect((await reply).status).toBe(403)
    expect((await call(port(), pin(), 'POST', '/v1/pair', { token, deviceName: 'X' })).status).toBe(410)
    expect(settings!.devices).toHaveLength(0)
  })

  it('needs a device token for everything else', async () => {
    expect((await call(port(), pin(), 'GET', '/v1/ping')).status).toBe(401)
    expect((await call(port(), pin(), 'POST', '/v1/sync', { outbox: [], touched: [] }, 'made-up')).status).toBe(401)
    const token = await pairPhone()
    const ping = await call(port(), pin(), 'GET', '/v1/ping', undefined, token)
    expect(ping.body).toEqual({ v: 1, desktopName: 'Test desktop', locked: false })
  })

  it('syncs accounts and sessions, applies the outbox and refreshes touched accounts', async () => {
    const token = await pairPhone()
    const r = await call(
      port(),
      pin(),
      'POST',
      '/v1/sync',
      { outbox: [{ id: 'e1', accountId: 'b', kind: 'tag', tagId: 't1', on: true }], touched: ['a', 'nope'] },
      token
    )
    expect(r.status).toBe(200)
    expect(r.body.applied).toEqual(['e1'])
    expect(store.find('b')!.tagIds).toEqual(['t1'])
    expect(refreshed).toEqual(['a'])
    expect(r.body.locked).toBe(false)
    const sessions = r.body.sessions as Record<string, { name: string; value: string }[]>
    // Signed-in or on Slack only, and never the Rails session.
    expect(Object.keys(sessions)).toEqual(['a'])
    expect(sessions.a.map((c) => c.name)).toEqual(['session_token', 'd'])
    expect((r.body.accounts as { id: string }[]).map((a) => a.id)).toEqual(['a', 'b', 'c'])
    expect(Object.keys(r.body).sort()).toEqual(Object.keys(fixture('sync-reply.json')).sort())
    const text = JSON.stringify(r.body)
    for (const secret of ['654321', '/login/xyz', 'p-c', 'pending', 'partition', 'attemptPath', 'rails']) expect(text).not.toContain(secret)
  })

  it('waits for touched accounts’ refreshes before it replies', async () => {
    const token = await pairPhone()
    let calls = 0
    refresh = async (id) => {
      calls++
      await new Promise((r) => setTimeout(r, 50))
      store.find(id)!.firstName = 'Fresh'
    }
    const r = await call(port(), pin(), 'POST', '/v1/sync', { outbox: [], touched: ['a', 'a', 'nope'] }, token)
    expect(calls).toBe(1)
    expect((r.body.accounts as { id: string; firstName: string }[]).find((a) => a.id === 'a')!.firstName).toBe('Fresh')
  })

  it('replies after 10 seconds even if a refresh hangs', async () => {
    const token = await pairPhone()
    let called = false
    refresh = () => {
      called = true
      return new Promise(() => {})
    }
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const reply = call(port(), pin(), 'POST', '/v1/sync', { outbox: [], touched: ['a'] }, token)
    await vi.waitFor(() => expect(called).toBe(true))
    await vi.advanceTimersByTimeAsync(10_000)
    expect((await reply).status).toBe(200)
  })

  it('answers 423 while locked, unless sync while locked is on, and then sends no sessions', async () => {
    const token = await pairPhone()
    locked = true
    const before = store.find('a')!.localName
    const edit = { id: 'e1', accountId: 'a', kind: 'field', field: 'localName', base: before, value: 'Locked edit' }
    const off = await call(port(), pin(), 'POST', '/v1/sync', { outbox: [edit], touched: [] }, token)
    expect(off.status).toBe(423)
    expect(off.body).toEqual(fixture('error-locked.json'))
    expect(store.find('a')!.localName).toBe(before)

    service.setWorksWhileLocked(true)
    const on = await call(port(), pin(), 'POST', '/v1/sync', { outbox: [edit], touched: [] }, token)
    expect(on.status).toBe(200)
    expect(on.body.locked).toBe(true)
    expect(on.body.sessions).toBeUndefined()
    expect(store.find('a')!.localName).toBe('Locked edit')
  })

  it('drops a pairing whose phone disconnects while the desktop asks', async () => {
    const token = pairToken()
    const data = JSON.stringify({ token, deviceName: 'Gone' })
    const req = request({ host: '127.0.0.1', port: port(), method: 'POST', path: '/v1/pair', rejectUnauthorized: false, headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } })
    req.on('error', () => {})
    req.end(data)
    await vi.waitFor(() => expect(service.status().pairing?.confirming).toBe('Gone'))
    req.destroy()
    await vi.waitFor(() => expect(service.status().pairing).toBeNull())
    service.pairDecide(true)
    await new Promise((r) => setTimeout(r, 50))
    expect(settings!.devices).toHaveLength(0)
  })

  it('stops the code’s five minutes once a phone is asking', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const token = pairToken()
    vi.advanceTimersByTime(4 * 60_000 + 50_000)
    const reply = call(port(), pin(), 'POST', '/v1/pair', { token, deviceName: 'Late' })
    await vi.waitFor(() => expect(service.status().pairing?.confirming).toBe('Late'))
    vi.advanceTimersByTime(30_000)
    expect(service.status().pairing?.confirming).toBe('Late')
    service.pairDecide(true)
    expect((await reply).status).toBe(200)
    expect(settings!.devices).toHaveLength(1)
  })

  it('answers /v1/pair before reading the body when no pairing is open, and caps its body', async () => {
    const status = await new Promise<number>((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port: port(), method: 'POST', path: '/v1/pair', rejectUnauthorized: false, headers: { 'Content-Type': 'application/json', 'Content-Length': 1_000_000 } }, (res) => {
        resolve(res.statusCode ?? 0)
        req.destroy()
      })
      req.on('error', reject)
      // Headers only: the body never comes.
      req.flushHeaders()
    })
    expect(status).toBe(410)
    const token = pairToken()
    expect((await call(port(), pin(), 'POST', '/v1/pair', { token, deviceName: 'x'.repeat(5000) })).status).toBe(413)
    expect((service as unknown as { server: { maxConnections: number } }).server.maxConnections).toBe(32)
  })

  it('won’t pair while the store is read-only', () => {
    readOnly = true
    const start = service.pairStart()
    expect(start.ok).toBe(false)
    expect(service.status().pairing).toBeNull()
  })

  it('ends up as the last on/off asked for, however the calls overlap', async () => {
    await service.setEnabled(false)
    const listen = vi.spyOn(Server.prototype, 'listen')
    await Promise.all([service.setEnabled(true), service.setEnabled(false)])
    expect(service.status().listening).toBe(false)
    expect(service.port()).toBeNull()
    await Promise.all([service.setEnabled(true), service.setEnabled(true)])
    expect(service.status().listening).toBe(true)
    // The first was superseded before it bound: one server, not a leaked one.
    expect(listen).toHaveBeenCalledTimes(1)
    expect((await call(port(), pin(), 'GET', '/v1/ping')).status).toBe(401)
  })

  it('falls back to 0.0.0.0 where IPv6 is off', async () => {
    const real = Server.prototype.listen
    const hosts: string[] = []
    vi.spyOn(Server.prototype, 'listen').mockImplementation(function (this: InstanceType<typeof Server>, ...args: unknown[]) {
      const host = (args[0] as ListenOptions).host!
      hosts.push(host)
      if (host === '::') {
        process.nextTick(() => this.emit('error', Object.assign(new Error('IPv6 off'), { code: 'EAFNOSUPPORT' })))
        return this
      }
      return (real as (...a: unknown[]) => InstanceType<typeof Server>).apply(this, args)
    })
    await service.close()
    await service.start()
    expect(hosts).toEqual(['::', '0.0.0.0'])
    expect(service.status()).toMatchObject({ listening: true, error: null })
    expect((await call(port(), pin(), 'GET', '/v1/ping')).status).toBe(401)
  })

  it('won’t pair while locked, and a lock ends pairing', async () => {
    locked = true
    expect(service.pairStart().ok).toBe(false)
    locked = false
    const start = service.pairStart()
    expect(start.ok).toBe(true)
    service.onLock()
    expect(service.status().pairing).toBeNull()
  })

  it('cuts off a removed phone, and a reset forgets every phone', async () => {
    const token = await pairPhone()
    service.removeDevice(settings!.devices[0].id)
    expect((await call(port(), pin(), 'GET', '/v1/ping', undefined, token)).status).toBe(401)
    const second = await pairPhone()
    service.forgetDevices()
    expect((await call(port(), pin(), 'GET', '/v1/ping', undefined, second)).status).toBe(401)
  })

  it('rejects a malformed edit on its own, and applies the rest', async () => {
    const token = await pairPhone()
    const outbox = [
      { id: 'x' },
      { id: 'e1', accountId: 'b', kind: 'tag', tagId: 't1', on: true },
      { accountId: 'a', kind: 'tag', tagId: 't1', on: true },
      'junk',
      null,
      { id: 'y'.repeat(101), kind: 'tag' },
      { id: 'e2', accountId: 'a', kind: 'field', field: 'pinned', base: 'no', value: true }
    ]
    const r = await call(port(), pin(), 'POST', '/v1/sync', { outbox, touched: [] }, token)
    expect(r.status).toBe(200)
    expect(r.body.applied).toEqual(['e1'])
    expect(r.body.rejected).toEqual([
      { id: 'x', reason: 'malformed', current: null },
      { id: 'e2', reason: 'malformed', current: null }
    ])
    expect(store.find('b')!.tagIds).toEqual(['t1'])
    expect(store.find('a')!.tagIds).toEqual([])
  })

  it('looks at only the first 500 edits', async () => {
    const token = await pairPhone()
    const outbox = Array.from({ length: 501 }, (_, i) => ({ id: `e${i}`, accountId: 'a', kind: 'tag', tagId: 't1', on: i % 2 === 0 }))
    const r = await call(port(), pin(), 'POST', '/v1/sync', { outbox, touched: [] }, token)
    expect((r.body.applied as string[]).length).toBe(500)
    expect(r.body.applied).not.toContain('e500')
    expect(r.body.rejected).toEqual([])
  })

  it('rejects malformed and oversized syncs', async () => {
    const token = await pairPhone()
    expect((await call(port(), pin(), 'POST', '/v1/sync', { outbox: 'no' }, token)).status).toBe(400)
    const big = { outbox: [], touched: ['x'.repeat(1024 * 1024)] }
    expect((await call(port(), pin(), 'POST', '/v1/sync', big, token)).status).toBe(413)
    expect((await call(port(), pin(), 'GET', '/nope', undefined, token)).status).toBe(404)
  })

  it('drops connections on a network that isn’t allowed before TLS starts', async () => {
    const lan = Object.values(networkInterfaces())
      .flat()
      .find((i) => i && !i.internal && i.family === 'IPv4' && !isTailscale(i.address))
    if (!lan) return // no LAN address on this machine
    await service.setNetworks('tailscale')
    const outcome = await new Promise<string>((resolve) => {
      const s = connect({ host: lan.address, port: port(), rejectUnauthorized: false })
      s.on('secureConnect', () => {
        s.destroy()
        resolve('handshake')
      })
      s.on('error', () => resolve('dropped'))
      s.on('close', () => resolve('dropped'))
    })
    expect(outcome).toBe('dropped')
    // Loopback still works.
    expect((await call(port(), pin(), 'GET', '/v1/ping')).status).toBe(401)
  })
})
