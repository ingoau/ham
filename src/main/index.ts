import { app, BrowserWindow, dialog, Menu, nativeImage, nativeTheme, net, powerMonitor, protocol, safeStorage, screen, session, shell, Tray } from 'electron'
import { join, normalize, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { IPC } from '@shared/ipc'
import { MCP_TOKEN_FILE_MINUTES, type AppState, type ApprovalWindowState, type HamEvent, type MenuCommand, type Theme, type UpdateInfo } from '@shared/types'
import { AccountService } from './accounts'
import { AuthClient } from './auth/client'
import { systemBiometrics } from './biometrics'
import { MockBackend, seedMockData } from './auth/mock'
import { DashboardManager } from './dashboard'
import { InboxService } from './inbox'
import { registerIpc } from './ipc'
import { LockService } from './lock'
import { isSafeExternalUrl } from './lockdown'
import { ApprovalWindow } from './mcp/approval-window'
import { McpService } from './mcp/server'
import { TemplateWindow } from './mcp/template-window'
import { TokenFiles } from './mcp/token-files'
import { buildMenu } from './menu'
import { RemoteService } from './remote/service'
import { cancelHiddenSlack, closeAllSlack, closeSlack, signInSlackHidden } from './slack'
import { isBackgroundWindow } from './windows'
import { cancelSlackTokenRuns } from './slack-tokens'
import { Store } from './store'
import { checkForUpdate } from './updates'

const MOCK = process.env.HAM_MOCK === '1'

// Tests and demos run with their own data folder so they never touch real accounts.
if (process.env.HAM_USER_DATA) app.setPath('userData', process.env.HAM_USER_DATA)
else if (MOCK) app.setPath('userData', join(app.getPath('appData'), 'HAM (demo)'))

app.setName('HAM')
app.setAboutPanelOptions({
  applicationName: 'HAM',
  applicationVersion: app.getVersion(),
  copyright: 'Copyright © 2026 Ingo Wolf. MIT License.',
  credits: 'Hack Club Account Manager',
  website: 'https://github.com/ingoau/ham'
})
if (process.platform === 'win32') app.setAppUserModelId('com.ingoau.ham')

// A second copy only hands over to the first (see 'second-instance') and does nothing else.
const primary = app.requestSingleInstanceLock()
if (!primary) app.quit()

// The UI is served from app://ham/ rather than file://, so packaged builds can
// turn off the file protocol's extra privileges (see electronFuses).
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } }
])
const RENDERER_DIR = join(__dirname, '../renderer')

function serveRenderer() {
  protocol.handle('app', (request) => {
    const url = new URL(request.url)
    const path = normalize(join(RENDERER_DIR, decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname)))
    if (url.host !== 'ham' || (path !== RENDERER_DIR && !path.startsWith(RENDERER_DIR + sep))) {
      return new Response('Not found', { status: 404 })
    }
    return net.fetch(pathToFileURL(path).toString())
  })
}

let mainWindow: BrowserWindow | null = null
let store: Store
let accounts: AccountService
let inbox: InboxService
let lock: LockService
let remote: RemoteService
let dashboard: DashboardManager | null = null
let update: UpdateInfo | null = null
let mcp: McpService | null = null
const tokenFiles = new TokenFiles(MCP_TOKEN_FILE_MINUTES * 60_000)
// The template sandbox page, for the MCP server's templates (see mcp/template-window.ts).
const templates = new TemplateWindow(() =>
  !app.isPackaged && process.env.ELECTRON_RENDERER_URL ? `${process.env.ELECTRON_RENDERER_URL}/sandbox/index.html` : 'app://ham/sandbox/index.html'
)
let quitting = false
let tray: Tray | null = null

const rendererUrl = (hash = '') =>
  (!app.isPackaged && process.env.ELECTRON_RENDERER_URL ? process.env.ELECTRON_RENDERER_URL : 'app://ham/index.html') + hash
