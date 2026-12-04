import type { ReactNode } from 'react'
import { AlertTriangle, ArrowDownUp, ChevronDown, Columns3, Layers, ListFilter, Plus, Search, Undo2 } from 'lucide-react'
import { DEFAULT_VIEW, EMPTY_FILTER, type Account, type AccountFilter, type AccountTag, type ViewSettings } from '@shared/types'
import { sortLabel, sortsNewestFirst, type Column } from '../columns'
import type { BulkProgress } from '../useBulkJob'
import { filterCount as countFilters } from '../view'
import { activeChoice, countFor, isModified, viewChoices, type ViewChoice } from '../views'
import { shortcutText } from '../shortcuts'
import { ColumnsMenu } from './ColumnsMenu'
import { Kbd } from './Kbd'
import { FilterMenu } from './FilterMenu'
import { GROUPS, GroupOptions, SortOptions } from './ViewOptions'
import { ViewsMenu } from './ViewsMenu'

interface Props {
  view: ViewSettings
  accounts: Account[]
  tags: AccountTag[]
  knownTags: Set<string>
  /** Accounts that need you (stuck signing in: Needs attention). */
  attention: number
  shown: number
  filtering: boolean
  /** The grid shows its own Clear filter (nothing matches). */
  filteredEmpty?: boolean
  filterOpen: boolean
  onFilterOpen(open: boolean): void
  onFilter(filter: AccountFilter): void
  onTagMenu(tag: AccountTag): void
  onView(view: ViewSettings): void
  onChooseView(choice: ViewChoice): void
  onSaveNewView(): void
  onSaveOverView(choice: ViewChoice): void
  onViewMenu(choice: ViewChoice): void
  columns: Column[]
  /** The columns on show, which the sort menu offers. */
  shownColumns: Column[]
  onAddTemplate(): void
  onEditTemplate(column: Column): void
  pending: number
  invalid: number
  onUndo(): void
  /** Select the first invalid cell. */
  onShowError(): void
  onDiscard(): void
  onApply(): void
  progress: BulkProgress | null
  onCancelProgress(): void
  mod: string
  undoKey: string
  filterKey: string
  onOpenPalette(): void
  onAdd(): void
  /** Demo mode (nothing is sent anywhere): a badge by the wordmark. */
  demo?: boolean
  /** The settings button with its menu. */
  settings: ReactNode
}

