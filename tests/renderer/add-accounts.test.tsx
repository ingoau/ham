// @vitest-environment happy-dom
// The Add accounts sheet's Find in inbox tab: one inbox searches straight away, several are picked first.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FindResult, LinkedInbox } from '../../src/shared/types'
import { AddAccountsDialog } from '../../src/renderer/src/components/AddAccountsDialog'
import { acct, mockHam } from './helpers'

const inbox = (id: string, email: string, state: LinkedInbox['state'] = 'connected'): LinkedInbox => ({
  id,
  provider: 'other',
  state,
  email,
  host: `imap.${id}.com:993`,
  error: state === 'error' ? 'Can’t connect to that IMAP server.' : null
})

const FOUND: FindResult = {
  ok: true,
  addresses: [
    { email: 'both@example.com', sources: ['hca', 'slack'], hasAccount: true },
    { email: 'slack@example.com', sources: ['slack'], hasAccount: null }
  ]
}

function open(inboxes: LinkedInbox[], result: FindResult = FOUND) {
  const findAddresses = vi.fn(async (_ids?: string[]) => result)
  mockHam({ inbox: { findAddresses } })
  const onAdd = vi.fn()
  render(
    <AddAccountsDialog
      mode="inbox"
      accounts={[acct({ email: 'have@example.com' })]}
      inboxOn={inboxes.some((i) => i.state === 'connected')}
      inboxes={inboxes}
      onMode={vi.fn()}
      onClose={vi.fn()}
      onAdd={onAdd}
      onOpenSettings={vi.fn()}
    />
  )
  return { findAddresses, onAdd }
}

const picker = () => within(screen.getByRole('list', { name: 'Inboxes to search' }))
const settle = () => act(async () => {})

afterEach(() => cleanup())

describe('Find in inbox', () => {
  it('with one inbox, searches it straight away', async () => {
    const { findAddresses } = open([inbox('a', 'me@a.com')])
    await settle()
    expect(findAddresses).toHaveBeenCalledWith(undefined)
    expect(screen.queryByRole('list', { name: 'Inboxes to search' })).toBeNull()
    expect(screen.getByText('Hack Club Auth · Slack')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Change inboxes' })).toBeNull()
  })

  it('with several, asks which to search, every connected one ticked', async () => {
    const { findAddresses } = open([inbox('a', 'me@a.com'), inbox('b', 'me@b.com'), inbox('c', 'me@c.com', 'error')])
    await settle()
    expect(findAddresses).not.toHaveBeenCalled()
    const boxes = picker().getAllByRole('checkbox')
    expect(boxes.map((b) => b.getAttribute('aria-checked'))).toEqual(['true', 'true', 'false'])
    // One that isn't connected can't be chosen.
    expect((boxes[2] as HTMLButtonElement).disabled).toBe(true)
    expect(picker().getByText('Can’t connect to that IMAP server.')).toBeTruthy()
    fireEvent.click(boxes[0])
    expect(boxes[0].getAttribute('aria-checked')).toBe('false')
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Search 1 inbox' }))
    })
    expect(findAddresses).toHaveBeenCalledWith(['b'])
    expect(screen.queryByRole('list', { name: 'Inboxes to search' })).toBeNull()
    expect(screen.getByText('both@example.com')).toBeTruthy()
  })

  it('can’t search with nothing ticked', () => {
    open([inbox('a', 'me@a.com'), inbox('b', 'me@b.com')])
    for (const b of picker().getAllByRole('checkbox')) fireEvent.click(b)
    expect((screen.getByRole('button', { name: 'Search 0 inboxes' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('searches every ticked inbox, notes one that failed, and goes back to the choice', async () => {
    const { findAddresses } = open([inbox('a', 'me@a.com'), inbox('b', 'me@b.com')], {
      ...FOUND,
      failed: [{ email: 'me@b.com', message: 'Can’t connect to that IMAP server.' }]
    } as FindResult)
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Search 2 inboxes' }))
    })
    expect(findAddresses).toHaveBeenCalledWith(['a', 'b'])
    expect(screen.getByText('Couldn’t search me@b.com: Can’t connect to that IMAP server.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Add 2 accounts' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Change inboxes' }))
    expect(picker().getAllByRole('checkbox')).toHaveLength(2)
    expect(screen.queryByText('both@example.com')).toBeNull()
  })

  it('shows the error when no chosen inbox could be searched', async () => {
    open([inbox('a', 'me@a.com'), inbox('b', 'me@b.com')], { ok: false, message: 'Nothing worked.' })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Search 2 inboxes' }))
    })
    expect(screen.getByText('Nothing worked.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Change inboxes' })).toBeTruthy()
  })
})
