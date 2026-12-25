// The main process side of window.ham: one handler per InvokeMethod. Only the
// app's own window may call in, and every argument is checked here.
import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { open, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app, clipboard, dialog, ipcMain, Menu, shell, type BrowserWindow, type MenuItemConstructorOptions, type WebContents } from 'electron'
import { IPC, type InvokeMethod } from '@shared/ipc'
import { INBOX_PROVIDERS, type AppState, type ApprovalWindowState, type ContextMenuItem, type ExportResult, type FindResult, type HamEvent, type ImportPreview, type ImportResult, type LockResult, type SlackProfile, type SlackTokensResult, type TagColor, type Theme, type UpdateInfo } from '@shared/types'
import { MAX_EXPORT_BYTES, buildExport, exportFileName, parseExport, planImport, viewFromImport, type ImportPlan } from './account-export'
import type { AccountService } from './accounts'
import { hcaAccountExists, mockAccountExists } from './auth/check'
import { MockBackend, mockSlackTokens } from './auth/mock'
import type { DashboardManager } from './dashboard'
import type { InboxService } from './inbox'
import { checkAccounts } from './inbox-match'
import { bool, bounds, handlerFor, num, str, strArr } from './ipc-input'
import type { LockService } from './lock'
import type { McpService } from './mcp/server'
import type { RemoteService } from './remote/service'
import { isSafeExternalUrl } from './lockdown'
import { closeSlack, launchSlack } from './slack'
import { TokensFailed, TokensSignedOut, fetchSlackTokens } from './slack-tokens'
import { withDefaults, type Store } from './store'
import { checkForUpdate } from './updates'

export interface IpcContext {
  mock: boolean
  store: Store
  accounts: AccountService
  inbox: InboxService
  lock: LockService
  mcp: McpService
  remote: RemoteService
  mainWindow(): BrowserWindow | null
  /** The window an agent's request opens when HAM isn't in front. */
  approvalWindow: { owns(contents: WebContents): boolean; fit(height: number): void }
  approvalState(): ApprovalWindowState
  dashboard(): DashboardManager | null
  state(): AppState
  send(event: HamEvent): void
  broadcastState(): void
  applyTheme(theme: Theme): void
  update(): UpdateInfo | null
  setUpdate(update: UpdateInfo): void
}

type Handler = (...args: never[]) => unknown

/** All the approval window may call: what answers a request. */
export const APPROVAL_WINDOW = new Set<InvokeMethod>(['mcp.answer', 'mcp.approveBiometric', 'lock.placeBiometric', 'lock.cancelBiometric', 'approval.state', 'approval.fit'])

/** All the window may call while HAM is locked: the lock's own calls (and its inline Touch ID's). */
export const WHILE_LOCKED = new Set<InvokeMethod>(['lock.status', 'lock.unlock', 'lock.unlockBiometric', 'lock.placeBiometric', 'lock.cancelBiometric', 'lock.reset'])

/**
 * A picked import file's text. Only regular files: a FIFO or device could block a read
 * forever. Opened non-blocking so even the open can't hang, and capped by what was read,
 * not by what stat said.
 */
export async function readImportFile(path: string): Promise<{ ok: true; text: string } | { ok: false; message: string }> {
  const tooBig = { ok: false as const, message: 'This file is too big to be a HAM accounts file' }
  let fh: Awaited<ReturnType<typeof open>> | null = null
  try {
    fh = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0))
    const info = await fh.stat()
    if (!info.isFile()) return { ok: false, message: 'This isn’t a file HAM can read' }
    if (info.size > MAX_EXPORT_BYTES) return tooBig
    const buf = Buffer.alloc(MAX_EXPORT_BYTES + 1)
    let n = 0
    while (n < buf.length) {
      const { bytesRead } = await fh.read(buf, n, buf.length - n, null)
      if (!bytesRead) break
      n += bytesRead
    }
    if (n > MAX_EXPORT_BYTES) return tooBig
    return { ok: true, text: buf.subarray(0, n).toString('utf8') }
  } catch (err) {
    return { ok: false, message: `Couldn’t read the file: ${(err as Error).message}` }
  } finally {
    await fh?.close().catch(() => {})
  }
}

