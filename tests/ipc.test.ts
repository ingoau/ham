import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'

const electron = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  showOpenDialog: vi.fn(async (): Promise<{ canceled: boolean; filePaths: string[] }> => ({ canceled: true, filePaths: [] }))
}))
vi.mock('electron', () => ({
  ipcMain: { handle: (channel: string, fn: (...args: unknown[]) => unknown) => electron.handlers.set(channel, fn) },
  app: { getPath: () => '/nonexistent', getVersion: () => '0.0.0' },
  clipboard: { writeText: vi.fn() },
  dialog: { showOpenDialog: electron.showOpenDialog },
  Menu: {},
  shell: {},
  BrowserWindow: class {},
  nativeTheme: {},
  net: {},
  session: {}
}))

const { launchSlack, closeSlack } = vi.hoisted(() => ({ launchSlack: vi.fn(), closeSlack: vi.fn(() => true) }))
vi.mock('../src/main/slack', async (original) => ({ ...(await original<typeof import('../src/main/slack')>()), launchSlack, closeSlack }))

const { bool, bounds, handlerFor, num, str, strArr } = await import('../src/main/ipc-input')
const { registerIpc } = await import('../src/main/ipc')
const { IPC } = await import('../src/shared/ipc')
const { buildExport } = await import('../src/main/account-export')
const { DEFAULT_VIEW } = await import('../src/shared/types')
const { removeTempDirs, tempFile } = await import('./main-helpers')
type IpcContext = import('../src/main/ipc').IpcContext

describe('input helpers', () => {
  it('str keeps strings, writes out numbers and drops the rest', () => {
    expect(str('a')).toBe('a')
    expect(str(3)).toBe('3')
    expect([undefined, null, {}, ['a'], true].map(str)).toEqual(['', '', '', '', ''])
  })

  it('strArr keeps the strings of a list, up to a limit', () => {
    expect(strArr(['a', 1, null, { toString: () => 'x' }, 'b'])).toEqual(['a', '1', 'b'])
    expect(strArr('a')).toEqual([])
    expect(strArr(undefined)).toEqual([])
    expect(strArr(['a', 'b', 'c'], 2)).toEqual(['a', 'b'])
  })

  it('bool is only true for true', () => {
    expect([true, 'true', 1, {}].map(bool)).toEqual([true, false, false, false])
  })

  it('num and bounds take finite numbers only', () => {
    expect(num(2.5)).toBe(2.5)
    expect([NaN, Infinity, '1', null].map(num)).toEqual([null, null, null, null])
    expect(bounds({ x: 1, y: 2, width: 3, height: 4, extra: 'x' })).toEqual({ x: 1, y: 2, width: 3, height: 4 })
    expect(bounds({ x: 1, y: 2, width: 3 })).toBeNull()
    expect(bounds({ x: 1, y: 2, width: NaN, height: 4 })).toBeNull()
    expect(bounds({ x: 1e9, y: 2, width: 3, height: 4 })).toBeNull()
    expect(bounds('0,0,1,1')).toBeNull()
  })

  it('handlerFor only finds own keys', () => {
    const handlers = { getState: () => 1 }
    expect(handlerFor(handlers, 'getState')).toBe(handlers.getState)
    expect(handlerFor(handlers, 'constructor')).toBeUndefined()
    expect(handlerFor(handlers, '__proto__')).toBeUndefined()
    expect(handlerFor(handlers, 'toString')).toBeUndefined()
    expect(handlerFor(handlers, 42)).toBeUndefined()
  })
})

