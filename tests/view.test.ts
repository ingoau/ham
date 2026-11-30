import { describe, expect, it } from 'vitest'
import { DEFAULT_VIEW, NO_TAGS, type Account, type AccountFilter, type StatusFilter } from '../src/shared/types'
import { attentionChecked, badgeFor, buildView, matchesFilter, needsAttention, statusText, toggleStatus } from '../src/renderer/src/view'

const NOW = Date.parse('2026-11-23T12:00:00Z')
let n = 0
function acct(p: Partial<Account>): Account {
  n++
  return {
    id: `a${n}`,
    email: `user${n}@example.com`,
    localName: '',
    firstName: 'Fiona',
    lastName: `Hack${n}`,
    phone: '',
    hasLegalName: false,
    status: 'signed-in',
    fresh: false,
    pinned: false,
    groupId: null,
    tagIds: [],
    expiresAt: null,
    addedAt: new Date(NOW - (100 - n) * 1000).toISOString(),
    pending: null,
    slack: { linked: null, session: false, profile: {} },
    ...p
  }
}
const noTpl = { line1: new Map(), line2: new Map(), group: new Map() }

describe('statusText and badges', () => {
  it('counts down the 15-minute attempt', () => {
    const a = acct({ status: 'waiting', fresh: true, pending: { startedAt: new Date(NOW - 60_000).toISOString(), startsAt: null, autoCode: null, second: 'totp', message: null, expired: false } })
    expect(statusText(a, false, NOW)).toBe('Enter the emailed code · 14:00')
    expect(statusText(a, true, NOW)).toBe('Waiting for the email…')
    expect(badgeFor(a, false)?.label).toBe('Needs code')
    expect(badgeFor(a, true)?.label).toBe('Auto code')
  })
  it('names what went wrong in the badge', () => {
    const pending = { startedAt: null, startsAt: null, autoCode: null, second: 'totp' as const, message: 'no-account', expired: false }
    expect(badgeFor(acct({ status: 'failed', fresh: true, pending }), false)?.label).toBe('No account')
    expect(badgeFor(acct({ status: 'failed', fresh: true, pending: { ...pending, message: 'Couldn’t start the sign-in' } }), false)?.label).toBe('Failed')
    expect(badgeFor(acct({ status: 'stuck', fresh: true }), false)?.label).toBe('Passkey')
  })
  it('shows queue starts', () => {
    const a = acct({ status: 'queued', fresh: true, pending: { startedAt: null, startsAt: new Date(NOW + 95_000).toISOString(), autoCode: null, second: 'totp', message: null, expired: false } })
    expect(statusText(a, false, NOW)).toBe('Starts in 1:35')
  })
})

