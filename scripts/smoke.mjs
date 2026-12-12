// UI smoke test in demo mode (no network). Runs in CI under xvfb on Linux.
//   node scripts/smoke.mjs                 # against the dev build in ./out
//   node scripts/smoke.mjs path/to/HAM     # against a packaged executable
import { _electron as electron } from 'playwright-core'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const executablePath = process.argv[2]
const dir = mkdtempSync(join(tmpdir(), 'ham-smoke-'))
const app = await electron.launch({
  ...(executablePath ? { executablePath } : { args: ['.'] }),
  env: { ...process.env, HAM_MOCK: '1', HAM_MOCK_SEED: '1', HAM_USER_DATA: dir }
})
const page = await app.firstWindow()
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
const step = (name) => console.log(`✓ ${name}`)
const row = (text) => page.locator('.grid-row', { hasText: text })
const names = () => page.locator('.grid-row .kind-name .name').allTextContents()
const firstNames = () => page.locator('.grid-row [id$="-f_first"]').allTextContents()
/** Open an account in the panel: a click on its name. */
const open = (text) => row(text).locator('.kind-name .name').first().click()
const section = (name) => page.getByRole('rowgroup', { name })
/** Pick `label` in the next native context menu HAM shows (Playwright can't click those). */
const chooseInMenu = (label) =>
  app.evaluate(({ Menu }, label) => {
    const popup = Menu.prototype.popup
    Menu.prototype.popup = function (options) {
      Menu.prototype.popup = popup
      this.items.find((i) => i.label === label)?.click()
      options?.callback?.()
    }
  }, label)
/** The gear's menu, then the full settings on a section. */
const settings = async (sectionName) => {
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('button', { name: 'All settings' }).click()
  if (sectionName) await page.getByRole('dialog').getByRole('button', { name: sectionName, exact: true }).click()
}

