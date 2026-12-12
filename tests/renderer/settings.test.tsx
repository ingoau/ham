// @vitest-environment happy-dom
// The Settings sheet (sections and nav) and the toolbar's quick settings popover, against a fake preload bridge.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_VIEW, REMOTE_OFF, type AppState, type LinkedInbox, type LockStatus } from '../../src/shared/types'
import { SettingsDialog, type SettingsSection } from '../../src/renderer/src/components/SettingsDialog'
import { QuickSettings } from '../../src/renderer/src/components/QuickSettings'

const lockOff: LockStatus = { enabled: false, locked: false, reason: null, biometry: null, biometrics: false, biometryInline: false, idleMinutes: 15, retryAt: null }

function state(patch: Partial<AppState> = {}, platform = 'linux'): AppState {
  return {
    accounts: [],
    slackFields: [],
    groups: [],
    tags: [],
    info: { version: '1.2.3', platform, mock: true },
    update: null,
    theme: 'system',
    view: DEFAULT_VIEW,
    inbox: { state: 'off', email: null, host: null, error: null },
    inboxes: [],
    autoSlack: false,
    lock: lockOff,
    mcp: { enabled: false, port: 47821, key: '', approveTokens: true, state: 'off', error: null, url: 'http://127.0.0.1:47821/mcp', pending: [], recent: [] },
    remote: REMOTE_OFF,
    ...patch
  }
}

const gmail: LinkedInbox = { id: 'g', provider: 'gmail', state: 'connected', email: 'me@example.com', host: 'imap.gmail.com:993', error: null }
const fastmail: LinkedInbox = { id: 'f', provider: 'fastmail', state: 'error', email: 'two@fastmail.com', host: 'imap.fastmail.com:993', error: 'The email address or app password was rejected' }

function mockHam() {
  const ham = {
    settings: {
      setTheme: vi.fn(async () => undefined),
      setAutoSlack: vi.fn(async () => undefined),
      checkForUpdates: vi.fn(async () => ({ status: 'current' }))
    },
    inbox: { link: vi.fn(async () => ({ ok: true, id: 'new' })), unlink: vi.fn(async () => undefined) },
    lock: { lock: vi.fn(async () => undefined), enable: vi.fn(async () => ({ ok: true })) },
    remote: {
      setEnabled: vi.fn(async () => undefined),
      setNetworks: vi.fn(async () => undefined),
      pairStart: vi.fn(async () => ({ ok: true, link: 'ham-pair:1?t=x' })),
      pairDecide: vi.fn(async () => undefined),
      pairCancel: vi.fn(async () => undefined),
      removeDevice: vi.fn(async () => undefined),
      removeAll: vi.fn(async () => undefined)
    },
    openExternal: vi.fn()
  }
  ;(window as unknown as { ham: unknown }).ham = ham
  return ham
}

function settings(app = state(), section?: SettingsSection) {
  const ham = mockHam()
  const onView = vi.fn()
  const onClose = vi.fn()
  render(<SettingsDialog app={app} section={section} onView={onView} onClose={onClose} />)
  return { ham, onView, onClose }
}

const nav = () => within(screen.getByRole('navigation', { name: 'Settings sections' }))
const current = () => nav().getAllByRole('button').find((b) => b.getAttribute('aria-current') === 'page')

afterEach(() => cleanup())