describe('buildView', () => {
  it('shows pending accounts by their email’s local part and sorts', () => {
    const a = acct({ firstName: 'Zed' })
    const b = acct({ firstName: 'Amy' })
    const c = acct({ status: 'sending', fresh: true, email: 'new@example.com', firstName: '', lastName: '' })
    const v = buildView([a, b, c], DEFAULT_VIEW, noTpl, false, NOW)
    expect(v.groups[0].rows.map((r) => r.title)).toEqual([`Amy Hack${b.id.slice(1)}`, 'new', `Zed Hack${a.id.slice(1)}`])
  })
  it('groups by status in a fixed order and skips collapsed groups in the visible order', () => {
    const ok = acct({})
    const out = acct({ status: 'signed-out' })
    const bad = acct({ status: 'failed', fresh: true })
    const view = { ...DEFAULT_VIEW, groupBy: 'status' as const, collapsed: { 'status:Signed out': true } }
    const v = buildView([ok, out, bad], view, noTpl, false, NOW)
    expect(v.groups.map((g) => g.name)).toEqual(['Needs attention', 'Signed out', 'Signed in'])
    expect(v.order).toEqual([bad.id, ok.id])
  })
  it('names accounts still waiting on a code "Needs code", in the pill and the group alike', () => {
    const waiting = acct({ status: 'waiting', fresh: true })
    expect(badgeFor(waiting, false)?.label).toBe('Needs code')
    const v = buildView([waiting, acct({})], { ...DEFAULT_VIEW, groupBy: 'status' as const }, noTpl, false, NOW)
    expect(v.groups.map((g) => g.name)).toEqual(['Needs code', 'Signed in'])
  })
  it('puts pinned accounts first and keeps manual order', () => {
    const a = acct({ firstName: 'Zed' })
    const b = acct({ firstName: 'Amy', pinned: true })
    const c = acct({ firstName: 'Bob' })
    const v = buildView([a, b, c], { ...DEFAULT_VIEW, sortBy: 'manual' }, noTpl, false, NOW)
    expect(v.groups.map((g) => g.name)).toEqual(['Pinned', 'Accounts'])
    expect(v.order).toEqual([b.id, a.id, c.id])
    expect(v.draggable).toBe(true)
  })
  it('shows your groups in order, including empty ones, then ungrouped', () => {
    const a = acct({ firstName: 'Zed', groupId: 'g2' })
    const b = acct({ firstName: 'Amy' })
    const c = acct({ firstName: 'Bob', groupId: 'gone' })
    const d = acct({ firstName: 'Cat', groupId: 'g2', pinned: true })
    const groups = [
      { id: 'g1', name: 'Empty' },
      { id: 'g2', name: 'Clubs' }
    ]
    const v = buildView([a, b, c, d], { ...DEFAULT_VIEW, sortBy: 'manual', groupBy: 'none' }, noTpl, false, NOW, groups)
    expect(v.groups.map((g) => [g.name, g.rows.length])).toEqual([
      ['Pinned', 1],
      ['Empty', 0],
      ['Clubs', 1],
      ['Ungrouped', 2]
    ])
    expect(v.order).toEqual([d.id, a.id, b.id, c.id])
    // Automatic grouping hides your groups.
    const byStatus = buildView([a, b], { ...DEFAULT_VIEW, groupBy: 'status' }, noTpl, false, NOW, groups)
    expect(byStatus.groups.map((g) => g.name)).toEqual(['Signed in'])
    // None (the default): one list under Pinned, still in your order, with no group to move into.
    const flat = buildView([a, b, c, d], { ...DEFAULT_VIEW, sortBy: 'manual' }, noTpl, false, NOW, groups)
    expect(flat.groups.map((g) => [g.name, g.rows.length, g.groupId])).toEqual([
      ['Pinned', 1, undefined],
      ['Accounts', 3, undefined]
    ])
    expect(flat.draggable).toBe(true)
  })
  it('picks the best name: local, Slack display, Slack full, then Hack Club', () => {
    const local = acct({ localName: 'Main', slack: { linked: true, session: true, profile: { display_name: 'disp', real_name: 'Real' } } })
    const disp = acct({ slack: { linked: true, session: true, profile: { display_name: 'disp2', real_name: 'Real' } } })
    const full = acct({ slack: { linked: true, session: true, profile: { display_name: '', real_name: 'Real3' } } })
    const hca = acct({ firstName: 'Amy' })
    const v = buildView([local, disp, full, hca], { ...DEFAULT_VIEW, sortBy: 'manual' }, noTpl, false, NOW)
    expect(v.groups[0].rows.map((r) => r.title)).toEqual(['Main', 'disp2', 'Real3', `Amy Hack${hca.id.slice(1)}`])
    const hcaOnly = buildView([local], { ...DEFAULT_VIEW, line1: 'hca' }, noTpl, false, NOW)
    expect(hcaOnly.groups[0].rows[0].title).toBe(`Fiona Hack${local.id.slice(1)}`)
  })
  it('shows local names, falling back to the Hack Club name', () => {
    const a = acct({ firstName: 'Zed', localName: 'Main' })
    const b = acct({ firstName: 'Amy' })
    const local = buildView([a, b], { ...DEFAULT_VIEW, line1: 'local', line2: 'hca' }, noTpl, false, NOW)
    // Falls back to the Hack Club name, and sorts by what's shown.
    expect(local.groups[0].rows.map((r) => [r.title, r.sub])).toEqual([
      [`Amy Hack${b.id.slice(1)}`, b.email],
      ['Main', `Zed Hack${a.id.slice(1)}`]
    ])
  })
  it('filters by tags and status, and stops manual dragging while filtered', () => {
    const a = acct({ firstName: 'Amy', tagIds: ['t1', 't2'] })
    const b = acct({ firstName: 'Bob', tagIds: ['t1'], status: 'signed-out' })
    const c = acct({ firstName: 'Cat', tagIds: ['gone'] })
    const groups = [{ id: 'g1', name: 'Empty' }]
    const known = new Set(['t1', 't2'])
    const view = (filter: Partial<AccountFilter>) => ({ ...DEFAULT_VIEW, sortBy: 'manual' as const, filter: { ...DEFAULT_VIEW.filter, ...filter } })
    const plain = buildView([a, b, c], view({}), noTpl, false, NOW, groups, known)
    expect(plain.filtering).toBe(false)
    expect(plain.draggable).toBe(true)
    const v = buildView([a, b, c], view({ tags: ['t1'] }), noTpl, false, NOW, groups, known)
    expect(v.visible).toEqual([a.id, b.id])
    expect(v.total).toBe(3)
    expect(v.filtering).toBe(true)
    expect(v.draggable).toBe(false)
    expect(buildView([a, b, c], view({ tags: ['t1'], status: ['signed-out'] }), noTpl, false, NOW, groups, known).visible).toEqual([b.id])
    // A deleted tag left in the filter doesn't count as filtering.
    const stale = buildView([a, b, c], view({ tags: ['gone'] }), noTpl, false, NOW, groups, known)
    expect([stale.filtering, stale.draggable, stale.visible.length]).toEqual([false, true, 3])
  })
  it('matches any or all tags, and accounts with no (known) tags', () => {
    const known = new Set(['t1', 't2'])
    const f = (p: Partial<AccountFilter>): AccountFilter => ({ tags: [], tagMode: 'any', status: [], ...p })
    const both = acct({ tagIds: ['t1', 't2'] })
    const one = acct({ tagIds: ['t1'] })
    const stale = acct({ tagIds: ['gone'] })
    expect([both, one, stale].map((x) => matchesFilter(x, f({ tags: ['t1', 't2'] }), known))).toEqual([true, true, false])
    expect([both, one, stale].map((x) => matchesFilter(x, f({ tags: ['t1', 't2'], tagMode: 'all' }), known))).toEqual([true, false, false])
    expect([both, one, stale].map((x) => matchesFilter(x, f({ tags: [NO_TAGS] }), known))).toEqual([false, false, true])
    expect([both, one, stale].map((x) => matchesFilter(x, f({ tags: [NO_TAGS, 't2'] }), known))).toEqual([true, false, true])
    // A filter on a deleted tag alone shows everything rather than nothing.
    expect(matchesFilter(one, f({ tags: ['gone'] }), known)).toBe(true)
    expect(matchesFilter(one, f({ status: ['attention'] }), known)).toBe(false)
  })
  it('filters by Needs attention or by one of its parts, and ticks the parts with it', () => {
    const f = (status: StatusFilter[]): AccountFilter => ({ tags: [], tagMode: 'any', status })
    const twoFa = acct({ status: 'needs2fa' })
    const none = acct({ status: 'failed', pending: { message: 'no-account' } as Account['pending'] })
    const out = acct({ status: 'signed-out' })
    expect([twoFa, none, out].map((x) => matchesFilter(x, f(['attention'])))).toEqual([true, true, false])
    expect([twoFa, none, out].map((x) => matchesFilter(x, f(['no-account'])))).toEqual([false, true, false])
    expect(needsAttention(out)).toBe(false)
    expect(needsAttention(twoFa)).toBe(true)
    // Ticking the umbrella ticks every part; unticking a part leaves the others.
    expect(toggleStatus([], 'attention')).toEqual(['attention'])
    expect(attentionChecked(['attention'])).toBe(true)
    const less = toggleStatus(['attention'], 'passkey')
    expect(less.sort()).toEqual(['failed', 'needs2fa', 'no-account'])
    expect(attentionChecked(less)).toBe('mixed')
    expect(toggleStatus(less, 'passkey')).toEqual(['attention'])
    expect(toggleStatus(less, 'attention')).toEqual(['attention'])
    expect(toggleStatus(['signed-in', 'attention'], 'attention')).toEqual(['signed-in'])
  })
})
