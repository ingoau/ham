// Saved views: a filter, sort, grouping and columns under a name. Two are
// built in: every account, and the ones that need you.
import { EMPTY_FILTER, type Account, type AccountFilter, type SavedView, type ViewSettings } from '@shared/types'
import { matchesFilter } from './view'

export const ATTENTION_FILTER: AccountFilter = { tags: [], tagMode: 'any', status: ['signed-out', 'attention'] }

export interface ViewChoice {
  id: string
  name: string
  builtin: boolean
  filter: AccountFilter
  saved?: SavedView
}

export function viewChoices(view: ViewSettings): ViewChoice[] {
  return [
    { id: 'all', name: 'All accounts', builtin: true, filter: EMPTY_FILTER },
    { id: 'attention', name: 'Needs attention', builtin: true, filter: ATTENTION_FILTER },
    ...view.savedViews.map((s) => ({ id: s.id, name: s.name, builtin: false, filter: s.filter, saved: s }))
  ]
}

/** The view after switching to `choice`: a built-in view only sets the filter. */
export function applyChoice(view: ViewSettings, choice: ViewChoice): ViewSettings {
  if (!choice.saved) return { ...view, filter: choice.filter, activeView: choice.id }
  const s = choice.saved
  return {
    ...view,
    filter: s.filter,
    sortBy: s.sortBy,
    sortDir: s.sortDir,
    groupBy: s.groupBy,
    groupTpl: s.groupTpl,
    columns: s.columns,
    colWidths: s.colWidths ? { ...view.colWidths, ...s.colWidths } : view.colWidths,
    activeView: s.id
  }
}

/** What saving the current view as `name` (or over `id`) keeps. */
export function snapshot(view: ViewSettings, id: string, name: string): SavedView {
  // Widths go along for the columns it shows.
  const colWidths = Object.fromEntries(Object.entries(view.colWidths).filter(([c]) => view.columns.includes(c)))
  return { id, name, filter: view.filter, sortBy: view.sortBy, sortDir: view.sortDir, groupBy: view.groupBy, groupTpl: view.groupTpl, columns: view.columns, colWidths }
}

const sameFilter = (a: AccountFilter, b: AccountFilter) =>
  a.tagMode === b.tagMode && [...a.tags].sort().join() === [...b.tags].sort().join() && [...a.status].sort().join() === [...b.status].sort().join()

/** Whether the list has moved away from the active view since switching to it. */
export function isModified(view: ViewSettings, choice: ViewChoice | undefined): boolean {
  if (!choice) return false
  if (!choice.saved) return !sameFilter(view.filter, choice.filter)
  const s = choice.saved
  return (
    !sameFilter(view.filter, s.filter) ||
    view.sortBy !== s.sortBy ||
    view.sortDir !== s.sortDir ||
    view.groupBy !== s.groupBy ||
    (view.groupBy === 'tpl' && view.groupTpl !== s.groupTpl) ||
    view.columns.join() !== s.columns.join() ||
    // A view saved with widths: resizing one of its columns can be saved to it.
    (!!s.colWidths && view.columns.some((c) => c in s.colWidths! && view.colWidths[c] !== s.colWidths![c]))
  )
}

export function activeChoice(view: ViewSettings): ViewChoice | undefined {
  return viewChoices(view).find((c) => c.id === view.activeView)
}

export function countFor(accounts: readonly Account[], filter: AccountFilter, knownTags: Set<string>): number {
  let n = 0
  for (const a of accounts) if (matchesFilter(a, filter, knownTags)) n++
  return n
}

export const newViewId = () => `v${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
