import type { ReactNode } from 'react'
import * as Popover from '@radix-ui/react-popover'
import { ArrowDown, ArrowUp, Check, type LucideIcon } from 'lucide-react'
import type { GroupBy, SortBy, ViewSettings } from '@shared/types'
import { emptyContext } from '../bulk'
import { useTemplates } from '../templates'
import { FIXED_SORTS, sortFor, sortsNewestFirst, type Column } from '../columns'
import { TemplateInput } from './TemplateInput'

export const GROUPS: [GroupBy, string][] = [
  ['flat', 'None'],
  ['none', 'My groups'],
  ['status', 'Status'],
  ['domain', 'Email domain'],
  ['slack', 'On Slack'],
  ['tpl', 'Template…']
]

/** Sort directions, as the sorted column's header shows them. */
const DIRS: [ViewSettings['sortDir'], string, LucideIcon][] = [
  ['asc', 'Ascending', ArrowUp],
  ['desc', 'Descending', ArrowDown]
]

/** Pick one: rows with a check on the chosen one. One Tab stop; the arrow keys move the choice, as in any radio group. */
export function ChoiceRows<T extends string>({ labelledBy, value, options, onChange }: { labelledBy: string; value: T; options: [T, string][]; onChange(v: T): void }) {
  return (
    <div
      role="radiogroup"
      aria-labelledby={labelledBy}
      onKeyDown={(e) => {
        const step = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 0
        if (!step) return
        e.preventDefault()
        const i = (options.findIndex(([v]) => v === value) + step + options.length) % options.length
        onChange(options[i][0])
        const group = e.currentTarget
        requestAnimationFrame(() => (group.querySelectorAll('[role="radio"]')[i] as HTMLElement | undefined)?.focus())
      }}
    >
      {options.map(([v, label]) => (
        <div key={v} className="filter-item">
          <button className="filter-check" role="radio" tabIndex={value === v ? 0 : -1} aria-checked={value === v} onClick={() => onChange(v)}>
            <span className="filter-mark" aria-hidden>
              {value === v && <Check size={14} strokeWidth={2.5} />}
            </span>
            <span className="filter-label">{label}</span>
          </button>
        </div>
      ))}
    </div>
  )
}

export function TemplateRow({ id, label, value, onChange }: { id: string; label: string; value: string; onChange(v: string): void }) {
  const [result] = useTemplates([{ tpl: value, ctx: emptyContext() }]) ?? []
  const error = result && !result.ok ? result.error : null
  return (
    <div className="view-tpl">
      <TemplateInput id={id} ariaLabel={label} value={value} onChange={onChange} invalid={!!error} />
      {error && <p className="error-text small">{error}</p>}
    </div>
  )
}

/** The Sort button's popover: what to sort by, and which way. */
export function SortOptions({ view, columns = [], onChange, children }: { view: ViewSettings; columns?: Column[]; onChange(v: ViewSettings): void; children: ReactNode }) {
  const set = (patch: Partial<ViewSettings>) => onChange({ ...view, ...patch })
  // The fixed sorts, then every column on show that sorts by what it shows.
  // The older Hack Club name and Slack display name sorts only show for a view that still uses one.
  const fixed = FIXED_SORTS.filter(([v]) => (v !== 'hca' && v !== 'sdisplay') || v === view.sortBy)
  const colSorts = columns.filter((c) => sortFor(c).startsWith('col:')).map((c) => [sortFor(c), c.label] as [SortBy, string])
  const sorts: [SortBy, string][] = [...fixed, ...colSorts]
  if (!sorts.some(([v]) => v === view.sortBy)) sorts.push([view.sortBy, 'A hidden column'])
  // A manual order has no direction.
  const manual = view.sortBy === 'manual'
  return (
    <Popover.Root>
      <Popover.Trigger asChild>{children}</Popover.Trigger>
      <Popover.Portal>
        <Popover.Content className="popover filter-menu sort-menu" side="bottom" align="start" sideOffset={4} collisionPadding={12}>
          <section className="filter-section" aria-labelledby="view-sort">
            <div className="filter-head">
              <h3 id="view-sort">Sort by</h3>
              <div className="segmented small sort-dir" role="radiogroup" aria-label="Direction" aria-disabled={manual || undefined}>
                {DIRS.map(([d, label, Icon]) => (
                  <button
                    key={d}
                    className="seg"
                    role="radio"
                    aria-checked={!manual && view.sortDir === d}
                    aria-label={label}
                    title={label}
                    disabled={manual}
                    onClick={() => set({ sortDir: d })}
                  >
                    <Icon size={13} strokeWidth={2.25} aria-hidden />
                  </button>
                ))}
              </div>
            </div>
            <ChoiceRows labelledBy="view-sort" value={view.sortBy} options={sorts} onChange={(v) => set({ sortBy: v, sortDir: sortsNewestFirst(v, columns) ? 'desc' : 'asc' })} />
          </section>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

/** The Group button's popover: what to group the list by. */
export function GroupOptions({ view, onChange, children }: { view: ViewSettings; onChange(v: ViewSettings): void; children: ReactNode }) {
  const set = (patch: Partial<ViewSettings>) => onChange({ ...view, ...patch })
  return (
    <Popover.Root>
      <Popover.Trigger asChild>{children}</Popover.Trigger>
      <Popover.Portal>
        <Popover.Content className="popover filter-menu sort-menu group-menu" side="bottom" align="start" sideOffset={4} collisionPadding={12}>
          <section className="filter-section" aria-labelledby="view-group">
            <div className="filter-head">
              <h3 id="view-group">Group by</h3>
            </div>
            <ChoiceRows labelledBy="view-group" value={view.groupBy} options={GROUPS} onChange={(g) => set({ groupBy: g })} />
            {view.groupBy === 'tpl' && (
              <>
                <TemplateRow id="view-group-tpl" label="Group template" value={view.groupTpl} onChange={(v) => set({ groupTpl: v })} />
                <button className="text-action" onClick={() => void window.ham.openExternal('https://jinja.palletsprojects.com/en/stable/templates/')}>
                  Jinja syntax
                </button>
              </>
            )}
          </section>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
