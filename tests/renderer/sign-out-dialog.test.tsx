// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SignOutDialog } from '../../src/renderer/src/components/SignOutDialog'
import { acct } from './helpers'

describe('SignOutDialog', () => {
  afterEach(cleanup)
  const slack = (session: boolean) => ({ linked: true, session, profile: {} })
  const out = acct({ email: 'out@example.com', status: 'signed-out', slack: slack(false) })
  const slackOnly = acct({ email: 'slack@example.com', status: 'signed-out', slack: slack(true) })
  const show = (accounts: Parameters<typeof SignOutDialog>[0]['accounts']) => {
    render(<SignOutDialog accounts={accounts} onConfirm={vi.fn()} onCancel={vi.fn()} />)
    return screen.getByRole('heading').textContent
  }

  it('says it signs out when the account is signed in to Hack Club or Slack', () => {
    expect(show([acct({ email: 'in@example.com' })])).toBe('Sign out and remove in@example.com?')
    cleanup()
    expect(show([slackOnly])).toBe('Sign out and remove slack@example.com?')
    cleanup()
    expect(show([out, slackOnly])).toBe('Sign out and remove 2 accounts?')
  })

  it('only removes accounts signed in to neither', () => {
    expect(show([out])).toBe('Remove out@example.com?')
    expect(screen.getByRole('button', { name: 'Remove' })).toBeTruthy()
  })
})
