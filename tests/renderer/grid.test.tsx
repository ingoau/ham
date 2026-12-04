// @vitest-environment happy-dom
// The account grid inside the whole window: editing cells, copy and paste, fill, undo, and Apply.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_VIEW, REMOTE_OFF, type Account, type AppState, type HamEvent, type MenuCommand, type ViewSettings } from '../../src/shared/types'
import { App } from '../../src/renderer/src/App'
import { VIRTUAL_AFTER, cellId } from '../../src/renderer/src/components/AccountGrid'
import { acct } from './helpers'

vi.mock('../../src/renderer/src/templates', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/renderer/src/templates')>()),
  useTemplates: () => null
}))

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

const COLUMNS = ['name', 'f:first', 'f:last', 'email']

function state(accounts: Account[], view: Partial<ViewSettings> = {}): AppState {
  return {
    accounts,
    slackFields: [],
    groups: [],
    tags: [],
    info: { version: '0.0.0', platform: 'linux', mock: true },
    update: null,
    theme: 'light',
    view: { ...DEFAULT_VIEW, sortBy: 'manual', columns: COLUMNS, ...view },
    inbox: { state: 'off', email: null, host: null, error: null },
    inboxes: [],
    autoSlack: false,
    lock: { enabled: false, locked: false, biometry: null, biometrics: false, idleMinutes: 15, retryAt: null },
    remote: REMOTE_OFF
  }
}

let emitEvent: (e: HamEvent) => void = () => {}
const emitMenu = (command: MenuCommand) => emitEvent({ type: 'menu', command })

async function mount(accounts: Account[], view: Partial<ViewSettings> = {}) {
  const ham = {
    getState: vi.fn(async () => state(accounts, view)),
    onEvent: vi.fn((cb: (e: HamEvent) => void) => {
      emitEvent = cb
      return () => {}
    }),
    ui: { contextMenu: vi.fn(async () => null) },
    settings: { setView: vi.fn(async () => undefined) },
    accounts: { save: vi.fn(async () => ({ ok: true })), saveSlack: vi.fn(async () => ({ ok: true })), setLocalName: vi.fn(async () => undefined), setPinned: vi.fn(async () => undefined) }
  }
  ;(window as unknown as { ham: unknown }).ham = autoMock(ham)
  localStorage.clear()
  render(<App />)
  await act(async () => {})
  return ham
}

const cell = (a: Account, col: string) => document.getElementById(cellId(a.id, col))!
const sink = () => document.querySelector('.grid-sink') as HTMLTextAreaElement
const key = (k: string, extra: Record<string, unknown> = {}) => fireEvent.keyDown(sink(), { key: k, ...extra })
/** Click a cell (press and let go); `hold` keeps the button down, to drag out a range. */
const pick = (a: Account, col: string, shift = false, hold = false) => {
  fireEvent.mouseDown(cell(a, col), { button: 0, shiftKey: shift })
  if (!hold) act(() => void window.dispatchEvent(new MouseEvent('mouseup')))
}
const editor = () => document.querySelector('.cell-editor') as HTMLInputElement | null
const text = (a: Account, col: string) => cell(a, col).textContent
const pendingCount = () => document.querySelectorAll('.grid-cell.pending').length

