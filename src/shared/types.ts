// Types shared by the main process, the preload bridge and the renderer.

/**
 * Where an account is. The first two are settled; the rest are a sign-in in
 * progress (or stuck), shown inline in the account's detail pane.
 */
export type AccountStatus =
  | 'signed-in'
  | 'signed-out'
  | 'queued' // waiting for a free sign-in slot (rate limits)
  | 'sending' // asking auth.hackclub.com to email a code
  | 'waiting' // waiting for the emailed code
  | 'needs2fa' // email code accepted, authenticator or backup code needed
  | 'failed' // no account for this email, or the server refused
  | 'stuck' // 2FA required and a passkey is the only second factor

export const PENDING_STATUSES: readonly AccountStatus[] = ['queued', 'sending', 'waiting', 'needs2fa', 'failed', 'stuck']
export const isPending = (s: AccountStatus) => PENDING_STATUSES.includes(s)

export interface PendingInfo {
  /** When the current login attempt started (codes expire 15 minutes later). */
  startedAt: string | null
  /** For queued accounts: when the next free sign-in slot opens. */
  startsAt: string | null
  /** A code found in the linked inbox, shown while it's submitted. */
  autoCode: string | null
  /** Second factor form to show for needs2fa. */
  second: 'totp' | 'backup'
  /** Latest problem to show inline (a wrong code, a server message). */
  message: string | null
  /** The 15-minute attempt ran out and no inbox could restart it. */
  expired: boolean
}

/**
 * Slack profile values, keyed by field id: the standard fields by name
 * (real_name, display_name, title, pronouns, tz, status_emoji, status_text) and
 * the workspace's own fields by Slack element id. A link field has two values,
 * "<id>.text" and "<id>.url"; a people field holds comma-separated user ids.
 */
export type SlackProfile = Record<string, string>

export type SlackFieldKind = 'text' | 'date' | 'link' | 'person'

/** One of the workspace's own profile fields, as Slack lists it (users.profile.getSections). */
export interface SlackFieldDef {
  /** Slack's element id ("Pe…"). */
  id: string
  /** The section it sits in ("Ps…"). Slack saves a section at a time. */
  section: string
  sectionLabel: string
  /** Slack's section type: HEADER fields (name pronunciation) belong with the name, not under a heading. */
  sectionType?: string
  label: string
  hint: string
  kind: SlackFieldKind
  /** False for fields only admins (or SCIM) can set. */
  editable: boolean
  /** Its name in templates, under account.slack.fields (link fields add _text and _url). */
  key: string
}

export interface SlackInfo {
  /** Whether the account has a Hack Club Slack user (from HCA's /slack-id). null = not known yet. */
  linked: boolean | null
  /** The Slack user id, when linked. */
  id?: string
  /** Whether this account's partition holds a working Slack session. */
  session: boolean
  profile: SlackProfile
  /** Names for the user ids in people fields (manager and so on). */
  users?: Record<string, string>
  /** When the profile was last read from Slack. */
  fetchedAt?: string
  /** Signed out of Slack in HAM: automatic Slack sign-in leaves it alone until Slack is opened again. */
  keepSignedOut?: boolean
}

/** The account's trusted Slack user ID, or undefined when Hack Club Auth says it isn't on Slack. */
export const slackIdOf = (account: Pick<Account, 'slack'>): string | undefined =>
  account.slack.linked === false && !account.slack.session ? undefined : account.slack.id || undefined

/** Whether Slack can open for the account: with its own Slack session, which outlives Hack Club's, or by signing in through Hack Club. */
export const canOpenSlack = (account: Pick<Account, 'status' | 'slack'>): boolean => account.status === 'signed-in' || account.slack.session

/** A fresh Slack sign-in's web client credentials, for use outside HAM. HAM doesn't keep them. */
export interface SlackTokens {
  userId: string
  /** The `d` cookie, as Slack set it (URL-encoded). */
  xoxd: string
  /** The Hack Club workspace's token (xoxc). */
  team: { id: string; token: string } | null
  /** The Enterprise Grid org's token (xoxc). */
  enterprise: { id: string; token: string } | null
}

export type SlackTokensResult = { ok: true; tokens: SlackTokens } | { ok: false; reason: 'signed-out' | 'failed'; message: string }

