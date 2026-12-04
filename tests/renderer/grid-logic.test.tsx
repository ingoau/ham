// @vitest-environment happy-dom
// The grid's pure parts: ranges, TSV, paste and fill targets, columns, saved views and pending edits.
import { act, renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { FIXED_FIELDS } from '../../src/shared/fields'
import { DEFAULT_VIEW, EMPTY_FILTER } from '../../src/shared/types'
import { allColumns, cellText, readOnlyReason, visibleColumns } from '../../src/renderer/src/columns'
import { fillDownTargets, fillTargets, moveBy, parseTsv, pasteTargets, rangeOf, toTsv } from '../../src/renderer/src/grid'
import { usePendingEdits } from '../../src/renderer/src/usePendingEdits'
import { activeChoice, applyChoice, isModified, snapshot, viewChoices } from '../../src/renderer/src/views'
import { acct } from './helpers'

describe('TSV', () => {
  it('round-trips cells with tabs, line breaks and quotes', () => {
    const rows = [
      ['a', 'b\tc', 'd'],
      ['line\nbreak', 'say "hi"', '']
    ]
    expect(parseTsv(toTsv(rows))).toEqual(rows)
  })

  it('reads what spreadsheets put on the clipboard, trailing newline and all', () => {
    expect(parseTsv('x\ty\r\nz\tw\r\n')).toEqual([
      ['x', 'y'],
      ['z', 'w']
    ])
    expect(parseTsv('one')).toEqual([['one']])
  })
})

describe('paste and fill', () => {
  const range = rangeOf({ row: 1, col: 1 }, { row: 2, col: 2 })

  it('fills the whole selection with one copied value', () => {
    const t = pasteTargets([['v']], range, 10, 10)
    expect(t).toHaveLength(4)
    expect(t.every((x) => x.value === 'v')).toBe(true)
  })

  it('pastes a block from the top-left corner and cuts it off at the edges', () => {
    const t = pasteTargets(
      [
        ['a', 'b', 'c'],
        ['d', 'e', 'f']
      ],
      range,
      3,
      3
    )
    expect(t.map((x) => `${x.row},${x.col}=${x.value}`)).toEqual(['1,1=a', '1,2=b', '2,1=d', '2,2=e'])
  })

  it('repeats the selected rows down to where the fill handle stops', () => {
    const t = fillTargets(rangeOf({ row: 0, col: 0 }, { row: 1, col: 0 }), 4)
    expect(t.map((x) => [x.row, x.from])).toEqual([
      [2, 0],
      [3, 1],
      [4, 0]
    ])
  })

  it('copies the top row into the rest of the selection for ⌘D', () => {
    expect(fillDownTargets(rangeOf({ row: 0, col: 0 }, { row: 2, col: 1 })).map((x) => x.from)).toEqual([0, 0, 0, 0])
  })

  it('keeps arrow keys inside the grid', () => {
    expect(moveBy({ row: 0, col: 0 }, -1, -1, 3, 3)).toEqual({ row: 0, col: 0 })
    expect(moveBy({ row: 2, col: 2 }, 1, 1, 3, 3)).toEqual({ row: 2, col: 2 })
  })
})

describe('columns', () => {
  const all = allColumns(FIXED_FIELDS, { templateColumns: false, tplColumns: [] })

  it('always puts the name first and drops columns that no longer exist', () => {
    expect(visibleColumns(['email', 'f:gone', 'name'], all).map((c) => c.id)).toEqual(['name', 'email'])
  })

  it('names an account local name › Slack display › Slack full › Hack Club name', () => {
    const name = all.find((c) => c.id === 'name')!
    const ctx = { groups: [], tags: [], templates: new Map(), pending: new Map() }
    const a = acct({ firstName: 'Ann', lastName: 'Lee', slack: { linked: true, session: true, profile: { real_name: 'Ann L', display_name: 'ann' } } })
    expect(cellText(a, name, ctx)).toBe('ann')
    expect(cellText({ ...a, localName: 'Work' }, name, ctx)).toBe('Work')
    expect(cellText({ ...a, slack: { ...a.slack, profile: { real_name: 'Ann L' } } }, name, ctx)).toBe('Ann L')
    expect(cellText({ ...a, slack: { ...a.slack, profile: {} } }, name, ctx)).toBe('Ann Lee')
  })

  it('names an account still being added by its email’s local part', () => {
    const name = all.find((c) => c.id === 'name')!
    const ctx = { groups: [], tags: [], templates: new Map(), pending: new Map() }
    expect(cellText(acct({ status: 'sending', fresh: true, email: 'new.three@example.com', firstName: '', lastName: '' }), name, ctx)).toBe('new.three')
  })

  it('shows session expiry without this year’s year', () => {
    const col = all.find((c) => c.id === 'expires')!
    const ctx = { groups: [], tags: [], templates: new Map(), pending: new Map() }
    const year = new Date().getFullYear()
    const past = new Date(Date.now() - 86_400_000)
    const text = cellText(acct({ expiresAt: past.toISOString() }), col, ctx)
    expect(text.startsWith('Expired ')).toBe(true)
    if (past.getFullYear() === year) expect(text).not.toContain(String(year))
    expect(cellText(acct({ expiresAt: `${year - 1}-03-08T00:00:00Z` }), col, ctx)).toContain(String(year - 1))
  })

  it('shows an unapplied edit in place of the saved value', () => {
    const col = all.find((c) => c.id === 'f:first')!
    const a = acct({ firstName: 'Ann' })
    expect(cellText(a, col, { groups: [], tags: [], templates: new Map(), pending: new Map([[`${a.id}\u0000first`, 'Annie']]) })).toBe('Annie')
  })

  it('says why a cell is read-only', () => {
    const first = all.find((c) => c.id === 'f:first')!
    const title = all.find((c) => c.id === 'f:title')!
    expect(readOnlyReason(acct(), first)).toBeNull()
    expect(readOnlyReason(acct({ status: 'signed-out' }), first)).toBe('Signed out')
    expect(readOnlyReason(acct(), title)).toBe('Slack signed out')
    expect(readOnlyReason(acct(), all.find((c) => c.id === 'email')!)).toBe('Read-only')
  })

  it('adds template columns only when they are turned on', () => {
    const tplColumns = [{ id: 'x', name: 'Line', tpl: '{{ 1 }}' }]
    expect(allColumns(FIXED_FIELDS, { templateColumns: false, tplColumns }).some((c) => c.id === 't:x')).toBe(false)
    expect(allColumns(FIXED_FIELDS, { templateColumns: true, tplColumns }).some((c) => c.id === 't:x')).toBe(true)
  })
})

describe('saved views', () => {
  it('switches the filter for a built-in view and everything for a saved one', () => {
    const saved = snapshot({ ...DEFAULT_VIEW, sortBy: 'email', columns: ['name', 'email'] }, 'v1', 'Mine')
    const view = { ...DEFAULT_VIEW, savedViews: [saved] }
    const attention = viewChoices(view).find((c) => c.id === 'attention')!
    const v2 = applyChoice(view, attention)
    expect(v2.filter.status).toEqual(['attention'])
    expect(v2.sortBy).toBe(DEFAULT_VIEW.sortBy)
    const v3 = applyChoice(v2, viewChoices(v2).find((c) => c.id === 'v1')!)
    expect(v3).toMatchObject({ sortBy: 'email', columns: ['name', 'email'], filter: EMPTY_FILTER, activeView: 'v1' })
    expect(isModified(v3, activeChoice(v3))).toBe(false)
    expect(isModified({ ...v3, columns: ['name'] }, activeChoice(v3))).toBe(true)
  })
})

describe('saved views and column widths', () => {
  it('only counts widths the view saved as changes to it', () => {
    const saved = snapshot({ ...DEFAULT_VIEW, columns: ['name', 'email'], colWidths: { email: 300 } }, 'v1', 'Mine')
    const view = applyChoice({ ...DEFAULT_VIEW, colWidths: { name: 250 }, savedViews: [saved] }, { id: 'v1', name: 'Mine', builtin: false, filter: saved.filter, saved })
    // Name keeps its width from elsewhere, which the view never saved: not an edit.
    expect(isModified(view, activeChoice(view))).toBe(false)
    expect(isModified({ ...view, colWidths: { ...view.colWidths, email: 320 } }, activeChoice(view))).toBe(true)
  })
})

describe('pending edits', () => {
  const base = () => ''

  it('keeps each change as one undo step, and redoes it', () => {
    const { result } = renderHook(() => usePendingEdits())
    act(() => void result.current.change(new Map([['k1', 'a']]), base))
    act(() => void result.current.change(new Map([['k1', 'b'], ['k2', 'c']]), base))
    expect([...result.current.pending]).toEqual([
      ['k1', 'b'],
      ['k2', 'c']
    ])
    act(() => void result.current.undo())
    expect([...result.current.pending]).toEqual([['k1', 'a']])
    act(() => void result.current.redo())
    expect(result.current.pending.size).toBe(2)
  })

  it('drops an edit set back to the saved value', () => {
    const { result } = renderHook(() => usePendingEdits())
    act(() => void result.current.change(new Map([['k', 'new']]), () => 'old'))
    act(() => void result.current.change(new Map([['k', 'old']]), () => 'old'))
    expect(result.current.pending.size).toBe(0)
  })

  it('forgets applied edits everywhere in its history', () => {
    const { result } = renderHook(() => usePendingEdits())
    act(() => void result.current.change(new Map([['k', 'x']]), base))
    act(() => void result.current.change(new Map([['j', 'y']]), base))
    act(() => result.current.forget(['k']))
    act(() => void result.current.undo())
    expect(result.current.pending.has('k')).toBe(false)
  })

  it('keeps an edit typed again while it was being applied', () => {
    const { result } = renderHook(() => usePendingEdits())
    act(() => void result.current.change(new Map([['k', 'applied'], ['j', 'also']]), base))
    act(() => void result.current.change(new Map([['k', 'retyped']]), base))
    act(() => result.current.forget(['k', 'j'], new Map([['k', 'applied'], ['j', 'also']])))
    expect([...result.current.pending]).toEqual([['k', 'retyped']])
  })

  it('doesn’t bring back an applied cell’s earlier value on undo', () => {
    const { result } = renderHook(() => usePendingEdits())
    act(() => void result.current.change(new Map([['k', 'a']]), base))
    act(() => void result.current.change(new Map([['k', 'b']]), base))
    act(() => result.current.forget(['k'], new Map([['k', 'b']])))
    act(() => void result.current.undo())
    expect(result.current.pending.size).toBe(0)
  })

  it('discards everything in one undoable step', () => {
    const { result } = renderHook(() => usePendingEdits())
    act(() => void result.current.change(new Map([['k', 'x']]), base))
    act(() => void result.current.discard())
    expect(result.current.pending.size).toBe(0)
    act(() => void result.current.undo())
    expect(result.current.pending.get('k')).toBe('x')
  })
})