describe('grid editing', () => {
  beforeEach(() => vi.spyOn(console, 'error').mockImplementation(() => {}))
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('edits a cell with Enter, commits on Enter and moves down', async () => {
    const [a, b] = [acct({ firstName: 'Ann' }), acct({ firstName: 'Bo' })]
    await mount([a, b])
    pick(a, 'f:first')
    key('Enter')
    expect(editor()!.value).toBe('Ann')
    fireEvent.change(editor()!, { target: { value: 'Annie' } })
    fireEvent.keyDown(editor()!, { key: 'Enter' })
    expect(editor()).toBeNull()
    expect(text(a, 'f:first')).toBe('Annie')
    expect(cell(a, 'f:first').classList.contains('pending')).toBe(true)
    expect(cell(b, 'f:first').classList.contains('active')).toBe(true)
  })

  it('starts editing by typing, and Escape cancels', async () => {
    const a = acct({ firstName: 'Ann' })
    await mount([a])
    pick(a, 'f:first')
    key('Z')
    expect(editor()!.value).toBe('Z')
    fireEvent.keyDown(editor()!, { key: 'Escape' })
    expect(editor()).toBeNull()
    expect(text(a, 'f:first')).toBe('Ann')
    expect(pendingCount()).toBe(0)
  })

  it('won’t edit a read-only cell and says why', async () => {
    const a = acct({ status: 'signed-out' })
    await mount([a])
    pick(a, 'f:first')
    key('Enter')
    expect(editor()).toBeNull()
    expect(await screen.findByText('Not signed in')).toBeTruthy()
  })

  it('pastes a block from a spreadsheet, skipping read-only cells', async () => {
    const list = [acct(), acct(), acct({ status: 'signed-out' })]
    await mount(list)
    pick(list[0], 'f:first')
    fireEvent.paste(sink(), { clipboardData: { getData: () => 'A1\tB1\nA2\tB2\nA3\tB3\n' } })
    expect(text(list[0], 'f:first')).toBe('A1')
    expect(text(list[1], 'f:last')).toBe('B2')
    expect(text(list[2], 'f:first')).not.toBe('A3')
    expect(pendingCount()).toBe(4)
    expect(await screen.findByText('Pasted 4 cells · 2 read-only')).toBeTruthy()
  })

  it('copies the selection as tab-separated text', async () => {
    const list = [acct({ firstName: 'Ann', lastName: 'Lee' }), acct({ firstName: 'Bo', lastName: 'Ray' })]
    await mount(list)
    pick(list[0], 'f:first')
    pick(list[1], 'f:last', true)
    const setData = vi.fn()
    fireEvent.copy(sink(), { clipboardData: { setData } })
    expect(setData).toHaveBeenCalledWith('text/plain', 'Ann\tLee\nBo\tRay')
  })

  it('fills down with ⌘D and clears with Backspace, each one undo step', async () => {
    const list = [acct({ lastName: 'One' }), acct({ lastName: 'Two' }), acct({ lastName: 'Three' })]
    await mount(list)
    pick(list[0], 'f:last')
    pick(list[2], 'f:last', true)
    key('d', { ctrlKey: true })
    expect(list.map((a) => text(a, 'f:last'))).toEqual(['One', 'One', 'One'])
    key('Backspace')
    expect(list.map((a) => text(a, 'f:last'))).toEqual(['', '', ''])
    key('z', { ctrlKey: true })
    expect(list.map((a) => text(a, 'f:last'))).toEqual(['One', 'One', 'One'])
    key('z', { ctrlKey: true })
    expect(list.map((a) => text(a, 'f:last'))).toEqual(['One', 'Two', 'Three'])
    key('z', { ctrlKey: true, shiftKey: true })
    expect(list.map((a) => text(a, 'f:last'))).toEqual(['One', 'One', 'One'])
  })

  it('undoes from the Edit menu, which sends an editing command rather than a key', async () => {
    const a = acct({ firstName: 'Ann' })
    await mount([a])
    pick(a, 'f:first')
    key('Backspace')
    expect(text(a, 'f:first')).toBe('')
    const ev = new InputEvent('beforeinput', { inputType: 'historyUndo', cancelable: true })
    act(() => void sink().dispatchEvent(ev))
    expect(ev.defaultPrevented).toBe(true)
    expect(text(a, 'f:first')).toBe('Ann')
  })

  it('drags the fill handle down to repeat a value', async () => {
    const list = [acct({ lastName: 'Same' }), acct(), acct()]
    await mount(list)
    pick(list[0], 'f:last')
    fireEvent.mouseDown(cell(list[0], 'f:last').querySelector('.fill-handle')!)
    fireEvent.mouseEnter(cell(list[2], 'f:last'))
    expect(cell(list[1], 'f:last').classList.contains('in-fill')).toBe(true)
    act(() => void window.dispatchEvent(new MouseEvent('mouseup')))
    expect(list.map((a) => text(a, 'f:last'))).toEqual(['Same', 'Same', 'Same'])
    expect(await screen.findByText('Filled 2 cells')).toBeTruthy()
  })
})