try {
  await page.locator('.grid-row').first().waitFor({ timeout: 20_000 })
  if ((await page.locator('.grid-row').count()) !== 3) throw new Error('expected 3 seeded accounts')
  step('lists seeded accounts')

  // A new install isn't grouped (None) and sorts by name: neither Sort nor Group is lit.
  const sortButton = page.getByRole('button', { name: 'Sort', exact: true })
  const groupButton = page.getByRole('button', { name: 'Group', exact: true })
  const lit = async (b) => (await b.getAttribute('class')).split(' ').includes('active')
  if ((await lit(sortButton)) || (await lit(groupButton))) throw new Error('Sort or Group is lit on a new install')
  await groupButton.click()
  if ((await page.getByRole('radiogroup', { name: 'Group by' }).getByRole('radio', { name: 'None' }).getAttribute('aria-checked')) !== 'true') {
    throw new Error('Group by does not start at None')
  }
  await page.keyboard.press('Escape')
  step('starts ungrouped, with Sort and Group unlit')

  // The name column is the best name: Slack display name over the Hack Club name.
  if (!(await names()).includes('fiona-leads')) throw new Error(`best name not shown: ${(await names()).join()}`)
  await page.getByRole('button', { name: 'Columns' }).click()
  await page.locator('.columns-menu').getByRole('checkbox', { name: 'First name', exact: true }).click()
  await page.keyboard.press('Escape')
  await page.getByRole('columnheader', { name: 'First name' }).waitFor({ timeout: 5_000 })
  if (!(await row('fiona-leads').locator('[id$="-f_first"]').textContent()).includes('Fiona')) throw new Error('first name column empty')
  step('shows the best name by default, and adds a column')

  // Edit a cell in the grid: it waits as a change until applied.
  await row('fiona-leads').locator('[id$="-f_first"]').click()
  await page.keyboard.type('Fifi')
  await page.keyboard.press('Enter')
  await page.getByRole('button', { name: 'Apply 1 change' }).waitFor({ timeout: 5_000 })
  await page.keyboard.press('ControlOrMeta+z')
  await page.locator('.apply-btn').waitFor({ state: 'detached', timeout: 5_000 })
  await page.keyboard.press('ControlOrMeta+Shift+z')
  await page.locator('.apply-btn').click()
  await page.getByRole('dialog', { name: 'Review changes' }).getByRole('button', { name: 'Apply 1 change' }).click()
  await page.getByText(/^Applied 1 change$/).waitFor({ timeout: 10_000 })
  if (!(await row('fiona-leads').locator('[id$="-f_first"]').textContent()).includes('Fifi')) throw new Error('grid edit did not apply')
  step('edits a cell, undoes and redoes it, and applies it')

  await page.locator('.search-button').click()
  await page.locator('.cmdk-input').fill('sam')
  await page.keyboard.press('Enter')
  await page.locator('.panel-header h1', { hasText: 'Sam Rivera' }).waitFor({ timeout: 5_000 })
  step('command palette finds and opens an account')

  // Signed out: the session card's Status row carries Sign in again; it always has just Status and Expires.
  const session = page.locator('[aria-labelledby="session-heading"]')
  await session.getByRole('button', { name: 'Sign in again' }).waitFor({ timeout: 5_000 })
  if ((await session.locator('dt').allTextContents()).join() !== 'Status,Expired') throw new Error('session card rows changed')
  if (await page.locator('.panel-body > .banner').count()) throw new Error('signed-out banner still shown')
  step('shows Sign in again in the session card of a signed-out account')

  // Add one account by email: it appears at once and signs in inline.
  await page.locator('.search-button').click()
  await page.locator('.cmdk-input').fill('add accounts')
  await page.keyboard.press('Enter')
  await page.locator('#add-email').fill('orpheus.dino@example.com')
  await page.getByRole('button', { name: 'Add', exact: true }).click()
  await row('orpheus.dino@example.com').waitFor({ timeout: 5_000 })
  await page.locator('#pending-code').waitFor({ timeout: 10_000 })
  await page.locator('#pending-code').fill('000000')
  await page.getByText('Invalid or expired code').waitFor({ timeout: 10_000 })
  // The boxes clear, all six turn red, and the caret is back in the first one.
  await page.waitForFunction(() => document.activeElement?.id === 'pending-code' && !!document.querySelector('.otp.invalid'), null, { timeout: 5_000 })
  await page.locator('#pending-code').fill('123456')
  await row('Orpheus Dino').waitFor({ timeout: 10_000 })
  step('adds an account inline, rejecting a wrong code first')

  // Link the (mock) inbox, then paste a list: codes fill in by themselves.
  await settings('Linked inboxes')
  await page.locator('#imap-email').fill('me@example.com')
  await page.locator('#imap-pass').fill('app-password')
  await page.getByRole('button', { name: 'Link inbox' }).click()
  await page.getByRole('button', { name: 'Unlink' }).waitFor({ timeout: 10_000 })
  // A second inbox: the form collapsed to Add another inbox; each Unlink is then named for its address.
  await page.getByRole('button', { name: 'Add another inbox' }).click()
  await page.locator('#imap-email').fill('me2@example.com')
  await page.locator('#imap-pass').fill('app-password')
  await page.getByRole('button', { name: 'Link inbox' }).click()
  await page.getByRole('button', { name: 'Unlink me2@example.com' }).waitFor({ timeout: 10_000 })
  await page.getByRole('button', { name: 'Unlink me@example.com' }).waitFor()
  await page.keyboard.press('Escape')
  step('links two inboxes')

  // Find in inbox: pick the inboxes, then Slack-only addresses are checked against HCA.
  await page.locator('.search-button').click()
  await page.locator('.cmdk-input').fill('find accounts in my inbox')
  await page.keyboard.press('Enter')
  const pickBoxes = page.locator('.inbox-pick [role="checkbox"][aria-checked="true"]')
  await pickBoxes.nth(1).waitFor({ timeout: 10_000 })
  await page.getByRole('button', { name: 'Search 2 inboxes' }).click()
  const item = (email) => page.locator('.found-item', { hasText: email })
  // Only the second inbox has this one; one both have is listed once.
  await item('me2+hc@example.com').waitFor({ timeout: 10_000 })
  if ((await item('2fa.robotics@example.com').count()) !== 1) throw new Error('an address in both inboxes was listed twice')
  await item('no.account@example.com').waitFor({ timeout: 10_000 })
  if ((await item('no.account@example.com').getAttribute('aria-checked')) !== 'false') throw new Error('no-account address was ticked')
  await item('no.account@example.com').getByText('No Hack Club account').waitFor()
  if ((await item('orpheus.slack@example.com').getAttribute('aria-checked')) !== 'true') throw new Error('Slack address was not ticked')
  await item('orpheus.slack@example.com').locator('.found-source', { hasText: /^Slack$/ }).waitFor()
  await item('fiona.leads@example.org').locator('.found-source', { hasText: 'Hack Club Auth · Slack' }).waitFor()
  await page.keyboard.press('Escape')
  step('finds Hack Club Auth and Slack addresses across both inboxes')

  await page.getByRole('button', { name: 'Add account' }).click()
  await page.getByRole('tab', { name: 'Paste a list' }).click()
  await page.locator('#add-paste').fill('one.alt@example.com, 2fa.two@example.com; new.three@example.com\nfiona@example.com\nnot-an-email')
  await page.getByText('3 new · 1 already in HAM or repeated · 1 invalid').waitFor()
  await page.getByRole('button', { name: 'Add 3 accounts' }).click()
  await row('One Alt').waitFor({ timeout: 15_000 })
  await row('new.three@example.com').locator('.badge', { hasText: 'No account' }).waitFor({ timeout: 10_000 })
  await row('2fa.two@example.com').locator('.badge', { hasText: '2FA' }).waitFor({ timeout: 15_000 })
  step('pasted accounts sign in with autofilled codes; unknown email shows No account')

  await open('2fa.two@example.com')
  await page.locator('#pending-2fa').fill('654321')
  await row('Two Member').waitFor({ timeout: 10_000 })
  step('finishes a 2FA sign-in with the authenticator code')

  await open('new.three@example.com')
  await page.locator('.panel-footer').getByRole('button', { name: 'Remove…' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Remove', exact: true }).click()
  await row('new.three@example.com').waitFor({ state: 'detached', timeout: 5_000 })
  step('removes a failed account')

  // Slack profile: read with the account's Slack session, fields from Slack, save, and a Slack rejection.
  await open('fiona@example.com')
  await page.getByRole('button', { name: 'Refresh' }).click()
  // A form with a Slack session; without one, just its header.
  const slackCard = page.locator('[aria-labelledby="slack-heading"]')
  await slackCard.locator('legend', { hasText: 'About me' }).waitFor({ timeout: 10_000 })
  if ((await page.getByLabel('Full name').inputValue()) !== 'Fiona Hackworth') throw new Error('Slack full name not shown')
  if (!(await page.getByLabel('Hack Club Gold since').isDisabled())) throw new Error('admin-only Slack field is editable')
  await page.getByLabel('School').fill('Hackworth Academy')
  await page.getByLabel('Status emoji').fill(':nope:')
  await slackCard.getByRole('button', { name: 'Save' }).click()
  await slackCard.getByText('Slack doesn’t know that status emoji').waitFor({ timeout: 10_000 })
  await page.getByLabel('Status emoji').fill(':wave:')
  await page.getByLabel('Clear status after').selectOption('1h')
  const clearAt = await page.getByLabel('Clear status at').inputValue()
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(clearAt)) throw new Error(`status expiry not set: ${clearAt}`)
  await slackCard.getByRole('button', { name: 'Save' }).click()
  await page.getByText('Saved to Slack').waitFor({ timeout: 10_000 })
  if ((await page.getByLabel('School').inputValue()) !== 'Hackworth Academy') throw new Error('Slack save did not stick')
  step('edits the Slack profile, with fields from Slack')

  // Slack tokens: a fresh sign-in's tokens, copied one by one or as a .env.
  // Slack tokens live in the account's menu (⋯, or a right-click on its row): answer the native menu.
  await chooseInMenu('Get Slack Tokens…')
  await page.getByRole('button', { name: 'More actions' }).click()
  const tokens = page.getByRole('dialog', { name: 'Slack tokens' })
  await tokens.getByRole('list', { name: 'Tokens' }).waitFor({ timeout: 10_000 })
  if ((await tokens.locator('.token-key').allTextContents()).join() !== 'SLACK_XOXD,SLACK_TEAM_XOXC,SLACK_ENTERPRISE_XOXC') throw new Error('Slack tokens missing')
  if (!(await tokens.locator('.token-value').first().textContent()).includes('…')) throw new Error('Slack token not masked')
  await tokens.getByRole('button', { name: 'Copy all as .env' }).click()
  const env = await app.evaluate(({ clipboard }) => clipboard.readText())
  if (!/^SLACK_XOXD="xoxd-[^"]+"\nSLACK_TEAM_XOXC="xoxc-[^"]+"\nSLACK_ENTERPRISE_XOXC="xoxc-[^"]+"$/.test(env)) throw new Error(`bad .env: ${env}`)
  await tokens.getByRole('button', { name: 'Copy SLACK_XOXD' }).click()
  if (!(await app.evaluate(({ clipboard }) => clipboard.readText())).startsWith('xoxd-')) throw new Error('xoxd not copied')
  await page.keyboard.press('Escape')
  await tokens.waitFor({ state: 'detached', timeout: 5_000 })
  step('gets Slack tokens and copies them, one or all as .env')

  // Bulk edit a Slack field: accounts without a Slack session are skipped.
  await row('fiona@example.com').locator('.row-check').click()
  await row('fiona.leads@example.org').locator('.row-check').click()
  await page.locator('#bulk-field').click()
  await page.getByPlaceholder('Find a field').fill('pronouns')
  await page.keyboard.press('Enter')
  const skipped = page.locator('.preview td.after-skip', { hasText: 'Slack signed out' })
  await skipped.waitFor({ timeout: 5_000 })
  // A skipped row: its reason in full across Now and After, no Now value.
  if ((await skipped.textContent()) !== 'Slack signed out') throw new Error('skipped row does not show its reason in full')
  if ((await skipped.getAttribute('colspan')) !== '2') throw new Error('skipped row still shows its Now value')
  await page.locator('#bulk-tpl').click()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.type('they/them')
  // Bulk edit stages its values as the grid's edits: they apply with the toolbar's Apply, after review.
  await page.getByRole('button', { name: 'Add 1 change' }).click()
  await page.getByRole('button', { name: 'Add changes', exact: true, disabled: true }).waitFor({ timeout: 5_000 })
  await page.locator('.apply-btn').click()
  await page.getByRole('dialog', { name: 'Review changes' }).getByRole('button', { name: 'Apply 1 change' }).click()
  await page.getByText(/^Applied 1 change$/).waitFor({ timeout: 15_000 })
  await page.getByRole('button', { name: 'Clear selection' }).click()
  await open('fiona@example.com')
  if ((await page.getByLabel('Pronouns').inputValue()) !== 'they/them') throw new Error('Slack bulk edit did not apply')
  // Its toast would satisfy the next bulk edit's wait.
  await page.getByText(/^Applied 1 change$/).waitFor({ state: 'detached', timeout: 20_000 })
  step('bulk edits a Slack field, skipping accounts without a Slack session')

  // Automatic Slack sign-in (hidden window; instant in demo mode), then signing out of Slack only.
  await settings('General')
  await page.getByRole('checkbox', { name: 'Sign in to Slack automatically' }).click()
  await page.getByRole('checkbox', { name: 'Sign in to Slack automatically', checked: true }).waitFor({ timeout: 5_000 })
  await page.keyboard.press('Escape')
  await open('fiona.leads@example.org')
  await page.locator('.panel-header .email', { hasText: 'fiona.leads@example.org' }).waitFor({ timeout: 5_000 })
  // Signed in to Slack: the card's Sign in to Slack goes away.
  await slackCard.getByRole('button', { name: 'Sign in to Slack' }).waitFor({ state: 'detached', timeout: 10_000 })
  step('signs in to Slack automatically')
  // Sign Out of Slack lives in the account's ⋯ menu.
  await chooseInMenu('Sign Out of Slack')
  await page.getByRole('button', { name: 'More actions' }).click()
  await page.getByText('Signed out of Slack: fiona.leads@example.org').waitFor({ timeout: 10_000 })
  await slackCard.getByRole('button', { name: 'Sign in to Slack' }).waitFor({ timeout: 5_000 })
  // Automatic sign-in leaves it signed out.
  await page.getByRole('button', { name: 'Refresh' }).click()
  await page.getByText('Profile is up to date').waitFor({ timeout: 10_000 })
  await page.waitForTimeout(1_500)
  if (!(await slackCard.getByRole('button', { name: 'Sign in to Slack' }).count())) throw new Error('signed back in to Slack after signing out')
  await settings('General')
  await page.getByRole('checkbox', { name: 'Sign in to Slack automatically' }).click()
  await page.keyboard.press('Escape')
  step('signs out of Slack only, and stays signed out')

  // Select a range and bulk edit first names, then undo.
  await row('fiona@example.com').locator('.row-check').click()
  await row('Orpheus Dino').locator('.row-check').click({ modifiers: ['Shift'] })
  const picked = await page.locator('.grid-row.checked').count()
  if (picked < 2) throw new Error(`range select picked ${picked}`)
  await page.locator('.bulk-panel').waitFor({ timeout: 5_000 })
  await page.locator('#bulk-field').click()
  await page.getByPlaceholder('Find a field').fill('first name')
  await page.keyboard.press('Enter')
  await page.locator('#bulk-tpl').click()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.type('{{ account.hca.first | upper }}')
  await page.getByRole('button', { name: /^Add \d+ changes?$/ }).click()
  // Staged: the grid shows the values, the selection stays, and Apply applies them.
  if (!(await firstNames()).some((n) => n.startsWith('FIONA'))) throw new Error('bulk edit was not staged in the grid')
  if ((await page.locator('.grid-row.checked').count()) !== picked) throw new Error('selection was not kept')
  await page.locator('.apply-btn').click()
  await page.getByRole('dialog', { name: 'Review changes' }).getByRole('button', { name: /^Apply \d+ changes?$/ }).click()
  await page.getByText(/^Applied \d+ changes?$/).waitFor({ timeout: 15_000 })
  await page.locator('.apply-btn').waitFor({ state: 'detached', timeout: 5_000 })
  if (!(await firstNames()).some((n) => n.startsWith('FIONA'))) throw new Error('bulk edit did not apply')
  await page.getByRole('button', { name: 'Undo' }).click()
  await page.getByText(/^Changes undone/).waitFor({ timeout: 15_000 })
  if ((await firstNames()).some((n) => n.startsWith('FIONA'))) throw new Error('undo did not restore')
  await page.getByRole('button', { name: 'Clear selection' }).click()
  step('bulk edits a range of accounts, keeps the selection and undoes')

  // ⌘A selects every account (outside text fields), Esc keeps it, ⇧⌘A clears, pin from the bulk pane.
  await open('Orpheus Dino')
  await page.keyboard.press('ControlOrMeta+a')
  const total = await page.locator('.grid-row').count()
  if ((await page.locator('.grid-row.checked').count()) !== total) throw new Error('select all did not pick every account')
  await page.keyboard.press('Escape')
  if ((await page.locator('.grid-row.checked').count()) !== total) throw new Error('Escape changed the selection')
  await page.keyboard.press('ControlOrMeta+Shift+a')
  if ((await page.locator('.grid-row.checked').count()) !== 0) throw new Error('deselect all did not clear the selection')
  await row('Orpheus Dino').locator('.row-check').click()
  // Pin lives in the bulk pane's ⋯ menu.
  await chooseInMenu('Pin')
  await page.locator('.bulk-panel').getByRole('button', { name: 'More actions' }).click()
  await page.locator('.group-header', { hasText: 'Pinned' }).waitFor({ timeout: 5_000 })
  const first = await page.locator('.grid-row .kind-name .name').first().textContent()
  if (first !== 'Orpheus Dino') throw new Error(`pinned account is not first (${first})`)
  await page.getByRole('button', { name: 'Clear selection' }).click()
  step('selects all with ⌘A, keeps it on Esc, clears with ⇧⌘A, pins from the bulk pane')

  // Make a group from a selection via the command palette.
  await row('Sam Rivera').locator('.row-check').click()
  await page.locator('.search-button').click()
  await page.locator('.cmdk-input').fill('new group')
  await page.keyboard.press('Enter')
  await page.locator('#name-dialog-input').fill('Clubs')
  await page.getByRole('button', { name: 'Create with 1 account' }).click()
  await page.locator('.group-header', { hasText: 'Clubs' }).waitFor({ timeout: 5_000 })
  await page.locator('.group-header', { hasText: 'Ungrouped' }).waitFor()
  const clubs = await section('Clubs').locator('.grid-row .kind-name .name').allTextContents()
  if (clubs.join() !== 'Sam Rivera') throw new Error(`group has ${clubs.join()}`)
  await page.getByRole('button', { name: 'Clear selection' }).click()
  step('creates a group from the selection')

  // Tags: make one from a selection, add a second account from the bulk pane, then filter.
  await row('Sam Rivera').locator('.row-check').click()
  await row('Orpheus Dino').locator('.row-check').click()
  await page.locator('.search-button').click()
  await page.locator('.cmdk-input').fill('new tag')
  await page.keyboard.press('Enter')
  await page.locator('#tag-name').fill('Alts')
  await page.getByRole('button', { name: 'Add to 2 accounts' }).click()
  await row('Sam Rivera').locator('.tag-dots').waitFor({ timeout: 5_000 })
  if ((await page.locator('.grid-row .tag-dots').count()) !== 2) throw new Error('tag did not go on both accounts')
  await page.getByRole('button', { name: 'Clear selection' }).click()
  await page.getByRole('button', { name: 'Filter', exact: true }).click()
  await page.locator('.filter-check', { hasText: 'Alts' }).click()
  await page.keyboard.press('Escape')
  await page.locator('.toolbar').getByRole('button', { name: 'Clear filter' }).waitFor({ timeout: 5_000 })
  await page.waitForFunction(() => document.querySelectorAll('.grid-row').length === 2, null, { timeout: 5_000 })
  const tagged = (await names()).sort().join()
  if (tagged !== 'Orpheus Dino,Sam Rivera') throw new Error(`filter shows ${tagged}`)
  await page.keyboard.press('ControlOrMeta+a')
  if ((await page.locator('.grid-row.checked').count()) !== 2) throw new Error('select all picked hidden accounts')
  await page.getByRole('button', { name: 'Clear selection' }).click()
  await page.locator('.toolbar').getByRole('button', { name: 'Clear filter' }).click()
  await page.locator('.toolbar').getByRole('button', { name: 'Clear filter' }).waitFor({ state: 'detached' })
  // With no filter on, the popover has no Clear filter at all.
  await page.getByRole('button', { name: 'Filter', exact: true }).click()
  await page.locator('.filter-menu').waitFor()
  if (await page.locator('.filter-menu').getByRole('button', { name: 'Clear filter' }).count()) throw new Error('Clear filter shows with no filter on')
  await page.keyboard.press('Escape')
  step('tags several accounts and filters the list by tag')

  // Export and import, with the native file dialogs answered in the main process.
  const exportPath = join(dir, 'export.json')
  await app.evaluate(({ dialog }, filePath) => (dialog.showSaveDialog = async () => ({ canceled: false, filePath })), exportPath)
  await page.locator('.search-button').click()
  await page.locator('.cmdk-input').fill('export accounts')
  await page.keyboard.press('Enter')
  await page.getByText(/^Exported \d+ accounts$/).waitFor({ timeout: 5_000 })
  const exported = readFileSync(exportPath, 'utf8')
  const sam = JSON.parse(exported).accounts.find((a) => a.group === 'Clubs')
  if (!sam || !sam.tags.includes('Alts')) throw new Error('export lost the group or tag')
  if (/partition|xox|"id"/.test(exported)) throw new Error('export holds internal data')
  const importPath = join(dir, 'import.json')
  const file = JSON.parse(exported)
  file.accounts = [file.accounts[0], { email: 'ida.import@example.com', localName: '', group: 'Imported', tags: ['Alts'], pinned: false }]
  writeFileSync(importPath, JSON.stringify(file))
  await app.evaluate(({ dialog }, path) => (dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })), importPath)
  await page.locator('.search-button').click()
  await page.locator('.cmdk-input').fill('import accounts')
  await page.keyboard.press('Enter')
  await page.getByRole('heading', { name: 'Import accounts' }).waitFor({ timeout: 5_000 })
  const counts = (await page.locator('.signout-list li').allTextContents()).join()
  if (counts !== 'New accounts1,Already in HAM1') throw new Error(`import counts: ${counts}`)
  await page.getByRole('button', { name: 'Add 1 account' }).click()
  await page.locator('.group-header', { hasText: 'Imported' }).waitFor({ timeout: 5_000 })
  await section('Imported').locator('.grid-row .tag-dots').waitFor({ timeout: 5_000 })
  step('exports the account list and imports new accounts with their group and tags')
  // A local name becomes the account's name in the grid.
  await open('Sam Rivera')
  await page.locator('#local-name').fill('Sam main')
  await page.keyboard.press('Enter')
  await row('Sam main').waitFor({ timeout: 5_000 })
  step('sets a local name and shows it as the best name')

  // Group by status (the Group button); save it as a view, then switch views.
  // Making a group switched to My groups, which lights Group; regrouping keeps it lit and leaves Sort alone.
  const sortLitBefore = await lit(sortButton)
  if (!(await lit(groupButton))) throw new Error('Group is not lit for My groups')
  await groupButton.click()
  const groupBy = page.getByRole('radiogroup', { name: 'Group by' })
  if ((await groupBy.getByRole('radio', { name: 'My groups' }).getAttribute('aria-checked')) !== 'true') throw new Error('a new group did not show My groups')
  await groupBy.getByRole('radio', { name: 'Status' }).click()
  await page.keyboard.press('Escape')
  await page.locator('.group-header', { hasText: 'Signed out' }).waitFor()
  if (!(await lit(groupButton)) || (await lit(sortButton)) !== sortLitBefore) throw new Error('regrouping changed which of Sort and Group is lit')
  await page.locator('.view-button').click()
  await page.getByRole('menuitem', { name: 'Save as new view…' }).click()
  await page.locator('#name-dialog-input').fill('By status')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await page.locator('.view-button', { hasText: 'By status' }).waitFor({ timeout: 5_000 })
  await page.locator('.view-button').click()
  await page.getByRole('menuitemradio', { name: /Needs attention/ }).click()
  await page.locator('.view-button', { hasText: 'Needs attention' }).waitFor({ timeout: 5_000 })
  // The view, the ⚠ chip and the filter's Needs attention (the sum of its parts) count the same accounts.
  const viewN = Number(await page.locator('.view-button .view-count').textContent())
  const chipLabel = await page.locator('.attention-chip').getAttribute('aria-label')
  if (!chipLabel?.startsWith(`${viewN} `)) throw new Error(`attention chip says "${chipLabel}", the view ${viewN}`)
  await page.getByRole('button', { name: /^Filter/ }).click()
  const statusN = async (label) => Number(await page.locator('.filter-check', { hasText: label }).locator('.filter-count').textContent())
  const umbrella = await statusN('Needs attention')
  let parts = 0
  for (const part of ['2FA', 'Passkey', 'No account', 'Failed']) parts += await statusN(part)
  if (umbrella !== viewN || parts !== viewN) throw new Error(`filter counts Needs attention ${umbrella} (parts ${parts}), the view ${viewN}`)
  await page.locator('.filter-menu').getByRole('button', { name: 'Clear filter' }).waitFor()
  await page.keyboard.press('Escape')
  await page.locator('.view-button').click()
  await page.getByRole('menuitemradio', { name: /All accounts/ }).click()
  step('groups by status and saves and switches views')

  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('radio', { name: 'Dark' }).click()
  const dark = await app.evaluate(({ nativeTheme }) => nativeTheme.themeSource)
  if (dark !== 'dark') throw new Error('theme did not change')
  await page.getByRole('radio', { name: 'System' }).click()
  await page.keyboard.press('Escape')
  step('switches the theme')

  await open('orpheus.dino@example.com')
  const authWindows = async () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => w.isVisible()).length)
  const before = await authWindows()
  await page.getByRole('button', { name: 'Hack Club Auth' }).click()
  for (let i = 0; i < 50 && (await authWindows()) <= before; i++) await page.waitForTimeout(100)
  if ((await authWindows()) <= before) throw new Error('Hack Club Auth did not open in its own window')
  step('opens Hack Club Auth in its own window')

  // The app lock: set a password, lock from the menu with the dashboard window open, unlock.
  await settings('App lock')
  await page.getByRole('switch', { name: 'Require password' }).click()
  await page.getByLabel('Password', { exact: true }).fill('smoke-pass')
  await page.getByLabel('Confirm password').fill('smoke-pass')
  await page.getByRole('button', { name: 'Turn on' }).click()
  await page.getByRole('button', { name: 'Change…' }).waitFor({ timeout: 5_000 })
  await page.keyboard.press('Escape')
  await app.evaluate(({ Menu }) => {
    const find = (items) => items.flatMap((i) => [i, ...(i.submenu ? find(i.submenu.items) : [])])
    find(Menu.getApplicationMenu().items).find((i) => i.label === 'Lock HAM').click()
  })
  await page.getByRole('heading', { name: 'HAM is locked' }).waitFor({ timeout: 5_000 })
  const shown = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => w.isVisible()).length)
  if (shown !== 1) throw new Error('the dashboard window is still showing while locked')
  if ((await page.locator('.grid-row').count()) !== 0) throw new Error('the grid is still rendered while locked')
  if ((await page.locator('body').innerText()).includes('@example')) throw new Error('an account shows while locked')
  const blocked = await page.evaluate(() => window.ham.getState().then(() => 'answered', (e) => String(e)))
  if (!blocked.includes('HAM is locked')) throw new Error(`getState answered while locked: ${blocked}`)
  await page.getByLabel('Password').fill('wrong')
  await page.getByRole('button', { name: 'Unlock' }).click()
  await page.getByText('Wrong password').waitFor({ timeout: 5_000 })
  await page.getByLabel('Password').fill('smoke-pass')
  await page.getByRole('button', { name: 'Unlock' }).click()
  await row('orpheus.dino@example.com').waitFor({ timeout: 5_000 })
  await settings('App lock')
  await page.getByRole('switch', { name: 'Require password', checked: true }).click()
  await page.getByLabel('Current password').fill('smoke-pass')
  await page.getByRole('button', { name: 'Turn off' }).click()
  await page.getByRole('switch', { name: 'Require password', checked: false }).waitFor({ timeout: 5_000 })
  await page.getByLabel('Current password').waitFor({ state: 'detached', timeout: 5_000 })
  await page.keyboard.press('Escape')
  await open('orpheus.dino@example.com')
  step('locks with the app lock, hiding every account until unlocked')

  await page.locator('.panel-footer').getByRole('button', { name: 'Remove…' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Sign out and remove', exact: true }).click()
  await page.getByText('Signed out of orpheus.dino@example.com').waitFor({ timeout: 10_000 })
  step('signs out and removes an account')

  // Select everything left and sign out of it all at once from the bulk pane.
  await page.locator('.grid-row .kind-name .name').first().click()
  await page.keyboard.press('ControlOrMeta+a')
  const left = await page.locator('.grid-row').count()
  if (left < 2) throw new Error(`expected several accounts left, found ${left}`)
  await page.locator('.bulk-panel').getByRole('button', { name: 'Remove…' }).click()
  await page.getByRole('heading', { name: `Sign out and remove ${left} accounts?` }).waitFor({ timeout: 5_000 })
  if ((await page.locator('.signout-list li').count()) !== left) throw new Error('dialog does not list every selected account')
  await page.getByRole('button', { name: `Sign out and remove ${left} accounts`, exact: true }).click()
  await page.getByText(new RegExp(`^Signed out (of|and removed) ${left} accounts$`)).waitFor({ timeout: 20_000 })
  await page.getByRole('heading', { name: 'No accounts yet' }).waitFor({ timeout: 5_000 })
  step('signs out of every selected account at once')

  if (errors.length) throw new Error(`page errors: ${errors.join('; ')}`)
  console.log('SMOKE OK')
} catch (err) {
  console.error('SMOKE FAILED:', err)
  process.exitCode = 1
} finally {
  await app.close()
  rmSync(dir, { recursive: true, force: true })
}
