import type { ReactNode } from 'react'
import * as Popover from '@radix-ui/react-popover'
import type { GroupBy, SortBy, ViewSettings } from '@shared/types'
import { emptyContext } from '../bulk'
import { useTemplates } from '../templates'
import { sortDirLabel } from '../view'
import { isDateColumn, sortFor, type Column } from '../columns'
import { TemplateInput } from './TemplateInput'

const SORTS: [SortBy, string][] = [
  ['manual', 'Manual'],
  ['line1', 'Name'],
  ['hca', 'Hack Club name'],
  ['sdisplay', 'Slack display name'],
  ['email', 'Email'],
  ['added', 'Date added'],
  ['status', 'Status']
]
const GROUPS: [GroupBy, string][] = [
  ['none', 'My groups'],
  ['status', 'Status'],
  ['domain', 'Email domain'],
  ['slack', 'On Slack'],
  ['tpl', 'Template…']
]
function Select<T extends string>({ id, value, options, onChange }: { id: string; value: T; options: [T, string][]; onChange(v: T): void }) {
  return (
    <select id={id} className="select" value={value} onChange={(e) => onChange(e.target.value as T)}>
      {options.map(([v, label]) => (
        <option key={v} value={v}>
          {label}
        </option>
      ))}
    </select>
  )
}

function TemplateRow({ id, label, value, onChange }: { id: string; label: string; value: string; onChange(v: string): void }) {
  const [result] = useTemplates([{ tpl: value, ctx: emptyContext() }]) ?? []
  const error = result && !result.ok ? result.error : null
  return (
    <div className="view-tpl">
      <TemplateInput id={id} ariaLabel={label} value={value} onChange={onChange} invalid={!!error} />
      {error && <p className="error-text small">{error}</p>}
    </div>
  )
}

export function ViewOptions({ view, columns = [], onChange, children }: { view: ViewSettings; columns?: Column[]; onChange(v: ViewSettings): void; children: ReactNode }) {
  const set = (patch: Partial<ViewSettings>) => onChange({ ...view, ...patch })
  // The fixed sorts, then every column on show that sorts by what it shows.
  const colSorts = columns.filter((c) => sortFor(c).startsWith('col:')).map((c) => [sortFor(c), c.label] as [SortBy, string])
  const sorts: [SortBy, string][] = [...SORTS, ...colSorts]
  if (!sorts.some(([v]) => v === view.sortBy)) sorts.push([view.sortBy, 'Hidden column'])
  const dates = isDateColumn(columns.find((c) => sortFor(c) === view.sortBy)) || view.sortBy === 'added'
  const anyTpl = view.groupBy === 'tpl'
  return (
    <Popover.Root>
      <Popover.Trigger asChild>{children}</Popover.Trigger>
      <Popover.Portal>
        <Popover.Content className="popover view-options" side="bottom" align="start" sideOffset={6} collisionPadding={12}>
          <div className="view-row">
            <label htmlFor="view-sort">Sort by</label>
            <div className="view-pair">
              <Select
                id="view-sort"
                value={view.sortBy}
                options={sorts}
                onChange={(v) => set({ sortBy: v, sortDir: v === 'added' || isDateColumn(columns.find((c) => sortFor(c) === v)) ? 'desc' : 'asc' })}
              />
              {view.sortBy !== 'manual' && (
                <button className="btn btn-small" onClick={() => set({ sortDir: view.sortDir === 'desc' ? 'asc' : 'desc' })}>
                  {sortDirLabel(view, dates)}
                </button>
              )}
            </div>
          </div>
          <div className="view-row">
            <label htmlFor="view-group">Group by</label>
            <Select id="view-group" value={view.groupBy} options={GROUPS} onChange={(v) => set({ groupBy: v })} />
            {view.groupBy === 'tpl' && <TemplateRow id="view-group-tpl" label="Group template" value={view.groupTpl} onChange={(v) => set({ groupTpl: v })} />}
          </div>
          <div className="view-foot">
            {anyTpl ? (
              <button className="btn-link strong inline" onClick={() => void window.ham.openExternal('https://jinja.palletsprojects.com/en/stable/templates/')}>
                Jinja syntax
              </button>
            ) : (
              <span />
            )}
            <Popover.Close className="btn btn-small">Done</Popover.Close>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
