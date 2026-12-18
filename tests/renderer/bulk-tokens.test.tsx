// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SlackTokens, SlackTokensResult } from '../../src/shared/types'
import { BulkSlackTokensDialog } from '../../src/renderer/src/components/BulkSlackTokensDialog'
import { acct, mockHam } from './helpers'

const tokensFor = (n: number): SlackTokens => ({
  userId: `U${n}`,
  xoxd: `xoxd-cookie-${n}-0123456789`,
  team: { id: 'T0266FRGM', token: `xoxc-team-${n}-0123456789` },
  enterprise: { id: 'E09V59WQY1E', token: `xoxc-org-${n}-0123456789` }
})

describe('BulkSlackTokensDialog', () => {
  beforeEach(() => localStorage.clear())
  afterEach(cleanup)

  it('gets every account’s tokens and copies one line each, workspace xoxc and xoxd by default', async () => {
    const list = [acct({ email: 'a@example.com' }), acct({ email: 'b@example.com' })]
    const ham = mockHam()
    const slackTokens = vi.fn(async (id: string): Promise<SlackTokensResult> => ({ ok: true, tokens: tokensFor(list.findIndex((a) => a.id === id) + 1) }))
    Object.assign(ham.accounts, { slackTokens })
    render(<BulkSlackTokensDialog accounts={list} onClose={vi.fn()} />)

    const copy = await screen.findByRole('button', { name: 'Copy 2 lines' })
    await waitFor(() => expect(screen.getAllByText('Done')).toHaveLength(2))
    // Masked until shown.
    expect(screen.getByLabelText('Tokens').textContent).not.toContain('xoxc-team-1-0123456789')
    fireEvent.click(screen.getByRole('button', { name: 'Show' }))
    expect(screen.getByLabelText('Tokens').textContent).toBe('xoxc-team-1-0123456789,xoxd-cookie-1-0123456789\nxoxc-team-2-0123456789,xoxd-cookie-2-0123456789')

    fireEvent.click(copy)
    await waitFor(() => expect(ham.copyText).toHaveBeenCalledWith('xoxc-team-1-0123456789,xoxd-cookie-1-0123456789\nxoxc-team-2-0123456789,xoxd-cookie-2-0123456789'))
    expect(slackTokens).toHaveBeenCalledTimes(2)
  })

  it('changes, adds and removes columns, and remembers them', async () => {
    const list = [acct()]
    const ham = mockHam()
    Object.assign(ham.accounts, { slackTokens: vi.fn(async (): Promise<SlackTokensResult> => ({ ok: true, tokens: tokensFor(1) })) })
    render(<BulkSlackTokensDialog accounts={list} onClose={vi.fn()} />)
    await screen.findByText('Done')
    fireEvent.click(screen.getByRole('button', { name: 'Show' }))

    fireEvent.change(screen.getByLabelText('Column 1'), { target: { value: 'user' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add column' }))
    expect(screen.getByLabelText('Tokens').textContent).toBe('U1,xoxd-cookie-1-0123456789,xoxc-team-1-0123456789')
    fireEvent.click(screen.getByRole('button', { name: 'Remove column 2' }))
    expect(screen.getByLabelText('Tokens').textContent).toBe('U1,xoxc-team-1-0123456789')
    expect(JSON.parse(localStorage.getItem('ham.tokenColumns') ?? 'null')).toEqual(['user', 'team'])

    cleanup()
    render(<BulkSlackTokensDialog accounts={list} onClose={vi.fn()} />)
    expect((screen.getByLabelText('Column 1') as HTMLSelectElement).value).toBe('user')
    expect((screen.getByLabelText('Column 2') as HTMLSelectElement).value).toBe('team')
  })

  it('leaves failed accounts out of the lines and tries just those again', async () => {
    const list = [acct(), acct(), acct()]
    const ham = mockHam()
    let fail = true
    const slackTokens = vi.fn(async (id: string): Promise<SlackTokensResult> => {
      if (id === list[1].id && fail) return { ok: false, reason: 'failed', message: 'Slack didn’t finish signing in. Try again.' }
      if (id === list[2].id) return { ok: false, reason: 'signed-out', message: 'Signed out' }
      return { ok: true, tokens: tokensFor(list.findIndex((a) => a.id === id) + 1) }
    })
    Object.assign(ham.accounts, { slackTokens })
    render(<BulkSlackTokensDialog accounts={list} onClose={vi.fn()} />)

    const retry = await screen.findByRole('button', { name: 'Try 1 account again' })
    expect(screen.getByText('Failed')).toBeTruthy()
    expect(screen.getByText('Signed out')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Copy 1 line' })).toBeTruthy()

    fail = false
    fireEvent.click(retry)
    await screen.findByRole('button', { name: 'Copy 2 lines' })
    expect(slackTokens).toHaveBeenCalledTimes(4)
    expect(slackTokens.mock.calls.at(-1)?.[0]).toBe(list[1].id)
  })

  it('runs three at a time, and closing starts no more', async () => {
    const list = Array.from({ length: 6 }, () => acct())
    const ham = mockHam()
    const pending: ((r: SlackTokensResult) => void)[] = []
    const slackTokens = vi.fn((_id: string) => new Promise<SlackTokensResult>((resolve) => pending.push(resolve)))
    Object.assign(ham.accounts, { slackTokens })
    const { rerender } = render(<BulkSlackTokensDialog accounts={list} onClose={vi.fn()} />)
    await waitFor(() => expect(slackTokens).toHaveBeenCalledTimes(3))
    expect(screen.getByRole('button', { name: 'Copy' }).hasAttribute('disabled')).toBe(true)

    pending[0]({ ok: true, tokens: tokensFor(1) })
    await waitFor(() => expect(slackTokens).toHaveBeenCalledTimes(4))
    // Copy waits for every account.
    expect(screen.getByRole('button', { name: 'Copy' }).hasAttribute('disabled')).toBe(true)

    // Closed: it stays mounted while it animates out, but starts nothing new.
    rerender(<BulkSlackTokensDialog open={false} accounts={list} onClose={vi.fn()} />)
    for (const resolve of pending.slice(1)) resolve({ ok: true, tokens: tokensFor(2) })
    await new Promise((r) => setTimeout(r, 20))
    expect(slackTokens).toHaveBeenCalledTimes(4)
  })

  it('keeps a token Slack didn’t give empty while masked', async () => {
    const ham = mockHam()
    Object.assign(ham.accounts, { slackTokens: vi.fn(async (): Promise<SlackTokensResult> => ({ ok: true, tokens: { ...tokensFor(1), enterprise: null } })) })
    localStorage.setItem('ham.tokenColumns', JSON.stringify(['user', 'enterprise', 'xoxd']))
    render(<BulkSlackTokensDialog accounts={[acct()]} onClose={vi.fn()} />)
    await screen.findByText('Done')
    expect(screen.getByLabelText('Tokens').textContent).toBe('U1,,xoxd-…6789')
  })

  it('lets each kind of column be picked once', async () => {
    const ham = mockHam()
    Object.assign(ham.accounts, { slackTokens: vi.fn(async (): Promise<SlackTokensResult> => ({ ok: true, tokens: tokensFor(1) })) })
    render(<BulkSlackTokensDialog accounts={[acct()]} onClose={vi.fn()} />)
    await screen.findByText('Done')
    const first = screen.getByLabelText('Column 1', { exact: true }) as HTMLSelectElement
    expect([...first.options].filter((o) => o.disabled).map((o) => o.value)).toEqual(['xoxd'])
    fireEvent.click(screen.getByRole('button', { name: 'Add column' }))
    fireEvent.click(screen.getByRole('button', { name: 'Add column' }))
    expect(screen.queryByRole('button', { name: 'Add column' })).toBeNull()
    expect([1, 2, 3, 4].map((i) => (screen.getByLabelText(`Column ${i}`, { exact: true }) as HTMLSelectElement).value)).toEqual(['team', 'xoxd', 'enterprise', 'user'])
  })
})
