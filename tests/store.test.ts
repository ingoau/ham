import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname } from 'node:path'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_VIEW } from '../src/shared/types'

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))
const { Store, withDefaults, linesToColumns, STORE_VERSION } = await import('../src/main/store')
const { account, removeTempDirs, tempFile } = await import('./main-helpers')

const read = (file: string) => JSON.parse(readFileSync(file, 'utf8'))

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})
afterAll(removeTempDirs)

describe('loading', () => {
  it('starts empty without a file, and writes nothing until something changes', () => {
    const file = tempFile()
    const store = new Store(file)
    expect(store.accounts).toEqual([])
    expect(store.problem).toBeNull()
    store.flush()
    expect(existsSync(file)).toBe(false)
    store.upsert(account('a'))
    store.flush()
    expect(read(file)).toMatchObject({ version: STORE_VERSION, accounts: [{ id: 'a' }] })
  })

  it('brings a v1 file up to date and drops rows it can’t use', () => {
    const file = tempFile()
    writeFileSync(
      file,
      JSON.stringify({
        accounts: [{ id: 'a', email: 'a@example.com', partition: 'p-a' }, { email: 'x@example.com', partition: 'p-x' }, { id: 'y', email: 'y@example.com' }, null],
        view: { line1: 'hca' },
        tags: [{ id: 't', name: 'T', color: 'nope' }, { name: 'no id' }]
      })
    )
    const store = new Store(file)
    expect(store.accounts.map((a) => a.id)).toEqual(['a'])
    expect(store.accounts[0]).toMatchObject({ status: 'signed-out', pinned: false, tagIds: [], pending: null, attemptPath: null, slack: { linked: null, session: false } })
    expect(store.view.line1).toBe('best')
    expect(store.tags).toEqual([{ id: 't', name: 'T', color: 'gray' }])
    expect(store.problem).toBeNull()
  })

  it('moves a v4 file’s single linked inbox into the list', () => {
    const file = tempFile()
    const inbox = { email: 'me@gmail.com', host: 'imap.gmail.com', port: 993, passwordEnc: 'ZW5j', folders: ['Hack Club'] }
    writeFileSync(file, JSON.stringify({ version: 4, accounts: [], inbox }))
    const store = new Store(file)
    expect(store.inboxes).toEqual([{ ...inbox, id: expect.any(String), provider: 'gmail' }])
    const id = store.inboxes[0].id
    store.inboxes = [...store.inboxes]
    store.flush()
    const saved = read(file)
    expect(saved.version).toBe(STORE_VERSION)
    expect(saved.inbox).toBeUndefined()
    // The id sticks once written.
    expect(new Store(file).inboxes.map((i) => i.id)).toEqual([id])
  })

  it('keeps saved inboxes, dropping unusable ones and repeated ids', () => {
    const file = tempFile()
    const one = { id: 'a', provider: 'fastmail', email: 'a@example.com', host: 'imap.fastmail.com', port: 993, passwordEnc: 'eA==', folders: [] }
    const inboxes = [one, { ...one, email: 'b@example.com', provider: 'nope', folders: ['X', 3] }, { id: 'c', email: 'no-host@example.com' }, null, 'junk']
    writeFileSync(file, JSON.stringify({ version: 5, accounts: [], inboxes, inbox: { ...one, id: 'old' } }))
    const store = new Store(file)
    expect(store.inboxes.map((i) => i.email)).toEqual(['a@example.com', 'b@example.com'])
    expect(store.inboxes[0]).toEqual(one)
    expect(store.inboxes[1].id).not.toBe('a')
    expect(store.inboxes[1].provider).toBe('fastmail')
    expect(store.inboxes[1].folders).toEqual(['X'])
    expect(new Store(tempFile()).inboxes).toEqual([])
  })

  it('keeps a v3 file’s own first line', () => {
    const file = tempFile()
    writeFileSync(file, JSON.stringify({ version: 3, accounts: [], view: { line1: 'hca' } }))
    expect(new Store(file).view.line1).toBe('hca')
  })

  it('shows My groups with no groups as None, and keeps My groups when there are groups', () => {
    const saved = { id: 'v1', name: 'Mine', sortBy: 'line1', sortDir: 'asc', groupBy: 'none', columns: ['name'], filter: {} }
    const byStatus = { ...saved, id: 'v2', groupBy: 'status' }
    const view = { groupBy: 'none', savedViews: [saved, byStatus] }
    const none = tempFile()
    writeFileSync(none, JSON.stringify({ version: 5, accounts: [], view }))
    const flat = new Store(none).view
    expect([flat.groupBy, ...flat.savedViews.map((s) => s.groupBy)]).toEqual(['flat', 'flat', 'status'])
    const some = tempFile()
    writeFileSync(some, JSON.stringify({ version: 5, accounts: [], groups: [{ id: 'g1', name: 'Clubs' }], view }))
    const mine = new Store(some).view
    expect([mine.groupBy, ...mine.savedViews.map((s) => s.groupBy)]).toEqual(['none', 'none', 'status'])
    expect(new Store(tempFile()).view.groupBy).toBe('flat')
  })

  it('moves the Needs attention view off its old filter, which took in Signed out', () => {
    const write = (view: object) => {
      const file = tempFile()
      writeFileSync(file, JSON.stringify({ version: 5, accounts: [], view }))
      return new Store(file).view
    }
    const old = { tags: [], tagMode: 'any', status: ['signed-out', 'attention'] }
    expect(write({ activeView: 'attention', filter: old }).filter.status).toEqual(['attention'])
    // The same statuses picked by hand on another view, or with tags, stay as they are.
    expect(write({ activeView: 'all', filter: old }).filter.status).toEqual(['signed-out', 'attention'])
    expect(write({ activeView: 'attention', filter: { ...old, tags: ['a'] } }).filter.status).toEqual(['signed-out', 'attention'])
  })

  it('runs the v6 view migrations once, so a later My groups or Signed out pick stays', () => {
    const file = tempFile()
    writeFileSync(file, JSON.stringify({ version: 6, accounts: [], view: { groupBy: 'none', activeView: 'attention', filter: { tags: [], tagMode: 'any', status: ['signed-out', 'attention'] } } }))
    const view = new Store(file).view
    expect(view.groupBy).toBe('none')
    expect(view.filter.status).toEqual(['signed-out', 'attention'])
  })

  it('fills in missing view settings', () => {
    const view = withDefaults({ filter: { tags: ['a', 3 as unknown as string], tagMode: 'bogus' as 'any', status: ['signed-in', 'nope' as 'adding'] } })
    expect(view).toMatchObject({ ...DEFAULT_VIEW, filter: { tags: ['a'], tagMode: 'any', status: ['signed-in'] } })
    expect(withDefaults({}).filter.tags).toEqual([])
  })

  it('checks the grid settings: columns start with the name, saved views and template columns are cleaned', () => {
    const view = withDefaults({
      columns: ['email', 'name', 'email', 7],
      density: 'roomy',
      panel: 'bottom',
      templateColumns: 'yes',
      tplColumns: [{ id: 't1', name: 'Line', tpl: '{{ 1 }}' }, { id: '', name: 'x', tpl: '' }, 'junk'],
      savedViews: [{ id: 'v1', name: 'Mine', sortBy: 'nope', columns: ['f:title'], filter: { status: ['attention', 'bad'] } }, { name: 'no id' }],
      activeView: 'v1'
    } as unknown as Partial<typeof DEFAULT_VIEW>)
    expect(view.columns).toEqual(['name', 'email'])
    expect(view.density).toBe('compact')
    expect(view.panel).toBe('bottom')
    // On unless turned off: a stray value doesn't turn it off.
    expect(view.templateColumns).toBe(true)
    expect(withDefaults({ templateColumns: false }).templateColumns).toBe(false)
    expect(view.tplColumns).toEqual([{ id: 't1', name: 'Line', tpl: '{{ 1 }}' }])
    expect(view.savedViews).toEqual([
      { id: 'v1', name: 'Mine', sortBy: DEFAULT_VIEW.sortBy, sortDir: 'asc', groupBy: 'flat', groupTpl: DEFAULT_VIEW.groupTpl, columns: ['name', 'f:title'], filter: { tags: [], tagMode: 'any', status: ['attention'] } }
    ])
    expect(view.activeView).toBe('v1')
    expect(withDefaults({}).columns).toEqual(DEFAULT_VIEW.columns)
  })

  it('keeps column widths and the panel size within limits', () => {
    const view = withDefaults({ colWidths: { email: 9999, name: 10, bad: 'wide' }, panelWidth: 50, panelHeight: 500.4 } as unknown as Partial<typeof DEFAULT_VIEW>)
    expect(view.colWidths).toEqual({ email: 800, name: 60 })
    expect(view.panelWidth).toBe(240)
    expect(view.panelHeight).toBe(500)
    expect(withDefaults({})).toMatchObject({ colWidths: {}, panelWidth: 360, panelHeight: 0 })
    expect(withDefaults({ panelHeight: 0 }).panelHeight).toBe(0)
  })

  it('carries a template first line over as a template column, once', () => {
    const old = { ...DEFAULT_VIEW, line1: 'tpl' as const, line1Tpl: '{{ account.email }}' }
    const v = linesToColumns(old)
    expect(v).toMatchObject({ line1: 'best', templateColumns: true, tplColumns: [{ id: 'line1', name: 'First line', tpl: '{{ account.email }}' }] })
    expect(v.columns.at(-1)).toBe('t:line1')
    expect(linesToColumns(v)).toBe(v)
    expect(linesToColumns(DEFAULT_VIEW)).toBe(DEFAULT_VIEW)
  })

  it('keeps only the named view settings, and replaces odd values', () => {
    const view = withDefaults({ sortBy: 'random', line2Tpl: 5, collapsed: { 'tpl:A': true, 'tpl:B': 'yes' }, secret: 'x' } as unknown as Partial<typeof DEFAULT_VIEW>)
    expect(view).toEqual({ ...DEFAULT_VIEW, collapsed: { 'tpl:A': true } })
  })
})