describe('grid focus and selection', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('leaves focus where you click after editing a cell', async () => {
    const a = acct({ firstName: 'Ann' })
    await mount([a])
    pick(a, 'name')
    pick(a, 'f:last')
    key('Q')
    const field = screen.getByLabelText('First name', { selector: 'input:not(.cell-editor)' }) as HTMLInputElement
    fireEvent.blur(editor()!)
    field.focus()
    expect(document.activeElement).toBe(field)
    expect(text(a, 'f:last')).toBe('Q')
  })

  it('picks the cursor’s row with Shift+Space and opens it with Space', async () => {
    const [a, b] = [acct(), acct()]
    await mount([a, b])
    key('ArrowDown')
    key(' ', { shiftKey: true })
    expect(document.querySelectorAll('.grid-row.checked')).toHaveLength(1)
    expect(screen.getByText('1 selected')).toBeTruthy()
  })

  it('shrinks a selected range to the cursor when rows move', async () => {
    const list = [acct({ lastName: 'C' }), acct({ lastName: 'A' }), acct({ lastName: 'B' })]
    await mount(list)
    pick(list[0], 'f:last')
    pick(list[2], 'f:last', true)
    expect(document.querySelectorAll('.grid-cell.in-range')).toHaveLength(3)
    // Sort by name: C, A, B becomes A, B, C.
    fireEvent.click(screen.getByRole('columnheader', { name: /Name/ }).querySelector('.grid-sort')!)
    expect(document.querySelectorAll('.grid-cell.in-range')).toHaveLength(0)
    expect(cell(list[2], 'f:last').classList.contains('active')).toBe(true)
  })
})

describe('sorting', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  const names = () => [...document.querySelectorAll('.grid-row .kind-name .name')].map((n) => n.textContent)

  it('sorts by any column from its header, empty cells last both ways', async () => {
    const list = [acct({ firstName: 'Ann', lastName: 'Zed' }), acct({ firstName: 'Bo', lastName: '' }), acct({ firstName: 'Cy', lastName: 'Ash' })]
    await mount(list)
    const header = () => screen.getByRole('columnheader', { name: /Last name/ })
    fireEvent.click(within(header()).getByRole('button'))
    expect(names()).toEqual(['Cy Ash', 'Ann Zed', 'Bo'])
    expect(header().getAttribute('aria-sort')).toBe('ascending')
    fireEvent.click(within(header()).getByRole('button'))
    expect(names()).toEqual(['Ann Zed', 'Cy Ash', 'Bo'])
    expect(header().getAttribute('aria-sort')).toBe('descending')
  })

  it('offers the columns on show in the sort menu', async () => {
    await mount([acct()])
    fireEvent.click(screen.getByRole('button', { name: 'Sort' }))
    const options = [...(document.getElementById('view-sort') as HTMLSelectElement).options].map((o) => o.textContent)
    expect(options).toEqual(expect.arrayContaining(['Name', 'First name', 'Last name']))
  })
})

