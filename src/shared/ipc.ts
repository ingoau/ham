import type {
  AppState,
  ApprovalWindowState,
  Bounds,
  CodeResult,
  ContextMenuItem,
  ExportResult,
  FindResult,
  HamEvent,
  ImapLinkInput,
  ImportPreview,
  ImportResult,
  LockResult,
  LockStatus,
  RemoteNetworks,
  ProfileInput,
  RefreshResult,
  SaveResult,
  SlackProfile,
  SlackSaveResult,
  SlackSignInResult,
  SlackTokensResult,
  TagColor,
  Theme,
  UpdateInfo,
  ViewSettings
} from './types'

export type UpdateCheck = { status: 'available'; update: UpdateInfo } | { status: 'current' } | { status: 'unknown' }

/** The API the preload script exposes to the renderer as `window.ham`. */
export interface HamApi {
  getState(): Promise<AppState>

  accounts: {
    /** Add accounts by email. They appear straight away and sign in through the queue. */
    add(emails: string[]): Promise<{ added: string[]; existing: string[] }>
    submitCode(accountId: string, code: string): Promise<CodeResult>
    submitSecondFactor(accountId: string, kind: 'totp' | 'backup', code: string): Promise<CodeResult>
    /** Resend, try again, or sign a signed-out account in again (same partition). */
    restart(accountId: string): Promise<void>
    signInAgain(accountIds: string[]): Promise<void>
    /** Sign out (if signed in) and remove; cancels a pending sign-in. */
    remove(accountId: string): Promise<{ serverSignedOut: boolean; removed: boolean }>
    refresh(accountId: string): Promise<RefreshResult>
    save(accountId: string, profile: ProfileInput): Promise<SaveResult>
    /** Save changed Slack profile values (keyed like SlackProfile) with the account's Slack session. */
    saveSlack(accountId: string, changes: SlackProfile): Promise<SlackSaveResult>
    /** Open Slack in its own window. False if it couldn't: the account needs signing in again. */
    launchSlack(accountId: string): Promise<boolean>
    /** Sign in to Slack in a hidden window (SAML through Hack Club), which closes once Slack has signed in. */
    signInSlack(accountId: string): Promise<SlackSignInResult>
    /** Sign out of Slack only; the Hack Club session stays. */
    signOutSlack(accountId: string): Promise<void>
    /** Sign in to Slack afresh in a throwaway session and return its tokens. HAM keeps nothing. */
    slackTokens(accountId: string): Promise<SlackTokensResult>
    /** Set the name only HAM shows; empty clears it. */
    setLocalName(accountId: string, name: string): Promise<void>
    setPinned(accountIds: string[], pinned: boolean): Promise<void>
    /** Save the manual order: every account id, top to bottom. */
    reorder(accountIds: string[]): Promise<void>
    /** Move accounts into a group, or out of one with null. Also unpins them. */
    setGroup(accountIds: string[], groupId: string | null): Promise<void>
    /** Add a tag to accounts (on) or take it off them. */
    setTag(accountIds: string[], tagId: string, on: boolean): Promise<void>
    /** Save the account list (or only these accounts) to a file the person picks. No sessions or secrets. */
    exportFile(accountIds: string[] | null): Promise<ExportResult>
    /** Pick an accounts file and check it; nothing changes until importConfirm. */
    importFile(): Promise<ImportPreview>
    /** Add the checked file's new accounts (they sign in through the queue) and, optionally, its view settings. */
    importConfirm(token: string, applyView: boolean): Promise<ImportResult>
  }

  tags: {
    /** Make a tag (optionally adding it to accounts); resolves with its id. */
    create(name: string, color: TagColor, accountIds: string[]): Promise<string | null>
    update(tagId: string, patch: { name?: string; color?: TagColor }): Promise<void>
    /** Delete a tag; it comes off every account. */
    remove(tagId: string): Promise<void>
    reorder(tagIds: string[]): Promise<void>
  }

  groups: {
    /** Make a group (optionally moving accounts into it); resolves with its id. */
    create(name: string, accountIds: string[]): Promise<string | null>
    rename(groupId: string, name: string): Promise<void>
    /** Delete a group; its accounts become ungrouped. */
    remove(groupId: string): Promise<void>
    reorder(groupIds: string[]): Promise<void>
  }

  ui: {
    /** Show a native context menu; resolves with the chosen item's id, or null. */
    contextMenu(items: ContextMenuItem[]): Promise<string | null>
  }

  copyText(text: string): Promise<void>

  settings: {
    setTheme(theme: Theme): Promise<void>
    setView(view: ViewSettings): Promise<void>
    setAutoSlack(on: boolean): Promise<void>
    checkForUpdates(): Promise<UpdateCheck>
  }

  inbox: {
    /** Link another inbox, or relink one with the same address (a new password, say). */
    link(input: ImapLinkInput): Promise<{ ok: true; id: string } | { ok: false; message: string; field?: 'password' | 'host' }>
    unlink(id: string): Promise<void>
    /** Search the given linked inboxes (every connected one when left out) and merge what they find. */
    findAddresses(ids?: string[]): Promise<FindResult>
  }

  /** Hack Club Auth for an account, in its own window. */
  dashboard: {
    popOut(accountId: string): Promise<void>
  }

