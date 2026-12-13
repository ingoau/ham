// @vitest-environment happy-dom
// The dialog an agent's request for Slack tokens opens.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LockResult, LockStatus, McpApproval } from '../../src/shared/types'
import { McpApprovalDialog } from '../../src/renderer/src/components/McpApprovalDialog'

const lockOff: LockStatus = { enabled: false, locked: false, reason: null, biometry: null, biometrics: false, biometryInline: false, idleMinutes: 15, retryAt: null }
const request: McpApproval = { id: 'r1', client: 'claude-code', accountId: 'a', email: 'a@example.com', expiresAt: Date.now() + 120_000 }

function mount(lock: LockStatus = lockOff, answer = vi.fn(async (): Promise<LockResult> => ({ ok: true })), standalone = false) {
  ;(window as unknown as { ham: unknown }).ham = { mcp: { answer, approveBiometric: vi.fn(async () => ({ ok: true })) } }
  render(<McpApprovalDialog request={request} lock={lock} more={0} standalone={standalone} />)
  return answer
}

const touchIdInline: LockStatus = { ...lockOff, enabled: true, biometry: 'touch-id', biometrics: true, biometryInline: true }

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('Slack tokens approval', () => {
  it('names the agent and account, and ignores clicks until it has been up a moment', async () => {
    vi.useFakeTimers()
    const answer = mount()
    // claude-code is shown as Claude Code, with the name it gave under it.
    expect(screen.getByRole('alertdialog', { name: 'Claude Code wants Slack tokens' })).toBeTruthy()
    expect(screen.getByText('claude-code · via HAM’s MCP server')).toBeTruthy()
    expect(screen.getByText('a@example.com')).toBeTruthy()
    expect(screen.queryByText('Reason')).toBeNull()
    const give = screen.getByRole('button', { name: 'Give tokens' }) as HTMLButtonElement
    expect(give.disabled).toBe(true)
    fireEvent.click(give)
    expect(answer).not.toHaveBeenCalled()
    await act(async () => void vi.advanceTimersByTime(700))
    expect(give.disabled).toBe(false)
    fireEvent.click(give)
    expect(answer).toHaveBeenCalledWith('r1', true, '')
  })

  it.each([false, true])('shows the agent’s reason as plain text (standalone %s)', (standalone) => {
    const reason = 'Summarize <b>project updates</b> for the weekly report.'
    render(<McpApprovalDialog request={{ ...request, reason }} lock={lockOff} more={1} standalone={standalone} />)
    const explanation = screen.getByText('Reason').nextElementSibling as HTMLElement
    expect(explanation.textContent).toBe(reason)
    expect(explanation.tabIndex).toBe(0)
    expect(screen.getByText('1 more')).toBeTruthy()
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

  it('asks for Touch ID by itself, with its fingerprint in the dialog and the password hidden until it’s needed', async () => {
    vi.useFakeTimers()
    const approveBiometric = vi.fn(async (): Promise<LockResult> => ({ ok: false, message: '' }))
    const cancelBiometric = vi.fn(async () => {})
    ;(window as unknown as { ham: unknown }).ham = { mcp: { answer: vi.fn(), approveBiometric }, lock: { placeBiometric: vi.fn(async () => {}), cancelBiometric } }
    const view = render(<McpApprovalDialog request={request} lock={touchIdInline} more={0} />)
    expect(screen.getByText('Touch ID')).toBeTruthy()
    expect(screen.queryByLabelText('App lock password')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Give tokens' })).toBeNull()
    // Not before the dialog arms, so a touch meant for something else can't answer it.
    await act(async () => void vi.advanceTimersByTime(500))
    expect(approveBiometric).not.toHaveBeenCalled()
    await act(async () => void vi.advanceTimersByTime(100))
    await act(async () => void vi.advanceTimersByTime(300))
    expect(approveBiometric).toHaveBeenCalledWith('r1', expect.objectContaining({ width: expect.any(Number), height: expect.any(Number) }))
    // The system called it off: it waits to be asked again.
    fireEvent.click(screen.getByRole('button', { name: 'Try Touch ID again' }))
    approveBiometric.mockResolvedValueOnce({ ok: false, message: 'Touch ID didn’t recognize you. Try again, or use your password.' })
    await act(async () => void vi.advanceTimersByTime(300))
    expect(approveBiometric).toHaveBeenCalledTimes(2)
    // It gave up: the password takes over.
    expect(screen.getByRole('alert').textContent).toContain('didn’t recognize you')
    expect(screen.getByLabelText('App lock password')).toBeTruthy()
    expect(cancelBiometric).toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Use Touch ID' }))
    expect(screen.queryByLabelText('App lock password')).toBeNull()
    await act(async () => void vi.advanceTimersByTime(300))
    expect(approveBiometric).toHaveBeenCalledTimes(3)
    fireEvent.click(screen.getByRole('button', { name: 'Use password' }))
    expect(screen.getByLabelText('App lock password')).toBeTruthy()
    view.unmount()
  })

  it('names an agent HAM doesn’t know as it gave its name', () => {
    ;(window as unknown as { ham: unknown }).ham = { mcp: { answer: vi.fn() } }
    render(<McpApprovalDialog request={{ ...request, client: 'my-script' }} lock={lockOff} more={2} />)
    expect(screen.getByRole('alertdialog', { name: 'my-script wants Slack tokens' })).toBeTruthy()
    expect(screen.getByText('2 more')).toBeTruthy()
  })

  it('fills its own window when it has one, with no overlay', () => {
    mount(lockOff, undefined, true)
    expect(screen.getByRole('alertdialog').className).toContain('sheet-standalone')
    expect(document.querySelector('.overlay')).toBeNull()
  })

  it('denies', async () => {
    vi.useFakeTimers()
    const answer = mount()
    await act(async () => void vi.advanceTimersByTime(700))
    fireEvent.click(screen.getByRole('button', { name: 'Deny' }))
    expect(answer).toHaveBeenCalledWith('r1', false)
  })
})