export interface Account {
  id: string
  email: string
  /** A name only HAM shows (never sent to Hack Club). Empty for none. */
  localName: string
  firstName: string
  lastName: string
  phone: string
  /** The server has a separate legal name on file that HAM can't change. */
  hasLegalName: boolean
  status: AccountStatus
  /** True until the account has signed in once; it's shown by email until then. */
  fresh: boolean
  /** Pinned accounts sit in their own section at the top of the list. */
  pinned: boolean
  /** The user's own group (see AppState.groups), or null for ungrouped. */
  groupId: string | null
  /** The user's tags on this account (see AppState.tags). An account can have any number. */
  tagIds: string[]
  /** ISO date the session cookie expires (or expired). */
  expiresAt: string | null
  addedAt: string
  pending: PendingInfo | null
  slack: SlackInfo
}

export interface AppInfo {
  version: string
  platform: string
  mock: boolean
}

export interface UpdateInfo {
  version: string
  url: string
}

export type Theme = 'system' | 'light' | 'dark'

export type LineKind = 'best' | 'local' | 'hca' | 'sfull' | 'sdisplay' | 'email' | 'tpl' | 'none'
/** A fixed sort, or `col:<column id>`: by what a grid column shows. */
export type SortBy = 'manual' | 'line1' | 'hca' | 'sdisplay' | 'email' | 'added' | 'status' | `col:${string}`
/** `flat`: no grouping (None). `none`: the user's own groups (My groups); the name is from before None, kept for stored views. */
export type GroupBy = 'flat' | 'none' | 'status' | 'domain' | 'slack' | 'tpl'
export const LINE_KINDS: readonly LineKind[] = ['best', 'local', 'hca', 'sfull', 'sdisplay', 'email', 'tpl', 'none']
export const SORT_BYS: readonly SortBy[] = ['manual', 'line1', 'hca', 'sdisplay', 'email', 'added', 'status']
export const isSortBy = (v: unknown): v is SortBy =>
  typeof v === 'string' && ((SORT_BYS as readonly string[]).includes(v) || (v.startsWith('col:') && v.length > 4 && v.length <= 200))
export const GROUP_BYS: readonly GroupBy[] = ['flat', 'none', 'status', 'domain', 'slack', 'tpl']

export interface ViewSettings {
  sortBy: SortBy
  sortDir: 'asc' | 'desc'
  groupBy: GroupBy
  groupTpl: string
  line1: Exclude<LineKind, 'none'>
  line1Tpl: string
  line2: LineKind
  line2Tpl: string
  /** Collapsed groups, keyed "<groupBy>:<group name>". */
  collapsed: Record<string, boolean>
  /** Which accounts the list shows. */
  filter: AccountFilter
  /** The grid's columns, left to right (see COLUMN ids in the renderer's columns.ts). */
  columns: string[]
  /** Column widths the user dragged, in px, by column id (others keep their own width). */
  colWidths: Record<string, number>
  density: Density
  /** Where the account panel sits next to the grid. */
  panel: PanelSide
  /** The panel's size when it's on the right (width) and along the bottom (height), in px. */
  panelWidth: number
  panelHeight: number
  /** Advanced: columns computed from a template. */
  templateColumns: boolean
  tplColumns: TemplateColumn[]
  /** Views the user saved: a filter, sort, grouping and columns under a name. */
  savedViews: SavedView[]
  /** The view the list was last switched to: a built-in one (BUILTIN_VIEWS) or a saved view's id. */
  activeView: string
}

export type Density = 'compact' | 'comfortable'
export type PanelSide = 'right' | 'bottom'

/** A grid column whose cells are a template rendered for each account. */
export interface TemplateColumn {
  id: string
  name: string
  tpl: string
}

/** The parts of the view a saved view keeps. */
export interface SavedView {
  id: string
  name: string
  filter: AccountFilter
  sortBy: SortBy
  sortDir: 'asc' | 'desc'
  groupBy: GroupBy
  groupTpl: string
  columns: string[]
  colWidths?: Record<string, number>
}

/** Views every list has: everything, and the accounts that need you. */
export const BUILTIN_VIEWS = ['all', 'attention'] as const

/** Column and panel sizes are kept within these. */
export const COLUMN_WIDTH = { min: 60, max: 800 } as const
export const PANEL_WIDTH = 360
/** 0: the bottom panel was never resized, so it takes PANEL_HEIGHT_SHARE of the window. */
export const PANEL_HEIGHT = 0
export const PANEL_HEIGHT_SHARE = 0.45
export const PANEL_SIZE = { min: 240, max: 1400 } as const