  /** The app lock. While HAM is locked, only status, unlock, unlockBiometric and reset answer. */
  lock: {
    status(): Promise<LockStatus>
    unlock(password: string): Promise<LockResult>
    /**
     * Ask for Touch ID or Windows Hello. A cancel comes back with an empty message. With `spot` (and
     * `LockStatus.biometryInline`), Touch ID asks inside HAM's window, its fingerprint drawn there.
     */
    unlockBiometric(spot?: Bounds): Promise<LockResult>
    /** Move the fingerprint of an inline Touch ID check (unlocking, or approving an agent's request). */
    placeBiometric(spot: Bounds): Promise<void>
    /** Stop an inline Touch ID check: its promise resolves as a cancel. */
    cancelBiometric(): Promise<void>
    /** Forgot the password: sign every account out, unlink every inbox and turn the lock off. */
    reset(): Promise<void>
    lock(): Promise<void>
    enable(password: string, idleMinutes: number): Promise<LockResult>
    changePassword(current: string, next: string): Promise<LockResult>
    disable(current: string): Promise<LockResult>
    setIdle(minutes: number): Promise<void>
    setBiometrics(on: boolean): Promise<LockResult>
  }

  /** The MCP server for agents. */
  mcp: {
    setEnabled(on: boolean): Promise<void>
    setPort(port: number): Promise<{ ok: true } | { ok: false; message: string }>
    /** A new key: agents set up with the old one stop working. */
    resetKey(): Promise<void>
    setApproveTokens(on: boolean): Promise<void>
    /** Answer a request for Slack tokens. With the app lock on, approving needs its password. */
    answer(id: string, approve: boolean, password?: string): Promise<LockResult>
    /**
     * Approve with Touch ID or Windows Hello. A cancel comes back with an empty message. With `spot`
     * (and `LockStatus.biometryInline`), Touch ID asks inside HAM's window, its fingerprint drawn there.
     */
    approveBiometric(id: string, spot?: Bounds): Promise<LockResult>
  }
  /** The window an agent's request opens when HAM isn't in front (main/mcp/approval-window.ts). */
  approval: {
    state(): Promise<ApprovalWindowState>
    /** Fit the window to its content (CSS pixels). */
    fit(height: number): Promise<void>
  }
  /** HAM for Android (Settings › Phone). */
  remote: {
    setEnabled(on: boolean): Promise<void>
    setNetworks(networks: RemoteNetworks): Promise<void>
    setPort(port: number): Promise<void>
    setWorksWhileLocked(on: boolean): Promise<void>
    setKeepRunning(on: boolean): Promise<void>
    /** Open pairing: the link for the QR code. */
    pairStart(): Promise<{ ok: true; link: string } | { ok: false; message: string }>
    pairCancel(): Promise<void>
    /** The answer to "Pair <device>?". */
    pairDecide(accept: boolean): Promise<void>
    removeDevice(id: string): Promise<void>
    /** Remove every paired phone. */
    removeAll(): Promise<void>
  }

  openExternal(url: string): Promise<void>
  dismissUpdate(): Promise<void>

  /** Subscribe to events from the main process. Returns an unsubscribe function. */
  onEvent(listener: (event: HamEvent) => void): () => void
}

export const IPC = {
  invoke: 'ham:invoke',
  event: 'ham:event'
} as const

/** A flat list of the invokable methods, used to route `ham:invoke` calls. */
export type InvokeMethod =
  | 'getState'
  | 'accounts.add'
  | 'accounts.submitCode'
  | 'accounts.submitSecondFactor'
  | 'accounts.restart'
  | 'accounts.signInAgain'
  | 'accounts.remove'
  | 'accounts.refresh'
  | 'accounts.save'
  | 'accounts.saveSlack'
  | 'accounts.launchSlack'
  | 'accounts.signInSlack'
  | 'accounts.signOutSlack'
  | 'accounts.slackTokens'
  | 'accounts.setLocalName'
  | 'accounts.setPinned'
  | 'accounts.reorder'
  | 'accounts.setGroup'
  | 'accounts.exportFile'
  | 'accounts.importFile'
  | 'accounts.importConfirm'
  | 'groups.create'
  | 'groups.rename'
  | 'groups.remove'
  | 'groups.reorder'
  | 'accounts.setTag'
  | 'tags.create'
  | 'tags.update'
  | 'tags.remove'
  | 'tags.reorder'
  | 'ui.contextMenu'
  | 'copyText'
  | 'settings.setTheme'
  | 'settings.setView'
  | 'settings.setAutoSlack'
  | 'settings.checkForUpdates'
  | 'inbox.link'
  | 'inbox.unlink'
  | 'inbox.findAddresses'
  | 'dashboard.popOut'
  | 'lock.status'
  | 'lock.unlock'
  | 'lock.unlockBiometric'
  | 'lock.placeBiometric'
  | 'lock.cancelBiometric'
  | 'lock.reset'
  | 'lock.lock'
  | 'lock.enable'
  | 'lock.changePassword'
  | 'lock.disable'
  | 'lock.setIdle'
  | 'lock.setBiometrics'
  | 'mcp.setEnabled'
  | 'mcp.setPort'
  | 'mcp.resetKey'
  | 'mcp.setApproveTokens'
  | 'mcp.answer'
  | 'mcp.approveBiometric'
  | 'approval.state'
  | 'approval.fit'
  | 'remote.setEnabled'
  | 'remote.setNetworks'
  | 'remote.setPort'
  | 'remote.setWorksWhileLocked'
  | 'remote.setKeepRunning'
  | 'remote.pairStart'
  | 'remote.pairCancel'
  | 'remote.pairDecide'
  | 'remote.removeDevice'
  | 'remote.removeAll'
  | 'openExternal'
  | 'dismissUpdate'
