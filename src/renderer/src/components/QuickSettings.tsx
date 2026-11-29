import { useRef, useState, type ReactNode } from 'react'
import * as Popover from '@radix-ui/react-popover'
import { Keyboard, Lock, Monitor, Moon, Settings, Sun, type LucideIcon } from 'lucide-react'
import type { AppState, Theme, ViewSettings } from '@shared/types'
import { shortcutText } from '../shortcuts'
import { ariaKeys } from './AppLockSettings'
import { DENSITIES, PANELS, Segmented, THEMES } from './SettingsDialog'
import '../settings.css'

const THEME_ICONS: Record<Theme, LucideIcon> = { system: Monitor, light: Sun, dark: Moon }

interface Props {
  app: AppState
  onView(view: ViewSettings): void
  onShortcuts(): void
  onAllSettings(): void
  /** The trigger button. */
  children: ReactNode
}

function Item({ icon: Icon, label, shortcut, mac, strong, onSelect }: { icon: LucideIcon; label: string; shortcut: string; mac: boolean; strong?: boolean; onSelect(): void }) {
  return (
    <button type="button" className={`st-quick-item${strong ? ' strong' : ''}`} aria-keyshortcuts={ariaKeys(shortcut, mac)} onClick={onSelect}>
      <Icon size={14} strokeWidth={2} aria-hidden />
      <span className="st-quick-item-label">{label}</span>
      <kbd className="st-kbd st-kbd-flat" aria-hidden>
        {shortcutText(shortcut, mac)}
      </kbd>
    </button>
  )
}

/** The toolbar's settings popover: theme, density and panel, plus a way to the full Settings. */
export function QuickSettings({ app, onView, onShortcuts, onAllSettings, children }: Props) {
  const [open, setOpen] = useState(false)
  // An item that hands off to something else (a sheet, the lock screen) keeps focus from jumping back to the trigger.
  const handoff = useRef(false)
  const mac = app.info.platform === 'darwin'
  const view = app.view
  const choose = (fn: () => void) => {
    handoff.current = true
    setOpen(false)
    fn()
  }

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>{children}</Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          className="st-quick"
          aria-label="Quick settings"
          side="bottom"
          align="end"
          sideOffset={6}
          collisionPadding={12}
          onCloseAutoFocus={(e) => {
            if (handoff.current) e.preventDefault()
            handoff.current = false
          }}
        >
          <div className="st-quick-field">
            <span className="st-caption" id="st-quick-theme">
              Theme
            </span>
            <Segmented
              labelledBy="st-quick-theme"
              value={app.theme}
              options={THEMES.map((t) => {
                const Icon = THEME_ICONS[t.id]
                return { ...t, icon: <Icon size={12} strokeWidth={2} aria-hidden /> }
              })}
              onChange={(id) => void window.ham.settings.setTheme(id)}
            />
          </div>
          <div className="st-quick-field">
            <span className="st-caption" id="st-quick-density">
              Density
            </span>
            <Segmented labelledBy="st-quick-density" value={view.density} options={DENSITIES} onChange={(density) => onView({ ...view, density })} />
          </div>
          <div className="st-quick-field">
            <span className="st-caption" id="st-quick-panel">
              Panel
            </span>
            <Segmented labelledBy="st-quick-panel" value={view.panel} options={PANELS} onChange={(panel) => onView({ ...view, panel })} />
          </div>
          <div className="st-sep" role="separator" />
          <div className="st-quick-items">
            {app.lock.enabled && <Item icon={Lock} label="Lock now" shortcut="lock" mac={mac} onSelect={() => choose(() => void window.ham.lock.lock().catch(() => {}))} />}
            <Item icon={Keyboard} label="Keyboard shortcuts" shortcut="shortcuts" mac={mac} onSelect={() => choose(onShortcuts)} />
          </div>
          <div className="st-sep" role="separator" />
          <div className="st-quick-items">
            <Item icon={Settings} label="All settings…" shortcut="settings" mac={mac} strong onSelect={() => choose(onAllSettings)} />
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
