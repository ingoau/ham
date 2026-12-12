// @vitest-environment happy-dom
// The lock gate and lock screen against a fake preload bridge.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HamEvent, LockStatus } from '../../src/shared/types'
import { LockGate } from '../../src/renderer/src/components/LockScreen'

const status = (patch: Partial<LockStatus> = {}): LockStatus => ({
  enabled: true,
  locked: true,
  reason: 'start',
  biometry: null,
  biometrics: false,
  biometryInline: false,
  idleMinutes: 15,
  retryAt: null,
  ...patch
})

let emit: (e: HamEvent) => void = () => {}

// What the lock screen reads off `window.ham`, to show it never touches account data.
let touched = new Set<string>()

async function mount(initial: LockStatus, lock: Record<string, unknown> = {}, ham: Record<string, unknown> = {}) {
  const api = {
    status: vi.fn(async () => initial),
    unlock: vi.fn(async () => ({ ok: true })),
    unlockBiometric: vi.fn(async () => ({ ok: false, message: '' })),
    reset: vi.fn(async () => {}),
    ...lock
  }
  touched = new Set()
  const bridge: Record<string, unknown> = {
    ...ham,
    lock: api,
    onEvent: (cb: (e: HamEvent) => void) => {
      emit = cb
      return () => {}
    }
  }
  ;(window as unknown as { ham: unknown }).ham = new Proxy(bridge, {
    get(target, key) {
      if (typeof key === 'string') touched.add(key)
      return target[key as string]
    }
  })
  render(
    <LockGate>
      <p>accounts</p>
    </LockGate>
  )
  await act(async () => {})
  return api
}

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('the lock gate', () => {
  it('shows the app only while unlocked, and drops it as soon as HAM locks', async () => {
    await mount(status({ locked: false }))
    expect(screen.getByText('accounts')).toBeTruthy()
    act(() => emit({ type: 'lock', status: status() }))
    expect(screen.queryByText('accounts')).toBeNull()
    expect(screen.getByRole('heading', { name: 'HAM is locked' })).toBeTruthy()
    act(() => emit({ type: 'lock', status: status({ locked: false }) }))
    expect(screen.getByText('accounts')).toBeTruthy()
  })

  it('unlocks with the password and shows what went wrong', async () => {
    const api = await mount(status(), { unlock: vi.fn(async () => ({ ok: false, message: 'Wrong password' })) })
    expect(screen.queryByText('accounts')).toBeNull()
    const input = screen.getByLabelText('Password') as HTMLInputElement
    fireEvent.change(input, { target: { value: 'guess' } })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Unlock' }))
    })
    expect(api.unlock).toHaveBeenCalledWith('guess')
    expect(screen.getByRole('alert').textContent).toBe('Wrong password')
    expect(input.value).toBe('')
  })

  it('counts down after too many tries', async () => {
    await mount(status({ retryAt: Date.now() + 65_000 }))
    expect(screen.getByRole('alert').textContent).toBe('Too many tries.')
    expect(screen.getByRole('timer').textContent).toMatch(/^1:0[45]$/)
    expect((screen.getByLabelText('Password') as HTMLInputElement).disabled).toBe(true)
  })

  it('says why HAM locked', async () => {
    await mount(status({ reason: 'idle', idleMinutes: 15 }))
    expect(screen.getByRole('heading', { name: 'HAM is locked' })).toBeTruthy()
    expect(screen.getByText('Locked after 15 minutes idle')).toBeTruthy()
    act(() => emit({ type: 'lock', status: status({ reason: 'manual' }) }))
    expect(screen.getByText('You locked it')).toBeTruthy()
  })

  it('asks for Touch ID by itself inside the card when it can, alongside the password', async () => {
    vi.useFakeTimers()
    const unlockBiometric = vi.fn(async () => ({ ok: false, message: 'Touch ID didn’t recognize you. Try again, or use your password.' }))
    const cancelBiometric = vi.fn(async () => {})
    await mount(status({ biometry: 'touch-id', biometrics: true, biometryInline: true }), { unlockBiometric, placeBiometric: vi.fn(async () => {}), cancelBiometric })
    // No button for the system's prompt: the fingerprint goes in the footer.
    expect(screen.queryByRole('button', { name: 'Unlock with Touch ID' })).toBeNull()
    expect(screen.getByLabelText('Password')).toBeTruthy()
    await act(async () => void vi.advanceTimersByTime(300))
    expect(unlockBiometric).toHaveBeenCalledWith(expect.objectContaining({ width: expect.any(Number) }))
    expect(screen.getByRole('alert').textContent).toContain('didn’t recognize you')
    unlockBiometric.mockResolvedValueOnce({ ok: true } as never)
    fireEvent.click(screen.getByRole('button', { name: 'Try Touch ID again' }))
    // Asking again clears what went wrong last time.
    expect(screen.queryByRole('alert')).toBeNull()
    await act(async () => void vi.advanceTimersByTime(300))
    expect(unlockBiometric).toHaveBeenCalledTimes(2)
  })

  it('stops Touch ID while “Forgot password?” is asking', async () => {
    vi.useFakeTimers()
    const unlockBiometric = vi.fn(() => new Promise<never>(() => {}))
    const cancelBiometric = vi.fn(async () => {})
    await mount(status({ biometry: 'touch-id', biometrics: true, biometryInline: true }), { unlockBiometric, placeBiometric: vi.fn(async () => {}), cancelBiometric })
    await act(async () => void vi.advanceTimersByTime(300))
    expect(unlockBiometric).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Forgot password?' }))
    expect(cancelBiometric).toHaveBeenCalled()
    await act(async () => void vi.advanceTimersByTime(300))
    expect(unlockBiometric).toHaveBeenCalledTimes(1)
  })

  it('offers Touch ID only when it’s on', async () => {
    const api = await mount(status({ biometry: 'touch-id', biometrics: false }))
    expect(screen.queryByRole('button', { name: /Touch ID/ })).toBeNull()
    act(() => emit({ type: 'lock', status: status({ biometry: 'touch-id', biometrics: true }) }))
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Unlock with Touch ID' }))
    })
    expect(api.unlockBiometric).toHaveBeenCalled()
    // A cancel says nothing.
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('asks for Touch ID by itself once, when HAM opens locked and it turns out to be on', async () => {
    const api = await mount(status())
    expect(api.unlockBiometric).not.toHaveBeenCalled()
    // The main process finds out about Touch ID after the first status.
    await act(async () => emit({ type: 'lock', status: status({ biometry: 'touch-id', biometrics: true }) }))
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })
    expect(api.unlockBiometric).toHaveBeenCalledTimes(1)
    await act(async () => emit({ type: 'lock', status: status({ biometry: 'touch-id', biometrics: true, idleMinutes: 5 }) }))
    window.dispatchEvent(new Event('focus'))
    expect(api.unlockBiometric).toHaveBeenCalledTimes(1)
  })

  it('doesn’t ask by itself after locking while open', async () => {
    const api = await mount(status({ locked: false, biometry: 'touch-id', biometrics: true }))
    await act(async () => emit({ type: 'lock', status: status({ biometry: 'touch-id', biometrics: true }) }))
    window.dispatchEvent(new Event('focus'))
    expect(api.unlockBiometric).not.toHaveBeenCalled()
  })

  it('doesn’t bring the wait back as an error once it ends', async () => {
    const api = await mount(status(), { unlock: vi.fn(async () => ({ ok: false, message: 'Wrong password. Too many tries: wait, then try again.', retryAt: 1 })) })
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'guess' } })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Unlock' }))
    })
    expect(api.unlock).toHaveBeenCalled()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('resets only after confirming', async () => {
    const api = await mount(status())
    fireEvent.click(screen.getByRole('button', { name: 'Forgot password?' }))
    expect(screen.getByRole('heading', { name: 'Sign out of all accounts and reset app lock?' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(api.reset).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Forgot password?' }))
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Sign out and reset' }))
    })
    expect(api.reset).toHaveBeenCalledTimes(1)
  })

  it('keeps the password field and the button off while Touch ID is asking', async () => {
    let answer: (r: { ok: boolean; message?: string }) => void = () => {}
    const api = await mount(status({ biometry: 'touch-id', biometrics: true }), {
      unlockBiometric: vi.fn(() => new Promise((resolve) => (answer = resolve)))
    })
    // Opened locked: it asks by itself once the window has focus.
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })
    expect(api.unlockBiometric).toHaveBeenCalledTimes(1)
    const input = screen.getByLabelText('Password') as HTMLInputElement
    const bio = screen.getByRole('button', { name: 'Unlock with Touch ID' }) as HTMLButtonElement
    expect(input.disabled).toBe(true)
    expect(bio.disabled).toBe(true)
    expect(bio.getAttribute('aria-busy')).toBe('true')
    expect(bio.querySelector('.lf-spin')).not.toBeNull()
    // A password typed in before can't be sent meanwhile either.
    expect((screen.getByRole('button', { name: 'Unlock' }) as HTMLButtonElement).disabled).toBe(true)

    await act(async () => answer({ ok: false, message: 'Couldn’t unlock. Try again.' }))
    expect(input.disabled).toBe(false)
    expect(bio.disabled).toBe(false)
    expect(bio.getAttribute('aria-busy')).toBeNull()
    expect(bio.querySelector('.lf-spin')).toBeNull()
    expect(document.activeElement).toBe(input)
    expect(screen.getByRole('alert').textContent).toBe('Couldn’t unlock. Try again.')

    // Asking again from the button does the same.
    await act(async () => {
      fireEvent.click(bio)
    })
    expect(api.unlockBiometric).toHaveBeenCalledTimes(2)
    expect(input.disabled).toBe(true)
    expect(bio.getAttribute('aria-busy')).toBe('true')
    await act(async () => answer({ ok: false, message: '' }))
    expect(input.disabled).toBe(false)
    expect(bio.getAttribute('aria-busy')).toBeNull()
  })
})

