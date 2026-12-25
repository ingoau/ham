// @vitest-environment happy-dom
// The whole window against a fake preload bridge: unsaved-changes confirm and range selection.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_VIEW, REMOTE_OFF, type Account, type AppState, type HamEvent } from '../../src/shared/types'
import { App } from '../../src/renderer/src/App'
import { cellId } from '../../src/renderer/src/components/AccountGrid'
import { acct } from './helpers'

// The template sandbox is an iframe happy-dom can't load; nothing here needs templates.
vi.mock('../../src/renderer/src/templates', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/renderer/src/templates')>()),
  useTemplates: () => null
}))

/** Any window.ham method not given resolves undefined. */
function autoMock(given: Record<string, unknown>): unknown {
  const cache = new Map<PropertyKey, unknown>()
  return new Proxy(given, {
    get(target, key) {
      if (key in target) {
        const v = target[key as string]
        return v && typeof v === 'object' && !Array.isArray(v) ? autoMock(v as Record<string, unknown>) : v
      }
      if (key === 'then') return undefined
      if (!cache.has(key)) cache.set(key, vi.fn(async () => undefined))
      return cache.get(key)
    }
  })
}

function state(accounts: Account[]): AppState {
  return {
    accounts,
    slackFields: [],
    groups: [],
    tags: [],
    info: { version: '0.0.0', platform: 'linux', mock: true },
    update: null,
    theme: 'light',
    view: { ...DEFAULT_VIEW, sortBy: 'manual' },
    inbox: { state: 'off', email: null, host: null, error: null },
    inboxes: [],
    autoSlack: false,
    lock: { enabled: false, locked: false, reason: null, biometry: null, biometrics: false, biometryInline: false, idleMinutes: 15, retryAt: null },
    mcp: { enabled: false, port: 47821, key: '', approveTokens: true, state: 'off', error: null, url: 'http://127.0.0.1:47821/mcp', pending: [], recent: [] },
    remote: REMOTE_OFF
  }
}

let emit: (e: HamEvent) => void

async function mount(accounts: Account[], api: Record<string, unknown> = {}) {
  const ham = {
    getState: vi.fn(async () => state(accounts)),
    onEvent: vi.fn((cb: (e: HamEvent) => void) => {
      emit = cb
      return () => {}
    }),
    ui: { contextMenu: vi.fn(async (): Promise<string | null> => null) },
    accounts: { save: vi.fn(async () => ({ ok: true })), ...api }
  }
  ;(window as unknown as { ham: unknown }).ham = autoMock(ham)
  localStorage.clear()
  render(<App />)
  await act(async () => {})
  return ham
}

const heading = () => document.querySelector('.panel-header h1')?.textContent
const nameCell = (a: Account) => document.getElementById(cellId(a.id, 'name'))!
/** A click on an account's name opens it in the panel. */
const open = (a: Account) => fireEvent.mouseDown(nameCell(a), { button: 0 })
const check = (a: Account) => nameCell(a).querySelector('.row-check')!
const sink = () => document.querySelector('.grid-sink') as HTMLTextAreaElement
const firstName = () => screen.getByLabelText('First name') as HTMLInputElement
const discardDialog = () => screen.queryByRole('alertdialog', { name: 'Discard unsaved changes?' })

