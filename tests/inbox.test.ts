import { tmpdir } from 'node:os'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

interface Mail {
  uid: number
  envelope: { subject: string; to: { address: string }[] }
  internalDate: Date
}

const imap = vi.hoisted(() => {
  /** A stand-in for imapflow: one INBOX, mail from `mails` (or `byHost` for its server), and hooks to hold calls. */
  class FakeImap {
    static all: FakeImap[] = []
    static mails: Mail[] = []
    static byHost = new Map<string, Mail[]>()
    /** Resolves connect(); replace to hold it open. */
    static connectGate: () => Promise<void> = async () => {}
    static searchGate: () => Promise<void> = async () => {}
    /** Runs on every mailbox lock; throw to refuse a folder. */
    static lockGate: (path: string) => Promise<void> = async () => {}
    usable = true
    private listeners = new Map<string, (() => void)[]>()
    closed = false
    loggedOut = false
    constructor(readonly opts: { host: string }) {
      FakeImap.all.push(this)
    }
    private get mails() {
      return FakeImap.byHost.get(this.opts.host) ?? FakeImap.mails
    }
    on(event: string, fn: () => void) {
      this.listeners.set(event, [...(this.listeners.get(event) ?? []), fn])
      return this
    }
    emit(event: string) {
      for (const fn of this.listeners.get(event) ?? []) fn()
    }
    connect() {
      return FakeImap.connectGate()
    }
    async getMailboxLock(path: string) {
      await FakeImap.lockGate(path)
      return { release() {} }
    }
    async list() {
      return [{ path: 'INBOX', flags: new Set<string>() }]
    }
    async search() {
      await FakeImap.searchGate()
      return this.mails.map((m) => m.uid)
    }
    async *fetch(uids: number[]) {
      for (const m of this.mails) if (uids.includes(m.uid)) yield m
    }
    close() {
      if (this.closed) return
      this.closed = true
      this.usable = false
      this.emit('close')
    }
    async logout() {
      this.loggedOut = true
      this.close()
    }
  }
  return { FakeImap }
})

vi.mock('imapflow', () => ({ ImapFlow: imap.FakeImap }))
vi.mock('electron', () => ({
  app: { getPath: () => tmpdir() },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from(s),
    decryptString: (b: Buffer) => b.toString()
  }
}))

const { Store } = await import('../src/main/store')
const { InboxService } = await import('../src/main/inbox')
const { removeTempDirs, settle, tempFile } = await import('./main-helpers')
const { FakeImap } = imap

const saved = { id: 'one', provider: 'other' as const, email: 'me@example.com', host: 'imap.example.com', port: 993, passwordEnc: Buffer.from('pw').toString('base64'), folders: ['INBOX'] }
const second = { ...saved, id: 'two', email: 'me2@example.net', host: 'imap.example.net' }

function setup(linked: (typeof saved)[] = [saved], mock = false) {
  const store = new Store(tempFile())
  store.inboxes = linked.map((i) => ({ ...i, folders: [...i.folders] }))
  const onCode = vi.fn()
  const inbox = new InboxService(store, onCode, () => {}, mock)
  services.push(inbox)
  return { store, inbox, onCode }
}

const services: { stop(): Promise<void> }[] = []
const live = () => FakeImap.all.filter((c) => !c.closed)
const codeMail = (uid: number, to: string, code = '123-456'): Mail => ({
  uid,
  envelope: { subject: `${code} is your Hack Club login code`, to: [{ address: to }] },
  internalDate: new Date()
})

beforeEach(() => {
  vi.useFakeTimers()
  FakeImap.all = []
  FakeImap.mails = []
  FakeImap.byHost = new Map()
  FakeImap.connectGate = async () => {}
  FakeImap.searchGate = async () => {}
  FakeImap.lockGate = async () => {}
})
afterEach(async () => {
  for (const s of services.splice(0)) await s.stop()
  vi.useRealTimers()
})
afterAll(removeTempDirs)

