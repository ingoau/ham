// @vitest-environment happy-dom
// The dialog an agent's request for Slack tokens opens.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LockResult, LockStatus, McpApproval } from '../../src/shared/types'
import { McpApprovalDialog } from '../../src/renderer/src/components/McpApprovalDialog'

const lockOff: LockStatus = { enabled: false, locked: false, biometry: null, biometrics: false, idleMinutes: 15, retryAt: null }
const request: McpApproval = { id: 'r1', client: 'Claude Code', accountId: 'a', email: 'a@example.com', expiresAt: Date.now() + 120_000 }

function mount(lock: LockStatus = lockOff, answer = vi.fn(async (): Promise<LockResult> => ({ ok: true }))) {
  ;(window as unknown as { ham: unknown }).ham = { mcp: { answer, approveBiometric: vi.fn(async () => ({ ok: true })) } }
  render(<McpApprovalDialog request={request} lock={lock} more={0} />)
  return answer
}

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('Slack tokens approval', () => {
  it('names the agent and account, and ignores clicks until it has been up a moment', async () => {
    vi.useFakeTimers()
    const answer = mount()
    expect(screen.getByRole('alertdialog', { name: 'Give Slack tokens to Claude Code?' })).toBeTruthy()
    expect(screen.getByText('a@example.com')).toBeTruthy()
    const give = screen.getByRole('button', { name: 'Give tokens' }) as HTMLButtonElement
    expect(give.disabled).toBe(true)
    fireEvent.click(give)
    expect(answer).not.toHaveBeenCalled()
    await act(async () => void vi.advanceTimersByTime(700))
    expect(give.disabled).toBe(false)
    fireEvent.click(give)
    expect(answer).toHaveBeenCalledWith('r1', true, '')
  })

  it('asks for the app lock password and shows a wrong one', async () => {
    vi.useFakeTimers()
    const answer = mount({ ...lockOff, enabled: true }, vi.fn(async (): Promise<LockResult> => ({ ok: false, message: 'Wrong password' })))
    await act(async () => void vi.advanceTimersByTime(700))
    const give = screen.getByRole('button', { name: 'Give tokens' }) as HTMLButtonElement
    expect(give.disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('App lock password'), { target: { value: 'nope' } })
    fireEvent.click(give)
    await act(async () => {})
    expect(answer).toHaveBeenCalledWith('r1', true, 'nope')
    expect(screen.getByRole('alert').textContent).toBe('Wrong password')
  })

  it('denies', async () => {
    vi.useFakeTimers()
    const answer = mount()
    await act(async () => void vi.advanceTimersByTime(700))
    fireEvent.click(screen.getByRole('button', { name: 'Deny' }))
    expect(answer).toHaveBeenCalledWith('r1', false)
  })
})
