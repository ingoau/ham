// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SlackBulkDialog } from '../../src/renderer/src/components/SlackDialogs'
import { acct } from './helpers'

const on = (email: string) => acct({ email, slack: { ...acct().slack, linked: true } })
const off = (email: string) => acct({ email, slack: { ...acct().slack, linked: false } })

describe('SlackBulkDialog', () => {
  afterEach(cleanup)

  it('offers signing in only the ones on Slack, or signing in and creating the rest', () => {
    const onSignIn = vi.fn()
    const a = on('a@example.com')
    const b = off('b@example.com')
    render(<SlackBulkDialog open accounts={[a, b]} onClose={vi.fn()} onSignIn={onSignIn} />)
    expect(screen.getByRole('heading', { name: 'Sign in 2 accounts to Slack?' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Sign in and create Slack account' })).toBeTruthy()
    expect(screen.getByText('Not on Slack').className).toContain('status-chip')
    fireEvent.click(screen.getByRole('button', { name: 'Sign in only' }))
    expect(onSignIn).toHaveBeenCalledWith([a])
  })

  it('runs every account from Sign in and create Slack accounts', () => {
    const onSignIn = vi.fn()
    const list = [on('a@example.com'), on('b@example.com'), off('c@example.com')]
    render(<SlackBulkDialog open accounts={list} onClose={vi.fn()} onSignIn={onSignIn} />)
    fireEvent.click(screen.getByRole('button', { name: 'Sign in and create Slack account' }))
    expect(onSignIn).toHaveBeenCalledWith(list)
  })

  it('only signs in when every account is on Slack', () => {
    render(<SlackBulkDialog open accounts={[on('a@example.com'), on('b@example.com')]} onClose={vi.fn()} onSignIn={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /create|only/i })).toBeNull()
  })

  it('has no Sign in only when none are on Slack', () => {
    render(<SlackBulkDialog open accounts={[off('a@example.com'), off('b@example.com')]} onClose={vi.fn()} onSignIn={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'Sign in and create Slack accounts' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Sign in only' })).toBeNull()
  })
})
