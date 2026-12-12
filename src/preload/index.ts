// Exposes a small, typed API to the renderer. The renderer makes no network
// requests and never sees cookies, except the Slack tokens a person asks for
// with "Slack tokens": everything goes through the main process.
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { IPC, type HamApi, type InvokeMethod } from '@shared/ipc'
import type { HamEvent } from '@shared/types'

const call = <T>(method: InvokeMethod, ...args: unknown[]): Promise<T> => ipcRenderer.invoke(IPC.invoke, method, ...args)

const api: HamApi = {
  getState: () => call('getState'),
  accounts: {
    add: (emails) => call('accounts.add', emails),
    submitCode: (id, code) => call('accounts.submitCode', id, code),
    submitSecondFactor: (id, kind, code) => call('accounts.submitSecondFactor', id, kind, code),
    restart: (id) => call('accounts.restart', id),
    signInAgain: (ids) => call('accounts.signInAgain', ids),
    remove: (id) => call('accounts.remove', id),
    refresh: (id) => call('accounts.refresh', id),
    save: (id, profile) => call('accounts.save', id, profile),
    saveSlack: (id, changes) => call('accounts.saveSlack', id, changes),
    launchSlack: (id) => call('accounts.launchSlack', id),
    signInSlack: (id) => call('accounts.signInSlack', id),
    signOutSlack: (id) => call('accounts.signOutSlack', id),
    slackTokens: (id) => call('accounts.slackTokens', id),
    setLocalName: (id, name) => call('accounts.setLocalName', id, name),
    setPinned: (ids, pinned) => call('accounts.setPinned', ids, pinned),
    reorder: (ids) => call('accounts.reorder', ids),
    setGroup: (ids, groupId) => call('accounts.setGroup', ids, groupId),
    setTag: (ids, tagId, on) => call('accounts.setTag', ids, tagId, on),
    exportFile: (ids) => call('accounts.exportFile', ids),
    importFile: () => call('accounts.importFile'),
    importConfirm: (token, applyView) => call('accounts.importConfirm', token, applyView)
  },
  tags: {
    create: (name, color, ids) => call('tags.create', name, color, ids),
    update: (id, patch) => call('tags.update', id, patch),
    remove: (id) => call('tags.remove', id),
    reorder: (ids) => call('tags.reorder', ids)
  },
  groups: {
    create: (name, ids) => call('groups.create', name, ids),
    rename: (id, name) => call('groups.rename', id, name),
    remove: (id) => call('groups.remove', id),
    reorder: (ids) => call('groups.reorder', ids)
  },
  ui: {
    contextMenu: (items) => call('ui.contextMenu', items)
  },
  copyText: (text) => call('copyText', text),
  settings: {
    setTheme: (theme) => call('settings.setTheme', theme),
    setView: (view) => call('settings.setView', view),
    setAutoSlack: (on) => call('settings.setAutoSlack', on),
    checkForUpdates: () => call('settings.checkForUpdates')
  },
  inbox: {
    link: (input) => call('inbox.link', input),
    unlink: (id) => call('inbox.unlink', id),
    findAddresses: (ids) => call('inbox.findAddresses', ids)
  },
  dashboard: {
    popOut: (accountId) => call('dashboard.popOut', accountId)
  },
  lock: {
    status: () => call('lock.status'),
    unlock: (password) => call('lock.unlock', password),
    unlockBiometric: (spot) => call('lock.unlockBiometric', spot),
    placeBiometric: (spot) => call('lock.placeBiometric', spot),
    cancelBiometric: () => call('lock.cancelBiometric'),
    reset: () => call('lock.reset'),
    lock: () => call('lock.lock'),
    enable: (password, idleMinutes) => call('lock.enable', password, idleMinutes),
    changePassword: (current, next) => call('lock.changePassword', current, next),
    disable: (current) => call('lock.disable', current),
    setIdle: (minutes) => call('lock.setIdle', minutes),
    setBiometrics: (on) => call('lock.setBiometrics', on)
  },
  mcp: {
    setEnabled: (on) => call('mcp.setEnabled', on),
    setPort: (port) => call('mcp.setPort', port),
    resetKey: () => call('mcp.resetKey'),
    setApproveTokens: (on) => call('mcp.setApproveTokens', on),
    answer: (id, approve, password) => call('mcp.answer', id, approve, password),
    approveBiometric: (id, spot) => call('mcp.approveBiometric', id, spot)
  },
  approval: {
    state: () => call('approval.state'),
    fit: (height) => call('approval.fit', height)
  },
  remote: {
    setEnabled: (on) => call('remote.setEnabled', on),
    setNetworks: (networks) => call('remote.setNetworks', networks),
    setPort: (port) => call('remote.setPort', port),
    setWorksWhileLocked: (on) => call('remote.setWorksWhileLocked', on),
    setKeepRunning: (on) => call('remote.setKeepRunning', on),
    pairStart: () => call('remote.pairStart'),
    pairCancel: () => call('remote.pairCancel'),
    pairDecide: (accept) => call('remote.pairDecide', accept),
    removeDevice: (id) => call('remote.removeDevice', id),
    removeAll: () => call('remote.removeAll')
  },
  openExternal: (url) => call('openExternal', url),
  dismissUpdate: () => call('dismissUpdate'),
  onEvent: (listener) => {
    const handler = (_event: IpcRendererEvent, payload: HamEvent) => listener(payload)
    ipcRenderer.on(IPC.event, handler)
    return () => ipcRenderer.removeListener(IPC.event, handler)
  }
}

contextBridge.exposeInMainWorld('ham', api)