// An agent's request when HAM isn't in front gets a window of its own (mcp/approval-window.ts).
// Closing it says no to what it was asking.
const approvalWindow = new ApprovalWindow(
  () => rendererUrl('#approval'),
  (dismissed) => {
    if (dismissed) for (const request of mcp?.approvals.list() ?? []) mcp?.approvals.settle(request.id, 'denied')
    broadcastState()
  }
)

function approvalState(): ApprovalWindowState {
  const pending = mcp ? mcp.approvals.list() : []
  const asked = new Set(pending.map((p) => p.accountId))
  return { pending, accounts: accounts.list().filter((a) => asked.has(a.id)), lock: lock.status() }
}

/** An agent is asking: in the main window if HAM's in front (or already showing it there), else in a window of its own. */
function showApproval() {
  if (approvalWindow.isOpen() || !BrowserWindow.getFocusedWindow()) {
    approvalWindow.open()
    broadcastState()
  } else void showMainWindow()
}

function send(event: HamEvent) {
  // While locked, the window learns nothing about the accounts.
  if (lock?.isLocked() && event.type !== 'lock') return
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(IPC.event, event)
}

/** HAM just locked: close everything that shows an account, leaving only the main window (which shows the lock screen). */
function closeAccountWindows() {
  dashboard?.closeAll()
  closeAllSlack()
  cancelSlackTokenRuns()
  mcp?.approvals.cancelAll()
  for (const w of BrowserWindow.getAllWindows()) {
    // Hidden Slack sign-ins carry on: nobody can see them, and they're never shown.
    if (w !== mainWindow && !w.isDestroyed() && !isBackgroundWindow(w)) w.destroy()
  }
}

/** How often to check for no input, to lock after the chosen time. */
const IDLE_CHECK_MS = 15_000

function state(): AppState {
  return {
    accounts: accounts.list(),
    groups: accounts.groups,
    tags: accounts.tags,
    slackFields: store.slackFields,
    info: { version: app.getVersion(), platform: process.platform, mock: MOCK },
    update: update && store.dismissedUpdate !== update.version ? update : null,
    theme: store.theme,
    view: store.view,
    inbox: inbox.status(),
    inboxes: inbox.list(),
    autoSlack: store.autoSlack,
    lock: lock.status(),
    mcp: {
      ...(mcp ? mcp.status() : { enabled: false, port: store.mcp.port, key: '', approveTokens: true, state: 'off', error: null, url: '', pending: [], recent: [] }),
      approvalWindow: approvalWindow.isOpen()
    },
    remote: remote.status()
  }
}

// Many changes can land at once (a queue tick, an import): send one update.
let broadcastQueued = false
function broadcastState() {
  if (broadcastQueued) return
  broadcastQueued = true
  setImmediate(() => {
    broadcastQueued = false
    dashboard?.prune(new Set(accounts.list().map((a) => a.id)))
    // The approval window closes once nothing's waiting; the main window hears it's gone.
    if (approvalWindow.isOpen() && !mcp?.approvals.list().length) approvalWindow.close()
    else approvalWindow.send({ type: 'approvals', state: approvalState() })
    send({ type: 'state', state: state() })
  })
}

/**
 * Windows and Linux quit when the last window closes. With a phone paired and
 * Keep running on, closing the window leaves HAM running so the phone can sync:
 * in the tray on Windows, minimised on Linux (where a tray often doesn't show).
 */
function keepsRunning(): boolean {
  if (process.platform === 'darwin' || quitting) return false
  const r = remote?.status()
  return !!r && r.enabled && r.keepRunning && r.devices.length > 0
}

function showTray() {
  if (tray || process.platform !== 'win32') return
  tray = new Tray(nativeImage.createFromPath(join(RENDERER_DIR, 'tray.png')))
  tray.setToolTip('HAM')
  const open = () => {
    if (!mainWindow) createWindow()
    else mainWindow.show()
    mainWindow?.focus()
  }
  tray.on('click', open)
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Open HAM', click: open },
      { type: 'separator' },
      { label: 'Quit HAM', click: () => app.quit() }
    ])
  )
}