describe('an unreadable file', () => {
  it('is moved aside, and HAM starts empty and says so', () => {
    const file = tempFile()
    writeFileSync(file, '{"accounts": [')
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const store = new Store(file)
    expect(store.accounts).toEqual([])
    const p = store.problem
    expect(p).toMatchObject({ kind: 'corrupt', restored: false })
    const backup = p?.kind === 'corrupt' ? p.backup : ''
    expect(backup).toMatch(/accounts\.json\.corrupt-/)
    expect(readFileSync(backup, 'utf8')).toBe('{"accounts": [')
    // A new write can't touch the backup.
    store.upsert(account('new'))
    store.flush()
    expect(readFileSync(backup, 'utf8')).toBe('{"accounts": [')
    expect(read(file).accounts.map((a: { id: string }) => a.id)).toEqual(['new'])
  })

  it('treats JSON without an accounts list as unreadable', () => {
    const file = tempFile()
    writeFileSync(file, 'null')
    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(new Store(file).problem).toMatchObject({ kind: 'corrupt' })
  })

  it('is restored from the last write’s temp file when that’s good', () => {
    const file = tempFile()
    writeFileSync(file, 'garbage')
    writeFileSync(`${file}.tmp`, JSON.stringify({ version: 3, accounts: [account('a')] }))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const store = new Store(file)
    expect(store.accounts.map((a) => a.id)).toEqual(['a'])
    expect(store.problem).toMatchObject({ kind: 'corrupt', restored: true })
    store.flush()
    expect(read(file).accounts[0].id).toBe('a')
  })

  // chmod 000 doesn't stop reads on Windows.
  it.skipIf(process.platform === 'win32')('is left alone when it can’t be read at all, and nothing is written this session', () => {
    const file = tempFile()
    const text = JSON.stringify({ version: 3, accounts: [account('a')] })
    writeFileSync(file, text)
    chmodSync(file, 0o000)
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const store = new Store(file)
      expect(store.problem).toEqual({ kind: 'read-only', reason: 'unreadable' })
      store.upsert(account('b'))
      store.flush()
    } finally {
      chmodSync(file, 0o600)
    }
    expect(readFileSync(file, 'utf8')).toBe(text)
    expect(readdirSync(dirname(file)).filter((f) => f.includes('corrupt'))).toEqual([])
  })

  it('a missing file with a good temp file uses the temp file', () => {
    const file = tempFile()
    writeFileSync(`${file}.tmp`, JSON.stringify({ version: 3, accounts: [account('a')] }))
    const store = new Store(file)
    expect(store.accounts.map((a) => a.id)).toEqual(['a'])
    expect(store.problem).toBeNull()
  })
})

