// Spreadsheet logic for the account grid, kept free of React so it can be
// tested: cell ranges, tab-separated copy and paste, and fill down.

export interface CellPos {
  row: number
  col: number
}

export interface CellRange {
  r0: number
  r1: number
  c0: number
  c1: number
}

export const rangeOf = (a: CellPos, b: CellPos): CellRange => ({
  r0: Math.min(a.row, b.row),
  r1: Math.max(a.row, b.row),
  c0: Math.min(a.col, b.col),
  c1: Math.max(a.col, b.col)
})

export const inRange = (r: CellRange, row: number, col: number) => row >= r.r0 && row <= r.r1 && col >= r.c0 && col <= r.c1
export const rangeSize = (r: CellRange) => (r.r1 - r.r0 + 1) * (r.c1 - r.c0 + 1)
export const clamp = (n: number, lo: number, hi: number) => Math.min(Math.max(n, lo), hi)

/** One cell as spreadsheets write it: quoted when it holds a tab, a line break or a quote. */
function tsvCell(v: string): string {
  return /[\t\n\r"]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v
}

export function toTsv(rows: string[][]): string {
  return rows.map((r) => r.map(tsvCell).join('\t')).join('\n')
}

/** Parse tab-separated text from a spreadsheet (quoted cells may hold tabs and line breaks). */
export function parseTsv(text: string): string[][] {
  const s = text.replace(/\r\n?/g, '\n').replace(/\n$/, '')
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let i = 0
  let quoted = false
  let atStart = true
  while (i < s.length) {
    const ch = s[i]
    if (quoted) {
      if (ch === '"') {
        if (s[i + 1] === '"') {
          cell += '"'
          i += 2
          continue
        }
        quoted = false
        i++
        continue
      }
      cell += ch
      i++
      continue
    }
    if (ch === '"' && atStart) {
      quoted = true
      atStart = false
      i++
      continue
    }
    if (ch === '\t') {
      row.push(cell)
      cell = ''
      atStart = true
    } else if (ch === '\n') {
      row.push(cell)
      rows.push(row)
      row = []
      cell = ''
      atStart = true
    } else {
      cell += ch
      atStart = false
    }
    i++
  }
  row.push(cell)
  rows.push(row)
  return rows
}

export interface Target {
  row: number
  col: number
  value: string
}

/**
 * Where pasted cells land: one value fills the whole selection; a block starts
 * at the selection's top-left corner and is cut off at the grid's edges.
 */
export function pasteTargets(grid: string[][], range: CellRange, rowCount: number, colCount: number): Target[] {
  const out: Target[] = []
  const single = grid.length === 1 && grid[0].length === 1
  const h = single ? range.r1 - range.r0 + 1 : grid.length
  const w = single ? range.c1 - range.c0 + 1 : Math.max(...grid.map((r) => r.length))
  for (let dr = 0; dr < h; dr++) {
    for (let dc = 0; dc < w; dc++) {
      const row = range.r0 + dr
      const col = range.c0 + dc
      if (row >= rowCount || col >= colCount) continue
      out.push({ row, col, value: single ? grid[0][0] : (grid[dr]?.[dc] ?? '') })
    }
  }
  return out
}

export interface FillTarget {
  row: number
  col: number
  /** The row whose value it takes. */
  from: number
}

/** Dragging the fill handle from `range` down to row `to`: the selected rows repeat in order. */
export function fillTargets(range: CellRange, to: number): FillTarget[] {
  const out: FillTarget[] = []
  const h = range.r1 - range.r0 + 1
  for (let row = range.r1 + 1; row <= to; row++) {
    const from = range.r0 + ((row - range.r1 - 1) % h)
    for (let col = range.c0; col <= range.c1; col++) out.push({ row, col, from })
  }
  return out
}

/** ⌘D: the top row of the selection copied into the rest of it. */
export function fillDownTargets(range: CellRange): FillTarget[] {
  const out: FillTarget[] = []
  for (let row = range.r0 + 1; row <= range.r1; row++) for (let col = range.c0; col <= range.c1; col++) out.push({ row, col, from: range.r0 })
  return out
}

/** Arrow-key movement, clamped to the grid. */
export function moveBy(pos: CellPos, dRow: number, dCol: number, rowCount: number, colCount: number): CellPos {
  return { row: clamp(pos.row + dRow, 0, Math.max(0, rowCount - 1)), col: clamp(pos.col + dCol, 0, Math.max(0, colCount - 1)) }
}