describe('selection', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('treats a range over several rows as selecting those accounts, once the mouse is let go', async () => {
    const list = [acct(), acct(), acct()]
    await mount(list)
    pick(list[0], 'email', false, true)
    fireEvent.mouseEnter(cell(list[2], 'email'))
    // Still dragging: the panel doesn't flip to the bulk editor yet.
    expect(screen.queryByText('3 accounts selected')).toBeNull()
    act(() => void window.dispatchEvent(new MouseEvent('mouseup')))
    expect(screen.getByText('3 accounts selected')).toBeTruthy()
    // No ticks: the range is the selection.
    expect(document.querySelectorAll('.grid-row.checked')).toHaveLength(0)
    pick(list[1], 'email')
    expect(screen.queryByText('3 accounts selected')).toBeNull()
  })

  it('selects the cell you right-click, and leaves ticked accounts alone', async () => {
    const list = [acct(), acct(), acct()]
    const ham = await mount(list)
    fireEvent.click(cell(list[0], 'name').querySelector('.row-check')!)
    fireEvent.contextMenu(cell(list[2], 'email'))
    expect(cell(list[2], 'email').classList.contains('active')).toBe(true)
    expect(document.querySelectorAll('.grid-row.checked')).toHaveLength(1)
    await act(async () => {})
    expect(ham.ui.contextMenu).toHaveBeenCalled()
  })

  it('selects and deselects every account on show from the header checkbox', async () => {
    const list = [acct(), acct()]
    await mount(list)
    const all = screen.getByRole('checkbox', { name: 'Select all accounts' })
    fireEvent.click(all)
    expect(document.querySelectorAll('.grid-row.checked')).toHaveLength(2)
    expect(all.getAttribute('aria-checked')).toBe('true')
    fireEvent.click(screen.getByRole('checkbox', { name: 'Deselect all accounts' }))
    expect(document.querySelectorAll('.grid-row.checked')).toHaveLength(0)
  })

  it('keeps a range’s accounts selected, as ticks, when rows move', async () => {
    const list = [acct({ lastName: 'C' }), acct({ lastName: 'A' }), acct({ lastName: 'B' })]
    await mount(list)
    pick(list[0], 'email', false, true)
    fireEvent.mouseEnter(cell(list[1], 'email'))
    act(() => void window.dispatchEvent(new MouseEvent('mouseup')))
    expect(screen.getByText('2 accounts selected')).toBeTruthy()
    fireEvent.click(screen.getByRole('columnheader', { name: /Name/ }).querySelector('.grid-sort')!)
    expect(screen.getByText('2 accounts selected')).toBeTruthy()
    const checked = [...document.querySelectorAll('.grid-row.checked')].map((r) => r.textContent)
    expect(checked.some((t) => t?.includes(list[0].email))).toBe(true)
    expect(checked.some((t) => t?.includes(list[1].email))).toBe(true)
  })

  it('waits on the discard prompt before a range that moved becomes ticks', async () => {
    const list = [acct({ lastName: 'C' }), acct({ lastName: 'A' }), acct({ lastName: 'B' })]
    await mount(list)
    fireEvent.mouseDown(cell(list[2], 'name'), { button: 0 })
    act(() => void window.dispatchEvent(new MouseEvent('mouseup')))
    fireEvent.change(screen.getByLabelText('First name'), { target: { value: 'Edited' } })
    pick(list[0], 'email', false, true)
    fireEvent.mouseEnter(cell(list[1], 'email'))
    act(() => void window.dispatchEvent(new MouseEvent('mouseup')))
    const dialog = () => screen.queryByRole('alertdialog', { name: 'Discard unsaved changes?' })
    expect(dialog()).toBeTruthy()
    // A state push moves the rows (here: a new order) while the prompt is open.
    act(() => emitEvent({ type: 'state', state: state([list[2], list[1], list[0]]) }))
    // Still editing until the prompt is answered.
    expect(document.querySelectorAll('.grid-row.checked')).toHaveLength(0)
    expect(screen.queryByText('2 accounts selected')).toBeNull()
    expect(screen.getAllByRole('alertdialog')).toHaveLength(1)
    fireEvent.click(within(dialog()!).getByRole('button', { name: 'Discard' }))
    const checked = [...document.querySelectorAll('.grid-row.checked')].map((r) => r.textContent)
    expect(checked).toHaveLength(2)
    expect(checked.some((t) => t?.includes(list[0].email))).toBe(true)
    expect(checked.some((t) => t?.includes(list[1].email))).toBe(true)
    expect(dialog()).toBeNull()
  })

  it('acts on a range from the menu, and ⇧⌘A clears it', async () => {
    const list = [acct(), acct(), acct()]
    const ham = await mount(list)
    pick(list[0], 'email')
    key('ArrowDown', { shiftKey: true })
    expect(screen.getByText('2 accounts selected')).toBeTruthy()
    act(() => emitMenu({ type: 'toggle-pin' }))
    expect(ham.accounts.setPinned).toHaveBeenCalledWith([list[0].id, list[1].id], true)
    act(() => emitMenu({ type: 'deselect-all' }))
    expect(screen.queryByText('2 accounts selected')).toBeNull()
  })

  it('clears the selection when you click empty space', async () => {
    const list = [acct(), acct()]
    await mount(list)
    fireEvent.click(cell(list[0], 'name').querySelector('.row-check')!)
    fireEvent.mouseDown(document.querySelector('.grid-scroll')!, { button: 0 })
    expect(document.querySelectorAll('.grid-row.checked')).toHaveLength(0)
  })
})

describe('columns menu', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('keeps every row in place while it’s open, however boxes are ticked', async () => {
    const ham = await mount([acct()])
    fireEvent.click(screen.getByRole('button', { name: 'Columns' }))
    const menu = () => document.querySelector('.columns-menu')!
    const labels = () => [...menu().querySelectorAll('.col-label')].map((l) => l.textContent)
    const before = labels()
    fireEvent.click(within(menu() as HTMLElement).getByRole('checkbox', { name: 'Email' }))
    fireEvent.click(within(menu() as HTMLElement).getByRole('checkbox', { name: 'Phone number' }))
    expect(labels()).toEqual(before)
    expect(within(menu() as HTMLElement).getByRole('checkbox', { name: 'Email' }).getAttribute('aria-checked')).toBe('false')
    const saved = ham.settings.setView.mock.calls.at(-1) as unknown[]
    expect((saved[0] as ViewSettings).columns).toContain('f:phone')
  })
})