describe('checking for codes', () => {
  it('finds an expected account’s code and passes it on once', async () => {
    const { inbox, onCode } = setup()
    await inbox.start()
    expect(inbox.connected).toBe(true)
    FakeImap.mails = [codeMail(1, 'a@example.com')]
    inbox.expect('acct-a', 'a@example.com', Date.now() - 1000)
    await settle(50)
    expect(onCode).toHaveBeenCalledWith('acct-a', '123456', 'one/INBOX:1')
    inbox.markUsed('one/INBOX:1')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(onCode).toHaveBeenCalledTimes(1)
  })

  it('polls while codes are expected', async () => {
    const { inbox, onCode } = setup()
    await inbox.start()
    inbox.expect('acct-a', 'a@example.com', Date.now() - 1000)
    await settle(50)
    expect(onCode).not.toHaveBeenCalled()
    FakeImap.mails = [codeMail(7, 'a@example.com', '999-000')]
    await vi.advanceTimersByTimeAsync(5_000)
    expect(onCode).toHaveBeenCalledWith('acct-a', '999000', 'one/INBOX:7')
  })
})

describe('connection', () => {
  it('reconnects after the connection drops', async () => {
    const { inbox } = setup()
    await inbox.start()
    FakeImap.all[0].close()
    expect(inbox.status().state).toBe('connecting')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(FakeImap.all).toHaveLength(2)
    expect(inbox.connected).toBe(true)
  })

  it('backs off when connecting fails', async () => {
    const { inbox } = setup()
    FakeImap.connectGate = async () => {
      throw Object.assign(new Error('nope'), { code: 'ECONNREFUSED' })
    }
    await inbox.start()
    expect(inbox.status()).toMatchObject({ state: 'error', error: "Can't connect to that IMAP server." })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(FakeImap.all).toHaveLength(2)
    // Then twice as long.
    await vi.advanceTimersByTimeAsync(5_000)
    expect(FakeImap.all).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(FakeImap.all).toHaveLength(3)
  })

  it('a check stuck on a dead connection resets it', async () => {
    const { inbox, onCode } = setup()
    await inbox.start()
    let stuck = true
    FakeImap.searchGate = () => (stuck ? new Promise(() => {}) : Promise.resolve())
    FakeImap.mails = [codeMail(1, 'a@example.com')]
    inbox.expect('acct-a', 'a@example.com', Date.now() - 1000)
    await settle(50)
    stuck = false
    await vi.advanceTimersByTimeAsync(65_000)
    expect(FakeImap.all[0].closed).toBe(true)
    // The reconnected client finds the code.
    await vi.advanceTimersByTimeAsync(10_000)
    expect(FakeImap.all.length).toBeGreaterThan(1)
    expect(onCode).toHaveBeenCalledWith('acct-a', '123456', 'one/INBOX:1')
  })
})

describe('remembered folders', () => {
  const filed = { ...saved, folders: ['Hack Club', 'INBOX'] }

  it('forgets a folder the server says is gone and watches INBOX', async () => {
    FakeImap.lockGate = async (path) => {
      if (path === 'Hack Club') throw Object.assign(new Error('Mailbox doesn’t exist'), { responseStatus: 'NO' })
    }
    const { store, inbox } = setup([filed])
    await inbox.start()
    await settle(20)
    expect(store.inboxes[0].folders).toEqual(['INBOX'])
    expect(inbox.status().state).toBe('connected')
  })

  it('keeps the folder when the connection drops while opening it', async () => {
    let drop = true
    FakeImap.lockGate = async (path) => {
      if (path === 'Hack Club' && drop) {
        drop = false
        const conn = FakeImap.all.at(-1)!
        conn.usable = false
        throw new Error('Connection closed')
      }
    }
    const { store, inbox } = setup([filed])
    await inbox.start()
    await settle(20)
    expect(store.inboxes[0].folders).toEqual(['Hack Club', 'INBOX'])
  })
})