describe('App: unsaved profile changes', () => {
  const ann = () => acct({ firstName: 'Ann', lastName: 'Lee' })
  const bo = () => acct({ firstName: 'Bo', lastName: 'Ray' })
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('switches straight away when nothing is edited', async () => {
    const [a, b] = [ann(), bo()]
    await mount([a, b])
    expect(heading()).toBeUndefined()
    open(a)
    expect(heading()).toBe('Ann Lee')
    open(b)
    expect(discardDialog()).toBeNull()
    expect(heading()).toBe('Bo Ray')
  })

  it('asks before a click on another account throws edits away', async () => {
    const [a, b] = [ann(), bo()]
    await mount([a, b])
    open(a)
    fireEvent.change(firstName(), { target: { value: 'Annie' } })
    open(b)
    const dialog = discardDialog()!
    expect(dialog).toBeTruthy()
    expect(heading()).toBe('Ann Lee')

    fireEvent.click(within(dialog).getByRole('button', { name: 'Keep editing' }))
    expect(heading()).toBe('Ann Lee')
    expect(firstName().value).toBe('Annie')

    open(b)
    fireEvent.click(within(discardDialog()!).getByRole('button', { name: 'Discard' }))
    expect(heading()).toBe('Bo Ray')
    expect(firstName().value).toBe('Bo')
  })

  it('asks before keyboard navigation and menu shortcuts switch accounts', async () => {
    const [a, b] = [ann(), bo()]
    await mount([a, b])
    open(a)
    fireEvent.change(firstName(), { target: { value: 'Annie' } })
    // The open panel follows the grid's cursor.
    fireEvent.keyDown(sink(), { key: 'ArrowDown' })
    expect(discardDialog()).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }))

    act(() => emit({ type: 'menu', command: { type: 'select-index', index: 1 } } as HamEvent))
    expect(discardDialog()).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
    expect(heading()).toBe('Bo Ray')
  })

  it('asks before picking accounts replaces the form with the bulk pane', async () => {
    const [a, b] = [ann(), bo()]
    await mount([a, b])
    open(a)
    fireEvent.change(firstName(), { target: { value: 'Annie' } })
    fireEvent.click(check(b))
    expect(discardDialog()).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }))
    expect(document.querySelectorAll('.grid-row.checked')).toHaveLength(0)
  })

  it('keeps edits through a background state update', async () => {
    const [a, b] = [ann(), bo()]
    await mount([a, b])
    open(a)
    fireEvent.change(firstName(), { target: { value: 'Annie' } })
    act(() => emit({ type: 'state', state: state([{ ...a, firstName: 'Anna', lastName: 'Li' }, b]) }))
    expect(firstName().value).toBe('Annie')
    expect((screen.getByLabelText('Last name') as HTMLInputElement).value).toBe('Li')
  })

  it('still reverts with Escape', async () => {
    const [a, b] = [ann(), bo()]
    await mount([a, b])
    open(a)
    fireEvent.change(firstName(), { target: { value: 'Annie' } })
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(firstName().value).toBe('Ann')
    open(b)
    expect(discardDialog()).toBeNull()
  })

  it('closes the panel, and opens it again on the next account chosen', async () => {
    const [a, b] = [ann(), bo()]
    await mount([a, b])
    open(a)
    fireEvent.click(screen.getByRole('button', { name: 'Close panel' }))
    expect(heading()).toBeUndefined()
    // Moving around the grid leaves it closed…
    fireEvent.keyDown(sink(), { key: 'ArrowDown' })
    expect(heading()).toBeUndefined()
    // …and Space opens the row the cursor is on.
    fireEvent.keyDown(sink(), { key: ' ' })
    expect(heading()).toBe('Bo Ray')
  })
})

