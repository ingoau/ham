import { Fragment, type ReactNode } from 'react'
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, type LucideIcon } from 'lucide-react'
import { keyLabel, shortcutById, type Key } from '../shortcuts'

/** Arrow keys draw as icons: fonts disagree on the glyphs (← and → often fall back to thin dashes). */
const ARROWS: Record<string, [LucideIcon, string]> = {
  '←': [ArrowLeft, 'Left Arrow'],
  '↑': [ArrowUp, 'Up Arrow'],
  '→': [ArrowRight, 'Right Arrow'],
  '↓': [ArrowDown, 'Down Arrow']
}

/**
 * A shortcut chip: one key combination ("⌘⇧N", "Ctrl+Shift+N"), by shortcut id or by keys.
 * `announce`: the chip is the content (Keyboard shortcuts), so screen readers read it; elsewhere it's decoration beside `aria-keyshortcuts`.
 */
export function Kbd({ id, keys, mac, announce = false }: { id?: string; keys?: Key[]; mac: boolean; announce?: boolean }) {
  const combo = keys ?? (id ? shortcutById(id)?.keys[0] : undefined)
  if (!combo) return null
  return (
    <kbd className="kbd" aria-hidden={announce ? undefined : true}>
      {combo.map((k, i) => {
        const arrow = ARROWS[k]
        let part: ReactNode = keyLabel(k, mac)
        if (arrow) {
          const [Icon, name] = arrow
          part = (
            <>
              <Icon size={11} strokeWidth={2.25} className="kbd-icon" aria-hidden />
              <span className="visually-hidden">{name}</span>
            </>
          )
        }
        return (
          <Fragment key={i}>
            {i > 0 && !mac && '+'}
            {part}
          </Fragment>
        )
      })}
    </kbd>
  )
}
