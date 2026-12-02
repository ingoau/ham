// Which accounts a filter or a built-in view takes. The renderer's list and the
// MCP server's list_accounts both use these.
import { EMPTY_FILTER, NO_TAGS, type Account, type AccountFilter, type AttentionPart, type StatusFilter, type ViewSettings } from './types'

export const ATTENTION_FILTER: AccountFilter = { tags: [], tagMode: 'any', status: ['attention'] }

export function statusBucket(a: Account): StatusFilter {
  if (a.status === 'signed-in') return 'signed-in'
  if (a.status === 'signed-out') return 'signed-out'
  if (a.status === 'failed' || a.status === 'stuck' || a.status === 'needs2fa') return 'attention'
  return 'adding'
}

/** Which part of Needs attention an account is in, or null. */
export function attentionPart(a: Account): AttentionPart | null {
  switch (a.status) {
    case 'needs2fa':
      return 'needs2fa'
    case 'stuck':
      return 'passkey'
    case 'failed':
      return a.pending?.message === 'no-account' ? 'no-account' : 'failed'
    default:
      return null
  }
}

/** Whether an account passes the sidebar filter. Tags that no longer exist are ignored. */
export function matchesFilter(a: Account, f: AccountFilter, knownTags?: Set<string>): boolean {
  if (f.status.length) {
    const part = attentionPart(a)
    if (!f.status.includes(statusBucket(a)) && !(part && f.status.includes(part))) return false
  }
  const own = knownTags ? a.tagIds.filter((t) => knownTags.has(t)) : a.tagIds
  const wanted = f.tags.filter((t) => t !== NO_TAGS && (!knownTags || knownTags.has(t)))
  const untagged = f.tags.includes(NO_TAGS)
  if (!wanted.length && !untagged) return true
  if (untagged && own.length === 0) return true
  if (!wanted.length) return false
  return f.tagMode === 'all' ? wanted.every((t) => own.includes(t)) : wanted.some((t) => own.includes(t))
}

/** A view's filter by id: the built-in 'all' and 'attention', or a saved view. Null if there's no such view. */
export function viewFilter(view: ViewSettings, id: string): AccountFilter | null {
  if (id === 'all') return EMPTY_FILTER
  if (id === 'attention') return ATTENTION_FILTER
  return view.savedViews.find((s) => s.id === id)?.filter ?? null
}