describe('App: account keys outside the grid', () => {
  const ann = () => acct({ firstName: 'Ann', lastName: 'Lee' })
  const bo = () => acct({ firstName: 'Bo', lastName: 'Ray', slack: { linked: true, session: true, profile: {} } })
  const cy = () => acct({ firstName: 'Cy', lastName: 'Fox', status: 'signed-out' })
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })
  /** Leave the grid: focus goes back to the page. */
  const leaveGrid = () => (document.activeElement as HTMLElement | null)?.blur()
  const press = (key: string, target: Element = document.body) => fireEvent.keyDown(target, { key })

  it('moves between accounts with J/K and the arrows', async () => {
    const [a, b, c] = [ann(), bo(), cy()]
    await mount([a, b, c])
    open(a)
    leaveGrid()
    press('j')
    expect(heading()).toBe('Bo Ray')
    press('ArrowDown')
    expect(heading()).toBe('Cy Fox')
    // The last account stays put.
    press('j')
    expect(heading()).toBe('Cy Fox')
    press('k')
    expect(heading()).toBe('Bo Ray')
    press('ArrowUp')
    expect(heading()).toBe('Ann Lee')
  })

  it('moves the grid cursor with J/K when no panel is open, without opening anything', async () => {
    const [a, b] = [ann(), bo()]
    await mount([a, b])
    leaveGrid()
    press('j')
    expect(nameCell(a).classList.contains('active')).toBe(true)
    press('j')
    expect(nameCell(b).classList.contains('active')).toBe(true)
    expect(heading()).toBeUndefined()
  })

  it('hands the arrows back to the grid when no panel is open', async () => {
    const [a, b] = [ann(), bo()]
    await mount([a, b])
    leaveGrid()
    press('ArrowDown')
    expect(document.activeElement).toBe(sink())
    expect(nameCell(b).classList.contains('active')).toBe(true)
    expect(heading()).toBeUndefined()
  })

  it('leaves letters to the grid and text fields', async () => {
    const [a, b] = [ann(), bo()]
    await mount([a, b])
    open(a)
    press('j', firstName())
    expect(heading()).toBe('Ann Lee')
    press('j', sink())
    expect(heading()).toBe('Ann Lee')
  })

  it('opens Hack Club Auth with A and Slack with S', async () => {
    const [a, b, c] = [ann(), bo(), cy()]
    const launchSlack = vi.fn(async () => undefined)
    const ham = await mount([a, b, c], { launchSlack })
    const popOut = vi.fn(async () => undefined)
    Object.assign(ham, { dashboard: { popOut } })
    open(b)
    leaveGrid()
    press('a')
    expect(popOut).toHaveBeenCalledWith(b.id)
    press('s')
    expect(launchSlack).toHaveBeenCalledWith(b.id)
    // A signed-out account opens neither.
    press('j')
    press('a')
    press('s')
    expect(popOut).toHaveBeenCalledTimes(1)
    expect(launchSlack).toHaveBeenCalledTimes(1)
  })

  it('opens Slack, not Hack Club Auth, on a signed-out account that still has a Slack session', async () => {
    const [b, c] = [{ ...bo(), status: 'signed-out' as const }, cy()]
    const launchSlack = vi.fn(async () => undefined)
    const ham = await mount([b, c], { launchSlack })
    const popOut = vi.fn(async () => undefined)
    Object.assign(ham, { dashboard: { popOut } })
    const footer = () => [...document.querySelectorAll('.panel-footer button')].map((el) => el.textContent)
    open(b)
    leaveGrid()
    expect(footer()).toContain('Slack')
    expect(footer()).not.toContain('Hack Club Auth')
    press('a')
    expect(popOut).not.toHaveBeenCalled()
    press('s')
    expect(launchSlack).toHaveBeenCalledWith(b.id)
    // Signed out of both: neither button.
    press('j')
    expect(heading()).toBe('Cy Fox')
    expect(footer()).not.toContain('Slack')
    expect(footer()).not.toContain('Hack Club Auth')
  })

  it('jumps to the first and last account with G, Shift+G, Home and End', async () => {
    const [a, b, c] = [ann(), bo(), cy()]
    await mount([a, b, c])
    open(b)
    leaveGrid()
    fireEvent.keyDown(document.body, { key: 'G', shiftKey: true })
    expect(heading()).toBe('Cy Fox')
    press('g')
    expect(heading()).toBe('Ann Lee')
    press('End')
    expect(heading()).toBe('Cy Fox')
    press('Home')
    expect(heading()).toBe('Ann Lee')
  })

  it('ticks accounts with X, and J/K keep the ticks', async () => {
    const [a, b, c] = [ann(), bo(), cy()]
    await mount([a, b, c])
    open(a)
    leaveGrid()
    press('x')
    press('j')
    press('j')
    press('x')
    const checked = [...document.querySelectorAll('.grid-row.checked')].map((r) => r.textContent)
    expect(checked).toHaveLength(2)
    expect(checked.some((t) => t?.includes('Ann'))).toBe(true)
    expect(checked.some((t) => t?.includes('Cy'))).toBe(true)
  })

  it('shows the grid cursor that J/K move while accounts are ticked', async () => {
    const [a, b, c] = [ann(), bo(), cy()]
    await mount([a, b, c])
    leaveGrid()
    press('j')
    press('x')
    press('j')
    expect(nameCell(b).classList.contains('active')).toBe(true)
  })

  it('moves from a cell range rather than an account hidden behind the bulk pane', async () => {
    const [a, b, c] = [ann(), bo(), acct({ firstName: 'Di', lastName: 'Ng' })]
    const ham = await mount([a, b, c])
    const popOut = vi.fn(async () => undefined)
    Object.assign(ham, { dashboard: { popOut } })
    open(a)
    fireEvent.mouseUp(window)
    fireEvent.keyDown(sink(), { key: 'ArrowDown', shiftKey: true })
    expect(screen.getByText('2 accounts selected')).toBeTruthy()
    leaveGrid()
    press('j')
    expect(nameCell(c).classList.contains('active')).toBe(true)
    expect(heading()).toBe('Di Ng')
    press('a')
    expect(popOut).toHaveBeenCalledWith(c.id)
  })

  it('copies the email with C and edits the local name with E', async () => {
    const [a, b] = [ann(), bo()]
    const ham = await mount([a, b])
    const copyText = vi.fn(async () => undefined)
    Object.assign(ham, { copyText })
    open(a)
    leaveGrid()
    press('c')
    expect(copyText).toHaveBeenCalledWith(a.email)
    press('e')
    expect(screen.getByRole('dialog', { name: 'Local name' })).toBeTruthy()
  })

  it('searches with / and shows the shortcuts with ?', async () => {
    await mount([ann(), bo()])
    leaveGrid()
    press('/')
    expect(screen.getByPlaceholderText('Search accounts and actions…')).toBeTruthy()
    fireEvent.keyDown(screen.getByPlaceholderText('Search accounts and actions…'), { key: 'Escape' })
    expect(screen.queryByPlaceholderText('Search accounts and actions…')).toBeNull()
    fireEvent.keyDown(document.body, { key: '?', shiftKey: true })
    expect(screen.getByText('Next or previous account')).toBeTruthy()
  })

  it('switches views with Alt+1–9 off macOS, even from the grid', async () => {
    const ham = await mount([ann(), bo()])
    const setView = vi.fn(async () => undefined)
    Object.assign(ham, { settings: { setView } })
    fireEvent.keyDown(sink(), { key: '2', code: 'Digit2', altKey: true })
    expect(setView).toHaveBeenLastCalledWith(expect.objectContaining({ activeView: 'attention' }))
    fireEvent.keyDown(document.body, { key: '1', code: 'Digit1', altKey: true })
    expect(setView).toHaveBeenLastCalledWith(expect.objectContaining({ activeView: 'all' }))
    // No such view: nothing happens.
    fireEvent.keyDown(document.body, { key: '9', code: 'Digit9', altKey: true })
    expect(setView).toHaveBeenCalledTimes(2)
  })
})

