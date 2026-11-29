import type { PointerEvent as ReactPointerEvent } from 'react'
import { PANEL_SIZE, type PanelSide } from '@shared/types'

interface Props {
  side: PanelSide
  /** The panel's size now (px): width on the right, height along the bottom. */
  size: number
  /** While dragging; null when it ends. */
  onLive(size: number | null): void
  /** Save a new size. */
  onSize(size: number): void
  /** Back to the default size. */
  onReset(): void
}

/** Room the grid always keeps beside or above the panel. */
const GRID_MIN = { right: 360, bottom: 160 }

/** The panel can't push the grid below its minimum, whatever the saved size. */
export function clampPanel(side: PanelSide, size: number): number {
  const room = (side === 'right' ? window.innerWidth : window.innerHeight - 40) - GRID_MIN[side]
  return Math.round(Math.max(PANEL_SIZE.min, Math.min(size, PANEL_SIZE.max, Math.max(PANEL_SIZE.min, room))))
}

/** The border between the grid and the account panel: drag it, or use the arrow keys, to resize the panel. */
export function PanelSplitter({ side, size, onLive, onSize, onReset }: Props) {
  const horizontal = side === 'right'
  const start = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    e.preventDefault()
    const el = e.currentTarget
    el.setPointerCapture?.(e.pointerId)
    const p0 = horizontal ? e.clientX : e.clientY
    let next = size
    const move = (ev: PointerEvent) => {
      // The panel grows as the border moves away from it (left, or up).
      next = clampPanel(side, size - ((horizontal ? ev.clientX : ev.clientY) - p0))
      onLive(next)
    }
    const up = () => {
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', up)
      el.removeEventListener('pointercancel', up)
      onLive(null)
      if (next !== size) onSize(next)
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', up)
  }
  return (
    <div
      className={`panel-splitter ${side}`}
      role="separator"
      aria-orientation={horizontal ? 'vertical' : 'horizontal'}
      aria-label="Resize the account panel"
      aria-valuenow={size}
      aria-valuemin={PANEL_SIZE.min}
      aria-valuemax={PANEL_SIZE.max}
      tabIndex={0}
      title="Drag to resize, double-click to reset"
      onPointerDown={start}
      onDoubleClick={onReset}
      onKeyDown={(e) => {
        const grow = horizontal ? e.key === 'ArrowLeft' : e.key === 'ArrowUp'
        const shrink = horizontal ? e.key === 'ArrowRight' : e.key === 'ArrowDown'
        if (!grow && !shrink) return
        e.preventDefault()
        onSize(clampPanel(side, size + (grow ? 16 : -16)))
      }}
    />
  )
}
