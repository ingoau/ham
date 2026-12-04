// Grid edits that haven't been applied yet, with undo and redo. Each change is
// one step (a typed cell, a paste, a fill), so ⌘Z takes back the whole step.
import { useCallback, useMemo, useRef, useState } from 'react'

export type Pending = ReadonlyMap<string, string>

const EMPTY: Pending = new Map()
const MAX_HISTORY = 200

export interface PendingEdits {
  pending: Pending
  canUndo: boolean
  canRedo: boolean
  /**
   * Set values (key → value). A value equal to `base(key)` drops the edit
   * instead. Returns how many edits changed.
   */
  change(values: ReadonlyMap<string, string>, base: (key: string) => string): number
  /**
   * Drop some edits without an undo step (they were applied or saved elsewhere).
   * With `applied`, an edit only goes if it still has the value that was applied.
   */
  forget(keys: Iterable<string>, applied?: ReadonlyMap<string, string>): void
  undo(): boolean
  redo(): boolean
  /** Throw every edit away (one undo step). */
  discard(): number
  /** How many edits are waiting now (up to date straight after change, before the next render). */
  count(): number
}

export function usePendingEdits(): PendingEdits {
  const [state, setState] = useState<{ now: Pending; past: Pending[]; future: Pending[] }>({ now: EMPTY, past: [], future: [] })
  const ref = useRef(state)
  ref.current = state

  const commit = useCallback((next: Pending) => {
    const s = ref.current
    const st = { now: next, past: [...s.past, s.now].slice(-MAX_HISTORY), future: [] }
    ref.current = st
    setState(st)
  }, [])

  const change = useCallback(
    (values: ReadonlyMap<string, string>, base: (key: string) => string) => {
      const next = new Map(ref.current.now)
      let n = 0
      for (const [key, value] of values) {
        const before = next.get(key)
        if (value === base(key)) {
          if (next.delete(key)) n++
        } else if (before !== value) {
          next.set(key, value)
          n++
        }
      }
      if (n > 0) commit(next)
      return n
    },
    [commit]
  )

  const forget = useCallback((keyList: Iterable<string>, applied?: ReadonlyMap<string, string>) => {
    const s = ref.current
    // An edit typed again while it was being applied stays.
    const keys = [...keyList].filter((k) => !applied || !s.now.has(k) || s.now.get(k) === applied.get(k))
    const next = new Map(s.now)
    let changed = false
    for (const k of keys) changed = next.delete(k) || changed
    if (!changed) return
    // Applied edits can't come back through undo: history keeps only what's still unapplied.
    const drop = (p: Pending) => {
      const m = new Map(p)
      for (const k of keys) m.delete(k)
      return m
    }
    const st = { now: next, past: s.past.map(drop), future: s.future.map(drop) }
    ref.current = st
    setState(st)
  }, [])

  const undo = useCallback(() => {
    const s = ref.current
    if (!s.past.length) return false
    const st = { now: s.past[s.past.length - 1], past: s.past.slice(0, -1), future: [s.now, ...s.future] }
    ref.current = st
    setState(st)
    return true
  }, [])

  const redo = useCallback(() => {
    const s = ref.current
    if (!s.future.length) return false
    const st = { now: s.future[0], past: [...s.past, s.now], future: s.future.slice(1) }
    ref.current = st
    setState(st)
    return true
  }, [])

  const discard = useCallback(() => {
    const n = ref.current.now.size
    if (n) commit(EMPTY)
    return n
  }, [commit])

  const count = useCallback(() => ref.current.now.size, [])

  return useMemo(
    () => ({ pending: state.now, canUndo: state.past.length > 0, canRedo: state.future.length > 0, change, forget, undo, redo, discard, count }),
    [state, change, forget, undo, redo, discard, count]
  )
}
