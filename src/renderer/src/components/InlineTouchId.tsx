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
 * fingerprint over the slot. If the system calls it off (HAM lost focus), it asks again when HAM is back; if it gives up
 * (a wrong finger too often, locked out), `onGiveUp` hears why and it waits to be asked again.
 */
export function useInlineTouchId(active: boolean, ask: (spot: Bounds) => Promise<LockResult>, onGiveUp: (message: string) => void): InlineTouchIdState {
  const slot = useRef<HTMLSpanElement>(null)
  // Why it stopped: the system called it off, or it gave up.
  const [stopped, setStopped] = useState<false | 'canceled' | 'gave-up'>(false)
  const [tries, setTries] = useState(0)
  // The latest callbacks, without restarting a check that's asking.
  const latest = useRef({ ask, onGiveUp })
  latest.current = { ask, onGiveUp }
  const retry = useCallback(() => {
    setStopped(false)
    setTries((n) => n + 1)
  }, [])

  useEffect(() => {
    if (!active) return
    let live = true
    let ended = false
    const start = setTimeout(() => {
      if (!slot.current) return
      latest.current
        .ask(spotOf(slot.current))
        .catch((err: Error): LockResult => ({ ok: false, message: err.message || 'Touch ID didn’t work' }))
        .then((r) => {
          ended = true
          if (!live || r.ok) return
          setStopped(r.message ? 'gave-up' : 'canceled')
          if (r.message) latest.current.onGiveUp(r.message)
        })
    }, START_MS)
    const place = () => {
      if (!ended && slot.current) void window.ham.lock.placeBiometric(spotOf(slot.current))
    }
    window.addEventListener('resize', place)
    return () => {
      live = false
      clearTimeout(start)
      window.removeEventListener('resize', place)
      void window.ham.lock.cancelBiometric()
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
