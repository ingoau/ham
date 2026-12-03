// @vitest-environment happy-dom
import { createRef } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SlackProfileCard, type SlackProfileHandle } from '../../src/renderer/src/components/SlackProfileCard'
import { slackCustomFields } from '../../src/shared/fields'
import { acct, mockHam } from './helpers'

const card = (a = acct(), onSignIn = vi.fn(), onOpenSlack = vi.fn()) => {
  const ref = createRef<SlackProfileHandle>()
  const view = render(<SlackProfileCard ref={ref} account={a} custom={[]} accounts={[a]} onSignIn={onSignIn} onOpenSlack={onOpenSlack} onSaved={() => {}} />)
  return { ref, onSignIn, onOpenSlack, view }
}

describe('SlackProfileCard', () => {
  beforeEach(() => {
    mockHam()
  })
  afterEach(cleanup)

  it('without a Slack session, is just its header: the state and Sign in to Slack', () => {
    const { onSignIn, ref } = card(acct({ slack: { linked: true, session: false, profile: { real_name: 'Fiona Hackworth' } } }))
    expect(screen.getByRole('heading', { name: 'Slack profile' })).toBeTruthy()
    expect(screen.getByText('Signed out')).toBeTruthy()
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
    expect(ref.current!.isDirty()).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Sign in to Slack' }))
    expect(onSignIn).toHaveBeenCalled()
  })

  it('not on Slack, is its header with Create Slack account', () => {
    const { onOpenSlack } = card(acct({ slack: { linked: false, session: false, profile: {} } }))
    expect(screen.getByText('Not on Slack')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Sign in to Slack' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Open Slack' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Create Slack account' }))
    expect(onOpenSlack).toHaveBeenCalled()
  })

  it('shows for a signed-in account whose Slack state is unknown, with a dash and Sign in to Slack', () => {
    card(acct({ slack: { linked: null, session: false, profile: {} } }))
    expect(screen.getByRole('heading', { name: 'Slack profile' })).toBeTruthy()
    expect(screen.getByTitle('Unknown').textContent).toBe('—')
    expect(screen.getByRole('button', { name: 'Sign in to Slack' })).toBeTruthy()
  })

  it('hides for a signed-out account with no Slack session or account', () => {
    const { view } = card(acct({ status: 'signed-out', slack: { linked: null, session: false, profile: {} } }))
    expect(view.container.firstChild).toBeNull()
  })

  it('labels both halves of a link field', () => {
    const custom = slackCustomFields([{ id: 'Xf1', section: 'S1', sectionLabel: 'Links', label: 'Website', hint: '', kind: 'link', editable: true, key: 'website' }])
    const a = acct({ slack: { linked: true, session: true, profile: {} } })
    render(<SlackProfileCard account={a} custom={custom} accounts={[a]} onSignIn={vi.fn()} onOpenSlack={vi.fn()} onSaved={() => {}} />)
    expect(screen.getByLabelText('Text')).toBeTruthy()
    expect(screen.getByLabelText('URL')).toBeTruthy()
  })

  it('shows the workspace’s Title Case labels in sentence case', () => {
    const custom = slackCustomFields([
      { id: 'Xf1', section: 'S1', sectionLabel: 'About Me', label: 'Fav Food(s)', hint: '', kind: 'text', editable: true, key: 'fav_food_s' },
      { id: 'Xf2', section: 'S1', sectionLabel: 'About Me', label: 'GitHub Profile Link', hint: '', kind: 'link', editable: true, key: 'github' }
    ])
    const a = acct({ slack: { linked: true, session: true, profile: {} } })
    render(<SlackProfileCard account={a} custom={custom} accounts={[a]} onSignIn={vi.fn()} onOpenSlack={vi.fn()} onSaved={() => {}} />)
    expect(screen.getByLabelText('Fav food(s)')).toBeTruthy()
    expect(screen.getByRole('group', { name: 'GitHub profile link' })).toBeTruthy()
    expect(screen.getByText('About me')).toBeTruthy()
  })

  it('with a session, shows the fields, and Save only once there are edits', () => {
    const { ref } = card(acct({ slack: { linked: true, session: true, profile: { real_name: 'Fiona Hackworth' } } }))
    expect(screen.queryByText('Signed out')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Sign in to Slack' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
    fireEvent.change(screen.getByLabelText('Full name'), { target: { value: 'Fiona H' } })
    expect(ref.current!.isDirty()).toBe(true)
    expect(screen.getByText('Unsaved changes')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Revert' }))
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
  })

  it('shows the Slack ID and copies it when signed in or signed out of Slack', () => {
    const ham = mockHam()
    card(acct({ slack: { linked: true, session: true, id: 'U0ABC1234', profile: {} } }))
    expect(screen.getByText('Slack ID')).toBeTruthy()
    expect(screen.getByText('U0ABC1234')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Copy Slack ID' }))
    expect(ham.copyText).toHaveBeenCalledWith('U0ABC1234')

    cleanup()
    const ham2 = mockHam()
    card(acct({ slack: { linked: true, session: false, id: 'U0DEF5678', profile: {} } }))
    expect(screen.getByText('Slack ID')).toBeTruthy()
    expect(screen.getByText('U0DEF5678')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Copy Slack ID' }))
    expect(ham2.copyText).toHaveBeenCalledWith('U0DEF5678')
  })

  it('omits the Slack ID row when no Slack ID is known or the account is not on Slack', () => {
    card(acct({ slack: { linked: true, session: true, profile: {} } }))
    expect(screen.queryByText('Slack ID')).toBeNull()

    cleanup()
    card(acct({ slack: { linked: false, session: false, id: 'U0STALE99', profile: {} } }))
    expect(screen.getByText('Not on Slack')).toBeTruthy()
    expect(screen.queryByText('Slack ID')).toBeNull()
    expect(screen.queryByText('U0STALE99')).toBeNull()
  })

  it('resets the copied indicator when switching accounts', async () => {
    const ham = mockHam()
    const a = acct({ id: 'a1', slack: { linked: true, session: true, id: 'U0FIRST01', profile: {} } })
    const b = acct({ id: 'a2', slack: { linked: true, session: true, id: 'U0SECOND2', profile: {} } })
    const { rerender } = render(<SlackProfileCard account={a} custom={[]} accounts={[a, b]} onSignIn={vi.fn()} onOpenSlack={vi.fn()} onSaved={() => {}} />)
    const btn = () => screen.getByRole('button', { name: 'Copy Slack ID' })
    const beforeSvg = btn().innerHTML
    fireEvent.click(btn())
    await vi.waitFor(() => expect(ham.copyText).toHaveBeenCalledWith('U0FIRST01'))
    await vi.waitFor(() => expect(btn().innerHTML).not.toBe(beforeSvg))

    rerender(<SlackProfileCard account={b} custom={[]} accounts={[a, b]} onSignIn={vi.fn()} onOpenSlack={vi.fn()} onSaved={() => {}} />)
    expect(screen.getByText('U0SECOND2')).toBeTruthy()
    expect(btn().innerHTML).toBe(beforeSvg)
  })
})