describe('registerIpc', () => {
  function setup() {
    const wc = {}
    const approvalWc = {}
    const approvalWindow = { owns: (contents: unknown) => contents === approvalWc, fit: vi.fn() }
    const mcp = { approvals: { has: () => false } }
    const accounts = new Proxy({} as Record<string, ReturnType<typeof vi.fn>>, {
      get: (target, key: string) => (target[key] ??= vi.fn())
    })
    const dashboard = { popOut: vi.fn() }
    const lock = { locked: false, isLocked: () => lock.locked, status: vi.fn(() => ({ locked: lock.locked })), unlock: vi.fn(async () => ({ ok: true })), enable: vi.fn(), setIdle: vi.fn() }
    const ctx = {
      mock: true,
      store: {},
      accounts,
      inbox: {},
      lock,
      mcp,
      mainWindow: () => ({ webContents: wc }),
      approvalWindow,
      approvalState: () => ({ pending: [], lock: { locked: false } }),
      dashboard: () => dashboard,
      state: () => ({ ok: true }),
      send: vi.fn(),
      broadcastState: vi.fn(),
      applyTheme: vi.fn(),
      update: () => null,
      setUpdate: vi.fn()
    } as unknown as IpcContext
    registerIpc(ctx)
    const handle = electron.handlers.get(IPC.invoke)!
    const call = (method: unknown, ...args: unknown[]) => handle({ sender: wc }, method, ...args)
    const fromApproval = (method: unknown, ...args: unknown[]) => handle({ sender: approvalWc }, method, ...args)
    return { call, handle, fromApproval, approvalWindow, accounts, dashboard, lock }
  }

  it('answers only the lock’s own calls while HAM is locked', async () => {
    const { call, accounts, lock } = setup()
    lock.locked = true
    for (const m of ['getState', 'accounts.add', 'accounts.slackTokens', 'dashboard.popOut', 'copyText', 'lock.disable', 'lock.enable', 'settings.setTheme']) {
      expect(() => call(m, 'x')).toThrow('HAM is locked')
    }
    expect(accounts.add).not.toHaveBeenCalled()
    expect(call('lock.status')).toEqual({ locked: true })
    await call('lock.unlock', 'pw')
    expect(lock.unlock).toHaveBeenCalledWith('pw')
    lock.locked = false
    expect(call('getState')).toEqual({ ok: true })
  })

  it('doesn’t hand over an answer that arrives after HAM locked', async () => {
    const { call, accounts, lock } = setup()
    let answer: (v: unknown) => void = () => {}
    accounts.refresh.mockReturnValueOnce(new Promise((r) => (answer = r)))
    const pending = call('accounts.refresh', 'a') as Promise<unknown>
    lock.locked = true
    answer({ ok: true, account: { email: 'a@example.com' } })
    await expect(pending).rejects.toThrow('HAM is locked')
  })

  it('cleans the lock’s arguments', () => {
    const { call, lock } = setup()
    call('lock.unlock', { toString: () => 'x' })
    expect(lock.unlock).toHaveBeenCalledWith('')
    call('lock.enable', 'secret', '5')
    expect(lock.enable).toHaveBeenCalledWith('secret', -1)
    call('lock.setIdle', 5)
    expect(lock.setIdle).toHaveBeenCalledWith(5)
  })

  it('only answers the main window', () => {
    const { handle } = setup()
    expect(() => handle({ sender: {} }, 'getState')).toThrow('Unauthorized caller')
  })

  it('lets the approval window only answer a request', async () => {
    const { fromApproval, approvalWindow, accounts } = setup()
    expect(fromApproval('approval.state')).toEqual({ pending: [], lock: { locked: false } })
    fromApproval('approval.fit', 300)
    expect(approvalWindow.fit).toHaveBeenCalledWith(300)
    expect(await fromApproval('mcp.answer', 'r1', true, 'pw')).toEqual({ ok: false, message: 'This request has ended' })
    for (const m of ['getState', 'accounts.slackTokens', 'copyText', 'lock.disable', 'mcp.setApproveTokens', 'mcp.resetKey']) {
      expect(() => fromApproval(m, 'x')).toThrow('Unauthorized caller')
    }
    expect(accounts.slackTokens).not.toHaveBeenCalled()
  })

  it('rejects unknown and inherited method names', () => {
    const { call } = setup()
    expect(call('getState')).toEqual({ ok: true })
    for (const m of ['nope', 'constructor', 'hasOwnProperty', '__proto__']) expect(() => call(m)).toThrow(/Unknown method/)
  })

  it('cleans arguments before they reach the service', () => {
    const { call, accounts, dashboard } = setup()
    call('accounts.add', ['a@example.com', 5, null])
    expect(accounts.add).toHaveBeenCalledWith(['a@example.com', '5'])
    call('accounts.restart', 7)
    expect(accounts.restart).toHaveBeenCalledWith('7')
    call('accounts.refresh', { id: 'x' })
    expect(accounts.refresh).toHaveBeenCalledWith('')
    call('accounts.setPinned', 'not-a-list', 'yes')
    expect(accounts.setPinned).toHaveBeenCalledWith([], false)
    call('accounts.setGroup', ['a'], 3)
    expect(accounts.setGroup).toHaveBeenCalledWith(['a'], null)
    call('dashboard.popOut', { id: 'a' })
    expect(dashboard.popOut).toHaveBeenCalledWith('')
    call('dashboard.popOut', 'a')
    expect(dashboard.popOut).toHaveBeenCalledWith('a')
  })
})