/** Changes from the renderer: string values only, for at most 200 keys. */
function cleanSlackChanges(changes: unknown): SlackProfile {
  const out: SlackProfile = {}
  if (!changes || typeof changes !== 'object') return out
  for (const [k, v] of Object.entries(changes).slice(0, 200)) if (typeof v === 'string' && /^[\w.]{1,64}$/.test(k)) out[k] = v
  return out
}

export type IpcActions = ReturnType<typeof registerIpc>

export function registerIpc(ctx: IpcContext) {
  const { accounts, store, inbox, lock, mock } = ctx
  const tokenRuns = new Map<string, Promise<SlackTokensResult>>()
  /** The last checked import file, until it's confirmed. */
  let pendingImport: { token: string; plan: ImportPlan } | null = null
  const jsonFilter = [{ name: 'HAM accounts', extensions: ['json'] }]

  const handlers: Record<InvokeMethod, Handler> = {
    getState: () => ctx.state(),
    'accounts.add': (emails: unknown) => accounts.add(strArr(emails)),
    'accounts.submitCode': (id: unknown, code: unknown) => accounts.submitEmailCode(str(id), str(code)),
    'accounts.submitSecondFactor': (id: unknown, kind: unknown, code: unknown) =>
      accounts.submitSecondFactor(str(id), kind === 'backup' ? 'backup' : 'totp', str(code)),
    'accounts.restart': (id: unknown) => accounts.restart(str(id)),
    'accounts.signInAgain': (ids: unknown) => accounts.signInAgain(strArr(ids)),
    'accounts.remove': async (raw: unknown) => {
      const id = str(raw)
      ctx.dashboard()?.forget(id)
      return accounts.remove(id)
    },
    'accounts.refresh': (id: unknown) => accounts.refresh(str(id)),
    'accounts.save': (id: unknown, profile: { firstName?: unknown; lastName?: unknown; phone?: unknown } | null) =>
      accounts.save(str(id), {
        firstName: str(profile?.firstName),
        lastName: str(profile?.lastName),
        phone: str(profile?.phone)
      }),
    'accounts.saveSlack': (id: unknown, changes: unknown) => accounts.saveSlack(str(id), cleanSlackChanges(changes)),
    'accounts.launchSlack': async (raw: unknown): Promise<boolean> => {
      const id = str(raw)
      const account = accounts.list().find((a) => a.id === id)
      const partition = accounts.partitionOf(id)
      const backend = accounts.backendFor(id)
      if (!account || !partition || !backend) return false
      const hasSession = await backend.hasSlackSession()
      // HAM may have locked meanwhile.
      if (lock.isLocked()) return false
      const signedOut = () => ctx.send({ type: 'toast', text: `${account.email} is signed out. Sign in again to open Slack.`, kind: 'error' })
      // Slack opens on its own session; only signing in to it needs Hack Club's.
      if (!hasSession && account.status !== 'signed-in') {
        accounts.setSlack(id, { session: false })
        signedOut()
        return false
      }
      launchSlack({
        partition,
        email: account.email,
        hasSession,
        mock,
        onSignedIn: () => {
          if (mock) MockBackend.markSlackSession(partition)
          accounts.setSlack(id, { linked: true, session: true, keepSignedOut: false })
          void accounts.refreshSlack(id, true).then(() => {
            // Slack has ended the session behind the cookie, and it takes Hack Club's to start another.
            const now = accounts.list().find((a) => a.id === id)
            if (now?.status !== 'signed-out' || now.slack.session) return
            closeSlack(partition)
            signedOut()
          })
        },
        onSignedOut: async () => {
          if (await hcaEnded(id)) signedOut()
          else ctx.send({ type: 'toast', text: `Couldn’t open Slack for ${account.email}. Try again.`, kind: 'error' })
        }
      })
      return true
    },
    'accounts.signInSlack': (id: unknown) => accounts.signInSlack(str(id)),
    'accounts.signOutSlack': async (raw: unknown) => {
      const id = str(raw)
      const partition = accounts.partitionOf(id)
      if (!partition) return
      closeSlack(partition)
      await accounts.signOutSlack(id)
    },
    'accounts.slackTokens': (raw: unknown): Promise<SlackTokensResult> => {
      const id = str(raw)
      // One sign-in per account at a time: a second ask shares the first.
      let run = tokenRuns.get(id)
      if (!run) {
        run = slackTokens(id).finally(() => tokenRuns.delete(id))
        tokenRuns.set(id, run)
      }
      return run
    },
    'accounts.setLocalName': (id: unknown, name: unknown) => accounts.setLocalName(str(id), typeof name === 'string' ? name : ''),
    'accounts.setPinned': (ids: unknown, pinned: unknown) => accounts.setPinned(strArr(ids), bool(pinned)),
    'accounts.reorder': (ids: unknown) => accounts.reorder(strArr(ids)),
    'accounts.setGroup': (ids: unknown, groupId: unknown) => accounts.setGroup(strArr(ids), typeof groupId === 'string' ? groupId : null),
    'accounts.exportFile': async (ids: unknown): Promise<ExportResult> => {
      const file = buildExport({ accounts: accounts.list(), groups: store.groups, tags: store.tags, view: store.view }, Array.isArray(ids) ? strArr(ids) : null)
      const win = ctx.mainWindow()
      const options = { defaultPath: join(app.getPath('documents'), exportFileName()), filters: jsonFilter }
      const picked = await (win ? dialog.showSaveDialog(win, options) : dialog.showSaveDialog(options))
      // A dialog left open when HAM locked saves nothing.
      if (picked.canceled || !picked.filePath || lock.isLocked()) return { status: 'canceled' }
      try {
        await writeFile(picked.filePath, `${JSON.stringify(file, null, 2)}\n`)
        return { status: 'saved', count: file.accounts.length }
      } catch (err) {
        return { status: 'error', message: `Couldn’t save the file: ${(err as Error).message}` }
      }
    },
    'accounts.importFile': async (): Promise<ImportPreview> => {
      const win = ctx.mainWindow()
      const options = { properties: ['openFile' as const], filters: jsonFilter }
      const picked = await (win ? dialog.showOpenDialog(win, options) : dialog.showOpenDialog(options))
      const path = picked.filePaths[0]
      if (picked.canceled || !path || lock.isLocked()) return { status: 'canceled' }
      const read = await readImportFile(path)
      if (!read.ok) return { status: 'error', message: read.message }
      const parsed = parseExport(read.text)
      if (!parsed.ok) return { status: 'error', message: parsed.message }
      const plan = planImport(parsed.file, { accounts: accounts.list(), groups: store.groups, tags: store.tags })
      pendingImport = { token: randomUUID(), plan }
      return { status: 'ready', token: pendingImport.token, added: plan.fresh.length, existing: plan.existing.length, hasView: plan.view !== null }
    },
    'accounts.importConfirm': (token: unknown, applyView: unknown): ImportResult => {
      if (!pendingImport || pendingImport.token !== str(token)) return { ok: false, message: 'Open the file again to import it' }
      const { plan } = pendingImport
      pendingImport = null
      // Accounts added since the file was checked aren't added twice: the queue skips emails it has.
      const added = accounts.importAccounts(plan)
      if (bool(applyView) && plan.view) store.view = store.pruneFilter(withDefaults(viewFromImport(plan.view, store.tags, store.view)))
      ctx.broadcastState()
      return { ok: true, added }
    },
    'groups.create': (name: unknown, ids: unknown) => accounts.createGroup(str(name), strArr(ids)),
    'groups.rename': (id: unknown, name: unknown) => accounts.renameGroup(str(id), str(name)),
    'groups.remove': (id: unknown) => accounts.deleteGroup(str(id)),
    'groups.reorder': (ids: unknown) => accounts.reorderGroups(strArr(ids)),
    'accounts.setTag': (ids: unknown, tagId: unknown, on: unknown) => accounts.setTag(strArr(ids), str(tagId), bool(on)),
    'tags.create': (name: unknown, color: unknown, ids: unknown) => accounts.createTag(str(name), str(color) as TagColor, strArr(ids)),
    'tags.update': (id: unknown, patch: { name?: unknown; color?: unknown } | null) =>
      accounts.updateTag(str(id), {
        name: typeof patch?.name === 'string' ? patch.name : undefined,
        color: typeof patch?.color === 'string' ? (patch.color as TagColor) : undefined
      }),
    'tags.remove': (id: unknown) => accounts.deleteTag(str(id)),
    'tags.reorder': (ids: unknown) => accounts.reorderTags(strArr(ids)),
    'ui.contextMenu': (items: ContextMenuItem[]) =>
      new Promise<string | null>((resolve) => {
        const win = ctx.mainWindow()
        if (!win || !Array.isArray(items)) return resolve(null)
        let chosen: string | null = null
        const build = (list: ContextMenuItem[]): MenuItemConstructorOptions[] =>
          list.slice(0, 100).map((item) =>
            'id' in item
              ? {
                  label: String(item.label),
                  enabled: item.enabled !== false,
                  ...(item.checked !== undefined ? { type: 'checkbox' as const, checked: item.checked } : {}),
                  ...(item.accelerator ? { accelerator: item.accelerator, registerAccelerator: false } : {}),
                  click: () => (chosen = item.id)
                }
              : 'submenu' in item && Array.isArray(item.submenu)
                ? { label: String(item.label), submenu: build(item.submenu) }
                : { type: 'separator' as const }
          )
        const template = build(items)
        // The click handler runs before the menu's close callback.
        Menu.buildFromTemplate(template).popup({ window: win, callback: () => setImmediate(() => resolve(chosen)) })
      }),
    copyText: (text: unknown) => clipboard.writeText(str(text)),
    'settings.setTheme': (theme: unknown) => {
      if (theme !== 'system' && theme !== 'light' && theme !== 'dark') return
      store.theme = theme
      ctx.applyTheme(theme)
      ctx.broadcastState()
    },
    'settings.setView': (view: unknown) => {
      store.view = store.pruneFilter(withDefaults(view && typeof view === 'object' ? view : {}))
      ctx.broadcastState()
    },
    'settings.setAutoSlack': (on: unknown) => {
      accounts.setAutoSlack(bool(on))
      ctx.broadcastState()
    },
    'settings.checkForUpdates': async () => {
      const result = await checkForUpdate()
      if (result.status === 'available') {
        ctx.setUpdate(result.update)
        store.dismissedUpdate = undefined
        ctx.broadcastState()
      }
      return result
    },
    'inbox.link': async (input: { email?: unknown; password?: unknown; host?: unknown; provider?: unknown } | null) => {
      const provider = INBOX_PROVIDERS.find((p) => p === input?.provider)
      const result = await inbox.link({ email: str(input?.email), password: str(input?.password), host: str(input?.host), provider })
      ctx.broadcastState()
      return result
    },
    'inbox.unlink': async (id: unknown) => {
      await inbox.unlink(str(id))
      ctx.broadcastState()
    },
    'inbox.findAddresses': async (ids: unknown): Promise<FindResult> => {
      const r = await inbox.findAddresses(Array.isArray(ids) ? strArr(ids) : undefined)
      // Addresses only seen in Slack mail might not have a Hack Club account: ask HCA.
      // Keep the rest of the result (which inboxes couldn't be searched).
      return r.ok ? { ...r, addresses: await checkAccounts(r.addresses, mock ? mockAccountExists : hcaAccountExists) } : r
    },
    'dashboard.popOut': (accountId: unknown) => ctx.dashboard()?.popOut(str(accountId)),
    openExternal: async (url: unknown) => {
      if (typeof url === 'string' && isSafeExternalUrl(url)) await shell.openExternal(url)
    },
    'lock.status': () => lock.status(),
    'lock.unlock': (password: unknown) => lock.unlock(str(password)),
    'lock.unlockBiometric': (spot: unknown) => lock.unlockWithBiometrics(bounds(spot) ?? undefined),
    'lock.placeBiometric': (rawSpot: unknown) => {
      const spot = bounds(rawSpot)
      if (spot) lock.placeBiometrics(spot)
    },
    'lock.cancelBiometric': () => lock.cancelBiometrics(),
    'lock.reset': () => lock.reset(),
    'lock.lock': () => void lock.lock(),
    'lock.enable': (password: unknown, idleMinutes: unknown) => lock.enable(str(password), num(idleMinutes) ?? -1),
    'lock.changePassword': (current: unknown, next: unknown) => lock.changePassword(str(current), str(next)),
    'lock.disable': (current: unknown) => lock.disable(str(current)),
    'lock.setIdle': (minutes: unknown) => lock.setIdle(num(minutes)),
    'lock.setBiometrics': (on: unknown) => lock.setBiometrics(bool(on)),
    'mcp.setEnabled': (on: unknown) => ctx.mcp.setEnabled(bool(on)),
    'mcp.setPort': (port: unknown) => ctx.mcp.setPort(num(port) ?? -1),
    'mcp.resetKey': () => ctx.mcp.resetKey(),
    'mcp.setApproveTokens': (on: unknown) => ctx.mcp.setApproveTokens(bool(on)),
    'mcp.answer': async (raw: unknown, approve: unknown, password: unknown): Promise<LockResult> => {
      const id = str(raw)
      const { approvals } = ctx.mcp
      if (!approvals.has(id)) return { ok: false, message: 'This request has ended' }
      if (!bool(approve)) {
        approvals.settle(id, 'denied')
        return { ok: true }
      }
      // With the app lock on, approving takes its password, as unlocking does.
      const checked = await lock.confirm(str(password))
      if (checked.ok && !approvals.settle(id, 'approved')) return { ok: false, message: 'This request has ended' }
      return checked
    },
    'mcp.approveBiometric': async (raw: unknown, rawSpot: unknown): Promise<LockResult> => {
      const id = str(raw)
      const { approvals } = ctx.mcp
      if (!approvals.has(id)) return { ok: false, message: 'This request has ended' }
      const checked = await lock.confirmWithBiometrics(bounds(rawSpot) ?? undefined)
      if (checked.ok && !approvals.settle(id, 'approved')) return { ok: false, message: 'This request has ended' }
      return checked
    },
    'approval.state': () => ctx.approvalState(),
    'approval.fit': (height: unknown) => {
      const h = num(height)
      if (h !== null) ctx.approvalWindow.fit(h)
    },
    'remote.setEnabled': (on: unknown) => ctx.remote.setEnabled(bool(on)),
    'remote.setNetworks': (networks: unknown) => ctx.remote.setNetworks(networks === 'lan' ? 'lan' : 'tailscale'),
    'remote.setPort': (port: unknown) => ctx.remote.setPort(num(port) ?? -1),
    'remote.setWorksWhileLocked': (on: unknown) => ctx.remote.setWorksWhileLocked(bool(on)),
    'remote.setKeepRunning': (on: unknown) => ctx.remote.setKeepRunning(bool(on)),
    'remote.pairStart': () => ctx.remote.pairStart(),
    'remote.pairCancel': () => ctx.remote.cancelPairing(),
    'remote.pairDecide': (accept: unknown) => ctx.remote.pairDecide(bool(accept)),
    'remote.removeDevice': (id: unknown) => ctx.remote.removeDevice(str(id)),
    'remote.removeAll': () => ctx.remote.forgetDevices(),
    dismissUpdate: () => {
      const update = ctx.update()
      if (update) store.dismissedUpdate = update.version
      ctx.broadcastState()
    }
  }

  /**
   * Whether Hack Club has ended the account's session, marking it signed out if so.
   * Slack's sign-in only guesses: an error page there looks the same.
   */
  async function hcaEnded(id: string): Promise<boolean> {
    if ((await accounts.backendFor(id)?.readProfile())?.kind !== 'signed-out') return false
    accounts.markSignedOut(id)
    return true
  }

  async function slackTokens(id: string): Promise<SlackTokensResult> {
    const account = accounts.list().find((a) => a.id === id)
    const partition = accounts.partitionOf(id)
    if (!account || !partition || account.status !== 'signed-in') return { ok: false, reason: 'signed-out', message: 'Sign in again to get Slack tokens' }
    if (!account.slack.linked && !account.slack.session) return { ok: false, reason: 'failed', message: 'This account isn’t on Slack yet. Open Slack to join.' }
    if (mock) {
      await new Promise((r) => setTimeout(r, 1200))
      return { ok: true, tokens: mockSlackTokens(account.email) }
    }
    try {
      return { ok: true, tokens: await fetchSlackTokens(partition) }
    } catch (err) {
      if (err instanceof TokensSignedOut && (await hcaEnded(id))) {
        return { ok: false, reason: 'signed-out', message: `${account.email} is signed out. Sign in again to get Slack tokens.` }
      }
      return { ok: false, reason: 'failed', message: err instanceof TokensFailed ? err.message : 'Couldn’t get Slack tokens. Try again.' }
    }
  }

  ipcMain.handle(IPC.invoke, (event, method: unknown, ...args: unknown[]) => {
    // Only the app's own window may call in, and the approval window to answer a request.
    const win = ctx.mainWindow()
    const fromMain = !!win && event.sender === win.webContents
    const fromApproval = !fromMain && APPROVAL_WINDOW.has(method as InvokeMethod) && !!ctx.approvalWindow?.owns(event.sender)
    if (!fromMain && !fromApproval) throw new Error('Unauthorized caller')
    const handler = handlerFor<Handler>(handlers, method)
    if (!handler) throw new Error(`Unknown method ${String(method)}`)
    const gated = !WHILE_LOCKED.has(method as InvokeMethod)
    if (gated && lock.isLocked()) throw new Error('HAM is locked')
    const result = (handler as (...a: unknown[]) => unknown)(...args)
    // An answer that arrives after HAM locked (Slack tokens, a profile) isn't handed over.
    if (gated && result instanceof Promise) {
      return result.then((value) => {
        if (lock.isLocked()) throw new Error('HAM is locked')
        return value
      })
    }
    return result
  })

  // The MCP server runs these as HAM's own UI does.
  const run = handlers as unknown as Record<InvokeMethod, (...args: unknown[]) => unknown>
  return {
    slackTokens: (id: string) => run['accounts.slackTokens'](id) as Promise<SlackTokensResult>,
    launchSlack: (id: string) => run['accounts.launchSlack'](id) as Promise<boolean>,
    signOutSlack: async (id: string) => void (await run['accounts.signOutSlack'](id)),
    remove: (id: string) => run['accounts.remove'](id) as Promise<{ serverSignedOut: boolean; removed: boolean }>,
    openDashboard: async (id: string) => {
      if (!ctx.dashboard()) return false
      await run['dashboard.popOut'](id)
      return true
    }
  }
}