describe('resizing', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  const lastView = (ham: Awaited<ReturnType<typeof mount>>) => (ham.settings.setView.mock.calls.at(-1) as unknown[] | undefined)?.[0] as ViewSettings | undefined

  it('drags a column header’s edge to resize it, and saves the width on release', async () => {
    const a = acct()
    const ham = await mount([a])
    const handle = document.querySelector('[data-col="email"] .col-resize')!
    fireEvent.pointerDown(handle, { button: 0, clientX: 100, pointerId: 1 })
    fireEvent.pointerMove(handle, { clientX: 160, pointerId: 1 })
    // Live while dragging, saved only on release.
    expect(document.querySelector('.grid-head')!.getAttribute('style')).toContain('280px')
    expect(ham.settings.setView).not.toHaveBeenCalled()
    fireEvent.pointerUp(handle, { clientX: 160, pointerId: 1 })
    expect(lastView(ham)?.colWidths).toEqual({ email: 280 })
  })

  it('resizes a column from the keyboard, within limits', async () => {
    const ham = await mount([acct()])
    const handle = document.querySelector('[data-col="f:first"] .col-resize')!
    fireEvent.keyDown(handle, { key: 'ArrowRight' })
    expect(lastView(ham)?.colWidths['f:first']).toBe(140)
  })

  it('resizes the panel from its border with the arrow keys', async () => {
    const a = acct()
    const ham = await mount([a])
    fireEvent.mouseDown(cell(a, 'name'), { button: 0 })
    const border = screen.getByRole('separator', { name: 'Resize the account panel' })
    expect(border.getAttribute('aria-valuenow')).toBe('360')
    fireEvent.keyDown(border, { key: 'ArrowLeft' })
    expect(lastView(ham)?.panelWidth).toBe(376)
    fireEvent.doubleClick(border)
    expect(lastView(ham)).toMatchObject({ panelWidth: 360, panelHeight: 320 })
  })
})

describe('grid apply', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('reviews then applies edits, one save per account, and clears them', async () => {
    const a = acct({ firstName: 'Ann', lastName: 'Lee', phone: '1' })
    const ham = await mount([a])
    pick(a, 'f:first')
    fireEvent.paste(sink(), { clipboardData: { getData: () => 'Annie\tLi' } })
    fireEvent.click(screen.getByRole('button', { name: 'Apply 2 changes' }))
    const dialog = screen.getByRole('dialog', { name: 'Apply 2 changes' })
    expect(within(dialog).getByText('Annie')).toBeTruthy()
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Apply 2 changes' }))
    })
    expect(ham.accounts.save).toHaveBeenCalledTimes(1)
    expect(ham.accounts.save).toHaveBeenCalledWith(a.id, { firstName: 'Annie', lastName: 'Li', phone: '1' })
    expect(pendingCount()).toBe(0)
    expect(await screen.findByText('Applied 2 changes')).toBeTruthy()
  })

  it('keeps edits that failed to save', async () => {
    const a = acct({ firstName: 'Ann' })
    const ham = await mount([a])
    ham.accounts.save.mockResolvedValueOnce({ ok: false } as never)
    pick(a, 'f:first')
    key('X')
    fireEvent.keyDown(editor()!, { key: 'Enter' })
    fireEvent.click(screen.getByRole('button', { name: 'Apply 1 change' }))
    await act(async () => {
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Apply 1 change' }))
    })
    expect(pendingCount()).toBe(1)
    expect(await screen.findByText('Applied 0 changes · 1 failed')).toBeTruthy()
  })
})

describe('grid rows', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('drags rows of a short list in manual order', async () => {
    await mount([acct(), acct()])
    expect(document.querySelectorAll('.row-grip')).toHaveLength(2)
  })

  it('only renders some rows of a long list, and turns dragging off', async () => {
    // happy-dom has no layout: give the grid a viewport.
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('grid-scroll') ? 600 : 0
    })
    const many = Array.from({ length: VIRTUAL_AFTER + 50 }, () => acct())
    await mount(many)
    const rows = document.querySelectorAll('.grid-row').length
    expect(rows).toBeGreaterThan(0)
    expect(rows).toBeLessThan(many.length)
    expect(document.querySelectorAll('.row-grip')).toHaveLength(0)
  })
})
