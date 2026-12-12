// Drives HAM in demo mode (HAM_MOCK=1) with Playwright and saves screenshots
// of the main UI states to docs/screenshots. Nothing is sent to
// auth.hackclub.com. Run with `pnpm screenshots` (macOS gives the best
// result, since it captures the real window including its title bar).
import { _electron as electron } from 'playwright-core'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { captureWindow } from './capture.mjs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const OUT = resolve('docs/screenshots')
mkdirSync(OUT, { recursive: true })

async function shot(app, name) {
  await new Promise((r) => setTimeout(r, 450))
  console.log('saved', await captureWindow(app, join(OUT, `${name}.png`)))
}

async function launch({ seed }) {
  const dir = mkdtempSync(join(tmpdir(), 'ham-shots-'))
  const app = await electron.launch({
    args: ['.'],
    env: { ...process.env, HAM_MOCK: '1', HAM_MOCK_SEED: seed ? '1' : '0', HAM_USER_DATA: dir }
  })
  const page = await app.firstWindow()
  page.on('pageerror', (e) => console.error('pageerror:', e.message))
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    win.setSize(1280, 780)
    win.center()
    win.focus()
  })
  await page.waitForLoadState('domcontentloaded')
  return { app, page, dir }
}

// Playwright pins pages to a light colour scheme, so set it on every page it
// can see as well as natively.
const schemes = new WeakMap()
async function theme(app, source) {
  await app.evaluate(({ nativeTheme }, s) => (nativeTheme.themeSource = s), source)
  if (!schemes.has(app)) app.on('window', (p) => void p.emulateMedia({ colorScheme: schemes.get(app) }).catch(() => {}))
  schemes.set(app, source)
  for (const p of app.windows()) await p.emulateMedia({ colorScheme: source }).catch(() => {})
}

const toastsGone = (page) => page.locator('[data-sonner-toast]').first().waitFor({ state: 'detached', timeout: 10_000 }).catch(() => {})
const row = (page, text) => page.locator('.grid-row', { hasText: text })
const open = (page, text) => row(page, text).locator('.kind-name .name').first().click()

// --- empty state and sign-in ------------------------------------------------
{
  const { app, page, dir } = await launch({ seed: false })
  await theme(app, 'light')
  await page.waitForSelector('.empty')
  await shot(app, 'empty')

  await page.getByRole('button', { name: 'Add accounts' }).first().click()
  await page.locator('#add-email').fill('orpheus@example.com')
  await shot(app, 'add-account')

  await page.getByRole('button', { name: 'Add', exact: true }).click()
  await page.locator('#pending-code').waitFor({ timeout: 10_000 })
  await page.locator('#pending-code').fill('12345')
  await shot(app, 'sign-in-code')
  await app.close()
  rmSync(dir, { recursive: true, force: true })
}

