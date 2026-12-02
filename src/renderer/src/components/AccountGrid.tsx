import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent, type MouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { DndContext, DragOverlay, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent, type DragOverEvent } from '@dnd-kit/core'
import { restrictToHorizontalAxis, restrictToVerticalAxis } from '@dnd-kit/modifiers'
import { SortableContext, arrayMove, horizontalListSortingStrategy, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { useVirtualizer } from '@tanstack/react-virtual'
import { ArrowDown, ArrowUp, ChevronDown, GripVertical, Pin } from 'lucide-react'
import { checkValue, fieldEditable, fieldValue } from '@shared/fields'
import { COLUMN_WIDTH, type Account, type AccountTag, type Density, type ViewSettings } from '@shared/types'
import { cellText, headerSorted, isDateColumn, isEditable, pendingKey, readOnlyReason, sortFor, type CellContext, type Column } from '../columns'
import { fillDownTargets, fillTargets, inRange, moveBy, parseTsv, pasteTargets, rangeOf, rangeSize, toTsv, type CellPos, type CellRange } from '../grid'
import { useStableCallback } from '../hooks'
import { badgeFor, statusText, type GroupModel, type RowModel } from '../view'
import { StatusChip } from './StatusChip'
import { daysUntil, formatDate, nameless } from '../util'
import { Avatar } from './Avatar'
import { TagDot, TagDots } from './Tags'
import { CheckBox } from './ColumnsMenu'
import { Ticking } from './Ticking'
import '../grid.css'

/** A drop into another section: pin it, or move it into a group (null: ungrouped). */
/** A drag into another section. `groupId` undefined (no grouping): unpinned, its group left as it is. */
export type SectionMove = { id: string; pinned: true } | { id: string; pinned: false; groupId: string | null | undefined }

/** Past this many rows the grid only renders what's on screen (and drag reordering is off). */
export const VIRTUAL_AFTER = 200

const ROW_HEIGHT: Record<Density, number> = { compact: 30, comfortable: 42 }
const HEADER_HEIGHT = 28
/** Room the cell error tooltip takes above its cell: the tip, its arrow and the gap. */
const ERROR_TIP_HEIGHT = 30

export interface GridEdit {
  /** pendingKey → value, editable cells only. */
  values: Map<string, string>
  /** Cells in the change that can't take a value. */
  skipped: number
  /** "Pasted", "Filled", "Cleared", or null for one typed cell. */
  verb: string | null
}

interface Props {
  groups: GroupModel[]
  /** Open rows, top to bottom (collapsed sections left out). */
  order: string[]
  filtering: boolean
  draggable: boolean
  columns: Column[]
  view: ViewSettings
  ctx: CellContext
  tags: AccountTag[]
  inboxOn: boolean
  /** The account in the panel, if it's open. */
  selectedId: string | null
  picked: Set<string>
  /** Where the cell cursor starts (the remembered account). */
  initialRow: string | null
  /** Move the cursor here without opening anything (J/K outside the grid while accounts are ticked or no panel is open). */
  cursorTo?: { id: string } | null
  /** An arrow pressed outside the grid while no panel is open: the grid takes the keyboard back and moves its cursor. */
  arrowKey?: { key: string; shift: boolean } | null
  onOpen(id: string): void
  /** The cursor moved to another account's row. */
  onCursorRow(id: string): void
  onTogglePanel(id: string): void
  onTogglePick(id: string, range: boolean): void
  onEdit(edit: GridEdit): void
  onUndo(): void
  onRedo(): void
  onReadOnly(reason: string): void
  onCopied(cells: number): void
  /** `inSelection`: the click was inside the cell range. */
  onContextMenu(account: Account, inSelection: boolean): void
  onGroupMenu(group: GroupModel): void
  onHeaderMenu(column: Column): void
  onView(view: ViewSettings): void
  onReorder(ids: string[], moved: SectionMove | null): void
  /** The header checkbox: select every account on show (not ones in collapsed sections), or none. */
  onToggleAll(): void
  /** The accounts a cell range covers once it's settled (empty for one row), and its column when it spans just one. */
  onRangeRows(ids: string[], col?: string): void
  /** Rows moved under a range that was the selection: keep those accounts selected as ticks. */
  onRangeToPicks(ids: string[]): void
  /** The settled cell range is what the panel acts on (nothing ticked): its rows wear the selection tint. */
  rangeIsSelection?: boolean
  /** Bumped to shrink the cell range back to the cursor. */
  collapse: number
  /** Bumped to move the cursor to the first invalid cell. */
  showError: number
  /** Asked to show the first invalid cell, but none is on screen (filtered out, column hidden). */
  onErrorHidden(): void
  onClearSelection(): void
  empty?: ReactNode
}

type Item = { kind: 'header'; key: string; group: GroupModel } | { kind: 'row'; key: string; group: GroupModel; row: RowModel; index: number }

interface Editing {
  id: string
  col: string
  value: string
  /** Opened by typing a character (caret at the end) or by Enter (all selected). */
  typed: boolean
}

const sectionId = (g: GroupModel) => `section:${g.key || 'rest'}`
export const cellId = (accountId: string, colId: string) => `cell-${accountId}-${colId.replace(/[^\w-]/g, '_')}`

/** Why a cell's unapplied value can't be applied, or ''. */
function cellProblem(a: Account, col: Column, ctx: CellContext): string {
  if (!col.field) return ''
  const key = pendingKey(a.id, col.field.id)
  if (!ctx.pending.has(key)) return ''
  return ctx.problems ? (ctx.problems.get(key) ?? '') : checkValue(col.field, ctx.pending.get(key)!)
}

const NO_CURSOR: CellPos = { row: -1, col: -1 }

/** A column no one can type into (Email, Status, Session expires, Tags, templates, admin-only Slack fields): its header is in the secondary colour. */
const columnReadOnly = (c: Column) => (c.kind !== 'field' && c.kind !== 'name') || (!!c.field && !fieldEditable(c.field))

export function AccountGrid(props: Props) {
  const { groups, order, columns, view, ctx, tags, inboxOn, selectedId, picked, filtering } = props
  const rowH = ROW_HEIGHT[view.density]
  const accountsById = useMemo(() => {
    const m = new Map<string, Account>()
    for (const g of groups) for (const r of g.rows) m.set(r.account.id, r.account)
    return m
  }, [groups])
  const rowIndex = useMemo(() => new Map(order.map((id, i) => [id, i])), [order])
  const sectionOf = useMemo(() => {
    const m = new Map<string, string>()
    for (const g of groups) for (const r of g.rows) m.set(r.account.id, g.key)
    return m
  }, [groups])
  const colIndex = useMemo(() => new Map(columns.map((c, i) => [c.id, i])), [columns])
  // The row order (to notice rows moving), and the cell range's rows as last settled.
  const orderKey = order.join('\n')
  const lastOrder = useRef(orderKey)
  const settledKey = useRef('')
  const settledCol = useRef<string | undefined>(undefined)

  // The cursor and the selection's other corner, by account and column id so they survive re-sorts.
  const start = props.initialRow && rowIndex.has(props.initialRow) ? props.initialRow : (order[0] ?? null)
  const [cursor, setCursor] = useState<{ id: string | null; col: string }>({ id: start, col: 'name' })
  const [anchor, setAnchor] = useState<{ id: string | null; col: string }>({ id: start, col: 'name' })
  const [editing, setEditing] = useState<Editing | null>(null)
  // The cell cursor shows once the grid is used (focused, a cell clicked), not on first load.
  const [engaged, setEngaged] = useState(false)
  const [fillTo, setFillTo] = useState<number | null>(null)
  // A column being resized, before the width is saved.
  const [resizing, setResizing] = useState<{ id: string; width: number } | null>(null)
  const dragSelect = useRef(false)
  // True while the mouse drags out a range: its rows only count as selected accounts once it's let go.
  const [selecting, setSelecting] = useState(false)
  const [dragging, setDragging] = useState(false)
  // The row being dragged, and what it's over (a row or a section header), for the overlay and the drop line.
  const [dragId, setDragId] = useState<string | null>(null)
  const [overId, setOverId] = useState<string | null>(null)
  const sinkRef = useRef<HTMLTextAreaElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  // Scrolled sideways: the frozen Name column casts a shadow over what slides under it.
  const [scrolledX, setScrolledX] = useState(false)

  const pos = (p: { id: string | null; col: string }): CellPos => ({
    row: p.id !== null && rowIndex.has(p.id) ? rowIndex.get(p.id)! : 0,
    col: colIndex.get(p.col) ?? 0
  })
  const cur = pos(cursor)
  // A corner whose row went away (filtered, collapsed) doesn't stretch the selection to the top.
  const anchorPos = anchor.id !== null && rowIndex.has(anchor.id) ? pos(anchor) : cur
  const range = rangeOf(cur, anchorPos)
  const hasRows = order.length > 0
  const at = (p: CellPos) => ({ id: order[p.row] ?? null, col: columns[p.col]?.id ?? 'name' })

  // The open account follows the cursor's row (not where the cursor starts out, which may be a stand-in).
  const firstCursor = useRef(cursor.id)
  useEffect(() => {
    if (cursor.id === firstCursor.current) return
    firstCursor.current = null
    if (cursor.id && rowIndex.has(cursor.id)) props.onCursorRow(cursor.id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cursor.id])

  // When rows move (a re-sort, an account changing status), a selected range would cover other accounts: shrink it to the cursor.
  useEffect(() => {
    if (lastOrder.current === orderKey) return
    lastOrder.current = orderKey
    // A range that was the selection keeps its accounts selected, as ticks.
    if (settledKey.current) props.onRangeToPicks(settledKey.current.split('\n'))
    settledKey.current = ''
    settledCol.current = undefined
    setAnchor((an) => (an.id === cursor.id && an.col === cursor.col ? an : cursor))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orderKey])
  // (Before the effect below: when an account is opened as it arrives, that one decides where the cursor goes.)

  // Opening an account elsewhere (the palette, ⌘1) moves the cursor to it and scrolls it into view.
  useEffect(() => {
    if (selectedId && selectedId !== cursor.id && rowIndex.has(selectedId)) {
      const p = { id: selectedId, col: cursor.col }
      setCursor(p)
      setAnchor(p)
      requestAnimationFrame(() => reveal(pos(p)))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId])

  useEffect(() => {
    const id = props.cursorTo?.id
    if (id && rowIndex.has(id)) {
      // The cursor only shows once the grid has been used: show it now, or J/K would move it unseen.
      setEngaged(true)
      if (id === cursor.id) return
      const p = { id, col: cursor.col }
      setCursor(p)
      setAnchor(p)
      requestAnimationFrame(() => reveal(pos(p)))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.cursorTo])

  useEffect(() => {
    if (!props.arrowKey || !hasRows) return
    focusSink()
    arrow(props.arrowKey.key, props.arrowKey.shift)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.arrowKey])

  // A range over several rows selects those accounts (for the panel and the right-click menu), once it's settled.
  // While the mouse is still dragging it out, the last settled range stands (no flicker on a shift-click).
  const liveKey = range.r1 > range.r0 ? order.slice(range.r0, range.r1 + 1).join('\n') : ''
  const rangeRowsKey = selecting ? settledKey.current : liveKey
  // The range's one column (for the bulk panel), held like the rows while the mouse is still down.
  const liveCol = liveKey && range.c0 === range.c1 ? columns[range.c0]?.id : undefined
  const rangeColId = selecting ? settledCol.current : liveCol
  const rangeOrder = useRef(orderKey)
  useEffect(() => {
    // Rows just moved: the effect above has turned the range into ticks and collapses it, so these rows aren't the range's accounts.
    if (rangeOrder.current !== orderKey) {
      rangeOrder.current = orderKey
      return
    }
    settledKey.current = rangeRowsKey
    settledCol.current = rangeColId
    props.onRangeRows(rangeRowsKey ? rangeRowsKey.split('\n') : [], rangeColId)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rangeRowsKey, rangeColId, orderKey])

  // Asked to drop the selection (the × on the selection bar, a click on empty space).
  useEffect(() => {
    if (props.collapse) setAnchor((an) => (an.id === cursor.id && an.col === cursor.col ? an : cursor))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.collapse])

  // The toolbar's error chip: the first invalid cell, top to bottom, left to right.
  useEffect(() => {
    if (!props.showError) return
    for (let row = 0; row < order.length; row++) {
      const a = accountsById.get(order[row])
      if (!a) continue
      const col = columns.findIndex((c) => !!cellProblem(a, c, ctx))
      if (col < 0) continue
      setEditing(null)
      go({ row, col }, false)
      focusSink()
      return
    }
    props.onErrorHidden()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.showError])



  const focusSink = () => sinkRef.current?.focus({ preventScroll: true })

  // The row being edited left the grid (filtered out, signed out): keep what was typed as an edit.
  useEffect(() => {
    if (!editing || rowIndex.has(editing.id)) return
    const col = columns.find((c) => c.id === editing.col)
    if (col?.field) props.onEdit({ values: new Map([[pendingKey(editing.id, col.field.id), editing.value]]), skipped: 0, verb: null })
    setEditing(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing, rowIndex])

  // ---------- rows: plain, or virtual past VIRTUAL_AFTER ----------
  const items = useMemo(() => {
    const out: Item[] = []
    for (const g of groups) {
      if (g.rows.length === 0 && !dragging && (!g.groupId || filtering)) continue
      if (g.name !== '') out.push({ kind: 'header', key: sectionId(g), group: g })
      if (!g.open) continue
      for (const row of g.rows) out.push({ kind: 'row', key: row.account.id, group: g, row, index: rowIndex.get(row.account.id) ?? -1 })
    }
    return out
  }, [groups, rowIndex, filtering, dragging])
  const virtual = order.length > VIRTUAL_AFTER
  const draggable = props.draggable && !virtual
  const virtualizer = useVirtualizer({
    enabled: virtual,
    count: virtual ? items.length : 0,
    getScrollElement: () => scrollRef.current,
    estimateSize: (i) => (items[i].kind === 'header' ? HEADER_HEIGHT : rowH),
    getItemKey: (i) => items[i].key,
    overscan: 12,
    paddingStart: HEADER_HEIGHT,
    initialRect: { width: 0, height: 800 }
  })
  const itemIndex = useMemo(() => new Map(items.map((it, i) => [it.key, i])), [items])

  // The active cell's error: a tooltip above it in the scroll area, so it doesn't cover the next row's cell.
  // Flipped under it when above would run into the sticky header (or a stuck section header).
  const cursorAccount = cursor.id ? accountsById.get(cursor.id) : undefined
  const cursorCol = columns.find((c) => c.id === cursor.col)
  const cursorProblem = engaged && cursorAccount && cursorCol && !editing ? cellProblem(cursorAccount, cursorCol, ctx) : ''
  const [errorAt, setErrorAt] = useState<{ top: number; left: number; below: boolean } | null>(null)
  const [scrollTick, setScrollTick] = useState(0)
  useLayoutEffect(() => {
    const scroller = scrollRef.current
    const el = cursorProblem && cursor.id ? document.getElementById(cellId(cursor.id, cursor.col)) : null
    let next: { top: number; left: number; below: boolean } | null = null
    if (scroller && el) {
      const s = scroller.getBoundingClientRect()
      const c = el.getBoundingClientRect()
      const head = scroller.querySelector('.grid-head')?.getBoundingClientRect()
      let ceiling = head ? head.bottom : s.top
      for (const g of scroller.querySelectorAll('.grid-group-row')) {
        const r = g.getBoundingClientRect()
        if (r.top <= ceiling + 0.5 && r.bottom > ceiling) ceiling = r.bottom
      }
      const below = c.top - ERROR_TIP_HEIGHT < ceiling
      const edge = below ? c.bottom : c.top
      next = { top: Math.round(edge - s.top + scroller.scrollTop - scroller.clientTop), left: Math.round(c.left - s.left + scroller.scrollLeft - scroller.clientLeft), below }
    }
    if (next?.top !== errorAt?.top || next?.left !== errorAt?.left || next?.below !== errorAt?.below) setErrorAt(next)
    // Also re-measured when rows or columns move under it, and on scroll while it shows (the flip depends on where the header is).
  }, [cursorProblem, cursor.id, cursor.col, errorAt?.top, errorAt?.left, errorAt?.below, items, columns, view, resizing, scrollTick])
  useEffect(() => {
    const scroller = scrollRef.current
    if (!cursorProblem || !scroller) return
    const onScroll = () => setScrollTick((n) => n + 1)
    scroller.addEventListener('scroll', onScroll, { passive: true })
    return () => scroller.removeEventListener('scroll', onScroll)
  }, [cursorProblem])

  /** Bring a cell into view (scrolling a long list to it first). */
  const reveal = (p: CellPos) => {
    const id = order[p.row]
    const col = columns[p.col]
    if (!id || !col) return
    const el = document.getElementById(cellId(id, col.id))
    if (el) return el.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    if (virtual) {
      const i = itemIndex.get(id)
      if (i !== undefined) virtualizer.scrollToIndex(i, { align: 'auto' })
    }
  }

  const go = (p: CellPos, extend: boolean) => {
    const next = at(p)
    setCursor(next)
    if (!extend) setAnchor(next)
    reveal(p)
  }

  /** ↑ ↓ ← →: move the cursor, or (with Shift) stretch the range. */
  const arrow = (k: string, extend: boolean) => {
    const [dr, dc] = k === 'ArrowUp' ? [-1, 0] : k === 'ArrowDown' ? [1, 0] : k === 'ArrowLeft' ? [0, -1] : [0, 1]
    go(moveBy(cur, dr, dc, order.length, columns.length), extend)
  }

  // ---------- editing ----------
  const startEdit = (p: CellPos, typed?: string) => {
    const id = order[p.row]
    const col = columns[p.col]
    const a = id ? accountsById.get(id) : undefined
    if (!a || !col) return
    if (col.kind === 'name') return props.onOpen(a.id)
    const why = readOnlyReason(a, col)
    if (why) return props.onReadOnly(why)
    const next = { id: a.id, col: col.id }
    setCursor(next)
    setAnchor(next)
    setEditing({ id: a.id, col: col.id, value: typed ?? cellText(a, col, ctx), typed: typed !== undefined })
  }

  // Focusing the grid again blurs the editor, which would commit it a second time (or commit a cancelled edit).
  const closing = useRef(false)
  const closeEditor = (refocus = true) => {
    closing.current = true
    setEditing(null)
    if (refocus) focusSink()
    closing.current = false
  }

  /** Save the editor's value as an edit. From a blur, focus stays wherever it went. */
  const commitEdit = (e: Editing, move?: [number, number], refocus = true) => {
    if (closing.current) return
    const a = accountsById.get(e.id)
    const col = columns.find((c) => c.id === e.col)
    if (a && col?.field && e.value !== cellText(a, col, ctx)) props.onEdit({ values: new Map([[pendingKey(a.id, col.field.id), e.value]]), skipped: 0, verb: null })
    if (move) go(moveBy(pos({ id: e.id, col: e.col }), move[0], move[1], order.length, columns.length), false)
    closeEditor(refocus)
  }

  // ---------- writing several cells ----------
  const write = (targets: { row: number; col: number; value: string }[], verb: string) => {
    const values = new Map<string, string>()
    let skipped = 0
    for (const t of targets) {
      const a = accountsById.get(order[t.row])
      const col = columns[t.col]
      if (!a || !col) continue
      if (col.field && isEditable(a, col)) values.set(pendingKey(a.id, col.field.id), t.value)
      else skipped++
    }
    if (values.size === 0) return props.onReadOnly(skipped === 1 ? (readOnlyReason(accountsById.get(order[targets[0]?.row])!, columns[targets[0]?.col]) ?? 'Read-only') : 'Those cells are read-only')
    props.onEdit({ values, skipped, verb })
  }

  const textAt = (row: number, col: number) => {
    const a = accountsById.get(order[row])
    return a && columns[col] ? cellText(a, columns[col], ctx) : ''
  }

  const rangeCells = (r: CellRange) => {
    const out: { row: number; col: number; value: string }[] = []
    for (let row = r.r0; row <= r.r1; row++) for (let col = r.c0; col <= r.c1; col++) out.push({ row, col, value: '' })
    return out
  }

  const copyText = (r: CellRange) => {
    const rows: string[][] = []
    for (let row = r.r0; row <= r.r1; row++) {
      const line: string[] = []
      for (let col = r.c0; col <= r.c1; col++) line.push(textAt(row, col))
      rows.push(line)
    }
    return toTsv(rows)
  }

  const fillFrom = (targets: { row: number; col: number; from: number }[], verb: string) =>
    write(
      targets.map((t) => ({ row: t.row, col: t.col, value: textAt(t.from, t.col) })),
      verb
    )

  // ---------- keyboard (the hidden textarea holds focus while the grid is in use) ----------
  const onKey = useStableCallback((e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!hasRows || editing) return
    const mod = e.metaKey || e.ctrlKey
    const k = e.key
    if (mod && !e.altKey && k.toLowerCase() === 'z') {
      e.preventDefault()
      return e.shiftKey ? props.onRedo() : props.onUndo()
    }
    if (mod && !e.altKey && k.toLowerCase() === 'y') {
      e.preventDefault()
      return props.onRedo()
    }
    if (mod && !e.altKey && !e.shiftKey && k.toLowerCase() === 'd') {
      e.preventDefault()
      if (range.r1 > range.r0) fillFrom(fillDownTargets(range), 'Filled')
      return
    }
    if (mod || e.altKey) return // menu shortcuts, copy and paste
    switch (k) {
      case 'ArrowUp':
      case 'ArrowDown':
      case 'ArrowLeft':
      case 'ArrowRight': {
        e.preventDefault()
        return arrow(k, e.shiftKey)
      }
      case 'Tab':
        e.preventDefault()
        return go(moveBy(cur, 0, e.shiftKey ? -1 : 1, order.length, columns.length), false)
      case 'Enter':
      case 'F2':
        e.preventDefault()
        if (e.shiftKey) return go(moveBy(cur, -1, 0, order.length, columns.length), false)
        return startEdit(cur)
      case ' ':
        e.preventDefault()
        if (!order[cur.row]) return
        // Shift+Space selects the row (for bulk edits); Space shows it in the panel.
        if (e.shiftKey) props.onTogglePick(order[cur.row], false)
        else props.onTogglePanel(order[cur.row])
        return
      case 'Escape':
        if (rangeSize(range) > 1) {
          e.preventDefault()
          setAnchor(cursor)
        }
        return
      case 'Backspace':
      case 'Delete':
        e.preventDefault()
        return write(rangeCells(range), 'Cleared')
    }
    if (k.length === 1) {
      e.preventDefault()
      startEdit(cur, k)
    }
  })

  const onCopy = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    if (!hasRows) return
    e.preventDefault()
    e.clipboardData.setData('text/plain', copyText(range))
    props.onCopied(rangeSize(range))
  }
  const onCut = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    onCopy(e)
    write(rangeCells(range), 'Cut')
  }
  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    if (!hasRows) return
    e.preventDefault()
    const text = e.clipboardData.getData('text/plain')
    if (!text) return
    const targets = pasteTargets(parseTsv(text), range, order.length, columns.length)
    write(targets, 'Pasted')
    const last = targets[targets.length - 1]
    if (last && targets.length > 1) {
      setAnchor(at({ row: range.r0, col: range.c0 }))
      setCursor(at(last))
    }
  }

  // The app menu's Undo/Redo send editing commands to the focused field rather than key presses.
  useEffect(() => {
    const el = sinkRef.current
    if (!el) return
    const onBeforeInput = (e: InputEvent) => {
      if (e.inputType === 'historyUndo' || e.inputType === 'historyRedo') {
        e.preventDefault()
        if (e.inputType === 'historyUndo') props.onUndo()
        else props.onRedo()
      } else e.preventDefault()
    }
    el.addEventListener('beforeinput', onBeforeInput)
    return () => el.removeEventListener('beforeinput', onBeforeInput)
  })

  // ---------- mouse: select, drag a range, drag the fill handle ----------
  const onCellDown = useStableCallback((e: MouseEvent, row: number, col: number) => {
    if (e.button !== 0) return
    e.preventDefault()
    if (editing) commitEdit(editing)
    const p = { row, col }
    const next = at(p)
    setCursor(next)
    if (!e.shiftKey) setAnchor(next)
    dragSelect.current = true
    setSelecting(true)
    focusSink()
    // A click on the name opens the account.
    if (columns[col]?.kind === 'name' && !e.shiftKey && !e.metaKey && !e.ctrlKey) props.onOpen(order[row])
  })

  const onCellEnter = useStableCallback((row: number, col: number) => {
    if (fillTo !== null) return setFillTo(Math.max(row, range.r1))
    if (dragSelect.current) setCursor(at({ row, col }))
  })

  const onCellDouble = useStableCallback((row: number, col: number) => {
    const a = accountsById.get(order[row])
    const c = columns[col]
    if (a && c && !isEditable(a, c)) return props.onOpen(a.id)
    startEdit({ row, col })
  })

  const onHandleDown = useStableCallback((e: MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    setFillTo(range.r1)
    focusSink()
  })

  useEffect(() => {
    const up = () => {
      if (dragSelect.current) setSelecting(false)
      dragSelect.current = false
      if (fillTo === null) return
      if (fillTo > range.r1) fillFrom(fillTargets(range, fillTo), 'Filled')
      setFillTo(null)
    }
    window.addEventListener('mouseup', up)
    return () => window.removeEventListener('mouseup', up)
  })

  // ---------- drag to reorder (manual sort, short lists) ----------
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }))
  const headSensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }))
  // A header drag ends with a click on its sort button: ignore that one.
  const headDragged = useRef(false)
  const endDrag = () => {
    setDragging(false)
    setDragId(null)
    setOverId(null)
  }
  const onDragOver = ({ over }: DragOverEvent) => setOverId(over ? String(over.id) : null)
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    endDrag()
    if (!over || active.id === over.id) return
    const id = String(active.id)
    const overId = String(over.id)
    const lists = groups.map((g) => g.rows.map((r) => r.account.id))
    const from = lists.findIndex((l) => l.includes(id))
    const to = groups.findIndex((g, i) => sectionId(g) === overId || lists[i].includes(overId))
    if (from === -1 || to === -1) return
    if (from === to) {
      lists[from] = arrayMove(lists[from], lists[from].indexOf(id), Math.max(0, lists[from].indexOf(overId)))
      return props.onReorder(lists.flat(), null)
    }
    lists[from] = lists[from].filter((x) => x !== id)
    const idx = lists[to].indexOf(overId)
    lists[to].splice(idx === -1 ? lists[to].length : idx, 0, id)
    const target = groups[to]
    props.onReorder(lists.flat(), target.pinned ? { id, pinned: true } : { id, pinned: false, groupId: target.groupId })
  }

  // ---------- rendering ----------
  const widthOf = (c: Column) => Math.max(c.minWidth ?? 0, resizing?.id === c.id ? resizing.width : (view.colWidths[c.id] ?? c.width))
  const template = columns.map((c) => `${widthOf(c)}px`).join(' ') + ' minmax(0, 1fr)'
  const width = columns.reduce((n, c) => n + widthOf(c), 0)
  const clampWidth = (w: number) => Math.round(Math.min(COLUMN_WIDTH.max, Math.max(COLUMN_WIDTH.min, w)))
  const setWidth = (c: Column, w: number) => props.onView({ ...view, colWidths: { ...view.colWidths, [c.id]: clampWidth(w) } })

  /** Drag a header's right edge; the width is saved when you let go. */
  const startResize = (e: ReactPointerEvent<HTMLElement>, c: Column) => {
    if (e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    const el = e.currentTarget
    el.setPointerCapture?.(e.pointerId)
    const x0 = e.clientX
    const w0 = widthOf(c)
    let w = w0
    const move = (ev: PointerEvent) => {
      w = clampWidth(w0 + ev.clientX - x0)
      setResizing({ id: c.id, width: w })
    }
    const up = () => {
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', up)
      el.removeEventListener('pointercancel', up)
      setResizing(null)
      if (w !== w0) setWidth(c, w)
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', up)
  }

  /** Double-click a header's edge: as wide as its widest cell (or its title). */
  const fitWidth = (c: Column) => {
    const sel = `[data-col="${window.CSS.escape(c.id)}"]`
    const cells = [...(scrollRef.current?.querySelectorAll<HTMLElement>(`.grid-row ${sel}`) ?? [])]
    const head = scrollRef.current?.querySelector<HTMLElement>(`.grid-head ${sel}`)
    // A part's own content width: the name stack stretches, so measure the text inside it.
    const partWidth = (k: HTMLElement) => {
      if (!k.classList.contains('name-stack')) return k.scrollWidth
      return Math.max(...[...k.querySelectorAll<HTMLElement>('.name, .tag-dots, .sub')].map((t) => (t.classList.contains('tag-dots') ? t.offsetWidth + 6 : t.scrollWidth)), 0) + (k.querySelector('.tag-dots') ? 6 : 0)
    }
    const contentOf = (el: HTMLElement) => {
      const kids = [...el.children].filter((k) => !k.classList.contains('pending-mark') && !k.classList.contains('fill-handle') && !k.classList.contains('col-resize')) as HTMLElement[]
      return kids.reduce((n, k) => n + partWidth(k), 0) + Math.max(0, kids.length - 1) * 8 + 24
    }
    const widest = Math.max(head ? contentOf(head) : 0, ...cells.map(contentOf))
    if (widest > 0) setWidth(c, widest)
  }
  const multi = rangeSize(range) > 1
  // Not while the mouse is still dragging it out: the panel still shows the last settled range then.
  const rangePicks = !!props.rangeIsSelection && !selecting && range.r1 > range.r0
  const fillRange: CellRange | null = fillTo !== null && fillTo > range.r1 ? { r0: range.r1 + 1, r1: fillTo, c0: range.c0, c1: range.c1 } : null
  const rangeEditable = columns.slice(range.c0, range.c1 + 1).some((c) => c.kind === 'field')
  const activeId = hasRows && order[cur.row] && columns[cur.col] ? cellId(order[cur.row], columns[cur.col].id) : undefined
  // Screen readers hear the active cell: the focused field is hidden, so it can't describe it itself.
  const activeAccount = accountsById.get(order[cur.row])
  const activeCol = columns[cur.col]
  const announce =
    activeAccount && activeCol
      ? `${activeCol.kind === 'name' ? '' : `${cellText(activeAccount, columns[0], ctx)}, `}${activeCol.label}: ${cellText(activeAccount, activeCol, ctx) || 'empty'}${isEditable(activeAccount, activeCol) ? '' : ', read-only'}${rangeSize(range) > 1 ? `, ${rangeSize(range)} cells selected` : ''}`
      : ''
  const anyPicked = picked.size > 0
  const allPicked = order.length > 0 && order.every((id) => picked.has(id))

  const renderRow = (it: Extract<Item, { kind: 'row' }>) => {
    const { row, index } = it
    const a = row.account
    return (
      <GridRow
        key={a.id}
        account={a}
        title={row.title}
        index={index}
        columns={columns}
        template={template}
        ctx={ctx}
        tags={tags}
        tagsShown={columns.some((c) => c.kind === 'tags')}
        inboxOn={inboxOn}
        density={view.density}
        draggable={draggable}
        checked={picked.has(a.id)}
        rangePicked={rangePicks && index >= range.r0 && index <= range.r1}
        anyPicked={anyPicked}
        open={a.id === selectedId}
        range={range}
        dropLine={!!dragId && overId === a.id && sectionOf.get(dragId) !== sectionOf.get(a.id)}
        multi={multi}
        cursor={engaged ? cur : NO_CURSOR}
        fill={fillRange}
        showHandle={!editing && rangeEditable && index === range.r1}
        editing={editing && editing.id === a.id ? editing : null}
        onCellDown={onCellDown}
        onCellEnter={onCellEnter}
        onCellDouble={onCellDouble}
        onHandleDown={onHandleDown}
        onCheck={(e) => {
          // The cursor goes with the ticks (to the row just ticked, or the last one still ticked), so it never marks a row that isn't.
          const ticking = !picked.has(a.id) || e.shiftKey
          const to = ticking ? a.id : cursor.id === a.id ? [...picked].filter((id) => id !== a.id && rowIndex.has(id)).pop() : undefined
          if (to) {
            const p = { id: to, col: cursor.col }
            setCursor(p)
            setAnchor(p)
          }
          props.onTogglePick(a.id, e.shiftKey)
        }}
        onContextMenu={(e) => {
          e.preventDefault()
          // The right-clicked cell becomes the selection, unless it's inside the one there is.
          const colId = (e.target as HTMLElement).closest('[data-col]')?.getAttribute('data-col')
          const ci = colId ? (colIndex.get(colId) ?? cur.col) : cur.col
          if (!inRange(range, index, ci)) {
            const p = at({ row: index, col: ci })
            setCursor(p)
            setAnchor(p)
          }
          focusSink()
          props.onContextMenu(a, inRange(range, index, ci))
        }}
        onEditChange={(value) => setEditing((ed) => (ed ? { ...ed, value } : ed))}
        onEditKey={(e) => {
          if (!editing) return
          e.stopPropagation()
          if (e.key === 'Enter') {
            e.preventDefault()
            commitEdit(editing, [e.shiftKey ? -1 : 1, 0])
          } else if (e.key === 'Tab') {
            e.preventDefault()
            commitEdit(editing, [0, e.shiftKey ? -1 : 1])
          } else if (e.key === 'Escape') {
            e.preventDefault()
            closeEditor()
          }
        }}
        onEditBlur={() => editing && commitEdit(editing, undefined, false)}
      />
    )
  }

  const renderHeader = (g: GroupModel) => (
    <SectionHeader
      key={sectionId(g)}
      id={sectionId(g)}
      droppable={draggable}
      group={g}
      onToggle={() => props.onView({ ...view, collapsed: { ...view.collapsed, [g.key || 'accounts']: g.open } })}
      onContextMenu={(e) => {
        e.preventDefault()
        props.onGroupMenu(g)
      }}
    />
  )

  const head = (
    <div className="grid-head" role="row" style={{ gridTemplateColumns: template, minWidth: width }}>
      {columns.map((c, i) => {
        const sort = sortFor(c)
        const sorted = headerSorted(c, view.sortBy)
        const label = (
          <>
            <span className="grid-head-label">{c.label}</span>
            {sorted && (view.sortDir === 'desc' ? <ArrowDown size={12} aria-hidden className="grid-sort-dir" /> : <ArrowUp size={12} aria-hidden className="grid-sort-dir" />)}
          </>
        )
        return (
          <SortableHeader
            key={c.id}
            id={c.id}
            fixed={i === 0}
            ariaSort={sorted ? (view.sortDir === 'desc' ? 'descending' : 'ascending') : undefined}
            className={`grid-head-cell${i === 0 ? ' first' : ''}${columnReadOnly(c) ? ' readonly' : ''}${resizing?.id === c.id ? ' resizing' : ''}`}
            onContextMenu={(e) => {
              e.preventDefault()
              props.onHeaderMenu(c)
            }}
          >
            {i === 0 && (
              <button
                role="checkbox"
                aria-checked={allPicked ? true : anyPicked ? 'mixed' : false}
                aria-label={allPicked ? 'Deselect all accounts' : 'Select all accounts'}
                title={allPicked ? 'Deselect all' : 'Select all'}
                className="head-check"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={props.onToggleAll}
              >
                <CheckBox checked={allPicked} mixed={anyPicked && !allPicked} />
              </button>
            )}
            {sort ? (
              <button
                className="grid-sort"
                title={sorted ? 'Reverse the order' : `Sort by ${c.label}`}
                // Dates start with the latest; everything else A–Z. (Not after a drag to move the column.)
                onClick={() => !headDragged.current && props.onView({ ...view, sortBy: sort, sortDir: sorted ? (view.sortDir === 'asc' ? 'desc' : 'asc') : isDateColumn(c) ? 'desc' : 'asc' })}
              >
                {label}
              </button>
            ) : (
              label
            )}
            <span
              className="col-resize"
              role="separator"
              aria-orientation="vertical"
              // Inside its column header, which names the column.
              aria-label="Resize column"
              aria-valuenow={widthOf(c)}
              aria-valuemin={COLUMN_WIDTH.min}
              aria-valuemax={COLUMN_WIDTH.max}
              tabIndex={0}
              title="Drag to resize, double-click to fit"
              onPointerDown={(e) => startResize(e, c)}
              onClick={(e) => e.stopPropagation()}
              onDoubleClick={(e) => {
                e.stopPropagation()
                fitWidth(c)
              }}
              onKeyDown={(e) => {
                if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                  e.preventDefault()
                  setWidth(c, widthOf(c) + (e.key === 'ArrowRight' ? 10 : -10))
                }
              }}
            />
          </SortableHeader>
        )
      })}
      <div role="presentation" />
    </div>
  )
  // Drag a header sideways to move its column (the name stays first).
  const headRow = (
    <DndContext
      sensors={headSensors}
      collisionDetection={closestCenter}
      modifiers={[restrictToHorizontalAxis]}
      onDragStart={() => (headDragged.current = true)}
      onDragCancel={() => setTimeout(() => (headDragged.current = false))}
      onDragEnd={({ active, over }) => {
        setTimeout(() => (headDragged.current = false))
        const from = String(active.id)
        const to = over ? String(over.id) : ''
        if (!to || from === to || to === 'name') return
        const cols = view.columns
        if (!cols.includes(from) || !cols.includes(to)) return
        props.onView({ ...view, columns: arrayMove(cols, cols.indexOf(from), cols.indexOf(to)) })
      }}
    >
      <SortableContext items={columns.map((c) => c.id)} strategy={horizontalListSortingStrategy}>
        {head}
      </SortableContext>
    </DndContext>
  )

  return (
    <div className={`grid density-${view.density}${anyPicked ? ' picking' : ''}${scrolledX ? ' scrolled-x' : ''}`}>
      <textarea
        ref={sinkRef}
        className="grid-sink"
        aria-label="Accounts grid"
        aria-activedescendant={activeId}
        aria-keyshortcuts="Enter Space"
        onKeyDown={onKey}
        onFocus={() => setEngaged(true)}
        onCopy={onCopy}
        onCut={onCut}
        onPaste={onPaste}
        value=""
        onChange={() => {}}
      />
      <div className="visually-hidden" aria-live="polite" aria-atomic="true">
        {announce}
      </div>
      <div
        ref={scrollRef}
        className="grid-scroll"
        onScroll={(e) => setScrolledX(e.currentTarget.scrollLeft > 0)}
        // Keep keyboard moves clear of the frozen Name column, the header and a stuck section header.
        style={{ scrollPaddingLeft: columns[0] ? widthOf(columns[0]) : 0, scrollPaddingTop: groups.some((g) => g.name !== '') ? HEADER_HEIGHT * 2 : HEADER_HEIGHT }}
        // A click below the rows (or beside them) clears the selection.
        onMouseDown={(e) => {
          const t = e.target as HTMLElement
          const el = e.currentTarget
          // Not the scrollbars, which are part of the scroller.
          const onScrollbar = t === el && el.clientWidth > 0 && (e.nativeEvent.offsetX >= el.clientWidth || e.nativeEvent.offsetY >= el.clientHeight)
          if (e.button === 0 && !onScrollbar && (t === el || t.classList.contains('grid-body') || t.getAttribute('role') === 'rowgroup')) {
            setAnchor(cursor)
            props.onClearSelection()
          }
        }}
        role="grid" aria-label="Accounts" aria-rowcount={order.length} aria-colcount={columns.length} aria-multiselectable="true">
        {virtual ? (
          <div className="grid-body" style={{ height: virtualizer.getTotalSize(), minWidth: width }}>
            {headRow}
            {virtualizer.getVirtualItems().map((v) => {
              const it = items[v.index]
              return (
                <div key={v.key} className="virtual-item" style={{ transform: `translateY(${v.start}px)`, height: v.size }}>
                  {it.kind === 'header' ? renderHeader(it.group) : renderRow(it)}
                </div>
              )
            })}
          </div>
        ) : (
          <div className="grid-body" style={{ minWidth: width }}>
            {headRow}
            <DndContext
              sensors={sensors}
              collisionDetection={closestCenter}
              modifiers={[restrictToVerticalAxis]}
              onDragStart={({ active }) => {
                setDragging(true)
                setDragId(String(active.id))
              }}
              onDragOver={onDragOver}
              onDragCancel={endDrag}
              onDragEnd={onDragEnd}
            >
              {groups.map((g) => {
                if (g.rows.length === 0 && !dragging && (!g.groupId || filtering)) return null
                const ids = g.rows.map((r) => r.account.id)
                return (
                  <div key={g.key || 'all'} role="rowgroup" aria-label={g.name || undefined}>
                    {g.name !== '' && renderHeader(g)}
                    {g.open && (
                      <SortableContext items={ids} strategy={verticalListSortingStrategy} disabled={!draggable}>
                        {g.rows.map((row) => renderRow({ kind: 'row', key: row.account.id, group: g, row, index: rowIndex.get(row.account.id) ?? -1 }))}
                      </SortableContext>
                    )}
                  </div>
                )
              })}
              {/* The row follows the pointer as a small card, across sections too. */}
              <DragOverlay dropAnimation={null}>
                {dragId && accountsById.get(dragId) ? (
                  <div className="drag-chip">
                    <Avatar account={accountsById.get(dragId)!} size={22} />
                    <span>{order.includes(dragId) ? (groups.flatMap((g) => g.rows).find((rr) => rr.account.id === dragId)?.title ?? '') : ''}</span>
                  </div>
                ) : null}
              </DragOverlay>
            </DndContext>
          </div>
        )}
        {!hasRows && props.empty}
        {cursorProblem && errorAt && (
          <div className={`cell-error${errorAt.below ? ' below' : ''}`} role="tooltip" style={{ top: errorAt.top, left: errorAt.left }}>
            <span>{cursorProblem}</span>
          </div>
        )}
      </div>
    </div>
  )
}