/** Mock mode has no real sessions: stand-ins, so the phone has something to sync. */
function mockCookies(partition: string) {
  const expires = Math.floor(Date.now() / 1000) + 30 * 86_400
  return [
    { name: 'session_token', value: `mock-${partition}`, domain: 'auth.hackclub.com', hostOnly: true, path: '/', secure: true, httpOnly: true, expirationDate: expires, sameSite: 'lax' as const }
  ]
}

/**
 * Where the phone server keeps its key: safeStorage, or plain base64 in demo
 * mode and in dev builds run with HAM_INSECURE_STORAGE=1 (for machines without
 * a keyring; packaged builds ignore it). Null: Phone can't be turned on.
 */
function remoteCrypto() {
  if (MOCK || (!app.isPackaged && process.env.HAM_INSECURE_STORAGE === '1')) {
    return { encrypt: (t: string) => Buffer.from(t).toString('base64'), decrypt: (d: string) => Buffer.from(d, 'base64').toString() }
  }
  if (!safeStorage.isEncryptionAvailable()) return null
  return { encrypt: (t: string) => safeStorage.encryptString(t).toString('base64'), decrypt: (d: string) => safeStorage.decryptString(Buffer.from(d, 'base64')) }
}

function applyTheme(theme: Theme) {
  nativeTheme.themeSource = theme
}

function seedIfRequested() {
  if (!MOCK || process.env.HAM_MOCK_SEED !== '1' || store.accounts.length > 0) return
  const now = Date.now()
  seedMockData().forEach((s, i) => {
    store.upsert({
      id: `demo-${i + 1}`,
      email: s.email,
      localName: '',
      ...s.profile,
      status: s.signedIn ? 'signed-in' : 'signed-out',
      fresh: false,
      pinned: false,
      groupId: null,
      tagIds: [],
      expiresAt: s.expiresAt,
      addedAt: new Date(now - (3 - i) * 86_400_000).toISOString(),
      pending: null,
      slack: s.slack,
      partition: s.partition,
      attemptPath: null
    })
  })
}

function createWindow() {
  const isMac = process.platform === 'darwin'
  const saved = store.window
  const fits =
    saved?.x !== undefined &&
    saved.y !== undefined &&
    screen.getAllDisplays().some((d) => {
      const a = d.workArea
      return saved.x! >= a.x - 50 && saved.y! >= a.y - 50 && saved.x! < a.x + a.width - 100 && saved.y! < a.y + a.height - 100
    })

  mainWindow = new BrowserWindow({
    width: saved?.width ?? 1120,
    height: saved?.height ?? 740,
    x: fits ? saved!.x : undefined,
    y: fits ? saved!.y : undefined,
    minWidth: 760,
    minHeight: 520,
    show: false,
    title: 'HAM',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1c1917' : '#ffffff',
    // On macOS the traffic lights sit centred in the 40px toolbar.
    ...(isMac ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 14, y: 13 } } : { autoHideMenuBar: true }),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: true,
      // macOS's rubber-band scrolling at the ends of the grid and the panel.
      scrollBounce: isMac
    }
  })
  if (saved?.maximized) mainWindow.maximize()

  const win = mainWindow
  dashboard = new DashboardManager(win, (id) => accounts.partitionOf(id), send, MOCK)

  win.once('ready-to-show', () => win.show())
  win.on('focus', () => {
    void accounts.refreshAll()
    void lock.refreshBiometry()
  })

  const saveBounds = () => {
    if (win.isDestroyed() || win.isMinimized()) return
    const b = win.getNormalBounds()
    store.window = { x: b.x, y: b.y, width: b.width, height: b.height, maximized: win.isMaximized() }
  }
  win.on('close', (event) => {
    saveBounds()
    if (!keepsRunning()) return
    event.preventDefault()
    if (process.platform === 'win32') {
      showTray()
      win.hide()
    } else win.minimize()
  })
  // Windows shutdown or logoff: before-quit and will-quit never come, so write now.
  win.on('session-end', () => {
    saveBounds()
    store.flush()
  })

  // The app UI never navigates; links open in the system browser.
  win.webContents.on('will-navigate', (event) => event.preventDefault())
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternalUrl(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })

  void win.loadURL(rendererUrl())

  win.on('closed', () => {
    mainWindow = null
    cancelSlackTokenRuns()
    templates.close()
    // Popped-out dashboards belong to this window's manager: don't leave them orphaned.
    dashboard?.closeAll()
    dashboard = null
    // Queued sign-ins first, so none takes a slot the cancelled ones free up.
    accounts.cancelSlackSignIns()
    cancelHiddenSlack()
  })
}