describe('unlinking during a connect', () => {
  it('drops the late session instead of keeping it alive', async () => {
    const { store, inbox } = setup()
    let open = () => {}
    FakeImap.connectGate = () => new Promise<void>((r) => (open = r))
    const starting = inbox.start()
    await settle()
    expect(inbox.status().state).toBe('connecting')
    await inbox.unlink('one')
    open()
    await starting
    expect(store.inboxes).toEqual([])
    expect(inbox.status().state).toBe('off')
    expect(live()).toHaveLength(0)
    expect(await inbox.findAddresses()).toMatchObject({ ok: false })
    // Nor does it come back later.
    await vi.advanceTimersByTimeAsync(130_000)
    expect(FakeImap.all).toHaveLength(1)
  })

  it('relinking the same address while its first connect hangs keeps only the new session', async () => {
    const { store, inbox } = setup()
    let openFirst = () => {}
    FakeImap.connectGate = () => new Promise<void>((r) => (openFirst = r))
    const starting = inbox.start()
    await settle()
    FakeImap.connectGate = async () => {}
    // link() probes the new credentials with a client of its own first.
    expect(await inbox.link({ email: 'Me@example.com', password: 'pw2', host: 'imap.other.com' })).toEqual({ ok: true, id: 'one' })
    openFirst()
    await starting
    expect(inbox.status()).toMatchObject({ state: 'connected', email: 'me@example.com', host: 'imap.other.com:993' })
    expect(store.inboxes).toHaveLength(1)
    expect(live()).toHaveLength(1)
    expect(live()[0].opts.host).toBe('imap.other.com')
  })

  it('a connect that fails after unlinking doesn’t schedule a reconnect', async () => {
    const { inbox } = setup()
    let fail = () => {}
    FakeImap.connectGate = () => new Promise<void>((_, reject) => (fail = () => reject(new Error('late'))))
    const starting = inbox.start()
    await settle()
    await inbox.unlink('one')
    fail()
    await starting
    expect(inbox.status().state).toBe('off')
    await vi.advanceTimersByTimeAsync(130_000)
    expect(FakeImap.all).toHaveLength(1)
  })
})