describe('Settings sheet', () => {
  it('opens on Appearance by default, with every section in the nav', () => {
    settings()
    expect(screen.getByRole('dialog', { name: 'Settings' })).toBeTruthy()
    expect(nav().getAllByRole('button').map((b) => b.textContent)).toEqual(['Appearance', 'General', 'Linked inboxes', 'App lock', 'Phone', 'MCP server', 'Keyboard shortcuts', 'About'])
    expect(current()?.textContent).toBe('Appearance')
    expect(screen.getByRole('heading', { level: 2, name: 'Appearance' })).toBeTruthy()
    expect(document.activeElement).toBe(current())
  })

  it('opens on the section it is given', () => {
    settings(state(), 'lock')
    expect(current()?.textContent).toBe('App lock')
    expect(screen.getByRole('switch', { name: 'Require password' }).getAttribute('aria-checked')).toBe('false')
  })

  it('goes to the section of a new request while it is open (⌘/ with Settings open)', () => {
    mockHam()
    const app = state()
    const first = { kind: 'settings' as const }
    const { rerender } = render(<SettingsDialog app={app} request={first} onView={vi.fn()} onClose={vi.fn()} />)
    expect(current()?.textContent).toBe('Appearance')
    // The same request re-rendering leaves the chosen section alone.
    fireEvent.click(nav().getByRole('button', { name: 'General' }))
    rerender(<SettingsDialog app={app} request={first} onView={vi.fn()} onClose={vi.fn()} />)
    expect(current()?.textContent).toBe('General')
    rerender(<SettingsDialog app={app} section="shortcuts" request={{ kind: 'settings', section: 'shortcuts' }} onView={vi.fn()} onClose={vi.fn()} />)
    expect(current()?.textContent).toBe('Keyboard shortcuts')
  })

  it('switches sections from the nav, by click and by arrow keys', () => {
    settings()
    fireEvent.click(nav().getByRole('button', { name: 'Linked inboxes' }))
    expect(screen.getByRole('heading', { level: 2, name: 'Linked inboxes' })).toBeTruthy()
    expect(document.getElementById('imap-email')).toBeTruthy()
    fireEvent.keyDown(current()!, { key: 'ArrowDown' })
    expect(current()?.textContent).toBe('App lock')
    expect(document.activeElement).toBe(current())
    fireEvent.keyDown(nav().getByRole('button', { name: 'Appearance' }), { key: 'ArrowUp' })
    expect(current()?.textContent).toBe('About')
  })

  it('changes the theme, density and detail panel', () => {
    const { ham, onView } = settings(state({ theme: 'light' }))
    const theme = screen.getByRole('radiogroup', { name: 'Theme' })
    expect(within(theme).getByRole('radio', { name: 'Light' }).getAttribute('aria-checked')).toBe('true')
    fireEvent.click(within(theme).getByRole('radio', { name: 'Dark' }))
    expect(ham.settings.setTheme).toHaveBeenCalledWith('dark')

    fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Density' })).getByRole('radio', { name: 'Comfortable' }))
    expect(onView).toHaveBeenLastCalledWith({ ...DEFAULT_VIEW, density: 'comfortable' })
    const panel = within(screen.getByRole('radiogroup', { name: 'Panel' }))
    // One tab stop: the checked radio; arrow keys choose the next one.
    expect(panel.getByRole('radio', { name: 'Right' }).tabIndex).toBe(0)
    expect(panel.getByRole('radio', { name: 'Bottom' }).tabIndex).toBe(-1)
    fireEvent.keyDown(panel.getByRole('radio', { name: 'Right' }), { key: 'ArrowRight' })
    expect(onView).toHaveBeenLastCalledWith({ ...DEFAULT_VIEW, panel: 'bottom' })
  })

  it('links an inbox, and keeps what was typed across sections', async () => {
    const { ham } = settings(state(), 'inbox')
    const link = screen.getByRole('button', { name: 'Link inbox' }) as HTMLButtonElement
    expect(link.disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('Email address'), { target: { value: 'me@example.com' } })
    fireEvent.click(nav().getByRole('button', { name: 'About' }))
    fireEvent.click(nav().getByRole('button', { name: 'Linked inboxes' }))
    expect((screen.getByLabelText('Email address') as HTMLInputElement).value).toBe('me@example.com')
    fireEvent.change(screen.getByLabelText('App password'), { target: { value: 'secret' } })
    fireEvent.click(screen.getByRole('radio', { name: 'Fastmail' }))
    expect((screen.getByLabelText('IMAP server') as HTMLInputElement).value).toBe('imap.fastmail.com:993')
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Link inbox' }))
    })
    expect(ham.inbox.link).toHaveBeenCalledWith({ email: 'me@example.com', password: 'secret', host: 'imap.fastmail.com:993', provider: 'fastmail' })
  })

  it('shows a linked inbox with Unlink, and the form collapsed to Add another inbox', async () => {
    const { ham } = settings(state({ inbox: { ...gmail, state: 'connected' }, inboxes: [gmail] }), 'inbox')
    expect(screen.getByText('me@example.com')).toBeTruthy()
    expect(screen.getByText('imap.gmail.com:993')).toBeTruthy()
    expect(document.getElementById('imap-email')).toBeNull()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Unlink' }))
    })
    expect(ham.inbox.unlink).toHaveBeenCalledWith('g')
  })

  it('lists several inboxes, each with its own status and Unlink', async () => {
    const { ham } = settings(state({ inboxes: [gmail, fastmail] }), 'inbox')
    const list = within(screen.getByRole('list', { name: 'Linked inboxes' }))
    expect(list.getAllByRole('listitem').map((li) => li.querySelector('strong')?.textContent)).toEqual(['me@example.com', 'two@fastmail.com'])
    expect(list.getByText('The email address or app password was rejected')).toBeTruthy()
    // Named for the address, so each one is told apart.
    expect(screen.queryByRole('button', { name: 'Unlink' })).toBeNull()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Unlink two@fastmail.com' }))
    })
    expect(ham.inbox.unlink).toHaveBeenCalledWith('f')
  })

  it('opens the form for another inbox, and closes it once linked', async () => {
    const { ham } = settings(state({ inboxes: [gmail] }), 'inbox')
    fireEvent.click(screen.getByRole('button', { name: 'Add another inbox' }))
    const form = screen.getByRole('form', { name: 'Add inbox' })
    fireEvent.change(within(form).getByLabelText('Email address'), { target: { value: 'two@icloud.com' } })
    fireEvent.change(within(form).getByLabelText('App password'), { target: { value: 'pw' } })
    fireEvent.click(within(form).getByRole('radio', { name: 'iCloud' }))
    await act(async () => {
      fireEvent.click(within(form).getByRole('button', { name: 'Link inbox' }))
    })
    expect(ham.inbox.link).toHaveBeenCalledWith({ email: 'two@icloud.com', password: 'pw', host: 'imap.mail.me.com:993', provider: 'icloud' })
    expect(document.getElementById('imap-email')).toBeNull()
    // Opened again, it starts empty; Cancel closes it.
    fireEvent.click(screen.getByRole('button', { name: 'Add another inbox' }))
    expect((screen.getByLabelText('Email address') as HTMLInputElement).value).toBe('')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.getByRole('button', { name: 'Add another inbox' })).toBeTruthy()
  })

  it('keeps the form open with the error when linking fails', async () => {
    const { ham } = settings(state({ inboxes: [gmail] }), 'inbox')
    ham.inbox.link.mockResolvedValueOnce({ ok: false, message: 'Nope.' } as never)
    fireEvent.click(screen.getByRole('button', { name: 'Add another inbox' }))
    fireEvent.change(screen.getByLabelText('Email address'), { target: { value: 'x@example.com' } })
    fireEvent.change(screen.getByLabelText('App password'), { target: { value: 'pw' } })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Link inbox' }))
    })
    expect(screen.getByRole('alert').textContent).toBe('Nope.')
    expect(document.getElementById('imap-email')).toBeTruthy()
  })

  it('turns Slack auto sign-in on, as a checkbox', () => {
    const { ham } = settings(state(), 'general')
    const box = screen.getByRole('checkbox', { name: 'Sign in to Slack automatically' })
    expect(box.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(box)
    expect(ham.settings.setAutoSlack).toHaveBeenCalledWith(true)
  })

  it('switches template columns in General', () => {
    const { onView } = settings(state({ view: { ...DEFAULT_VIEW, templateColumns: true } }), 'general')
    const sw = screen.getByRole('switch', { name: 'Show template columns' })
    expect(sw.getAttribute('aria-checked')).toBe('true')
    fireEvent.click(sw)
    expect(onView).toHaveBeenCalledWith({ ...DEFAULT_VIEW, templateColumns: false })
  })

  it('lists keyboard shortcuts by group, with the platform’s keys', () => {
    settings(state({}, 'darwin'), 'shortcuts')
    expect(screen.getByRole('heading', { name: 'General' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Grid' })).toBeTruthy()
    const row = screen.getByText('Search accounts and actions').closest('li')!
    expect([...row.querySelectorAll('kbd')].map((k) => k.textContent)).toEqual(['⌘K', '⌘F'])
    cleanup()
    settings(state(), 'shortcuts')
    const linux = screen.getByText('Search accounts and actions').closest('li')!
    expect([...linux.querySelectorAll('kbd')].map((k) => k.textContent)).toEqual(['Ctrl+K', 'Ctrl+F'])
    // Alternatives read as "or".
    expect(screen.getByText('Edit a cell').closest('li')!.textContent).toContain('or')
    // All four arrow keys draw as icons, named for screen readers.
    const arrows = [...screen.getByText('Move between cells').closest('li')!.querySelectorAll('kbd')].slice(0, 4)
    expect(arrows.map((k) => k.querySelectorAll('svg').length)).toEqual([1, 1, 1, 1])
    expect(arrows.map((k) => k.textContent)).toEqual(['Left Arrow', 'Up Arrow', 'Right Arrow', 'Down Arrow'])
    expect(screen.getByText('Extend the selection').closest('li')!.querySelector('kbd')!.textContent).toBe('Shift+Left Arrow')
  })

  it('shows the version and checks for updates', async () => {
    const { ham } = settings(state(), 'about')
    expect(screen.getByText('Version 1.2.3')).toBeTruthy()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Check for updates' }))
    })
    expect(ham.settings.checkForUpdates).toHaveBeenCalled()
  })

  it('shows lock controls when the app lock is on', () => {
    settings(state({ lock: { ...lockOff, enabled: true, biometry: 'touch-id' } }, 'darwin'), 'lock')
    // Locking lives in Quick settings, the app menu and the shortcut, not here.
    expect(screen.queryByRole('button', { name: 'Lock now' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Change…' })).toBeTruthy()
    expect(screen.getByRole('switch', { name: 'Require password' }).getAttribute('aria-checked')).toBe('true')
    expect(screen.getByLabelText('Lock when idle')).toBeTruthy()
    expect(screen.getByRole('switch', { name: 'Unlock with Touch ID' })).toBeTruthy()
  })

  it('turns the app lock on from its switch, with a password', () => {
    settings(state(), 'lock')
    fireEvent.click(screen.getByRole('switch', { name: 'Require password' }))
    // The form stands in for the switch (still off until the password is saved).
    expect(screen.queryByRole('switch', { name: 'Require password' })).toBeNull()
    expect(screen.getByRole('form', { name: 'Set a password' })).toBeTruthy()
    expect(screen.getByLabelText('Password')).toBeTruthy()
    expect(screen.getByLabelText('Confirm password')).toBeTruthy()
    // Cancel brings the switch back, still off, with focus on it.
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    const sw = screen.getByRole('switch', { name: 'Require password' })
    expect(sw.getAttribute('aria-checked')).toBe('false')
    expect(document.activeElement).toBe(sw)
    expect(screen.queryByLabelText('Password')).toBeNull()
  })

  it('marks Confirm password invalid, with the mismatch under it', () => {
    settings(state(), 'lock')
    fireEvent.click(screen.getByRole('switch', { name: 'Require password' }))
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'first' } })
    const confirm = screen.getByLabelText('Confirm password')
    fireEvent.change(confirm, { target: { value: 'other' } })
    expect(confirm.getAttribute('aria-invalid')).toBeNull()
    fireEvent.blur(confirm)
    expect(confirm.getAttribute('aria-invalid')).toBe('true')
    expect(document.getElementById(confirm.getAttribute('aria-describedby')!)!.textContent).toBe('The passwords don’t match')
    expect(screen.getByLabelText('Password').getAttribute('aria-invalid')).toBeNull()
  })

  it('turns the app lock off from its switch, with the current password', () => {
    settings(state({ lock: { ...lockOff, enabled: true } }), 'lock')
    fireEvent.click(screen.getByRole('switch', { name: 'Require password' }))
    expect(screen.queryByRole('switch', { name: 'Require password' })).toBeNull()
    expect(screen.getByRole('form', { name: 'Turn off app lock' })).toBeTruthy()
    expect(screen.getByLabelText('Current password')).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Turn off' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    // Still on: the password wasn't removed.
    expect(screen.getByRole('switch', { name: 'Require password' }).getAttribute('aria-checked')).toBe('true')
    expect(screen.queryByLabelText('Current password')).toBeNull()
  })

  it('closes from the close button', () => {
    const { onClose } = settings()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(onClose).toHaveBeenCalled()
  })
})

