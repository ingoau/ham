import { useState, type ReactNode } from 'react'
import * as Popover from '@radix-ui/react-popover'
import { Check, MoreHorizontal } from 'lucide-react'
import type { Account, ViewSettings } from '@shared/types'
import { activeChoice, countFor, isModified, viewChoices, type ViewChoice } from '../views'

interface Props {
  view: ViewSettings
  accounts: Account[]
  knownTags: Set<string>
  onChoose(choice: ViewChoice): void
  onSaveNew(): void
  onSaveOver(choice: ViewChoice): void
  onViewMenu(choice: ViewChoice): void
  children: ReactNode
}

/** The toolbar's views dropdown. */
export function ViewsMenu({ view, accounts, knownTags, onChoose, onSaveNew, onSaveOver, onViewMenu, children }: Props) {
  const [open, setOpen] = useState(false)
  const choices = viewChoices(view)
  const active = activeChoice(view)
  const modified = isModified(view, active)
  const pick = (fn: () => void) => () => {
    setOpen(false)
    fn()
  }
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>{children}</Popover.Trigger>
      <Popover.Portal>
        <Popover.Content className="popover menu-pop views-menu" side="bottom" align="start" sideOffset={6} collisionPadding={12} aria-label="Views">
          <div role="menu" aria-label="Views">
            {choices.map((c) => {
              const on = c.id === active?.id
              const n = countFor(accounts, c.filter, knownTags)
              return (
                <div key={c.id} className="menu-row">
                  <button role="menuitemradio" aria-checked={on} className="menu-item" onClick={pick(() => onChoose(c))}>
                    <span className="menu-check">{on && <Check size={13} strokeWidth={2.6} aria-hidden />}</span>
                    <span className="menu-label">{c.name}</span>
                    <span className={`menu-count${c.id === 'attention' && n > 0 ? ' warn-text' : ''}`}>{n}</span>
                  </button>
                  {!c.builtin && (
                    <button className="icon-btn small" aria-label={`${c.name} options`} onClick={pick(() => onViewMenu(c))}>
                      <MoreHorizontal size={14} aria-hidden />
                    </button>
                  )}
                </div>
              )
            })}
            <div className="menu-sep" role="separator" />
            {modified && active?.saved && (
              <button role="menuitem" className="menu-item indent" onClick={pick(() => onSaveOver(active))}>
                Save changes to “{active.name}”
              </button>
            )}
            <button role="menuitem" className="menu-item indent" onClick={pick(onSaveNew)}>
              Save as new view…
            </button>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