// --- accounts ---------------------------------------------------------------
{
  const { app, page, dir } = await launch({ seed: true })
  await theme(app, 'light')
  await page.waitForSelector('.grid-row')

  // A fuller grid: link the demo inbox so a pasted list signs in by itself.
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('button', { name: 'All settings' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Linked inboxes', exact: true }).click()
  await page.locator('#imap-email').fill('me@example.com')
  await page.locator('#imap-pass').fill('app-password')
  await page.getByRole('button', { name: 'Link inbox' }).click()
  await page.getByRole('button', { name: 'Unlink' }).waitFor({ timeout: 10_000 })
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Add account' }).click()
  await page.getByRole('tab', { name: 'Paste a list' }).click()
  await page.locator('#add-paste').fill('one.alt@example.com, 2fa.two@example.com\nnew.three@example.com')
  await page.getByRole('button', { name: /^Add \d accounts$/ }).click()
  await row(page, 'One Alt').waitFor({ timeout: 15_000 })
  await row(page, '2fa.two@example.com').locator('.badge', { hasText: '2FA' }).waitFor({ timeout: 15_000 })
  await toastsGone(page)
  await page.getByRole('button', { name: 'Columns' }).click()
  for (const label of ['First name', 'Last name', 'Tags']) await page.locator('.columns-menu').getByRole('checkbox', { name: label, exact: true }).click()
  await page.keyboard.press('Escape')

  await open(page, 'fiona@example.com')
  await page.getByRole('button', { name: 'Refresh' }).click()
  await page.getByText('Profile is up to date').waitFor()
  await toastsGone(page)
  await page.evaluate(() => document.activeElement?.blur())
  await shot(app, 'profile')

  // Spreadsheet editing: paste into two cells, fill down, then review.
  await page.getByRole('button', { name: 'Close panel' }).click()
  await row(page, 'fiona-leads').locator('[id$="-f_last"]').click()
  await page.keyboard.type('Leads')
  await page.keyboard.press('Enter')
  await row(page, 'One Alt').locator('[id$="-f_first"]').click()
  await page.keyboard.type('Orpheus')
  await page.keyboard.press('Enter')
  await toastsGone(page)
  await shot(app, 'grid-editing')
  await page.locator('.apply-btn').click()
  await shot(app, 'apply-review')
  await page.keyboard.press('Escape')

  // Bulk edit: pick a few rows.
  await row(page, 'fiona@example.com').locator('.row-check').click()
  await row(page, 'fiona.leads@example.org').locator('.row-check').click()
  await row(page, 'One Alt').locator('.row-check').click()
  await page.locator('#bulk-field').click()
  await page.getByPlaceholder('Find a field').fill('title')
  await page.keyboard.press('Enter')
  await shot(app, 'bulk-edit')
  await page.getByRole('button', { name: 'Clear selection' }).click()

  // The Slack profile in the panel, scrolled to it.
  await open(page, 'fiona@example.com')
  await page.locator('#slack-heading').evaluate((el) => el.scrollIntoView({ block: 'start' }))
  await page.getByLabel('Pronouns').fill('she/they')
  await page.getByLabel('Status text').fill('Running a hackathon')
  await page.evaluate(() => document.activeElement?.blur())
  await shot(app, 'slack-profile')
  await page.locator('form[aria-labelledby="slack-heading"]').getByRole('button', { name: 'Revert' }).click()

  await open(page, 'Sam Rivera')
  await shot(app, 'signed-out')

  // Views and columns.
  await page.locator('.view-button').click()
  await shot(app, 'views')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Columns' }).click()
  await shot(app, 'columns')
  await page.keyboard.press('Escape')

  // Settings: the gear's menu, the full sheet, and keyboard shortcuts.
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await shot(app, 'quick-settings')
  await page.getByRole('button', { name: 'All settings' }).click()
  await shot(app, 'settings')
  await page.getByRole('dialog').getByRole('button', { name: 'Keyboard shortcuts', exact: true }).click()
  await shot(app, 'shortcuts')
  await page.getByRole('dialog').getByRole('button', { name: 'App lock', exact: true }).click()
  await page.getByRole('switch', { name: 'Require password' }).click()
  await page.getByLabel('Password', { exact: true }).fill('screenshot')
  await page.getByLabel('Confirm password').fill('screenshot')
  await page.getByRole('button', { name: 'Turn on' }).click()
  await page.getByRole('button', { name: 'Change…' }).waitFor()
  await shot(app, 'settings-lock')
  await page.keyboard.press('Escape')

  await page.locator('.search-button').click()
  await page.locator('.cmdk-input').fill('fiona')
  await shot(app, 'command-palette')
  await page.keyboard.press('Escape')

  // The panel along the bottom, in dark mode.
  await theme(app, 'dark')
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('radio', { name: 'Bottom' }).click()
  await page.keyboard.press('Escape')
  await open(page, 'fiona-leads')
  await page.evaluate(() => document.activeElement?.blur())
  await shot(app, 'profile-dark')
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('radio', { name: 'Right' }).click()
  await page.keyboard.press('Escape')

  // The lock screen: what's behind the card is scrambled, never real accounts.
  await app.evaluate(({ Menu }) => {
    const find = (items) => items.flatMap((i) => [i, ...(i.submenu ? find(i.submenu.items) : [])])
    find(Menu.getApplicationMenu().items).find((i) => i.label === 'Lock HAM').click()
  })
  await page.getByRole('heading', { name: 'HAM is locked' }).waitFor()
  await shot(app, 'lock-dark')
  await theme(app, 'light')
  await shot(app, 'lock')
  await app.close()
  rmSync(dir, { recursive: true, force: true })
}