export const DEFAULT_COLUMNS = ['name', 'email', 'status', 'f:display_name', 'f:title', 'f:pronouns', 'expires']

/** The sign-in problems that make up 'attention' (Needs attention). */
export const ATTENTION_PARTS = ['needs2fa', 'passkey', 'no-account', 'failed'] as const
export type AttentionPart = (typeof ATTENTION_PARTS)[number]
/** Status buckets for the sidebar filter. 'attention' stands for all of ATTENTION_PARTS; a part on its own narrows it. */
export type StatusFilter = 'signed-in' | 'signed-out' | 'attention' | 'adding' | AttentionPart
export const STATUS_FILTERS: readonly StatusFilter[] = ['signed-in', 'signed-out', 'attention', 'adding', ...ATTENTION_PARTS]

/** Stands in for "accounts without tags" in AccountFilter.tags. */
export const NO_TAGS = 'none'

export interface AccountFilter {
  /** Tag ids (or NO_TAGS). Empty: any tags. */
  tags: string[]
  /** With several tags: an account needs any of them, or all of them. */
  tagMode: 'any' | 'all'
  /** Empty: any status. */
  status: StatusFilter[]
}

export const EMPTY_FILTER: AccountFilter = { tags: [], tagMode: 'any', status: [] }

export const DEFAULT_VIEW: ViewSettings = {
  sortBy: 'line1',
  sortDir: 'asc',
  groupBy: 'flat',
  groupTpl: '{{ account.slack.title | default("No title") }}',
  line1: 'best',
  line1Tpl: '{{ account.hca.first }} {{ account.hca.last }}',
  line2: 'email',
  line2Tpl: '{{ account.email }}',
  collapsed: {},
  filter: EMPTY_FILTER,
  columns: DEFAULT_COLUMNS,
  density: 'compact',
  panel: 'right',
  templateColumns: true,
  tplColumns: [],
  savedViews: [],
  activeView: 'all',
  colWidths: {},
  panelWidth: PANEL_WIDTH,
  panelHeight: PANEL_HEIGHT
}

export interface InboxStatus {
  state: 'off' | 'connecting' | 'connected' | 'error'
  email: string | null
  host: string | null
  error: string | null
}

export const INBOX_PROVIDERS = ['gmail', 'icloud', 'fastmail', 'other'] as const
export type InboxProvider = (typeof INBOX_PROVIDERS)[number]

/** One linked inbox and its connection. */
export interface LinkedInbox extends InboxStatus {
  id: string
  provider: InboxProvider
}

/** A group the user made to organise accounts. */
export interface AccountGroup {
  id: string
  name: string
}

export const TAG_COLORS = ['red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink', 'gray'] as const
export type TagColor = (typeof TAG_COLORS)[number]

/** A label the user made. Unlike groups, an account can have several. */
export interface AccountTag {
  id: string
  name: string
  color: TagColor
}

export interface AppState {
  accounts: Account[]
  /** Hack Club Slack's own profile fields, from the last profile HAM read. Empty until then. */
  slackFields: SlackFieldDef[]
  /** The user's groups, in display order. */
  groups: AccountGroup[]
  /** The user's tags, in display order. */
  tags: AccountTag[]
  info: AppInfo
  update: UpdateInfo | null
  theme: Theme
  view: ViewSettings
  /** Every linked inbox, summed up: connected if any is, with the connected ones' addresses. */
  inbox: InboxStatus
  /** Each linked inbox, in the order they were linked. */
  inboxes: LinkedInbox[]
  /** Sign accounts that are on Slack in to Slack automatically, in the background. */
  autoSlack: boolean
  lock: LockStatus
  mcp: McpStatus
  /** HAM for Android: pairing and sync (Settings › Phone). */
  remote: RemoteState
}

/** The port the MCP server listens on until it's changed. */
export const MCP_DEFAULT_PORT = 47821
/** How long a Slack tokens file from the MCP server stays before HAM deletes it. */
export const MCP_TOKEN_FILE_MINUTES = 10
/** How long a request for Slack tokens waits for an answer in HAM. */
export const MCP_APPROVAL_SECONDS = 120