export function Toolbar(p: Props) {
  const { view } = p
  const mac = p.mod === '⌘'
  // Apply counts only the changes that can be applied; the error chip counts the rest.
  const valid = p.pending - p.invalid
  const active = activeChoice(view)
  const modified = isModified(view, active)
  const attentionOn = active?.id === 'attention' && !modified
  const attentionLabel = `${p.attention} ${p.attention === 1 ? 'needs' : 'need'} attention`
  const activeCount = active ? countFor(p.accounts, active.filter, p.knownTags) : p.shown
  const filterN = countFilters(view.filter, p.knownTags)
  // Lit only for a sort you chose: not the default (name A–Z), and not your own drag order.
  const sorted = view.sortBy !== 'manual' && (view.sortBy !== DEFAULT_VIEW.sortBy || view.sortDir !== DEFAULT_VIEW.sortDir)
  // Group lights up for any grouping but None.
  const grouped = view.groupBy !== DEFAULT_VIEW.groupBy
  const sortName = view.sortBy === 'manual' ? 'your order' : sortLabel(view.sortBy, p.columns)
  const reversed = view.sortBy !== 'manual' && (view.sortDir === 'desc') !== sortsNewestFirst(view.sortBy, p.columns)
  const groupName = GROUPS.find(([g]) => g === view.groupBy)?.[1].replace('…', '') ?? ''
  const sortTitle = `Sort: by ${sortName}${reversed ? ', reversed' : ''}`
  const groupTitle = grouped ? `Group: by ${groupName.toLowerCase()}` : 'Group'
  // On, the label carries the value ("Sort: Email ↓", "Group: Status"); the accessible name stays "Sort" or "Group".
  const sortText = sorted ? `Sort: ${sortName} ${view.sortDir === 'desc' ? '↓' : '↑'}` : 'Sort'
  const groupText = grouped ? `Group: ${groupName}` : 'Group'
  return (
    <header className="toolbar">
      <span className="brand">HAM</span>
      {p.demo && <span className="demo-badge">Demo</span>}
      <ViewsMenu
        view={view}
        accounts={p.accounts}
        knownTags={p.knownTags}
        onChoose={p.onChooseView}
        onSaveNew={p.onSaveNewView}
        onSaveOver={p.onSaveOverView}
        onViewMenu={p.onViewMenu}
      >
        {/* A fixed width, so the tools after it stay put whatever the view's name, count or Edited mark. */}
        <button className="view-button" aria-haspopup="menu" title={active?.name ?? 'Custom view'}>
          <span className="view-name">{active?.name ?? 'Custom view'}</span>
          <span className="view-count">{modified ? p.shown : activeCount}</span>
          {modified && (
            <span className="view-edited">
              <span aria-hidden>•</span> Edited
            </span>
          )}
          <ChevronDown size={12} aria-hidden />
        </button>
      </ViewsMenu>
      <span className="toolbar-sep" aria-hidden />
      <FilterMenu
        open={p.filterOpen}
        onOpenChange={p.onFilterOpen}
        filter={view.filter}
        tags={p.tags}
        accounts={p.accounts}
        onChange={p.onFilter}
        onTagMenu={p.onTagMenu}
      >
        <button
          data-filter-button
          className={`tool-btn${p.filtering ? ' active' : ''}`}
          aria-label={p.filtering ? `Filter (${filterN} on)` : 'Filter'}
          title={`Filter (${p.filterKey})`}
        >
          <ListFilter size={14} aria-hidden />
          <span className="tool-label">Filter</span>
          {p.filtering && <span className="icon-badge" aria-hidden>{filterN}</span>}
        </button>
      </FilterMenu>
      {/* Sort and Group tint only when they differ from the default (name A–Z; None). */}
      <SortOptions view={view} columns={p.shownColumns} onChange={p.onView}>
        <button className={`tool-btn${sorted ? ' active' : ''}`} aria-label="Sort" title={sortTitle}>
          <ArrowDownUp size={14} aria-hidden />
          <span className="tool-label">{sortText}</span>
        </button>
      </SortOptions>
      <GroupOptions view={view} onChange={p.onView}>
        <button className={`tool-btn${grouped ? ' active' : ''}`} aria-label="Group" title={groupTitle}>
          <Layers size={14} aria-hidden />
          <span className="tool-label">{groupText}</span>
        </button>
      </GroupOptions>
      <ColumnsMenu view={view} all={p.columns} onView={p.onView} onAddTemplate={p.onAddTemplate} onEditTemplate={p.onEditTemplate}>
        <button className="tool-btn" aria-label="Columns" title="Columns">
          <Columns3 size={14} aria-hidden />
          <span className="tool-label">Columns</span>
        </button>
      </ColumnsMenu>
      {p.filtering && !p.filteredEmpty && (
        <button className="text-action clear-filter" onClick={() => p.onFilter(EMPTY_FILTER)}>
          Clear filter
        </button>
      )}

      <span className="toolbar-space" />

      {/* Right of the spacer, so it comes and goes without moving the tools on the left. */}
      {(p.attention > 0 || attentionOn) && (
        <button
          className="attention-chip"
          aria-label={attentionLabel}
          title={attentionLabel}
          aria-pressed={attentionOn}
          onClick={() => p.onChooseView(viewChoices(view).find((c) => c.id === (attentionOn ? 'all' : 'attention'))!)}
        >
          <AlertTriangle size={11} aria-hidden />
          {attentionLabel}
        </button>
      )}
      {/* Keeps the ⚠ chip apart from the progress and edit groups that follow it. */}
      {(p.attention > 0 || attentionOn) && (p.progress || p.pending > 0) && <span className="toolbar-sep attention-sep" aria-hidden />}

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
        // One segmented control: undo | [N errors] Discard | Apply.
        <div className="pending-group" role="group" aria-label="Unapplied changes">
          <button className="pending-seg pending-undo" aria-label="Undo" title={`Undo (${p.undoKey})`} onClick={p.onUndo}>
            <Undo2 size={14} aria-hidden />
          </button>
          {p.invalid > 0 && (
            <div className="pending-errors-seg">
              <button className="pending-errors" title="Show first error" onClick={p.onShowError}>
                {p.invalid} {p.invalid === 1 ? 'error' : 'errors'}
              </button>
            </div>
          )}
          <button className="pending-seg" onClick={p.onDiscard}>
            Discard
          </button>
          <button className="pending-seg pending-apply apply-btn" onClick={p.onApply}>
            {valid > 0 ? `Apply ${valid} ${valid === 1 ? 'change' : 'changes'}` : 'Review changes'}
          </button>
        </div>
      )}
      {p.pending > 0 && <span className="toolbar-sep pending-sep" aria-hidden />}

      <button className="search-button" onClick={p.onOpenPalette} aria-keyshortcuts={p.mod === '⌘' ? 'Meta+K' : 'Control+K'}>
        <Search size={13} aria-hidden />
        <span className="search-label">Search</span>
        <Kbd id="palette" mac={mac} />
      </button>
      <button className="icon-btn" aria-label="Add account" title={`Add accounts (${shortcutText('add', mac)})`} onClick={p.onAdd}>
        <Plus size={16} aria-hidden />
      </button>
      {p.settings}
    </header>
  )
}
