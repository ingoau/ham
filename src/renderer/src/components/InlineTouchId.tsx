import { useCallback, useEffect, useRef, useState } from 'react'
import { Fingerprint } from 'lucide-react'
import type { Bounds, LockResult } from '@shared/types'

/** When it starts: once what holds the slot has settled (a sheet's rise), so the fingerprint lands where it stays. */
const START_MS = 220

/** Where an element is, in CSS pixels from the window's top left. */
function spotOf(el: HTMLElement): Bounds {
  const r = el.getBoundingClientRect()
  return { x: r.left, y: r.top, width: r.width, height: r.height }
}

export interface InlineTouchIdState {
  slot: React.RefObject<HTMLSpanElement | null>
  /** It stopped without passing and waits to be asked again. */
  stopped: boolean
  retry: () => void
}

/**
 * Touch ID inside HAM's window: while `active`, ask (`ask`, given where the slot is) and have the system draw its
 * fingerprint over the slot, following the slot as the layout moves. If the system calls it off (HAM lost focus), it
 * asks again when HAM is back; if it gives up (a wrong finger too often, locked out), `onGiveUp` hears why and it waits
 * to be asked again (`onRetry` hears when it is).
 */
export function useInlineTouchId(
  active: boolean,
  ask: (spot: Bounds) => Promise<LockResult>,
  onGiveUp: (message: string) => void,
  onRetry?: () => void
): InlineTouchIdState {
  const slot = useRef<HTMLSpanElement>(null)
  // Why it stopped: the system called it off, or it gave up.
  const [stopped, setStopped] = useState<false | 'canceled' | 'gave-up'>(false)
  const [tries, setTries] = useState(0)
  // The latest callbacks, without restarting a check that's asking.
  const latest = useRef({ ask, onGiveUp, onRetry })
  latest.current = { ask, onGiveUp, onRetry }
  const retry = useCallback(() => {
    setStopped(false)
    setTries((n) => n + 1)
    latest.current.onRetry?.()
  }, [])

  useEffect(() => {
    if (!active) return
    let live = true
    let frame = 0
    // Follow the slot while it's asking: a message above it, a row added, a scroll or a resize all move it.
    let sent = ''
    const follow = () => {
      if (slot.current) {
        const spot = spotOf(slot.current)
        const key = `${spot.x},${spot.y},${spot.width},${spot.height}`
        if (key !== sent) {
          if (sent) void window.ham.lock.placeBiometric(spot)
          sent = key
        }
      }
      frame = requestAnimationFrame(follow)
    }
    const start = setTimeout(() => {
      // The slot went (nothing to draw over): stop, to be asked again.
      if (!slot.current) return setStopped('canceled')
      const spot = spotOf(slot.current)
      sent = `${spot.x},${spot.y},${spot.width},${spot.height}`
      frame = requestAnimationFrame(follow)
      latest.current
        .ask(spot)
        .catch((err: Error): LockResult => ({ ok: false, message: err.message || 'Touch ID didn’t work' }))
        .then((r) => {
          cancelAnimationFrame(frame)
          if (!live || r.ok) return
          setStopped(r.message ? 'gave-up' : 'canceled')
          if (r.message) latest.current.onGiveUp(r.message)
        })
    }, START_MS)
    return () => {
      live = false
      clearTimeout(start)
      cancelAnimationFrame(frame)
      void window.ham.lock.cancelBiometric()
      // Whatever stopped the last check doesn't carry over to the next.
      setStopped(false)
    }
  }, [active, tries])

  // macOS calls Touch ID off when HAM loses focus: ask again once it's back (not after it gave up).
  useEffect(() => {
    if (!active || stopped !== 'canceled') return
    window.addEventListener('focus', retry)
    return () => window.removeEventListener('focus', retry)
  }, [active, stopped, retry])

  return { slot, stopped: stopped !== false, retry }
}

/** "<verb> with Touch ID", then the slot the system draws the fingerprint over (or a button to ask again). */
export function InlineTouchId({ verb, state }: { verb: string; state: InlineTouchIdState }) {
  return (
    <span className="inline-touchid">
      <span>
        {verb} with <strong>Touch ID</strong>
      </span>
      <span ref={state.slot} className="inline-touchid-slot">
        {state.stopped && (
          <button type="button" className="inline-touchid-retry" aria-label="Try Touch ID again" title="Try Touch ID again" onClick={state.retry}>
            <Fingerprint size={24} strokeWidth={1.75} />
          </button>
        )}
      </span>
    </span>
  )
}