/** A request from an agent for an account's Slack tokens, waiting for an answer. */
export interface McpApproval {
  id: string
  /** The name the agent's MCP client gave (it can say anything). */
  client: string
  /** The agent's explanation for this request, shown in the approval dialog. */
  reason?: string
  accountId: string
  email: string
  /** When it's refused if nobody answers (ms since the epoch). */
  expiresAt: number
}

/** One tool call, for Settings. */
export interface McpLogEntry {
  at: number
  client: string
  tool: string
  /** The accounts or thing it was about. */
  detail: string
  ok: boolean
}

export interface McpStatus {
  enabled: boolean
  port: number
  /** The bearer key agents send. Empty until the server is first turned on. */
  key: string
  /** Ask in HAM before handing over Slack tokens. */
  approveTokens: boolean
  /** `running`: listening at `url`. `error`: turned on but not listening (see `error`). */
  state: 'off' | 'running' | 'error'
  error: string | null
  url: string
  /** Requests for Slack tokens waiting for an answer, oldest first. */
  pending: McpApproval[]
  /** The latest tool calls, newest first. */
  recent: McpLogEntry[]
  /** The waiting requests are being answered in their own window (HAM wasn't in front when they came), so the main window doesn't ask too. */
  approvalWindow?: boolean
}

/** What the approval window shows: the waiting requests and how approving works. */
export interface ApprovalWindowState {
  pending: McpApproval[]
  /** The accounts the waiting requests are for (for their pictures), and no others. */
  accounts: Account[]
  lock: LockStatus
}


/** Which networks paired phones may connect on. */
export type RemoteNetworks = 'tailscale' | 'lan'

export interface RemoteDevice {
  id: string
  name: string
  pairedAt: string
  lastSeenAt: string
}

export interface RemoteState {
  enabled: boolean
  networks: RemoteNetworks
  port: number
  /** Phones get account data (never sessions) while HAM is locked. */
  worksWhileLocked: boolean
  /** Windows and Linux: closing the window leaves HAM running so phones can sync. */
  keepRunning: boolean
  listening: boolean
  /** Why it isn't listening (port in use, no secure storage). */
  error: string | null
  /** This computer has a Tailscale address. */
  tailscale: boolean
  /** Where phones can reach this desktop now. */
  addresses: string[]
  devices: RemoteDevice[]
  /** Pairing open: the QR code's link, and the phone waiting for Pair, if any. */
  pairing: { link: string; expiresAt: string; confirming: string | null } | null
}

/** Phone off, nothing paired: the state before Settings › Phone is used. */
export const REMOTE_OFF: RemoteState = {
  enabled: false,
  networks: 'tailscale',
  port: 47173,
  worksWhileLocked: false,
  keepRunning: true,
  listening: false,
  error: null,
  tailscale: false,
  addresses: [],
  devices: [],
  pairing: null
}

/** The system's own unlock that HAM can use: Touch ID on macOS, Windows Hello on Windows. */
export type BiometryKind = 'touch-id' | 'windows-hello'

/**
 * Why HAM is locked: it opened locked (`start`), the computer was idle (`idle`), the person locked it (`manual`),
 * the screen locked (`screen`) or the computer went to sleep (`sleep`).
 */
export type LockReason = 'start' | 'idle' | 'manual' | 'screen' | 'sleep'

/** Minutes without input before HAM locks itself; 0 is never. */
export const IDLE_MINUTES = [1, 5, 15, 30, 60, 0] as const

/** The shortest app lock password. */
export const MIN_LOCK_PASSWORD = 4

export interface LockStatus {
  /** A password is set, so HAM locks. */
  enabled: boolean
  locked: boolean
  /** Why it's locked, while it is. */
  reason: LockReason | null
  /** The system unlock this computer offers, or null if none is set up. */
  biometry: BiometryKind | null
  /** Unlocking with `biometry` is on (and it's available). */
  biometrics: boolean
  /** `biometry` can ask inside HAM's own window (Touch ID's fingerprint in the dialog) rather than the system's prompt. */
  biometryInline: boolean
  idleMinutes: number
  /** After too many wrong passwords: when the next try is allowed (ms since epoch). */
  retryAt: number | null
}

export type LockResult = { ok: true } | { ok: false; message: string; retryAt?: number | null }

