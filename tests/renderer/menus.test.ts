import { describe, expect, it } from 'vitest'
import type { Account, ContextMenuItem } from '../../src/shared/types'
import { accountMenu, sectionMenu } from '../../src/renderer/src/menus'
import type { GroupModel } from '../../src/renderer/src/view'
import { acct } from './helpers'

/** The labels, with `|` for each separator. */
const labels = (items: ContextMenuItem[]) => items.map((i) => ('type' in i ? '|' : i.label))

describe('accountMenu', () => {
  const base = { many: false, picked: new Set<string>(), groups: [], tags: [], draggable: false }

  it('orders a signed-in account: details and selection, Hack Club Auth and Slack, order and organise, copy and export, remove', () => {
    const a = acct({ slack: { linked: true, session: true, profile: {} } })
    expect(labels(accountMenu({ ...base, account: a, list: [a], draggable: true }))).toEqual([
      'Show Details',
      'Refresh',
      'Add to Selection',
      '|',
      'Open Hack Club Auth',
      'Open Slack',
      'Get Slack Tokens…',
      'Sign Out of Slack',
      '|',
      'Pin',
      'Move Up',
      'Move Down',
      'Move to Group',
      'Tags',
      'Set Local Name…',
      '|',
      'Copy Email',
      'Export Account…',
      '|',
      'Remove…'
    ])
  })

  it('offers Open Slack while signed in or with a Slack session, and Open Hack Club Auth only while signed in', () => {
    const opens = (patch: Partial<Account>) => {
      const a = acct(patch)
      return labels(accountMenu({ ...base, account: a, list: [a] })).filter((l) => l.startsWith('Open '))
    }
    const slack = (session: boolean) => ({ linked: true, session, profile: {} })
    expect(opens({ slack: slack(false) })).toEqual(['Open Hack Club Auth', 'Open Slack'])
    // Slack's session outlives Hack Club's.
    expect(opens({ status: 'signed-out', slack: slack(true) })).toEqual(['Open Slack'])
    expect(opens({ status: 'signed-out', slack: slack(false) })).toEqual([])
    // Waiting its turn to sign in again: nothing has been cleared yet.
    expect(opens({ status: 'queued', slack: slack(true) })).toEqual(['Open Slack'])
    expect(opens({ status: 'waiting', slack: slack(false) })).toEqual([])
  })

  it('orders several accounts the same way', () => {
    const list = [acct({ id: 'a' }), acct({ id: 'b', status: 'signed-out' }), acct({ id: 'c', slack: { linked: true, session: true, profile: {} } })]
    expect(labels(accountMenu({ ...base, many: true, account: list[0], list }))).toEqual([
      'Refresh 2 Accounts',
      'Sign In Again',
      'Deselect All',
      '|',
      'Sign In 1 Account to Slack',
      'Get Slack Tokens for 1 Account…',
      '|',
      'Pin 3 Accounts',
      'Move to Group',
      'Tags',
      '|',
      'Copy 3 Emails',
      'Export 3 Accounts…',
      '|',
      'Remove 3 Accounts…'
    ])
  })

  it('leaves out Show Details for the account already open in the panel', () => {
    const a = acct()
    const items = labels(accountMenu({ ...base, account: a, list: [a], shown: true }))
    expect(items).not.toContain('Show Details')
    expect(items).toContain('Refresh')
  })

  it('names the count on a removal of several accounts, signed in or not', () => {
    const list = [acct({ id: 'a' }), acct({ id: 'b', status: 'signed-out' })]
    expect(labels(accountMenu({ ...base, many: true, account: list[0], list })).at(-1)).toBe('Remove 2 Accounts…')
  })

  it('leaves out Show Details, Refresh and the Open items from the open account’s own button', () => {
    const a = acct({ slack: { linked: true, session: true, profile: {} } })
    const items = labels(accountMenu({ ...base, account: a, list: [a], open: false }))
    expect(items).not.toContain('Show Details')
    expect(items).not.toContain('Refresh')
    expect(items).not.toContain('Open Hack Club Auth')
    expect(items).not.toContain('Open Slack')
    expect(items.slice(0, 5)).toEqual(['Add to Selection', '|', 'Get Slack Tokens…', 'Sign Out of Slack', '|'])
  })

  it('puts Sign In to Slack and Get Slack Tokens in their own group, with counts, for several accounts', () => {
    const list = [acct({ id: 'a' }), acct({ id: 'b' }), acct({ id: 'c', slack: { linked: true, session: true, profile: {} } })]
    const items = labels(accountMenu({ ...base, many: true, account: list[0], list }))
    const at = items.indexOf('Sign In 2 Accounts to Slack')
    expect(at).toBeGreaterThan(0)
    expect(items.slice(at - 1, at + 3)).toEqual(['|', 'Sign In 2 Accounts to Slack', 'Get Slack Tokens for 1 Account…', '|'])
  })

  it('offers Get Slack Tokens only for accounts signed in and on Slack', () => {
    const list = [
      acct({ id: 'a', slack: { linked: true, session: false, profile: {} } }),
      acct({ id: 'b', status: 'signed-out', slack: { linked: true, session: false, profile: {} } }),
      acct({ id: 'c', slack: { linked: false, session: false, profile: {} } })
    ]
    expect(labels(accountMenu({ ...base, many: true, account: list[0], list }))).toContain('Get Slack Tokens for 1 Account…')
    const off = list.slice(1)
    expect(labels(accountMenu({ ...base, many: true, account: off[0], list: off })).some((l) => l.startsWith('Get Slack Tokens'))).toBe(false)
  })

  it('offers Remove from Selection for a ticked account', () => {
    const a = acct({ status: 'signed-out' })
    const items = labels(accountMenu({ ...base, picked: new Set([a.id]), account: a, list: [a] }))
    expect(items).toContain('Remove from Selection')
    expect(items.slice(0, 4)).toEqual(['Show Details', 'Sign In Again', 'Remove from Selection', '|'])
  })

  it('offers Copy Slack ID after Copy Email only when a Slack ID is known', () => {
    const withId = acct({ slack: { linked: true, session: false, id: 'U01234567', profile: {} } })
    const withItems = labels(accountMenu({ ...base, account: withId, list: [withId] }))
    const copyAt = withItems.indexOf('Copy Email')
    expect(withItems.slice(copyAt, copyAt + 3)).toEqual(['Copy Email', 'Copy Slack ID', 'Export Account…'])

    const withoutId = acct({ slack: { linked: false, session: false, profile: {} } })
    expect(labels(accountMenu({ ...base, account: withoutId, list: [withoutId] }))).not.toContain('Copy Slack ID')

    const staleId = acct({ slack: { linked: false, session: false, id: 'U0STALE99', profile: {} } })
    expect(labels(accountMenu({ ...base, account: staleId, list: [staleId] }))).not.toContain('Copy Slack ID')
  })

  it('counts accounts with Slack IDs for multi-account Copy Slack IDs', () => {
    const a = acct({ id: 'a', slack: { linked: true, session: true, id: 'U0000001', profile: {} } })
    const b = acct({ id: 'b', slack: { linked: false, session: false, profile: {} } })
    const c = acct({ id: 'c', slack: { linked: true, session: false, id: 'U0000002', profile: {} } })

    const one = labels(accountMenu({ ...base, many: true, account: a, list: [a, b] }))
    expect(one).toContain('Copy 1 Slack ID')

    const two = labels(accountMenu({ ...base, many: true, account: a, list: [a, b, c] }))
    const copyAt = two.indexOf('Copy 3 Emails')
    expect(two.slice(copyAt, copyAt + 3)).toEqual(['Copy 3 Emails', 'Copy 2 Slack IDs', 'Export 3 Accounts…'])
  })
})

describe('sectionMenu', () => {
  const section = { key: 'status:signed-in', name: 'Signed in', open: true, rows: [] } as unknown as GroupModel
  it('offers New Group… only when grouped by your own groups', () => {
    expect(labels(sectionMenu(section, [], undefined, true))).toContain('New Group…')
    expect(labels(sectionMenu(section, [], undefined, false))).not.toContain('New Group…')
  })

  it('offers Get Slack Tokens for the group’s accounts on Slack', () => {
    const rows = [acct({ slack: { linked: true, session: false, profile: {} } }), acct(), acct({ status: 'signed-out', slack: { linked: true, session: true, profile: {} } })].map((account) => ({ account }))
    expect(labels(sectionMenu({ ...section, rows } as unknown as GroupModel, [], undefined, false))).toContain('Get Slack Tokens for 1 Account…')
    expect(labels(sectionMenu(section, [], undefined, false)).some((l) => l.startsWith('Get Slack Tokens'))).toBe(false)
  })
})