describe('Phone settings', () => {
  const on = { ...REMOTE_OFF, enabled: true, listening: true, tailscale: true, addresses: ['100.101.102.103'] }

  it('turns sync on, with nothing else shown while it’s off', () => {
    const { ham } = settings(state(), 'phone')
    expect(screen.queryByLabelText('Network')).toBeNull()
    fireEvent.click(screen.getByRole('switch', { name: 'Sync with HAM for Android' }))
    expect(ham.remote.setEnabled).toHaveBeenCalledWith(true)
  })

  it('offers the networks as a menu, and pairing', () => {
    const { ham } = settings(state({ remote: on }), 'phone')
    const network = screen.getByLabelText('Network') as HTMLSelectElement
    expect(network.value).toBe('tailscale')
    expect([...network.options].map((o) => o.textContent)).toEqual(['Tailscale only', 'LAN and Tailscale'])
    expect(screen.getByText('100.101.102.103')).toBeTruthy()
    fireEvent.change(network, { target: { value: 'lan' } })
    expect(ham.remote.setNetworks).toHaveBeenCalledWith('lan')
    fireEvent.click(screen.getByRole('button', { name: 'Pair phone' }))
    expect(ham.remote.pairStart).toHaveBeenCalled()
  })

  it('asks before pairing the phone that scanned the code, and lists paired phones', () => {
    const remote = {
      ...on,
      devices: [{ id: 'd1', name: 'Pixel 7 Pro', pairedAt: new Date().toISOString(), lastSeenAt: new Date().toISOString() }],
      pairing: { link: 'ham-pair:1?t=x', expiresAt: new Date(Date.now() + 60_000).toISOString(), confirming: 'Pixel 8' }
    }
    const { ham } = settings(state({ remote }), 'phone')
    expect(screen.getByRole('heading', { name: 'Pair Pixel 8?' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Pair' }))
    expect(ham.remote.pairDecide).toHaveBeenCalledWith(true)
    fireEvent.click(screen.getByRole('button', { name: 'Remove Pixel 7 Pro' }))
    expect(ham.remote.removeDevice).toHaveBeenCalledWith('d1')
  })

  const phone = (id: string, name: string) => ({ id, name, pairedAt: new Date().toISOString(), lastSeenAt: new Date().toISOString() })

  it('lists paired phones while it isn’t listening, without pairing', () => {
    const { ham } = settings(state({ remote: { ...REMOTE_OFF, devices: [phone('d1', 'Pixel 7 Pro')] } }), 'phone')
    expect(screen.getByRole('list', { name: 'Paired phones' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Pair phone' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Remove all' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Remove Pixel 7 Pro' }))
    expect(ham.remote.removeDevice).toHaveBeenCalledWith('d1')
  })

  it('asks before removing every paired phone', () => {
    const { ham } = settings(state({ remote: { ...on, devices: [phone('d1', 'Pixel 7 Pro'), phone('d2', 'Pixel 8')] } }), 'phone')
    fireEvent.click(screen.getByRole('button', { name: 'Remove all' }))
    expect(ham.remote.removeAll).not.toHaveBeenCalled()
    const dialog = screen.getByRole('alertdialog', { name: 'Remove all paired phones?' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove all' }))
    expect(ham.remote.removeAll).toHaveBeenCalled()
  })

  it('shows a failed call as an error, and clears it when pairing changes', async () => {
    const remote = { ...on, pairing: { link: 'ham-pair:1?t=x', expiresAt: new Date(Date.now() + 60_000).toISOString(), confirming: null } }
    const ham = mockHam()
    ham.remote.pairCancel.mockRejectedValueOnce(new Error('gone'))
    const props = { app: state({ remote }), section: 'phone' as const, onView: vi.fn(), onClose: vi.fn() }
    const { rerender } = render(<SettingsDialog {...props} />)
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Cancel' })))
    expect(screen.getByRole('alert').textContent).toBe('Couldn’t cancel pairing.')
    rerender(<SettingsDialog {...props} app={state({ remote: on })} />)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('shows a failed copy as an error', async () => {
    const remote = { ...on, pairing: { link: 'ham-pair:1?t=x', expiresAt: new Date(Date.now() + 60_000).toISOString(), confirming: null } }
    settings(state({ remote }), 'phone')
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValueOnce(new Error('denied'))
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Copy link' })))
    expect(writeText).toHaveBeenCalledWith('ham-pair:1?t=x')
    expect(screen.getByRole('alert').textContent).toBe('Couldn’t copy the link.')
    writeText.mockRestore()
  })

  it('names the network menu by its label alone, described by the addresses', () => {
    settings(state({ remote: on }), 'phone')
    const network = screen.getByRole('combobox', { name: 'Network' })
    expect(network.getAttribute('aria-describedby')).toBeTruthy()
    expect(document.getElementById(network.getAttribute('aria-describedby')!)!.textContent).toBe('100.101.102.103')
  })
})

describe('Quick settings', () => {
  function quick(app = state()) {
    const ham = mockHam()
    const props = { onView: vi.fn(), onShortcuts: vi.fn(), onAllSettings: vi.fn() }
    render(
      <QuickSettings app={app} {...props}>
        <button aria-label="Settings">gear</button>
      </QuickSettings>
    )
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    return { ham, ...props }
  }
  const popover = () => screen.queryByRole('dialog', { name: 'Quick settings' })

  it('opens from its trigger with theme, density and panel', () => {
    const { ham, onView } = quick(state({ theme: 'dark' }))
    expect(popover()).toBeTruthy()
    const theme = within(screen.getByRole('radiogroup', { name: 'Theme' }))
    expect(theme.getByRole('radio', { name: 'Dark' }).getAttribute('aria-checked')).toBe('true')
    fireEvent.click(theme.getByRole('radio', { name: 'System' }))
    expect(ham.settings.setTheme).toHaveBeenCalledWith('system')
    fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Density' })).getByRole('radio', { name: 'Comfortable' }))
    expect(onView).toHaveBeenLastCalledWith({ ...DEFAULT_VIEW, density: 'comfortable' })
    fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Panel' })).getByRole('radio', { name: 'Bottom' }))
    expect(onView).toHaveBeenLastCalledWith({ ...DEFAULT_VIEW, panel: 'bottom' })
    // Choosing a setting keeps it open.
    expect(popover()).toBeTruthy()
  })

  it('offers Lock now only while the app lock is on', () => {
    quick()
    expect(screen.queryByRole('button', { name: 'Lock now' })).toBeNull()
    cleanup()
    const { ham } = quick(state({ lock: { ...lockOff, enabled: true } }, 'darwin'))
    expect(screen.getByRole('button', { name: 'Lock now' }).getAttribute('aria-keyshortcuts')).toBe('Meta+L')
    fireEvent.click(screen.getByRole('button', { name: 'Lock now' }))
    expect(ham.lock.lock).toHaveBeenCalled()
    expect(popover()).toBeNull()
  })

  it('opens keyboard shortcuts and all settings, closing itself', () => {
    const a = quick()
    fireEvent.click(screen.getByRole('button', { name: 'Keyboard shortcuts' }))
    expect(a.onShortcuts).toHaveBeenCalled()
    expect(popover()).toBeNull()
    cleanup()
    const b = quick(state({}, 'darwin'))
    const all = screen.getByRole('button', { name: 'All settings' })
    expect(all.getAttribute('aria-keyshortcuts')).toBe('Meta+,')
    expect(all.querySelector('kbd')?.textContent).toBe('⌘,')
    fireEvent.click(all)
    expect(b.onAllSettings).toHaveBeenCalled()
    expect(popover()).toBeNull()
  })

  it('shows Ctrl shortcuts off macOS', () => {
    quick()
    const item = screen.getByRole('button', { name: 'Keyboard shortcuts' })
    expect(item.querySelector('kbd')?.textContent).toBe('Ctrl+/')
    expect(item.getAttribute('aria-keyshortcuts')).toBe('Control+/')
  })
})
