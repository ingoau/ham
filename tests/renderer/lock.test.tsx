// @vitest-environment happy-dom
// The lock gate and lock screen against a fake preload bridge.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HamEvent, LockStatus } from '../../src/shared/types'
import { LockGate } from '../../src/renderer/src/components/LockScreen'

const status = (patch: Partial<LockStatus> = {}): LockStatus => ({
  enabled: true,
  locked: true,
  biometry: null,
  biometrics: false,
  idleMinutes: 15,
  retryAt: null,
  ...patch
})

let emit: (e: HamEvent) => void = () => {}

async function mount(initial: LockStatus, lock: Record<string, unknown> = {}) {
  const api = {
    status: vi.fn(async () => initial),
    unlock: vi.fn(async () => ({ ok: true })),
    unlockBiometric: vi.fn(async () => ({ ok: false, message: '' })),
    reset: vi.fn(async () => {}),
    ...lock
  }
  ;(window as unknown as { ham: unknown }).ham = {
    lock: api,
    onEvent: (cb: (e: HamEvent) => void) => {
      emit = cb
      return () => {}
    }
  }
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
    expect(screen.getByRole('heading', { name: 'Locked' })).toBeTruthy()
    act(() => emit({ type: 'lock', status: status({ locked: false }) }))
    expect(screen.getByText('accounts')).toBeTruthy()
  })

  it('unlocks with the password and shows what went wrong', async () => {
    const api = await mount(status(), { unlock: vi.fn(async () => ({ ok: false, message: 'Wrong password.' })) })
    expect(screen.queryByText('accounts')).toBeNull()
    const input = screen.getByLabelText('Password') as HTMLInputElement
    fireEvent.change(input, { target: { value: 'guess' } })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Unlock' }))
    })
    expect(api.unlock).toHaveBeenCalledWith('guess')
    expect(screen.getByRole('alert').textContent).toBe('Wrong password.')
    expect(input.value).toBe('')
  })

  it('counts down after too many tries', async () => {
    await mount(status({ retryAt: Date.now() + 65_000 }))
    expect(screen.getByRole('alert').textContent).toBe('Too many tries.')
    expect(screen.getByRole('timer').textContent).toMatch(/^1:0[45]$/)
    expect((screen.getByLabelText('Password') as HTMLInputElement).disabled).toBe(true)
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
    expect(screen.getByRole('heading', { name: 'Reset the app lock?' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(api.reset).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Forgot password?' }))
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Sign out and reset' }))
    })
    expect(api.reset).toHaveBeenCalledTimes(1)
  })
})