describe('App: range selection', () => {
  afterEach(cleanup)

  it('picks the range between the anchor and a Shift-click', async () => {
    const list = [acct(), acct(), acct(), acct()]
    await mount(list)
    fireEvent.click(check(list[0]))
    fireEvent.click(check(list[2]), { shiftKey: true })
    const checked = [...document.querySelectorAll('.grid-row.checked .kind-name')].map((el) => el.id)
    expect(checked).toEqual([list[0], list[1], list[2]].map((a) => cellId(a.id, 'name')))
    expect(screen.getByText('3 accounts selected')).toBeTruthy()
  })

  it('extends the cell selection with Shift+arrow', async () => {
    const list = [acct(), acct(), acct()]
    await mount(list)
    const selected = () => document.querySelectorAll('.kind-name[aria-selected="true"]').length
    fireEvent.keyDown(sink(), { key: 'ArrowDown', shiftKey: true })
    fireEvent.keyDown(sink(), { key: 'ArrowDown', shiftKey: true })
    expect(selected()).toBe(3)
    fireEvent.keyDown(sink(), { key: 'ArrowUp', shiftKey: true })
    expect(selected()).toBe(2)
    // Picking accounts is separate from the cell selection.
    expect(document.querySelectorAll('.grid-row.checked')).toHaveLength(0)
  })
})

