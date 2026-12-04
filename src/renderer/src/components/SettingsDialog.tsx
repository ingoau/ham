import { useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { Info, Inbox, Keyboard, Lock, MessageSquare, Plus, SlidersHorizontal, Smartphone, SunMoon, X, type LucideIcon } from 'lucide-react'
import { toast } from 'sonner'
import type { AppState, Density, InboxProvider, LinkedInbox, PanelSide, Theme, ViewSettings } from '@shared/types'
import { SHORTCUTS, keyLabel } from '../shortcuts'
import { AppLockSettings, Switch } from './AppLockSettings'
import { PhoneSettings } from './PhoneSettings'
import '../settings.css'

export type SettingsSection = 'appearance' | 'inbox' | 'lock' | 'phone' | 'slack' | 'shortcuts' | 'advanced' | 'about'

export const SETTINGS_SECTIONS: { id: SettingsSection; label: string; icon: LucideIcon }[] = [
  { id: 'appearance', label: 'Appearance', icon: SunMoon },
  { id: 'inbox', label: 'Linked inbox', icon: Inbox },
  { id: 'lock', label: 'App lock', icon: Lock },
  { id: 'phone', label: 'Phone', icon: Smartphone },
  { id: 'slack', label: 'Slack', icon: MessageSquare },
  { id: 'shortcuts', label: 'Keyboard shortcuts', icon: Keyboard },
  { id: 'advanced', label: 'Advanced', icon: SlidersHorizontal },
  { id: 'about', label: 'About', icon: Info }
]

export const THEMES: { id: Theme; label: string }[] = [
  { id: 'system', label: 'System' },
  { id: 'light', label: 'Light' },
  { id: 'dark', label: 'Dark' }
]
export const DENSITIES: { id: Density; label: string }[] = [
  { id: 'compact', label: 'Compact' },
  { id: 'comfortable', label: 'Comfortable' }
]
export const PANELS: { id: PanelSide; label: string }[] = [
  { id: 'right', label: 'Right' },
  { id: 'bottom', label: 'Bottom' }
]

const PROVIDERS: { id: InboxProvider; name: string; host: string; note: string }[] = [
  { id: 'gmail', name: 'Gmail', host: 'imap.gmail.com:993', note: 'Needs 2-Step Verification and an app password.' },
  { id: 'icloud', name: 'iCloud', host: 'imap.mail.me.com:993', note: 'Make an app-specific password at account.apple.com.' },
  { id: 'fastmail', name: 'Fastmail', host: 'imap.fastmail.com:993', note: 'Make an app password in Fastmail Settings › Privacy & Security.' },
  { id: 'other', name: 'Other', host: '', note: 'Any IMAP server over TLS. Outlook.com isn’t supported yet (it needs OAuth).' }
]

/** Arrow keys between items, wrapping: +1, -1 or 0 for any other key. */
function arrowStep(e: KeyboardEvent): number {
  if (e.key === 'ArrowRight' || e.key === 'ArrowDown') return 1
  if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') return -1
  return 0
}

export interface RadioOption<T extends string> {
  id: T
  label: string
  /** Shown before the label (decorative). */
  icon?: ReactNode
}

/** A radio group of buttons: one tab stop, arrow keys move and choose. Segmented by default. */
export function Segmented<T extends string>({
  label,
  labelledBy,
  value,
  options,
  onChange,
  className = 'st-seg-group',
  itemClassName = 'st-seg'
}: {
  label?: string
  labelledBy?: string
  value: T
  options: RadioOption<T>[]
  onChange(value: T): void
  className?: string
  itemClassName?: string
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([])
  const at = Math.max(0, options.findIndex((o) => o.id === value))
  const onKeyDown = (e: KeyboardEvent, i: number) => {
    const d = arrowStep(e)
    if (!d) return
    e.preventDefault()
    const j = (i + d + options.length) % options.length
    onChange(options[j].id)
    refs.current[j]?.focus()
  }
  return (
    <div className={className} role="radiogroup" aria-label={label} aria-labelledby={labelledBy} style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}>
      {options.map((o, i) => (
        <button
          key={o.id}
          ref={(el) => {
            refs.current[i] = el
          }}
          type="button"
          role="radio"
          aria-checked={o.id === value}
          tabIndex={i === at ? 0 : -1}
          className={itemClassName}
          onClick={() => onChange(o.id)}
          onKeyDown={(e) => onKeyDown(e, i)}
        >
          {o.icon}
          {o.label}
        </button>
      ))}
    </div>
  )
}

/** One key combination as chips. */
function Combo({ keys, mac }: { keys: string[]; mac: boolean }) {
  return (
    <span className="st-combo">
      {keys.map((k, i) => (
        <kbd key={i} className="st-kbd">
          {keyLabel(k, mac)}
        </kbd>
      ))}
    </span>
  )
}

function ThemeTiles({ theme }: { theme: Theme }) {
  return (
    <Segmented
      labelledBy="st-theme-label"
      value={theme}
      className="st-tiles"
      itemClassName="st-tile"
      options={THEMES.map((t) => ({ ...t, icon: <span className={`st-tile-preview st-preview-${t.id}`} aria-hidden><span /><span><i /><i /><i /></span></span> }))}
      onChange={(id) => void window.ham.settings.setTheme(id)}
    />
  )
}

/** One linked inbox: its status and Unlink (named for the address once there are several). */
function InboxRow({ inbox: i, only }: { inbox: LinkedInbox; only: boolean }) {
  return (
    <li className="st-row">
      <span className={`st-dot st-dot-${i.state}`} aria-hidden />
      <span className="st-row-label st-linked">
        <strong>{i.email}</strong>
        <span className="st-sub">{i.state === 'connected' ? i.host : i.state === 'connecting' ? 'Connecting…' : i.error}</span>
      </span>
      <button
        type="button"
        className="st-btn"
        aria-label={only ? undefined : `Unlink ${i.email}`}
        onClick={() => void window.ham.inbox.unlink(i.id).then(() => toast('Inbox unlinked'))}
      >
        Unlink
      </button>
    </li>
  )
}

interface Props {
  open?: boolean
  app: AppState
  /** The section to open on. */
  section?: SettingsSection
  /** The request that opened it: a new one while it's open switches to its section. */
  request?: object
  onView(view: ViewSettings): void
  onClose(): void
}

export function SettingsDialog({ open = true, app, section: initial = 'appearance', request, onView, onClose }: Props) {
  const [section, setSection] = useState<SettingsSection>(initial)
  // Asked for again while open (⌘/ for shortcuts, say): go to that section.
  const [seen, setSeen] = useState(request)
  if (request !== seen) {
    setSeen(request)
    setSection(initial)
  }
  const [provider, setProvider] = useState<InboxProvider>(PROVIDERS[0].id)
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [host, setHost] = useState(PROVIDERS[0].host)
  const [linking, setLinking] = useState(false)
  const [error, setError] = useState<string | null>(null)
  /** The form for another inbox is open (it always is with none linked). */
  const [adding, setAdding] = useState(false)
  const [checking, setChecking] = useState(false)
  const navRefs = useRef<Partial<Record<SettingsSection, HTMLButtonElement | null>>>({})
  const inboxes = app.inboxes
  const prov = PROVIDERS.find((p) => p.id === provider)
  const mac = app.info.platform === 'darwin'
  const view = app.view
  const title = SETTINGS_SECTIONS.find((s) => s.id === section)?.label ?? 'Settings'

  const link = async (e: FormEvent) => {
    e.preventDefault()
    setLinking(true)
    setError(null)
    try {
      const r = await window.ham.inbox.link({ email, password, host, provider })
      if (r.ok) {
        setEmail('')
        setPassword('')
        setAdding(false)
        toast.success('Inbox linked')
      } else setError(r.message)
    } finally {
      setLinking(false)
    }
  }

  const checkUpdates = async () => {
    setChecking(true)
    try {
      const r = await window.ham.settings.checkForUpdates()
      if (r.status === 'available') toast(`HAM ${r.update.version} is out`, { action: { label: 'Download', onClick: () => void window.ham.openExternal(r.update.url) } })
      else if (r.status === 'current') toast.success('HAM is up to date')
      else toast.error('Couldn’t check for updates')
    } finally {
      setChecking(false)
    }
  }

  const navKey = (e: KeyboardEvent, i: number) => {
    const d = arrowStep(e)
    if (!d) return
    e.preventDefault()
    const next = SETTINGS_SECTIONS[(i + d + SETTINGS_SECTIONS.length) % SETTINGS_SECTIONS.length].id
    setSection(next)
    navRefs.current[next]?.focus()
  }

  const canLink = !linking && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim()) && password.length > 0 && host.trim().length > 0

  const content = (): ReactNode => {
    switch (section) {
      case 'appearance':
        return (
          <div className="st-stack">
            <div className="st-stack-tight">
              <span className="st-caption" id="st-theme-label">
                Theme
              </span>
              <ThemeTiles theme={app.theme} />
            </div>
            <div className="st-group">
              <div className="st-row">
                <span className="st-row-label" id="st-density-label">
                  Density
                </span>
                <Segmented labelledBy="st-density-label" value={view.density} options={DENSITIES} onChange={(density) => onView({ ...view, density })} />
              </div>
              <div className="st-row">
                <span className="st-row-label" id="st-panel-label">
                  Detail panel
                </span>
                <Segmented labelledBy="st-panel-label" value={view.panel} options={PANELS} onChange={(panel) => onView({ ...view, panel })} />
              </div>
            </div>
          </div>
        )
      case 'inbox':
        return (
          <div className="st-stack">
            {inboxes.length > 0 && (
              <ul className="st-group" aria-label="Linked inboxes">
                {inboxes.map((i) => (
                  <InboxRow key={i.id} inbox={i} only={inboxes.length === 1} />
                ))}
              </ul>
            )}
            {inboxes.length > 0 && !adding ? (
              <div>
                <button type="button" className="st-btn" onClick={() => setAdding(true)}>
                  <Plus size={13} aria-hidden />
                  Add another inbox
                </button>
              </div>
            ) : (
              <form className="st-form st-narrow" onSubmit={link} aria-labelledby={inboxes.length > 0 ? 'st-add-inbox' : undefined}>
                {inboxes.length > 0 && (
                  <h3 className="st-caption" id="st-add-inbox">
                    Add inbox
                  </h3>
                )}
                <div className="st-stack-tight">
                  <Segmented
                    label="Provider"
                    value={provider}
                    options={PROVIDERS.map((p) => ({ id: p.id, label: p.name }))}
                    onChange={(id) => {
                      setProvider(id)
                      setHost(PROVIDERS.find((p) => p.id === id)?.host ?? '')
                    }}
                  />
                  {prov && <span className="st-sub">{prov.note}</span>}
                </div>
                <div className="st-field">
                  <label htmlFor="imap-email">Email address</label>
                  <input id="imap-email" className="st-input" type="email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} />
                </div>
                <div className="st-field">
                  <label htmlFor="imap-pass">App password</label>
                  <input id="imap-pass" className="st-input" type="password" autoComplete="off" value={password} onChange={(e) => setPassword(e.target.value)} />
                </div>
                <div className="st-field">
                  <label htmlFor="imap-host">IMAP server</label>
                  <input id="imap-host" className="st-input" value={host} placeholder="imap.example.com:993" onChange={(e) => setHost(e.target.value)} />
                </div>
                {error && (
                  <p className="st-error" role="alert">
                    {error}
                  </p>
                )}
                <div className="st-actions">
                  <button type="submit" className="st-btn st-btn-primary" disabled={!canLink}>
                    {linking ? 'Connecting…' : 'Link inbox'}
                  </button>
                  {inboxes.length > 0 && (
                    <button
                      type="button"
                      className="st-btn"
                      onClick={() => {
                        setAdding(false)
                        setError(null)
                      }}
                    >
                      Cancel
                    </button>
                  )}
                </div>
              </form>
            )}
          </div>
        )
      case 'lock':
        return <AppLockSettings lock={app.lock} mac={mac} />
      case 'phone':
        return <PhoneSettings remote={app.remote} mac={mac} />
      case 'slack':
        return (
          <div className="st-group">
            <div className="st-row">
              <label className="st-row-label" id="st-auto-slack-label" htmlFor="st-auto-slack">
                Sign in to Slack automatically
              </label>
              <Switch id="st-auto-slack" role="checkbox" checked={app.autoSlack} onChange={(on) => void window.ham.settings.setAutoSlack(on)} />
            </div>
          </div>
        )
      case 'shortcuts':
        return (
          <div className="st-stack">
            {SHORTCUTS.map((g) => (
              <section key={g.name} className="st-stack-tight" aria-labelledby={`st-keys-${g.name}`}>
                <h3 className="st-caption" id={`st-keys-${g.name}`}>
                  {g.name}
                </h3>
                <ul className="st-group">
                  {g.shortcuts.map((sc) => (
                    <li key={sc.id} className="st-row st-row-short">
                      <span className="st-row-label">{sc.label}</span>
                      <span className="st-keys">
                        {sc.keys.map((combo, i) => (
                          <span key={i} className="st-keys-alt">
                            {i > 0 && (
                              <>
                                <span className="st-keys-or" aria-hidden>
                                  /
                                </span>
                                <span className="st-sr">or</span>
                              </>
                            )}
                            <Combo keys={combo} mac={mac} />
                          </span>
                        ))}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        )
      case 'advanced':
        return (
          <div className="st-group">
            <div className="st-row">
              <label className="st-row-label" id="st-tpl-columns-label" htmlFor="st-tpl-columns">
                Template columns
              </label>
              <Switch id="st-tpl-columns" checked={view.templateColumns} onChange={(templateColumns) => onView({ ...view, templateColumns })} />
            </div>
          </div>
        )
      case 'about':
        return (
          <div className="st-about">
            <span className="st-wordmark">HAM</span>
            <span className="st-sub">Version {app.info.version}</span>
            <button type="button" className="st-btn" disabled={checking} onClick={() => void checkUpdates()}>
              {checking ? 'Checking…' : 'Check for updates'}
            </button>
          </div>
        )
    }
  }

  return (
    <Dialog.Root open={open} onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="st-overlay" />
        <Dialog.Content
          className="st-sheet"
          aria-describedby={undefined}
          onOpenAutoFocus={(e) => {
            e.preventDefault()
            navRefs.current[section]?.focus()
          }}
        >
          <nav className="st-nav" aria-label="Settings sections">
            <Dialog.Title asChild>
              <h1 className="st-nav-title">Settings</h1>
            </Dialog.Title>
            {SETTINGS_SECTIONS.map((s, i) => {
              const Icon = s.icon
              return (
                <button
                  key={s.id}
                  ref={(el) => {
                    navRefs.current[s.id] = el
                  }}
                  type="button"
                  className="st-nav-item"
                  aria-current={s.id === section ? 'page' : undefined}
                  onClick={() => setSection(s.id)}
                  onKeyDown={(e) => navKey(e, i)}
                >
                  <span className="st-nav-icon" aria-hidden>
                    <Icon size={13} strokeWidth={2} />
                  </span>
                  {s.label}
                </button>
              )
            })}
          </nav>
          <section className="st-main" aria-labelledby="st-section-title">
            <header className="st-head">
              <h2 id="st-section-title">{title}</h2>
              <Dialog.Close className="st-icon-btn" aria-label="Close">
                <X size={14} aria-hidden />
              </Dialog.Close>
            </header>
            <div className="st-body">{content()}</div>
          </section>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