describe('several inboxes', () => {
  it('links another address alongside the first, each with its own status', async () => {
    const { store, inbox } = setup()
    await inbox.start()
    const r = await inbox.link({ email: 'two@example.org', password: 'pw2', host: 'imap.fastmail.com', provider: 'fastmail' })
    expect(r).toMatchObject({ ok: true })
    const id = (r as { id: string }).id
    expect(store.inboxes.map((i) => i.email)).toEqual(['me@example.com', 'two@example.org'])
    expect(inbox.list()).toEqual([
      { id: 'one', provider: 'other', email: 'me@example.com', host: 'imap.example.com:993', state: 'connected', error: null },
      { id, provider: 'fastmail', email: 'two@example.org', host: 'imap.fastmail.com:993', state: 'connected', error: null }
    ])
    // Two sessions, plus link()'s probe, which logged out.
    expect(live()).toHaveLength(2)
    expect(inbox.status()).toEqual({ state: 'connected', email: 'me@example.com, two@example.org', host: null, error: null })
  })

  it('sums up: connected if any is, else the first error', async () => {
    FakeImap.connectGate = async () => {
      throw Object.assign(new Error('nope'), { code: 'ENOTFOUND' })
    }
    const { inbox } = setup([saved, second])
    await inbox.start()
    expect(inbox.connected).toBe(false)
    expect(inbox.status()).toMatchObject({ state: 'error', email: 'me@example.com', error: "Can't find that IMAP server." })
    FakeImap.connectGate = async () => {}
    await vi.advanceTimersByTimeAsync(5_000)
    expect(inbox.connected).toBe(true)
    expect(inbox.list().map((i) => i.state)).toEqual(['connected', 'connected'])
  })

  it('unlinks one inbox and leaves the other connected', async () => {
    const { store, inbox } = setup([saved, second])
    await inbox.start()
    await inbox.unlink('one')
    expect(store.inboxes.map((i) => i.id)).toEqual(['two'])
    expect(live().map((c) => c.opts.host)).toEqual(['imap.example.net'])
    expect(inbox.status()).toMatchObject({ state: 'connected', email: 'me2@example.net' })
    // The unlinked one stays gone.
    await vi.advanceTimersByTimeAsync(130_000)
    expect(live()).toHaveLength(1)
  })

  it('unlinkAll closes every session', async () => {
    const { store, inbox } = setup([saved, second])
    await inbox.start()
    await inbox.unlinkAll()
    expect(store.inboxes).toEqual([])
    expect(live()).toHaveLength(0)
    expect(inbox.status().state).toBe('off')
  })

  it('fills codes from whichever inbox gets the email', async () => {
    const { inbox, onCode } = setup([saved, second])
    await inbox.start()
    FakeImap.byHost.set('imap.example.com', [])
    FakeImap.byHost.set('imap.example.net', [codeMail(3, 'b@example.com', '555-111')])
    inbox.expect('acct-b', 'b@example.com', Date.now() - 1000)
    await settle(50)
    expect(onCode).toHaveBeenCalledWith('acct-b', '555111', 'two/INBOX:3')
    // Later mail in the first inbox, for another account.
    FakeImap.byHost.set('imap.example.com', [codeMail(3, 'a@example.com', '222-333')])
    inbox.expect('acct-a', 'a@example.com', Date.now() - 1000)
    await settle(50)
    expect(onCode).toHaveBeenCalledWith('acct-a', '222333', 'one/INBOX:3')
    expect(onCode).toHaveBeenCalledTimes(2)
  })

  it('passes a code found in two inboxes (a forwarded copy) on once', async () => {
    const { inbox, onCode } = setup([saved, second])
    await inbox.start()
    FakeImap.mails = [codeMail(1, 'a@example.com')]
    inbox.expect('acct-a', 'a@example.com', Date.now() - 1000)
    await settle(50)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(onCode).toHaveBeenCalledTimes(1)
  })

  it('finds addresses in the chosen inboxes and merges them', async () => {
    const { inbox } = setup([saved, second])
    await inbox.start()
    const hca = (uid: number, to: string): Mail => ({ uid, envelope: { subject: 'Welcome', to: [{ address: to }] }, internalDate: new Date() })
    FakeImap.byHost.set('imap.example.com', [hca(1, 'a@example.com'), hca(2, 'both@example.com')])
    FakeImap.byHost.set('imap.example.net', [hca(1, 'b@example.com'), hca(2, 'Both@example.com')])
    const emails = (r: Awaited<ReturnType<typeof inbox.findAddresses>>) => (r.ok ? r.addresses.map((a) => a.email) : r.message)
    expect(emails(await inbox.findAddresses())).toEqual(['a@example.com', 'b@example.com', 'both@example.com'])
    expect(emails(await inbox.findAddresses(['two']))).toEqual(['b@example.com', 'both@example.com'])
    expect(await inbox.findAddresses([])).toEqual({ ok: false, message: 'Choose an inbox to search.' })
    expect(await inbox.findAddresses(['gone'])).toMatchObject({ ok: false })
  })

  it('reports an inbox it couldn’t search, keeping the others’ finds', async () => {
    const { inbox } = setup([saved, second])
    await inbox.start()
    FakeImap.mails = [{ uid: 1, envelope: { subject: 'Hi', to: [{ address: 'a@example.com' }] }, internalDate: new Date() }]
    // The second inbox's session drops and can't come back.
    FakeImap.connectGate = async () => {
      throw Object.assign(new Error('nope'), { code: 'ECONNREFUSED' })
    }
    live().find((c) => c.opts.host === 'imap.example.net')!.close()
    await vi.advanceTimersByTimeAsync(5_000)
    const r = await inbox.findAddresses()
    expect(r).toMatchObject({ ok: true, failed: [{ email: 'me2@example.net', message: "Can't connect to that IMAP server." }] })
    expect(r.ok && r.addresses.map((a) => a.email)).toEqual(['a@example.com'])
    expect(await inbox.findAddresses(['two'])).toEqual({ ok: false, message: "Can't connect to that IMAP server." })
  })

  it('in demo mode, merges each chosen inbox’s fake finds', async () => {
    vi.useRealTimers()
    const { inbox } = setup([saved, second], true)
    await inbox.start()
    expect(inbox.list().map((i) => i.state)).toEqual(['connected', 'connected'])
    const one = await inbox.findAddresses(['one'])
    const both = await inbox.findAddresses()
    if (!one.ok || !both.ok) throw new Error('find failed')
    const emails = both.addresses.map((a) => a.email)
    expect(one.addresses.map((a) => a.email)).not.toContain('me2+hc@example.net')
    expect(emails).toContain('me2+hc@example.net')
    // An address both inboxes have is listed once.
    expect(emails.filter((e) => e === '2fa.robotics@example.com')).toHaveLength(1)
    expect(both.addresses).toHaveLength(one.addresses.length + 1)
  })
})