describe('App: importing', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('says so when every new account was added in the meantime', async () => {
    const importConfirm = vi.fn(async () => ({ ok: true, added: 0 }))
    await mount([acct()], { importFile: async () => ({ status: 'ready', token: 't', added: 1, existing: 0, hasView: false }), importConfirm })
    await act(async () => emit({ type: 'menu', command: { type: 'import-accounts' } } as HamEvent))
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add 1 account' }))
    })
    expect(importConfirm).toHaveBeenCalledWith('t', false)
    expect(await screen.findByText('Already in HAM')).toBeTruthy()
  })
})

describe('App: Slack ID context menu and panel', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('copies Slack ID from row context menu, panel More actions menu, and the panel card', async () => {
    const a = acct({ firstName: 'Ann', lastName: 'Lee', slack: { linked: true, session: true, id: 'U0ANN1111', profile: {} } })
    const b = acct({ firstName: 'Bo', lastName: 'Ray', slack: { linked: false, session: false, id: 'U0STALE00', profile: {} } })
    const c = acct({ firstName: 'Cy', lastName: 'Fox', slack: { linked: true, session: false, id: 'U0CY22222', profile: {} } })
    const copyText = vi.fn(async () => undefined)
    const ham = await mount([a, b, c])
    Object.assign(ham, { copyText })
    ham.ui.contextMenu.mockResolvedValue('copy-slack-id')

    // Single row context menu
    await act(async () => {
      fireEvent.contextMenu(nameCell(a))
    })
    expect(copyText).toHaveBeenLastCalledWith('U0ANN1111')
    expect(await screen.findByText('Copied Slack ID')).toBeTruthy()

    // Panel display + inline Copy Slack ID button + panel ⋯ menu
    open(a)
    expect(screen.getByText('U0ANN1111')).toBeTruthy()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy Slack ID' }))
    })
    expect(copyText).toHaveBeenLastCalledWith('U0ANN1111')

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'More actions' }))
    })
    const panelMenuItems = (ham.ui.contextMenu.mock.calls.at(-1) as unknown as [{ label?: string }[]])[0]
    expect(panelMenuItems.map((i) => i.label)).toContain('Copy Slack ID')
    expect(panelMenuItems.map((i) => i.label)).not.toContain('Show Details')
    expect(copyText).toHaveBeenLastCalledWith('U0ANN1111')

    // Multi-select row context menu skips accounts not on Slack (even with a stale ID)
    fireEvent.click(check(a))
    fireEvent.click(check(b))
    fireEvent.click(check(c))
    await act(async () => {
      fireEvent.contextMenu(nameCell(a))
    })
    const multiMenuItems = (ham.ui.contextMenu.mock.calls.at(-1) as unknown as [{ label?: string }[]])[0]
    expect(multiMenuItems.map((i) => i.label)).toContain('Copy 2 Slack IDs')
    expect(copyText).toHaveBeenLastCalledWith('U0ANN1111\nU0CY22222')
    expect(await screen.findByText('Copied 2 Slack IDs')).toBeTruthy()
  })
})