interface RowProps {
  /** A row from another section would drop above this one. */
  dropLine: boolean
  account: Account
  title: string
  index: number
  columns: Column[]
  template: string
  ctx: CellContext
  tags: AccountTag[]
  /** The Tags column is on, so the name needn't show tag dots. */
  tagsShown: boolean
  inboxOn: boolean
  density: Density
  draggable: boolean
  checked: boolean
  /** In the cell range that stands in for ticks: tinted like a ticked row, its box left unticked. */
  rangePicked: boolean
  anyPicked: boolean
  open: boolean
  range: CellRange
  multi: boolean
  cursor: CellPos
  fill: CellRange | null
  showHandle: boolean
  editing: Editing | null
  onCellDown(e: MouseEvent, row: number, col: number): void
  onCellEnter(row: number, col: number): void
  onCellDouble(row: number, col: number): void
  onHandleDown(e: MouseEvent): void
  onCheck(e: MouseEvent): void
  onContextMenu(e: MouseEvent): void
  onEditChange(value: string): void
  onEditKey(e: KeyboardEvent<HTMLInputElement>): void
  onEditBlur(): void
}

const GridRow = memo(function GridRow(p: RowProps) {
  const { account: a, index, columns } = p
  const { setNodeRef, setActivatorNodeRef, listeners, attributes, transform, transition, isDragging } = useSortable({ id: a.id, disabled: !p.draggable })
  const editRef = useCallback(
    (el: HTMLInputElement | null) => {
      if (!el) return
      el.focus()
      const n = el.value.length
      if (p.editing?.typed) el.setSelectionRange(n, n)
      else el.select()
    },
    // Only when an edit starts, not on every keystroke.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [p.editing?.id, p.editing?.col]
  )
  const badge = badgeFor(a, p.inboxOn)
  const live = a.status === 'waiting' || a.status === 'needs2fa' || a.status === 'queued' || a.status === 'sending'
  return (
    <div
      ref={setNodeRef}
      role="row"
      aria-selected={p.checked || p.rangePicked}
      aria-rowindex={index + 1}
      className={`grid-row${p.checked ? ' checked' : ''}${p.rangePicked && !p.checked ? ' range-picked' : ''}${p.open ? ' open' : ''}${isDragging ? ' dragging' : ''}${p.dropLine ? ' drop-line' : ''}`}
      style={{ gridTemplateColumns: p.template, transform: CSS.Translate.toString(transform), transition }}
      onContextMenu={p.onContextMenu}
    >
      {columns.map((col, ci) => {
        const sel = inRange(p.range, index, ci)
        const active = p.cursor.row === index && p.cursor.col === ci
        const key = col.field ? pendingKey(a.id, col.field.id) : ''
        const pending = !!key && p.ctx.pending.has(key)
        const problem = pending ? cellProblem(a, col, p.ctx) : ''
        const why = col.kind === 'field' ? readOnlyReason(a, col) : null
        const fixed = columnReadOnly(col)
        const inFill = p.fill !== null && inRange(p.fill, index, ci)
        const editing = p.editing?.col === col.id
        // The editor turns red while what it holds can't be applied: the cell's own problem until it's changed, then a check of what's typed.
        const editInvalid =
          editing && !!col.field && (p.editing!.value === (pending ? p.ctx.pending.get(key) : fieldValue(a, col.field)) ? !!problem : !!checkValue(col.field, p.editing!.value))
        const cls = [
          'grid-cell',
          `kind-${col.kind}`,
          sel && p.multi ? 'in-range' : '',
          active ? 'active' : '',
          pending ? 'pending' : '',
          problem ? 'invalid' : '',
          why ? 'readonly' : '',
          fixed || why ? 'no-edit' : '',
          inFill ? 'in-fill' : ''
        ]
          .filter(Boolean)
          .join(' ')
        let content: ReactNode
        if (col.kind === 'name') {
          content = (
            <>
              {p.draggable && (
                <span ref={setActivatorNodeRef} className="row-grip" {...listeners} {...attributes} role="presentation" tabIndex={-1} aria-hidden onMouseDown={(e) => e.stopPropagation()}>
                  <GripVertical size={12} />
                </span>
              )}
              <button
                className="row-check"
                role="checkbox"
                aria-checked={p.checked}
                aria-label={`Select ${p.title}`}
                tabIndex={-1}
                onMouseDown={(e) => e.stopPropagation()}
                onClick={p.onCheck}
              >
                <CheckBox checked={p.checked} />
              </button>
              <span className="row-avatar">
                <Avatar account={a} size={p.density === 'compact' ? 22 : 26} />
              </span>
              <span className="name-stack">
                <span className="name-line">
                  <span className={`name${nameless(a) ? ' muted' : ''}`}>{p.title}</span>
                  {!p.tagsShown && <TagDots tags={p.tags.filter((t) => a.tagIds.includes(t.id))} />}
                </span>
                {p.density === 'comfortable' && (
                  <span className="sub">{live ? <Ticking>{(now) => statusText(a, p.inboxOn, now)}</Ticking> : a.email}</span>
                )}
              </span>
              {a.pinned && <Pin size={11} className="pin-mark" aria-label="Pinned" />}
              {/* The cell cursor here rings the avatar and name, not the checkbox (its ::before and ::after are the frozen edge). */}
              {active && <span className="name-ring" aria-hidden />}
            </>
          )
        } else if (col.kind === 'status') {
          // Every status is a pill; the column is wide enough for the widest, and a narrower one ellipsizes.
          const label = badge?.label ?? cellText(a, col, p.ctx)
          content = <StatusChip label={label} title={badge && !live ? `${label}: ${statusText(a, p.inboxOn, Date.now())}` : label} />
        } else if (col.kind === 'tags') {
          const own = p.tags.filter((t) => a.tagIds.includes(t.id))
          content = own.length ? (
            <span className="cell-tags">
              {own.map((t) => (
                <span key={t.id} className="tag-chip small">
                  <TagDot tag={t} />
                  {t.name}
                </span>
              ))}
            </span>
          ) : (
            <span className="muted">—</span>
          )
        } else if (col.kind === 'expires') {
          const days = daysUntil(a.expiresAt)
          const text = cellText(a, col, p.ctx)
          const full = a.expiresAt ? formatDate(a.expiresAt) : undefined
          content =
            days !== null && days <= 0 ? (
              <StatusChip label="Expired" title={`Expired ${full}`}>
                {text}
              </StatusChip>
            ) : (
              <span className={days !== null && days <= 7 ? 'warn-text' : 'muted'} title={full}>
                {text || '—'}
              </span>
            )
        } else {
          // Every empty cell shows a dash (copying it still gives nothing).
          const text = cellText(a, col, p.ctx)
          content = <span className={col.kind === 'email' || col.kind === 'added' || why || !text ? 'muted' : undefined}>{text || '—'}</span>
        }
        return (
          <div
            key={col.id}
            id={cellId(a.id, col.id)}
            data-col={col.id}
            role="gridcell"
            aria-colindex={ci + 1}
            aria-selected={sel}
            aria-readonly={col.kind !== 'field' || !!why}
            title={problem || (why && col.kind === 'field' ? why : pending ? 'Not applied yet' : undefined)}
            className={cls}
            onMouseDown={(e) => p.onCellDown(e, index, ci)}
            onMouseEnter={() => p.onCellEnter(index, ci)}
            onDoubleClick={() => p.onCellDouble(index, ci)}
          >
            {content}
            {pending && <span className="pending-mark" aria-label={problem ? `Unsaved: ${problem}` : 'Unsaved'} />}
            {editing && (
              <input
                ref={editRef}
                className={`cell-editor${editInvalid ? ' invalid' : ''}`}
                aria-label={col.label}
                aria-invalid={editInvalid || undefined}
                value={p.editing!.value}
                onChange={(e) => p.onEditChange(e.target.value)}
                onKeyDown={p.onEditKey}
                onBlur={p.onEditBlur}
                onMouseDown={(e) => e.stopPropagation()}
              />
            )}
            {p.showHandle && ci === p.range.c1 && <button className="fill-handle" tabIndex={-1} aria-label="Fill handle" onMouseDown={p.onHandleDown} />}
          </div>
        )
      })}
      <div role="presentation" className="grid-cell filler" />
    </div>
  )
})

