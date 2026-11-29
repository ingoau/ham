// The grid's columns: built-in ones (name, email, status…), one per profile
// field ("f:<field id>") and, with template columns on, one per template
// ("t:<template column id>"). A view keeps the ids of the columns it shows.
import { fieldEditable, fieldValue, GROUP_HAM, type FieldDef } from '@shared/fields'
import type { Account, AccountGroup, AccountTag, SortBy, TemplateColumn, ViewSettings } from '@shared/types'
import { skipReason } from './bulk'
import { formatDate, formatShortDate, gridName } from './util'
import { statusLabel } from './status'
import { STATUS_RANK } from './view'

export type ColumnKind = 'name' | 'email' | 'status' | 'tags' | 'group' | 'expires' | 'added' | 'field' | 'template'

export interface Column {
  id: string
  kind: ColumnKind
  label: string
  /** Where it's listed in the Columns menu. */
  section: string
  width: number
  /** No narrower than this (the Status column fits its widest pill). */
  minWidth?: number
  /** The profile field behind a field column. */
  field?: FieldDef
  template?: TemplateColumn
}

/** Built-in columns sit with HAM's own fields, named as the bulk field picker names them. */
export const SECTION_ACCOUNT = GROUP_HAM
export const SECTION_TEMPLATES = 'Template columns'

const BUILTIN: Column[] = [
  { id: 'name', kind: 'name', label: 'Name', section: SECTION_ACCOUNT, width: 220 },
  { id: 'email', kind: 'email', label: 'Email', section: SECTION_ACCOUNT, width: 220 },
  { id: 'status', kind: 'status', label: 'Status', section: SECTION_ACCOUNT, width: 130, minWidth: 112 },
  { id: 'tags', kind: 'tags', label: 'Tags', section: SECTION_ACCOUNT, width: 150 },
  { id: 'group', kind: 'group', label: 'Group', section: SECTION_ACCOUNT, width: 130 },
  { id: 'expires', kind: 'expires', label: 'Session expires', section: SECTION_ACCOUNT, width: 130 },
  { id: 'added', kind: 'added', label: 'Added', section: SECTION_ACCOUNT, width: 120 }
]

const WIDTH: Record<string, number> = { local: 150, first: 130, last: 130, phone: 150, real_name: 170, display_name: 140, title: 160, pronouns: 110, tz: 170 }

export const fieldColumnId = (field: FieldDef) => `f:${field.id}`

/** Every column there could be. */
export function allColumns(fields: readonly FieldDef[], view: Pick<ViewSettings, 'templateColumns' | 'tplColumns'>): Column[] {
  const cols = [...BUILTIN]
  for (const field of fields) {
    // The HAM field (local name) sits with the account's own columns.
    const section = field.group === GROUP_HAM ? SECTION_ACCOUNT : field.group
    cols.push({ id: fieldColumnId(field), kind: 'field', label: field.name, section, width: WIDTH[field.id] ?? 160, field })
  }
  if (view.templateColumns) {
    for (const t of view.tplColumns) cols.push({ id: `t:${t.id}`, kind: 'template', label: t.name || 'Template', section: SECTION_TEMPLATES, width: 180, template: t })
  }
  return cols
}

/** The view's columns that exist (a Slack field can go away), name first. */
export function visibleColumns(ids: readonly string[], all: readonly Column[]): Column[] {
  const byId = new Map(all.map((c) => [c.id, c]))
  const out = ids.map((id) => byId.get(id)).filter((c): c is Column => !!c)
  const name = byId.get('name')
  return name ? [name, ...out.filter((c) => c.id !== 'name')] : []
}

/** Why a cell can't be edited, or null when it can. */
export function readOnlyReason(a: Account, col: Column): string | null {
  if (col.kind !== 'field' || !col.field) return col.kind === 'template' ? 'Template column' : 'Read-only'
  if (!fieldEditable(col.field)) return 'Only a Slack admin can change this'
  return skipReason(a, col.field)
}

export const isEditable = (a: Account, col: Column) => readOnlyReason(a, col) === null

