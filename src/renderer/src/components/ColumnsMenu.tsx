import { useState, type ReactNode } from 'react'
import * as Popover from '@radix-ui/react-popover'
import { DndContext, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core'
import { restrictToVerticalAxis } from '@dnd-kit/modifiers'
import { SortableContext, arrayMove, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { Braces, Check, GripVertical, Minus, Pencil, Search } from 'lucide-react'
import type { ViewSettings } from '@shared/types'
import { SECTION_TEMPLATES, type Column } from '../columns'

interface Props {
  view: ViewSettings
  all: Column[]
  onView(view: ViewSettings): void
  onAddTemplate(): void
  onEditTemplate(column: Column): void
  children: ReactNode
}

/** The list as it was when the menu opened: ticking a box doesn't move anything until it's opened again. */
interface Snapshot {
  shown: string[]
  hidden: [section: string, ids: string[]][]
}

function snapshotOf(view: ViewSettings, all: Column[]): Snapshot {
  const shown = view.columns.filter((id) => all.some((c) => c.id === id))
  const sections = new Map<string, string[]>()
  for (const c of all) {
    if (shown.includes(c.id)) continue
    sections.set(c.section, [...(sections.get(c.section) ?? []), c.id])
  }
  return { shown, hidden: [...sections] }
}

/** A checkbox in the app's own style. */
export function CheckBox({ checked, mixed, disabled }: { checked: boolean; mixed?: boolean; disabled?: boolean }) {
  return (
    <span className={`ck${checked || mixed ? ' on' : ''}${disabled ? ' off' : ''}`} aria-hidden>
      {checked && <Check size={11} strokeWidth={3} />}
      {mixed && !checked && <Minus size={11} strokeWidth={3} />}
    </span>
  )
}

interface RowProps {
  col: Column
  on: boolean
  sortable: boolean
  onToggle(): void
  onEdit?(): void
}

function ColumnRow({ col, on, sortable, onToggle, onEdit }: RowProps) {
  const locked = col.id === 'name'
  const { setNodeRef, setActivatorNodeRef, listeners, attributes, transform, transition, isDragging } = useSortable({ id: col.id, disabled: !sortable || locked })
  return (
    <div ref={setNodeRef} className={`col-row${isDragging ? ' dragging' : ''}`} style={{ transform: CSS.Translate.toString(transform), transition }}>
      <button role="checkbox" aria-checked={on} aria-disabled={locked || undefined} className="col-toggle" onClick={() => !locked && onToggle()}>
        <CheckBox checked={on} disabled={locked} />
        <span className="col-label">{col.label}</span>
      </button>
      {onEdit && (
        <button className="icon-btn small col-edit" aria-label={`Edit ${col.label}`} title="Edit template" onClick={onEdit}>
          <Pencil size={12} aria-hidden />
        </button>
      )}
      {sortable && !locked && on && (
        <span ref={setActivatorNodeRef} className="col-grip" {...listeners} {...attributes} aria-label={`Move ${col.label}`} role="button">
          <GripVertical size={13} aria-hidden />
        </span>
      )}
    </div>
  )
}

/** Pick, order and add the grid's columns. Headers can be dragged to reorder too. */
export function ColumnsMenu({ view, all, onView, onAddTemplate, onEditTemplate, children }: Props) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [snap, setSnap] = useState<Snapshot>(() => snapshotOf(view, all))
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 3 } }))
  const byId = new Map(all.map((c) => [c.id, c]))
  const isOn = (id: string) => view.columns.includes(id)
  const q = query.trim().toLowerCase()
  const match = (id: string) => !q || (byId.get(id)?.label.toLowerCase().includes(q) ?? false)

  // Changes go to the view's own list, which keeps columns that can't show right now
  // (template columns while they're off, Slack fields not read yet).
  const toggle = (id: string) => onView({ ...view, columns: isOn(id) ? view.columns.filter((c) => c !== id) : [...view.columns, id] })

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id || over.id === 'name') return
    const order = arrayMove(snap.shown, snap.shown.indexOf(String(active.id)), snap.shown.indexOf(String(over.id)))
    setSnap({ ...snap, shown: order })
    // The dragged order for the columns it lists, then anything else the view has (just ticked, or not showable).
    const ranked = order.filter(isOn)
    onView({ ...view, columns: [...ranked, ...view.columns.filter((c) => !ranked.includes(c))] })
  }

  const shownRows = snap.shown.filter(match)
  const hiddenSections = snap.hidden.map(([section, ids]) => [section, ids.filter(match)] as const).filter(([, ids]) => ids.length > 0)

  return (
    <Popover.Root
      open={open}
      onOpenChange={(o) => {
        if (o) setSnap(snapshotOf(view, all))
        else setQuery('')
        setOpen(o)
      }}
    >
      <Popover.Trigger asChild>{children}</Popover.Trigger>
      <Popover.Portal>
        <Popover.Content className="popover menu-pop columns-menu" side="bottom" align="start" sideOffset={4} collisionPadding={12} aria-label="Columns">
          <label className="menu-search">
            <Search size={12} aria-hidden />
            <input placeholder="Find a field" aria-label="Find a field" value={query} onChange={(e) => setQuery(e.target.value)} />
          </label>
          <div className="columns-scroll">
            {shownRows.length > 0 && (
              <section aria-label="Shown">
                <div className="menu-heading">Shown</div>
                <DndContext sensors={sensors} collisionDetection={closestCenter} modifiers={[restrictToVerticalAxis]} onDragEnd={onDragEnd}>
                  <SortableContext items={shownRows} strategy={verticalListSortingStrategy}>
                    {shownRows.map((id) => {
                      const col = byId.get(id)!
                      return (
                        <ColumnRow
                          key={id}
                          col={col}
                          on={isOn(id)}
                          sortable={!q}
                          onToggle={() => toggle(id)}
                          onEdit={col.section === SECTION_TEMPLATES ? () => onEditTemplate(col) : undefined}
                        />
                      )
                    })}
                  </SortableContext>
                </DndContext>
              </section>
            )}
            {hiddenSections.map(([section, ids]) => (
              <section key={section} aria-label={section}>
                <div className="menu-heading">{section}</div>
                {ids.map((id) => {
                  const col = byId.get(id)!
                  return (
                    <ColumnRow
                      key={id}
                      col={col}
                      on={isOn(id)}
                      sortable={false}
                      onToggle={() => toggle(id)}
                      onEdit={section === SECTION_TEMPLATES ? () => onEditTemplate(col) : undefined}
                    />
                  )
                })}
              </section>
            ))}
            {q && shownRows.length === 0 && hiddenSections.length === 0 && <p className="menu-empty">No matching fields</p>}
          </div>
          {view.templateColumns && (
            <Popover.Close asChild>
              <button className="menu-foot" onClick={onAddTemplate}>
                <Braces size={13} aria-hidden />
                Add template column…
              </button>
            </Popover.Close>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