describe('opening Slack', () => {
  type Status = 'signed-in' | 'signed-out' | 'queued' | 'waiting'
  function setup(status: Status, hasSession: boolean) {
    launchSlack.mockClear()
    closeSlack.mockClear()
    const wc = {}
    const account = { id: 'a', email: 'a@example.com', status: status as string, slack: { session: true } }
    /** What Slack and Hack Club say about their sessions. */
    const live = { slack: hasSession, hca: 'ok' }
    const accounts = {
      list: () => [account],
      partitionOf: () => 'persist:a',
      backendFor: () => ({ hasSlackSession: async () => hasSession, readProfile: async () => ({ kind: live.hca }) }),
      setSlack: vi.fn((_id: string, patch: object) => void Object.assign(account.slack, patch)),
      refreshSlack: vi.fn(async () => void (account.slack.session = live.slack)),
      markSignedOut: vi.fn()
    }
    const lock = { locked: false, isLocked: () => lock.locked }
    const send = vi.fn()
    registerIpc({ mock: false, store: {}, accounts, lock, mainWindow: () => ({ webContents: wc }), send } as unknown as IpcContext)
    const handle = electron.handlers.get(IPC.invoke)!
    const launch = () => handle({ sender: wc }, 'accounts.launchSlack', 'a') as Promise<boolean>
    /** Launch, then hand back the callbacks the window was given. */
    const opened = async () => {
      await launch()
      return launchSlack.mock.lastCall![0] as { onSignedIn(): void; onSignedOut(): Promise<void> }
    }
    return { launch, opened, account, accounts, live, lock, send }
  }
  const signInAgain = expect.objectContaining({ kind: 'error', text: 'a@example.com is signed out. Sign in again to open Slack.' })

  it.each([
    ['signed-in', true],
    ['signed-in', false],
    ['signed-out', true],
    ['queued', true]
  ] as const)('opens for a %s account (Slack session: %s)', async (status, hasSession) => {
    const { launch, send } = setup(status, hasSession)
    expect(await launch()).toBe(true)
    expect(launchSlack).toHaveBeenCalledWith(expect.objectContaining({ partition: 'persist:a', email: 'a@example.com', hasSession }))
    expect(send).not.toHaveBeenCalled()
  })

  it('says a signed-out account whose Slack session has gone needs signing in', async () => {
    const { launch, accounts, send } = setup('signed-out', false)
    expect(await launch()).toBe(false)
    expect(launchSlack).not.toHaveBeenCalled()
    expect(accounts.setSlack).toHaveBeenCalledWith('a', { session: false })
    expect(send).toHaveBeenCalledWith(signInAgain)
  })

  it('opens nothing if HAM locked meanwhile', async () => {
    const { launch, accounts, lock, send } = setup('signed-out', false)
    const pending = launch()
    lock.locked = true
    await expect(pending).rejects.toThrow('HAM is locked')
    expect(launchSlack).not.toHaveBeenCalled()
    expect(accounts.setSlack).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
  })

  it.each(['signed-out', 'waiting'] as const)('closes the window of a %s account when Slack no longer takes its cookie', async (status) => {
    const { opened, live, send } = setup(status, true)
    const window = await opened()
    window.onSignedIn()
    await new Promise((r) => setTimeout(r))
    expect(closeSlack).not.toHaveBeenCalled()
    live.slack = false
    window.onSignedIn()
    await vi.waitFor(() => expect(closeSlack).toHaveBeenCalledWith('persist:a'))
    expect(send).toHaveBeenCalledWith(signInAgain)
  })

  it('says nothing about that cookie if the window was closed already', async () => {
    const { opened, live, send } = setup('signed-out', true)
    live.slack = false
    closeSlack.mockReturnValueOnce(false)
    ;(await opened()).onSignedIn()
    await vi.waitFor(() => expect(closeSlack).toHaveBeenCalled())
    expect(send).not.toHaveBeenCalled()
  })

  it('leaves the window open for an account that can still sign in to Slack through Hack Club', async () => {
    const { opened, live, send } = setup('signed-in', true)
    live.slack = false
    ;(await opened()).onSignedIn()
    await new Promise((r) => setTimeout(r))
    expect(closeSlack).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
  })

  it('only marks the account signed out when Hack Club says so too', async () => {
    const { opened, accounts, live, send } = setup('signed-in', false)
    const window = await opened()
    // An error page, say.
    live.hca = 'unexpected'
    await window.onSignedOut()
    expect(accounts.markSignedOut).not.toHaveBeenCalled()
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'error', text: 'Couldn’t open Slack for a@example.com. Try again.' }))
    live.hca = 'signed-out'
    await window.onSignedOut()
    expect(accounts.markSignedOut).toHaveBeenCalledWith('a')
    expect(send).toHaveBeenLastCalledWith(signInAgain)
  })
})