function SectionHeader({
  id,
  droppable,
  group,
  onToggle,
  onContextMenu
}: {
  id: string
  droppable: boolean
  group: GroupModel
  onToggle(): void
  onContextMenu(e: MouseEvent): void
}) {
  const { setNodeRef, isOver } = useSortable({ id, disabled: { draggable: true, droppable: !droppable } })
  return (
    <div role="row" className="grid-group-row">
      {/* Stays at the left edge while the grid scrolls sideways; the name lines up with the Name column's. */}
      <div role="gridcell" aria-colspan={99} className="grid-group-cell">
        <button ref={setNodeRef} className={`group-header${isOver ? ' drop-target' : ''}`} aria-expanded={group.open} onClick={onToggle} onContextMenu={onContextMenu}>
          <span className="group-chevron" aria-hidden>
            <ChevronDown size={13} style={{ transform: group.open ? undefined : 'rotate(-90deg)' }} />
          </span>
          <span className="group-name">{group.name}</span>
          {group.pinned && <Pin size={11} aria-hidden className="group-pin" />}
          <span className="group-count">{group.rows.length}</span>
        </button>
      </div>
    </div>
  )
}

function SortableHeader({
  id,
  fixed,
  ariaSort,
  className,
  onContextMenu,
  children
}: {
  id: string
  fixed: boolean
  ariaSort?: 'ascending' | 'descending'
  className: string
  onContextMenu(e: MouseEvent): void
  children: ReactNode
}) {
  // Only the pointer listeners: the cell keeps its own role (a column header), not dnd-kit's button role.
  const { setNodeRef, listeners, transform, transition, isDragging } = useSortable({ id, disabled: fixed })
  return (
    <div
      ref={setNodeRef}
      role="columnheader"
      aria-sort={ariaSort}
      data-col={id}
      className={`${className}${isDragging ? ' col-dragging' : ''}`}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      onContextMenu={onContextMenu}
      {...listeners}
    >
      {children}
    </div>
  )
}
