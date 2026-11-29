import { useMemo, useState, type ReactNode } from 'react'
import * as Popover from '@radix-ui/react-popover'
import { DndContext, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core'
import { restrictToVerticalAxis } from '@dnd-kit/modifiers'
import { SortableContext, arrayMove, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { Braces, GripVertical, Search } from 'lucide-react'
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

function ShownRow({ col, onHide }: { col: Column; onHide(): void }) {
  const locked = col.id === 'name'
  const { setNodeRef, setActivatorNodeRef, listeners, attributes, transform, transition, isDragging } = useSortable({ id: col.id, disabled: locked })
  return (
    <div ref={setNodeRef} className={`col-row${isDragging ? ' dragging' : ''}`} style={{ transform: CSS.Translate.toString(transform), transition }}>
      <span ref={setActivatorNodeRef} className={`col-grip${locked ? ' off' : ''}`} {...listeners} {...attributes} aria-label={`Move ${col.label}`} role="button">
        <GripVertical size={12} aria-hidden />
      </span>
      <label className="col-check">
        <input type="checkbox" checked disabled={locked} onChange={onHide} />
        <span>{col.label}</span>
      </label>
    </div>
  )
}

/** Pick, order and add the grid's columns. */
export function ColumnsMenu({ view, all, onView, onAddTemplate, onEditTemplate, children }: Props) {
  const [query, setQuery] = useState('')
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 3 } }))
  const shownIds = view.columns.filter((id) => all.some((c) => c.id === id))
  const shown = shownIds.map((id) => all.find((c) => c.id === id)!)
  const q = query.trim().toLowerCase()
  const hidden = useMemo(() => {
    const sections = new Map<string, Column[]>()
    for (const c of all) {
      if (shownIds.includes(c.id) || (q && !c.label.toLowerCase().includes(q))) continue
      const list = sections.get(c.section) ?? []
      list.push(c)
      sections.set(c.section, list)
    }
    return [...sections]
  }, [all, shownIds, q])

  // Changes go to the view's own list, which keeps columns that can't show right now
  // (template columns while they're off, Slack fields not read yet).
  const setColumns = (columns: string[]) => onView({ ...view, columns })
  const hide = (id: string) => setColumns(view.columns.filter((c) => c !== id))
  const show = (id: string) => setColumns([...view.columns.filter((c) => c !== id), id])
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id || over.id === 'name') return
    const all = view.columns
    setColumns(arrayMove(all, all.indexOf(String(active.id)), all.indexOf(String(over.id))))
  }

  return (
    <Popover.Root onOpenChange={(o) => !o && setQuery('')}>
      <Popover.Trigger asChild>{children}</Popover.Trigger>
      <Popover.Portal>
        <Popover.Content className="popover menu-pop columns-menu" side="bottom" align="end" sideOffset={6} collisionPadding={12} aria-label="Columns">
          <label className="menu-search">
            <Search size={12} aria-hidden />
            <input placeholder="Find a field" aria-label="Find a field" value={query} onChange={(e) => setQuery(e.target.value)} />
          </label>
          <div className="columns-scroll">
            {!q && (
              <>
                <div className="menu-heading">Shown</div>
                <DndContext sensors={sensors} collisionDetection={closestCenter} modifiers={[restrictToVerticalAxis]} onDragEnd={onDragEnd}>
                  <SortableContext items={shownIds} strategy={verticalListSortingStrategy}>
                    {shown.map((c) => (
                      <ShownRow key={c.id} col={c} onHide={() => hide(c.id)} />
                    ))}
                  </SortableContext>
                </DndContext>
              </>
            )}
            {hidden.map(([section, cols]) => (
              <div key={section}>
                <div className="menu-heading">{section}</div>
                {cols.map((c) => (
                  <div key={c.id} className="col-row">
                    <span className="col-grip off" aria-hidden />
                    <label className="col-check">
                      <input type="checkbox" checked={false} onChange={() => show(c.id)} />
                      <span>{c.label}</span>
                    </label>
                    {section === SECTION_TEMPLATES && (
                      <button className="btn-link inline small" onClick={() => onEditTemplate(c)}>
                        Edit
                      </button>
                    )}
                  </div>
                ))}
              </div>
            ))}
            {q && hidden.length === 0 && <p className="menu-empty">No fields match</p>}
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