describe('a file from a newer HAM', () => {
  it('is read but never written over', () => {
    const file = tempFile()
    const text = JSON.stringify({ version: STORE_VERSION + 1, accounts: [account('a')], futureField: true })
    writeFileSync(file, text)
    const store = new Store(file)
    expect(store.accounts.map((a) => a.id)).toEqual(['a'])
    expect(store.problem).toEqual({ kind: 'read-only', reason: 'newer' })
    store.upsert(account('b'))
    store.theme = 'dark'
    store.flush()
    expect(readFileSync(file, 'utf8')).toBe(text)
  })

  it('is read-only even when it has no accounts list', () => {
    const file = tempFile()
    const text = JSON.stringify({ version: STORE_VERSION + 1, profiles: [] })
    writeFileSync(file, text)
    const store = new Store(file)
    expect(store.problem).toEqual({ kind: 'read-only', reason: 'newer' })
    store.upsert(account('b'))
    store.flush()
    expect(readFileSync(file, 'utf8')).toBe(text)
    expect(readdirSync(dirname(file)).filter((f) => f.includes('corrupt'))).toEqual([])
  })
})

describe('writing', () => {
  it('waits for a burst of changes to settle, then writes once', () => {
    vi.useFakeTimers()
    const file = tempFile()
    const store = new Store(file, 250)
    for (const id of ['a', 'b', 'c']) store.upsert(account(id))
    expect(existsSync(file)).toBe(false)
    vi.advanceTimersByTime(249)
    expect(existsSync(file)).toBe(false)
    vi.advanceTimersByTime(1)
    expect(read(file).accounts).toHaveLength(3)
    // Nothing left behind but the file itself.
    expect(readdirSync(dirname(file))).toEqual(['accounts.json'])
  })

  it('flush writes straight away (on quit) and cancels the pending write', () => {
    vi.useFakeTimers()
    const file = tempFile()
    const store = new Store(file, 250)
    store.upsert(account('a'))
    store.flush()
    expect(read(file).accounts).toHaveLength(1)
    writeFileSync(file, 'changed elsewhere')
    vi.advanceTimersByTime(1000)
    expect(readFileSync(file, 'utf8')).toBe('changed elsewhere')
  })

  it('keeps unsaved changes after a failed write and tries again', () => {
    const file = tempFile()
    const store = new Store(file)
    store.upsert(account('a'))
    // A folder where the temp file should go makes the write fail.
    mkdirSync(`${file}.tmp`)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    store.flush()
    expect(existsSync(file)).toBe(false)
    rmdirSync(`${file}.tmp`)
    store.flush()
    expect(read(file).accounts).toHaveLength(1)
  })
})
