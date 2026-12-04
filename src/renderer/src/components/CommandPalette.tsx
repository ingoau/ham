import { Command, defaultFilter } from 'cmdk'
import { ClipboardList, Download, FolderPlus, Inbox, ListChecks, ListFilter, Mail, Plus, Settings, Tag, Upload } from 'lucide-react'
import { useMemo, useState, type ReactNode } from 'react'
import type { Account, AccountTag } from '@shared/types'
import { bestName, displayName, gridName, nameless } from '../util'
import { badgeFor } from '../view'
import { StatusChip } from './StatusChip'
import { Avatar } from './Avatar'
import { Kbd } from './Kbd'

export type PaletteAction = 'add' | 'paste' | 'inbox' | 'settings' | 'link-inbox' | 'select-all' | 'new-group' | 'new-tag' | 'filter' | 'export' | 'import'

interface Props {
  open: boolean
  onOpenChange(open: boolean): void
  accounts: Account[]
  tags: AccountTag[]
  selectedId: string | null
  mac: boolean
  /** A linked inbox fills in codes: the status pills say so, as in the grid. */
  inboxOn?: boolean
  onSelectAccount(id: string): void
  onAction(action: PaletteAction): void
}

/** `shortcut` is an id in SHORTCUTS (shortcuts.ts). */
const ACTIONS: { id: PaletteAction; label: string; icon: ReactNode; keywords: string[]; shortcut?: string }[] = [
  { id: 'add', label: 'Add accounts', icon: <Plus size={16} />, keywords: ['new', 'sign in', 'add account'], shortcut: 'add' },
  { id: 'paste', label: 'Paste a list of emails', icon: <ClipboardList size={16} />, keywords: ['import', 'bulk', 'add'] },
  { id: 'inbox', label: 'Find accounts in my inbox', icon: <Mail size={16} />, keywords: ['import', 'imap', 'search', 'add'] },
  { id: 'settings', label: 'Open Settings', icon: <Settings size={16} />, keywords: ['preferences', 'theme', 'dark', 'light'], shortcut: 'settings' },
  { id: 'link-inbox', label: 'Link inbox', icon: <Inbox size={16} />, keywords: ['imap', 'email', 'autofill', 'codes'] },
  { id: 'select-all', label: 'Select all accounts', icon: <ListChecks size={16} />, keywords: ['bulk', 'edit', 'selection'], shortcut: 'select-all' },
  { id: 'new-group', label: 'New group', icon: <FolderPlus size={16} />, keywords: ['folder', 'organise', 'organize', 'section'], shortcut: 'new-group' },
  { id: 'new-tag', label: 'New tag', icon: <Tag size={16} />, keywords: ['label', 'organise', 'organize'], shortcut: 'new-tag' },
  { id: 'filter', label: 'Filter accounts', icon: <ListFilter size={16} />, keywords: ['tags', 'status', 'show', 'hide'], shortcut: 'filter' },
  { id: 'export', label: 'Export accounts', icon: <Upload size={16} />, keywords: ['save', 'backup', 'file', 'json', 'move'] },
  { id: 'import', label: 'Import accounts', icon: <Download size={16} />, keywords: ['open', 'restore', 'file', 'json', 'move'] }
]

/** At most this many accounts show at once; typing narrows them down. */
export const MAX_ACCOUNT_RESULTS = 50

const keywordsOf = (a: Account, tags: AccountTag[]) =>
  [
    a.localName,
    bestName(a),
    displayName(a),
    a.email,
    a.slack.profile.display_name ?? '',
    a.slack.profile.real_name ?? '',
    ...tags.filter((t) => a.tagIds.includes(t.id)).map((t) => t.name)
  ].filter(Boolean)

/** The actions a search names, by label or keyword: every word typed is in one of them (no fuzzy letter matches). */
export function matchActions(search: string) {
  const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return ACTIONS
  return ACTIONS.filter((x) => {
    const text = [x.label, ...x.keywords].join(' ').toLowerCase()
    return words.every((w) => text.includes(w))
  })
}

/** The best-matching accounts for a search, by cmdk's own scoring (which then sorts the ones shown). */
export function matchAccounts(accounts: Account[], tags: AccountTag[], search: string, limit = MAX_ACCOUNT_RESULTS) {
  const all = accounts.map((a) => ({ account: a, keywords: keywordsOf(a, tags) }))
  const q = search.trim()
  const ranked = q
    ? all
        .map((x) => ({ ...x, score: defaultFilter(`account ${x.account.id}`, q, x.keywords) }))
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score)
    : all
  return { shown: ranked.slice(0, limit), more: Math.max(0, ranked.length - limit) }
}

/** ⌘K: jump to any account or run an action. Filtering and keyboard handling come from cmdk. */
export function CommandPalette({ open, onOpenChange, accounts, tags, selectedId, mac, inboxOn = false, onSelectAccount, onAction }: Props) {
  const [search, setSearch] = useState('')
  // A closed palette opens with an empty search.
  if (!open && search) setSearch('')
  // Thousands of items make cmdk slow: only the best matches are rendered.
  const { shown, more } = useMemo(() => matchAccounts(accounts, tags, search), [accounts, tags, search])
  const actions = matchActions(search)
  const run = (fn: () => void) => () => {
    onOpenChange(false)
    fn()
  }
  return (
    <Command.Dialog open={open} onOpenChange={onOpenChange} label="Search accounts and actions" overlayClassName="overlay instant" contentClassName="cmdk-dialog" loop>
      <Command.Input className="cmdk-input" placeholder="Search accounts and actions…" value={search} onValueChange={setSearch} />
      <Command.List className="cmdk-list">
        <Command.Empty className="cmdk-empty">No matching results</Command.Empty>
        {shown.length > 0 && (
          <Command.Group heading="Accounts" className="cmdk-group">
            {shown.map(({ account: a, keywords }) => {
              // The same name and status pill as the grid's Name and Status columns.
              const name = gridName(a)
              const badge = badgeFor(a, inboxOn)
              return (
                <Command.Item
                  key={a.id}
                  className="cmdk-item account"
                  value={`account ${a.id}`}
                  keywords={keywords}
                  onSelect={run(() => onSelectAccount(a.id))}
                >
                  <Avatar account={a} size={26} />
                  <span className="cmdk-label">
                    <span className={`cmdk-name${nameless(a) ? ' muted' : ''}`}>{name}</span>
                    {name !== a.email && <span className="cmdk-sub">{a.email}</span>}
                  </span>
                  {badge && <StatusChip label={badge.label} />}
                  {a.id === selectedId && <span className="cmdk-current">Current</span>}
                </Command.Item>
              )
            })}
            {more > 0 && <div className="cmdk-more">{more} more</div>}
          </Command.Group>
        )}
        {actions.length > 0 && (
          <Command.Group heading="Actions" className="cmdk-group">
            {actions.map((x) => (
              <Command.Item key={x.id} className="cmdk-item" value={`action ${x.label}`} keywords={x.keywords} onSelect={run(() => onAction(x.id))}>
                <span className="cmdk-icon" aria-hidden>
                  {x.icon}
                </span>
                <span className="cmdk-label">{x.label}</span>
                {x.shortcut && <Kbd id={x.shortcut} mac={mac} />}
              </Command.Item>
            ))}
          </Command.Group>
        )}
      </Command.List>
    </Command.Dialog>
  )
}