/** Bring HAM's window forward, opening it if it was closed (macOS keeps running without it). */
function showMainWindow(): BrowserWindow {
  if (!mainWindow) createWindow()
  const win = mainWindow!
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
  if (process.platform === 'darwin') app.focus({ steal: true })
  return win
}

/** Open an account in the panel, once the window can hear about it. */
function showAccount(id: string) {
  const fresh = !mainWindow
  const win = showMainWindow()
  const go = () => send({ type: 'menu', command: { type: 'show-account', id } })
  // A new window has to load and subscribe first.
  if (fresh || win.webContents.isLoading()) win.webContents.once('did-finish-load', () => setTimeout(go, 500))
  else go()
}

/** Say once if the saved accounts couldn't be used as they were. */
function reportStoreProblem(win: BrowserWindow) {
  const p = store.problem
  if (!p || (p.kind === 'corrupt' && p.restored)) return
  const options =
    p.kind === 'corrupt'
      ? { title: 'Couldn’t read your accounts', message: 'Couldn’t read your accounts', detail: `Backup: ${p.backup}` }
      : p.reason === 'newer'
        ? { title: 'Saved by a newer HAM', message: 'Saved by a newer version of HAM', detail: 'Changes won’t be saved.' }
        : { title: 'Couldn’t read your accounts', message: 'Couldn’t read your accounts', detail: 'Changes won’t be saved.' }
  void dialog.showMessageBox(win, { type: 'warning', buttons: ['OK'], ...options })
}