/** One entry in a native context menu built by the renderer. */
export type ContextMenuItem =
  | { type: 'separator' }
  | { id: string; label: string; enabled?: boolean; checked?: boolean; accelerator?: string }
  | { label: string; submenu: ContextMenuItem[] }

export type ExportResult = { status: 'saved'; count: number } | { status: 'canceled' } | { status: 'error'; message: string }

/** A checked import file, waiting for the person to confirm it (by `token`). */
export type ImportPreview =
  | { status: 'ready'; token: string; added: number; existing: number; hasView: boolean }
  | { status: 'canceled' }
  | { status: 'error'; message: string }

export type ImportResult = { ok: true; added: number } | { ok: false; message: string }

export type CodeResult = { ok: true } | { ok: false; message: string }

export type SaveResult =
  | { ok: true; account: Account }
  | { ok: false; reason: 'validation'; messages: string[] }
  | { ok: false; reason: 'signed-out' }
  | { ok: false; reason: 'network' | 'unexpected'; message: string }

/** How a background Slack sign-in went. */
export type SlackSignInResult =
  | 'signed-in'
  /** It already had a Slack session. */
  | 'already'
  /** Its Hack Club session has ended, so it can't sign in to Slack. */
  | 'signed-out'
  /** Slack wanted more than the SAML sign-in, or took too long. Launch Slack to finish. */
  | 'failed'

export type SlackSaveResult =
  | { ok: true; account: Account }
  /** Slack's session in this account has ended: open Slack again. */
  | { ok: false; reason: 'slack-signed-out' }
  | { ok: false; reason: 'rejected' | 'network'; message: string }

export type RefreshResult =
  | { ok: true; account: Account }
  | { ok: false; reason: 'signed-out' | 'network' | 'unexpected'; message?: string }

export interface ProfileInput {
  firstName: string
  lastName: string
  phone: string
}

export interface ImapLinkInput {
  email: string
  password: string
  host: string
  provider?: InboxProvider
}

/** Where an address turned up: Hack Club Auth emails, or Hack Club Slack emails. */
export type MailSource = 'hca' | 'slack'

export interface FoundAddress {
  email: string
  sources: MailSource[]
  /** From HCA's public check: false means no Hack Club account uses this email; null if unknown. */
  hasAccount: boolean | null
}

export type FindResult =
  /** `failed`: inboxes that couldn't be searched while others could. */
  | { ok: true; addresses: FoundAddress[]; failed?: { email: string; message: string }[] }
  | { ok: false; message: string }

export interface Bounds {
  x: number
  y: number
  width: number
  height: number
}

export interface DashboardState {
  accountId: string
  url: string
  canGoBack: boolean
  loading: boolean
}

export type DashboardNotice =
  | { kind: 'sso'; accountId: string; url: string }
  | { kind: 'external'; accountId: string; url: string }

/** Commands from the app menu (and its keyboard shortcuts). */
export type MenuCommand =
  | { type: 'add-account' }
  | { type: 'open-palette' }
  | { type: 'open-settings' }
  | { type: 'save' }
  | { type: 'refresh' }
  | { type: 'toggle-tab' }
  | { type: 'toggle-panel' }
  | { type: 'undo' }
  | { type: 'redo' }
  | { type: 'show-shortcuts' }
  | { type: 'select-index'; index: number }
  | { type: 'sign-out' }
  | { type: 'slack-sign-out-all' }
  | { type: 'select-all' }
  | { type: 'deselect-all' }
  | { type: 'toggle-pin' }
  | { type: 'move'; direction: 'up' | 'down' }
  | { type: 'new-group' }
  | { type: 'new-tag' }
  | { type: 'filter' }
  | { type: 'export-accounts' }
  | { type: 'import-accounts' }
  /** Open an account in the panel (an agent asked, through the MCP server). */
  | { type: 'show-account'; id: string }

export type HamEvent =
  | { type: 'state'; state: AppState }
  | { type: 'menu'; command: MenuCommand }
  | { type: 'dashboard-state'; state: DashboardState }
  | { type: 'dashboard-notice'; notice: DashboardNotice }
  | { type: 'toast'; text: string; kind: 'success' | 'error' | 'info' }
  /** The app lock changed: while locked, this is the only event the window gets. */
  | { type: 'lock'; status: LockStatus }
  /** For the approval window only: what it shows changed. */
  | { type: 'approvals'; state: ApprovalWindowState }
