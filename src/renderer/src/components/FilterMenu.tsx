import { Fragment, type ReactNode } from 'react'
import * as Popover from '@radix-ui/react-popover'
import { Ellipsis } from 'lucide-react'
import { EMPTY_FILTER, NO_TAGS, type Account, type AccountFilter, type AccountTag, type StatusFilter } from '@shared/types'
import { ATTENTION_FILTERS, STATUS_FILTERS, attentionChecked, attentionPart, filterActive, statusBucket, toggleStatus } from '../view'
import { CheckBox } from './ColumnsMenu'
import { TagDot } from './Tags'

interface Props {
  open: boolean
  onOpenChange(open: boolean): void
  filter: AccountFilter
  tags: AccountTag[]
  accounts: Account[]
  onChange(filter: AccountFilter): void
  /** Edit or delete a tag (a native menu). */
  onTagMenu(tag: AccountTag): void
  children: ReactNode
}

function CheckRow({
  checked,
  onToggle,
  children,
  count,
  extra,
  sub
}: {
  checked: boolean | 'mixed'
  onToggle(): void
  children: ReactNode
  count: number
  extra?: ReactNode
  /** One of the row above's parts: indented under it. */
  sub?: boolean
}) {
  return (
    <div className={`filter-item${sub ? ' sub' : ''}${count === 0 ? ' zero' : ''}`}>
      <button className="filter-check" role="checkbox" aria-checked={checked} onClick={onToggle}>
        <CheckBox checked={checked === true} mixed={checked === 'mixed'} />
        <span className="filter-label">{children}</span>
        <span className="filter-count">{count}</span>
      </button>
      {extra}
    </div>
  )
}

const toggle = <T,>(list: T[], value: T) => (list.includes(value) ? list.filter((v) => v !== value) : [...list, value])

/** The sidebar's filter: by tags (any or all) and by status. */
export function FilterMenu({ open, onOpenChange, filter, tags, accounts, onChange, onTagMenu, children }: Props) {
  const set = (patch: Partial<AccountFilter>) => onChange({ ...filter, ...patch })
  const known = new Set(tags.map((t) => t.id))
  const withTag = (id: string) => accounts.filter((a) => a.tagIds.includes(id)).length
  const untagged = accounts.filter((a) => !a.tagIds.some((t) => known.has(t))).length
  const inStatus = (s: StatusFilter) => accounts.filter((a) => statusBucket(a) === s || attentionPart(a) === s).length
  const realTags = filter.tags.filter((t) => t !== NO_TAGS && known.has(t)).length

  return (
    <Popover.Root open={open} onOpenChange={onOpenChange}>
      <Popover.Trigger asChild>{children}</Popover.Trigger>
      <Popover.Portal>
        <Popover.Content className="popover filter-menu" side="bottom" align="start" sideOffset={4} collisionPadding={12}>
          <div className="filter-scroll">
            {/* No tags yet: no Tags section. */}
            {(tags.length > 0 || filter.tags.includes(NO_TAGS)) && (
              <section className="filter-section" aria-labelledby="filter-tags">
                <div className="filter-head">
                  <h3 id="filter-tags">Tags</h3>
                  {realTags > 1 && (
                    <div className="segmented small" role="radiogroup" aria-label="Match">
                      <button className="seg" role="radio" aria-checked={filter.tagMode === 'any'} onClick={() => set({ tagMode: 'any' })}>
                        Any
                      </button>
                      <button className="seg" role="radio" aria-checked={filter.tagMode === 'all'} onClick={() => set({ tagMode: 'all' })}>
                        All
                      </button>
                    </div>
                  )}
                </div>
                {tags.map((t) => (
                  <CheckRow
                    key={t.id}
                    checked={filter.tags.includes(t.id)}
                    onToggle={() => set({ tags: toggle(filter.tags, t.id) })}
                    count={withTag(t.id)}
                    extra={
                      <button className="icon-btn small filter-more" aria-label={`Edit ${t.name}`} aria-haspopup="menu" onClick={() => onTagMenu(t)}>
                        <Ellipsis size={14} aria-hidden />
                      </button>
                    }
                  >
                    <span className="filter-tag" onContextMenu={(e) => (e.preventDefault(), onTagMenu(t))}>
                      <TagDot tag={t} />
                      {t.name}
                    </span>
                  </CheckRow>
                ))}
                <CheckRow checked={filter.tags.includes(NO_TAGS)} onToggle={() => set({ tags: toggle(filter.tags, NO_TAGS) })} count={untagged}>
                  <span className="muted">No tags</span>
                </CheckRow>
              </section>
            )}
            <section className="filter-section" aria-labelledby="filter-status">
              <div className="filter-head">
                <h3 id="filter-status">Status</h3>
              </div>
              {STATUS_FILTERS.map(([s, label]) => (
                <Fragment key={s}>
                  <CheckRow
                    checked={s === 'attention' ? attentionChecked(filter.status) : filter.status.includes(s)}
                    onToggle={() => set({ status: toggleStatus(filter.status, s) })}
                    count={inStatus(s)}
                  >
                    {label}
                  </CheckRow>
                  {s === 'attention' &&
                    ATTENTION_FILTERS.map(([part, partLabel]) => (
                      <CheckRow
                        key={part}
                        sub
                        checked={filter.status.includes('attention') || filter.status.includes(part)}
                        onToggle={() => set({ status: toggleStatus(filter.status, part) })}
                        count={inStatus(part)}
                      >
                        {partLabel}
                      </CheckRow>
                    ))}
                </Fragment>
              ))}
            </section>
          </div>
          {filterActive(filter, known) && (
            <div className="view-foot">
              <button className="text-action" onClick={() => onChange(EMPTY_FILTER)}>
                Clear filter
              </button>
            </div>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