afterAll(removeTempDirs)

describe('importing a file', () => {
  const exportFile = (emails: string[]) =>
    JSON.stringify(
      buildExport(
        { accounts: emails.map((email, i) => ({ id: `a${i}`, email, localName: '', groupId: null, tagIds: [], pinned: false }) as never), groups: [], tags: [], view: DEFAULT_VIEW },
        null
      )
    )

  function pick(text: string | null, name = 'HAM accounts.json') {
    const file = join(tempFile(), '..', name)
    if (text !== null) writeFileSync(file, text)
    electron.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [file] })
    return file
  }

  function setup() {
    const wc = {}
    const accounts = new Proxy({} as Record<string, ReturnType<typeof vi.fn>>, {
      get: (target, key: string) => (target[key] ??= vi.fn())
    })
    accounts.list.mockReturnValue([])
    accounts.importAccounts.mockReturnValue(1)
    const ctx = {
      mock: true,
      store: { groups: [], tags: [], view: DEFAULT_VIEW, pruneFilter: (v: unknown) => v },
      accounts,
      inbox: {},
      lock: { isLocked: () => false },
      mainWindow: () => ({ webContents: wc }),
      dashboard: () => null,
      state: () => ({}),
      send: vi.fn(),
      broadcastState: vi.fn()
    } as unknown as IpcContext
    registerIpc(ctx)
    const handle = electron.handlers.get(IPC.invoke)!
    return { call: (method: string, ...args: unknown[]) => handle({ sender: wc }, method, ...args) as Promise<unknown>, accounts }
  }

  it('confirms only with the token of the file just checked, once', async () => {
    const { call, accounts } = setup()
    expect(await call('accounts.importConfirm', 'anything', false)).toEqual({ ok: false, message: 'Open the file again to import it' })

    pick(exportFile(['a@example.com']))
    const preview = (await call('accounts.importFile')) as { status: string; token: string; added: number }
    expect(preview).toMatchObject({ status: 'ready', added: 1 })
    expect(await call('accounts.importConfirm', 'wrong', false)).toEqual({ ok: false, message: 'Open the file again to import it' })
    expect(accounts.importAccounts).not.toHaveBeenCalled()
    // A wrong token doesn't use up the right one.
    expect(await call('accounts.importConfirm', preview.token, false)).toEqual({ ok: true, added: 1 })
    expect(await call('accounts.importConfirm', preview.token, false)).toEqual({ ok: false, message: 'Open the file again to import it' })
    expect(accounts.importAccounts).toHaveBeenCalledTimes(1)
  })

  it('a newer check replaces the older token', async () => {
    const { call } = setup()
    pick(exportFile(['a@example.com']))
    const first = (await call('accounts.importFile')) as { token: string }
    pick(exportFile(['b@example.com']))
    const second = (await call('accounts.importFile')) as { token: string }
    expect(await call('accounts.importConfirm', first.token, false)).toMatchObject({ ok: false })
    expect(await call('accounts.importConfirm', second.token, false)).toMatchObject({ ok: true })
  })

  it('reads a file with a byte order mark', async () => {
    const { call } = setup()
    pick(`\uFEFF${exportFile(['a@example.com'])}`)
    expect(await call('accounts.importFile')).toMatchObject({ status: 'ready', added: 1 })
  })

  it.skipIf(process.platform === 'win32')('refuses a FIFO named like a JSON file instead of waiting on it forever', async () => {
    const { call } = setup()
    const fifo = pick(null, 'pipe.json')
    execFileSync('mkfifo', [fifo])
    expect(await call('accounts.importFile')).toEqual({ status: 'error', message: 'This isn’t a file HAM can read' })
  })

  it('refuses a folder', async () => {
    const { call } = setup()
    electron.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [join(tempFile(), '..')] })
    expect(await call('accounts.importFile')).toMatchObject({ status: 'error' })
  })
})