function start() {
  app.on('second-instance', () => {
    if (!mainWindow) {
      if (app.isReady()) createWindow()
      return
    }
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.show()
    mainWindow.focus()
  })

  app.on('web-contents-created', (_event, contents) => {
    // Nothing in HAM may create <webview> tags.
    contents.on('will-attach-webview', (event) => event.preventDefault())
  })

  app.whenReady().then(async () => {
    serveRenderer()
    store = new Store()
    seedIfRequested()
    applyTheme(store.theme)
    accounts = new AccountService(
      store,
      (partition) => (MOCK ? new MockBackend(partition) : new AuthClient(partition)),
      broadcastState,
      (text, kind) => send({ type: 'toast', text, kind })
    )
    let wasConnected = false
    inbox = new InboxService(
      store,
      (accountId, code, key) => accounts.onInboxCode(accountId, code, key),
      () => {
        const connected = inbox.connected
        if (connected && !wasConnected) accounts.onInboxConnected()
        wasConnected = connected
        broadcastState()
      },
      MOCK
    )
    accounts.setInbox(inbox)
    accounts.setCloseSlack(closeSlack)
    accounts.setSlackSignIn(
      MOCK
        ? async (partition) => {
            await new Promise((r) => setTimeout(r, 900))
            MockBackend.markSlackSession(partition)
            return 'signed-in'
          }
        : (partition) => signInSlackHidden(partition)
    )
    accounts.markExpired()

    remote = new RemoteService({
      load: () => store.remote,
      save: (settings) => (store.remote = settings),
      readOnly: () => store.readOnly,
      crypto: remoteCrypto(),
      accounts: {
        find: (id) => store.find(id),
        get groups() {
          return accounts.groups
        },
        get tags() {
          return accounts.tags
        },
        setLocalName: (id, name) => accounts.setLocalName(id, name),
        setGroup: (ids, groupId) => accounts.setGroup(ids, groupId),
        setPinned: (ids, pinned) => accounts.setPinned(ids, pinned),
        setTag: (ids, tagId, on) => accounts.setTag(ids, tagId, on),
        all: () => store.accounts,
        refresh: (id) => accounts.refresh(id),
        cookies: async (partition) => (MOCK ? mockCookies(partition) : session.fromPartition(partition).cookies.get({}))
      },
      isLocked: () => lock.isLocked(),
      onChange: broadcastState
    })
    remote.setSlackFields(() => store.slackFields)

    // Touch ID's fingerprint and Windows Hello's prompt go in the window that's asking.
    lock = new LockService(store, systemBiometrics(() => approvalWindow.window ?? mainWindow), {
      onLock: () => {
        closeAccountWindows()
        remote.onLock()
      },
      onChange: () => {
        send({ type: 'lock', status: lock.status() })
        broadcastState()
      },
      // The inboxes first, so no code fills in while accounts sign out.
      forget: async () => {
        remote.forgetDevices()
        await inbox.unlinkAll()
        await accounts.signOutAll()
      }
    })
    void lock.refreshBiometry()
    powerMonitor.on('lock-screen', () => lock.lock('screen'))
    powerMonitor.on('suspend', () => lock.lock('sleep'))
    setInterval(() => lock.idleCheck(powerMonitor.getSystemIdleTime()), IDLE_CHECK_MS).unref()

    const actions = registerIpc({
      mock: MOCK,
      store,
      accounts,
      inbox,
      lock,
      get mcp() {
        return mcp!
      },
      remote,
      mainWindow: () => mainWindow,
      approvalWindow,
      approvalState,
      dashboard: () => dashboard,
      state,
      send,
      broadcastState,
      applyTheme,
      update: () => update,
      setUpdate: (u) => (update = u)
    })
    mcp = new McpService({
      version: app.getVersion(),
      settings: () => store.mcp,
      saveSettings: (s) => (store.mcp = s),
      onChange: broadcastState,
      onApprovalRequest: showApproval,
      deps: {
        accounts,
        slackFields: () => store.slackFields,
        view: () => store.view,
        isLocked: () => lock.isLocked(),
        render: (jobs) => templates.render(jobs),
        tokenFiles,
        showAccount,
        ...actions
      }
    })
    tokenFiles.sweep()
    void mcp.sync()
    buildMenu(
      (command: MenuCommand) => send({ type: 'menu', command }),
      () => mainWindow,
      () => {
        // With no password yet, Lock HAM opens Settings to set one.
        if (!lock.enabled) send({ type: 'menu', command: { type: 'open-settings' } })
        else lock.lock()
      }
    )
    createWindow()
    const first = mainWindow
    first?.once('ready-to-show', () => reportStoreProblem(first))

    void inbox.start()
    void remote.start().then(broadcastState)
    void accounts.resume()
    void accounts.refreshAll(true)
    if (!MOCK) {
      const result = await checkForUpdate()
      if (result.status === 'available') {
        update = result.update
        broadcastState()
      }
    }

    app.on('activate', () => {
      // Hidden Slack sign-in windows and Slack windows don't count.
      if (!mainWindow) createWindow()
    })
  })

  app.on('before-quit', () => {
    quitting = true
    void remote?.close()
    void mcp?.stop()
    tokenFiles.removeAll()
    templates.close()
    accounts?.stop()
    void inbox?.stop()
    store?.flush()
  })

  // Changes made while quitting (window bounds, the inbox closing) land after before-quit.
  app.on('will-quit', () => store?.flush())

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
}

if (primary) start()