describe('the lock screen backdrop', () => {
  const accounts = ['Orpheus Dino', 'orpheus.dino@example.com', 'Heidi Hackbot', 'heidi@hackclub.com', 'Robotics']
  const getState = vi.fn(async () => ({ accounts: accounts.map((a) => ({ name: a, email: a })) }))

  it('is scrambled gibberish, hidden from assistive tech, and never reads account data', async () => {
    await mount(status(), {}, { getState, listAccounts: getState })
    const backdrop = document.querySelector('.lf-backdrop') as HTMLElement
    expect(backdrop).not.toBeNull()
    expect(backdrop.getAttribute('aria-hidden')).toBe('true')
    expect(backdrop.hasAttribute('inert')).toBe(true)
    expect(backdrop.querySelectorAll('.lf-bd-avatar').length).toBeGreaterThanOrEqual(18)
    const text = backdrop.textContent ?? ''
    expect(text).toMatch(/^[A-Za-z .]+$/)
    for (const a of accounts) expect(text).not.toContain(a)
    expect(getState).not.toHaveBeenCalled()
    expect([...touched].sort()).toEqual(['lock', 'onEvent'])
    // Nothing in it is reachable by role or label.
    expect(screen.getAllByRole('button').every((b) => !backdrop.contains(b))).toBe(true)
  })

  it('makes up new gibberish each time HAM locks', async () => {
    await mount(status({ locked: false }))
    const scrambles: string[] = []
    for (let i = 0; i < 3; i++) {
      act(() => emit({ type: 'lock', status: status() }))
      const text = document.querySelector('.lf-backdrop')?.textContent ?? ''
      expect(text.length).toBeGreaterThan(100)
      // A status change while locked keeps the same backdrop.
      act(() => emit({ type: 'lock', status: status({ idleMinutes: 5 }) }))
      expect(document.querySelector('.lf-backdrop')?.textContent).toBe(text)
      scrambles.push(text)
      act(() => emit({ type: 'lock', status: status({ locked: false }) }))
      expect(document.querySelector('.lf-backdrop')).toBeNull()
    }
    expect(new Set(scrambles).size).toBe(3)
  })
})