export interface CellContext {
  groups: readonly AccountGroup[]
  tags: readonly AccountTag[]
  /** Rendered template columns: column id → account id → value. */
  templates: Map<string, Map<string, string>>
  /** Unapplied edits (see pendingKey). */
  pending: ReadonlyMap<string, string>
  /** Why an unapplied edit can't be applied, by pendingKey. Without it, each value is checked on its own. */
  problems?: ReadonlyMap<string, string>
}

export const pendingKey = (accountId: string, fieldId: string) => `${accountId}\u0000${fieldId}`
export const splitPendingKey = (key: string) => {
  const i = key.indexOf('\u0000')
  return { accountId: key.slice(0, i), fieldId: key.slice(i + 1) }
}

/** What a cell shows as text (and what copying it gives). */
export function cellText(a: Account, col: Column, ctx: CellContext): string {
  switch (col.kind) {
    case 'name':
      return gridName(a)
    case 'email':
      return a.email
    case 'status':
      return statusLabel(a)
    case 'tags':
      return ctx.tags
        .filter((t) => a.tagIds.includes(t.id))
        .map((t) => t.name)
        .join(', ')
    case 'group':
      return ctx.groups.find((g) => g.id === a.groupId)?.name ?? ''
    case 'expires':
      if (!a.expiresAt) return ''
      return Date.parse(a.expiresAt) <= Date.now() ? `Expired ${formatShortDate(a.expiresAt)}` : formatShortDate(a.expiresAt)
    case 'added':
      return formatDate(a.addedAt)
    case 'template':
      return ctx.templates.get(col.id)?.get(a.id) ?? ''
    case 'field': {
      const key = pendingKey(a.id, col.field!.id)
      return ctx.pending.has(key) ? ctx.pending.get(key)! : fieldValue(a, col.field!)
    }
  }
}

/** The sort for a column: a fixed one where there is one, otherwise by what the column shows. */
export function sortFor(col: Column): SortBy {
  switch (col.kind) {
    case 'name':
      return 'line1'
    case 'email':
      return 'email'
    case 'status':
      return 'status'
    case 'added':
      return 'added'
    default:
      return `col:${col.id}`
  }
}

export const isDateColumn = (col: Column | undefined) => col?.kind === 'expires' || col?.kind === 'added'

/** The sorts that aren't a column's own. "Hack Club name" and "Slack display name" are from before columns, kept for views that use them. */
export const FIXED_SORTS: [SortBy, string][] = [
  ['manual', 'Manual'],
  ['line1', 'Name'],
  ['email', 'Email'],
  ['added', 'Date added'],
  ['status', 'Status'],
  ['hca', 'Hack Club name'],
  ['sdisplay', 'Slack display name']
]

/** A sort's name, as the Sort menu shows it. */
export function sortLabel(sortBy: SortBy, all: readonly Column[]): string {
  return FIXED_SORTS.find(([v]) => v === sortBy)?.[1] ?? all.find((c) => sortFor(c) === sortBy)?.label ?? 'a hidden column'
}

/** Whether a sort starts with the latest (dates) rather than A–Z. */
export const sortsNewestFirst = (sortBy: SortBy, all: readonly Column[]) => sortBy === 'added' || isDateColumn(all.find((c) => sortFor(c) === sortBy))

/** A header that stands for one of the older fixed sorts. */
export const headerSorted = (col: Column, sortBy: SortBy) =>
  sortBy === sortFor(col) || (sortBy === 'sdisplay' && col.id === 'f:display_name') || (sortBy === 'hca' && col.id === 'f:first')

/** What a column sorts an account by (saved values, not unapplied edits): null when it's empty. */
export function sortValue(a: Account, col: Column, ctx: Omit<CellContext, 'pending'>): string | number | null {
  switch (col.kind) {
    case 'status':
      return STATUS_RANK[a.status]
    case 'expires':
      return a.expiresAt ? Date.parse(a.expiresAt) || null : null
    case 'added':
      return Date.parse(a.addedAt) || null
    default: {
      const text = cellText(a, col, { ...ctx, pending: NO_PENDING }).trim()
      return text ? text : null
    }
  }
}

const NO_PENDING: ReadonlyMap<string, string> = new Map()

export { statusLabel } from './status'

/** Accounts that need you: stuck signing in (see view.ts). */
export { needsAttention } from './view'
