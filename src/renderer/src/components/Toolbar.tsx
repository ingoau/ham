import type { ReactNode } from 'react'
import { AlertTriangle, ArrowDownUp, ChevronDown, Columns3, ListFilter, Plus, Search, Undo2 } from 'lucide-react'
import { EMPTY_FILTER, type Account, type AccountFilter, type AccountTag, type ViewSettings } from '@shared/types'
import type { Column } from '../columns'
import type { BulkProgress } from '../useBulkJob'
import { filterCount as countFilters } from '../view'
import { activeChoice, countFor, isModified, viewChoices, type ViewChoice } from '../views'
import { ColumnsMenu } from './ColumnsMenu'
import { FilterMenu } from './FilterMenu'
import { ViewOptions } from './ViewOptions'
import { ViewsMenu } from './ViewsMenu'

interface Props {
  view: ViewSettings
  accounts: Account[]
  tags: AccountTag[]
  knownTags: Set<string>
  /** Accounts that need you (signed out, stuck signing in). */
  attention: number
  shown: number
  filtering: boolean
  filterOpen: boolean
  onFilterOpen(open: boolean): void
  onFilter(filter: AccountFilter): void
  onNewTag(): void
  onTagMenu(tag: AccountTag): void
  onView(view: ViewSettings): void
  onChooseView(choice: ViewChoice): void
  onSaveNewView(): void
  onSaveOverView(choice: ViewChoice): void
  onViewMenu(choice: ViewChoice): void
  columns: Column[]
  onAddTemplate(): void
  onEditTemplate(column: Column): void
  pending: number
  invalid: number
  onUndo(): void
  onDiscard(): void
  onApply(): void
  progress: BulkProgress | null
  onCancelProgress(): void
  mod: string
  undoKey: string
  onOpenPalette(): void
  onAdd(): void
  /** The settings button with its menu. */
  settings: ReactNode
}

export function Toolbar(p: Props) {
  const { view } = p
  const active = activeChoice(view)
  const modified = isModified(view, active)
  const activeCount = active ? countFor(p.accounts, active.filter, p.knownTags) : p.shown
  const filterN = countFilters(view.filter, p.knownTags)
  return (
    <header className="toolbar">
      <span className="brand">HAM</span>
      <ViewsMenu
        view={view}
        accounts={p.accounts}
        knownTags={p.knownTags}
        onChoose={p.onChooseView}
        onSaveNew={p.onSaveNewView}
        onSaveOver={p.onSaveOverView}
        onViewMenu={p.onViewMenu}
      >
        <button className="view-button" aria-haspopup="menu">
          <span className="view-name">{active?.name ?? 'Custom view'}</span>
          {modified && <span className="view-edited" aria-label="Edited" />}
          <span className="view-count">{modified ? p.shown : activeCount}</span>
          <ChevronDown size={12} aria-hidden />
        </button>
      </ViewsMenu>
      {p.attention > 0 && active?.id !== 'attention' && (
        <button className="attention-chip" aria-label={`${p.attention} need attention`} onClick={() => p.onChooseView(viewChoices(view).find((c) => c.id === 'attention')!)}>
          <AlertTriangle size={11} aria-hidden />
          {p.attention}
        </button>
      )}
      <span className="toolbar-sep" aria-hidden />
      <FilterMenu
        open={p.filterOpen}
        onOpenChange={p.onFilterOpen}
        filter={view.filter}
        tags={p.tags}
        accounts={p.accounts}
        onChange={p.onFilter}
        onNewTag={p.onNewTag}
        onTagMenu={p.onTagMenu}
      >
        <button data-filter-button className={`tool-btn${p.filtering ? ' active' : ''}`} aria-label={p.filtering ? `Filter (${filterN} on)` : 'Filter'}>
          <ListFilter size={14} aria-hidden />
          <span className="tool-label">Filter</span>
          {p.filtering && <span className="icon-badge" aria-hidden>{filterN}</span>}
        </button>
      </FilterMenu>
      {p.filtering && (
        <button className="btn-link strong inline clear-filter" onClick={() => p.onFilter(EMPTY_FILTER)}>
          Clear filter
        </button>
      )}
      <ViewOptions view={view} onChange={p.onView}>
        <button className="tool-btn" aria-label="Sort and group">
          <ArrowDownUp size={14} aria-hidden />
          <span className="tool-label">Sort</span>
        </button>
      </ViewOptions>

      <span className="toolbar-space" />

      {p.progress && (
        <div className="progress-pill" role="status">
          <span className="progress-text">
            {p.progress.label} · {p.progress.done} of {p.progress.total}
          </span>
          <span className="progress-bar" aria-hidden>
            <span style={{ width: `${p.progress.total ? (100 * p.progress.done) / p.progress.total : 0}%` }} />
          </span>
          <button className="btn-link inline" disabled={p.progress.cancelling} onClick={p.onCancelProgress}>
            {p.progress.cancelling ? 'Stopping…' : 'Cancel'}
          </button>
        </div>
      )}

      {p.pending > 0 && (
        <div className="pending-cluster" role="group" aria-label="Unapplied changes">
          <span className={`pending-count${p.invalid ? ' has-invalid' : ''}`} role="status">
            <span className="dot" aria-hidden />
            {p.pending} {p.pending === 1 ? 'change' : 'changes'}
            {p.invalid > 0 && ` · ${p.invalid} invalid`}
          </span>
          <button className="icon-btn" aria-label="Undo" title={`Undo (${p.undoKey})`} onClick={p.onUndo}>
            <Undo2 size={14} aria-hidden />
          </button>
          <button className="btn btn-small btn-quiet" onClick={p.onDiscard}>
            Discard
          </button>
          <button className="btn btn-small btn-primary" onClick={p.onApply}>
            Apply
          </button>
        </div>
      )}

      <button className="search-button" onClick={p.onOpenPalette} aria-keyshortcuts={p.mod === '⌘' ? 'Meta+K' : 'Control+K'}>
        <Search size={13} aria-hidden />
        <span className="search-label">Search</span>
        <kbd>{p.mod}K</kbd>
      </button>
      <ColumnsMenu view={view} all={p.columns} onView={p.onView} onAddTemplate={p.onAddTemplate} onEditTemplate={p.onEditTemplate}>
        <button className="icon-btn" aria-label="Columns" title="Columns">
          <Columns3 size={15} aria-hidden />
        </button>
      </ColumnsMenu>
      <button className="icon-btn" aria-label="Add account" title={`Add accounts (${p.mod}N)`} onClick={p.onAdd}>
        <Plus size={16} aria-hidden />
      </button>
      {p.settings}
    </header>
  )
}