describe('inbox calls', () => {
  function setup() {
    const wc = {}
    const inbox = {
      link: vi.fn(async () => ({ ok: true, id: 'new' })),
      unlink: vi.fn(async () => undefined),
      findAddresses: vi.fn(async () => ({ ok: true, addresses: [{ email: 'a@example.com', sources: ['hca'], hasAccount: true }] }))
    }
    const broadcastState = vi.fn()
    const ctx = {
      mock: true,
      store: {},
      accounts: {},
      inbox,
      lock: { isLocked: () => false },
      mainWindow: () => ({ webContents: wc }),
      dashboard: () => null,
      state: () => ({}),
      send: vi.fn(),
      broadcastState
    } as unknown as IpcContext
    registerIpc(ctx)
    const handle = electron.handlers.get(IPC.invoke)!
    return { call: (method: string, ...args: unknown[]) => handle({ sender: wc }, method, ...args) as Promise<unknown>, inbox, broadcastState }
  }

  it('links with a known provider only', async () => {
    const { call, inbox, broadcastState } = setup()
    expect(await call('inbox.link', { email: 'me@example.com', password: 'pw', host: 'imap.example.com', provider: 'gmail' })).toEqual({ ok: true, id: 'new' })
    expect(inbox.link).toHaveBeenLastCalledWith({ email: 'me@example.com', password: 'pw', host: 'imap.example.com', provider: 'gmail' })
    await call('inbox.link', { email: 'me@example.com', password: 'pw', host: 'h', provider: 'evil' })
    expect(inbox.link).toHaveBeenLastCalledWith({ email: 'me@example.com', password: 'pw', host: 'h', provider: undefined })
    expect(broadcastState).toHaveBeenCalledTimes(2)
  })

  it('unlinks the inbox it names', async () => {
    const { call, inbox } = setup()
    await call('inbox.unlink', 'abc')
    expect(inbox.unlink).toHaveBeenCalledWith('abc')
  })

  it('searches the chosen inboxes, or every one', async () => {
    const { call, inbox } = setup()
    expect(await call('inbox.findAddresses', ['a', null, 'b'])).toMatchObject({ ok: true, addresses: [{ email: 'a@example.com' }] })
    expect(inbox.findAddresses).toHaveBeenLastCalledWith(['a', 'b'])
    await call('inbox.findAddresses')
    expect(inbox.findAddresses).toHaveBeenLastCalledWith(undefined)
    await call('inbox.findAddresses', 'a')
    expect(inbox.findAddresses).toHaveBeenLastCalledWith(undefined)
    // Inboxes that couldn't be searched still reach the dialog.
    inbox.findAddresses.mockResolvedValueOnce({ ok: true, addresses: [], failed: [{ email: 'b@example.com', message: 'Timed out' }] } as never)
    expect(await call('inbox.findAddresses')).toMatchObject({ ok: true, failed: [{ email: 'b@example.com', message: 'Timed out' }] })
  })
})
