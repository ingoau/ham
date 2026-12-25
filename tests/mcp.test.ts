// The MCP server: token files, approvals, update_accounts planning, and the
// HTTP server end to end with the SDK's own client.
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, mkdirSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => '/nonexistent', getVersion: () => '0.0.0' },
  BrowserWindow: class {},
  session: {}
}))

const { TokenFiles, TOKEN_DIR_PREFIX } = await import('../src/main/mcp/token-files')
const { Approvals } = await import('../src/main/mcp/approvals')
const { planEdits, applyEdits, EditError } = await import('../src/main/mcp/edits')
const { McpService, hasKey, fromLocalClient } = await import('../src/main/mcp/server')
const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js')
const { DEFAULT_VIEW } = await import('../src/shared/types')
const { account } = await import('./main-helpers')
type Account = import('../src/shared/types').Account
type SlackTokens = import('../src/shared/types').SlackTokens
type McpSettings = import('../src/main/store').McpSettings
type TemplateJob = import('../src/main/mcp/template-window').TemplateJob
type ToolDeps = import('../src/main/mcp/tools').ToolDeps

const tokens: SlackTokens = { userId: 'U1', xoxd: 'xoxd-abc%2F', team: { id: 'T1', token: 'xoxc-team' }, enterprise: { id: 'E1', token: 'xoxc-ent' } }

const dirs: string[] = []
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), 'ham-mcp-test-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  vi.useRealTimers()
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

/** Templates without the sandbox: `{{ x }}` paths into the context, enough for these tests. */
async function fakeRender(jobs: TemplateJob[]) {
  return jobs.map(({ tpl, ctx }) => {
    if (tpl.includes('{% bad')) return { ok: false as const, error: 'unknown block tag: bad' }
    return {
      ok: true as const,
      value: tpl.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, path: string) =>
        String(path.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown>)?.[k], ctx as unknown) ?? '')
      )
    }
  })
}

describe('token files', () => {
  it('writes the tokens as a private .env and deletes it later', () => {
    vi.useFakeTimers()
    const root = tempDir()
    const files = new TokenFiles(60_000, root)
    const file = files.write(tokens)
    expect(file.keys).toEqual(['SLACK_XOXD', 'SLACK_TEAM_XOXC', 'SLACK_ENTERPRISE_XOXC'])
    expect(readFileSync(file.path, 'utf8')).toBe('SLACK_XOXD="xoxd-abc%2F"\nSLACK_TEAM_XOXC="xoxc-team"\nSLACK_ENTERPRISE_XOXC="xoxc-ent"\n')
    if (process.platform !== 'win32') {
      expect(statSync(file.path).mode & 0o777).toBe(0o600)
      expect(statSync(dirname(file.path)).mode & 0o777).toBe(0o700)
    }
    vi.advanceTimersByTime(59_000)
    expect(existsSync(file.path)).toBe(true)
    vi.advanceTimersByTime(1_000)
    expect(existsSync(dirname(file.path))).toBe(false)
  })

  it('leaves out tokens Slack didn’t give', () => {
    const files = new TokenFiles(60_000, tempDir())
    const file = files.write({ ...tokens, enterprise: null })
    expect(file.keys).toEqual(['SLACK_XOXD', 'SLACK_TEAM_XOXC'])
    files.removeAll()
    expect(existsSync(file.path)).toBe(false)
  })

  it('makes no files once HAM is quitting', () => {
    const files = new TokenFiles(60_000, tempDir())
    files.removeAll()
    expect(() => files.write(tokens)).toThrow(/quitting/)
  })

  it('deletes a young leftover when its time is up', () => {
    vi.useFakeTimers()
    const root = tempDir()
    const young = join(root, `${TOKEN_DIR_PREFIX}young`)
    mkdirSync(young)
    new TokenFiles(60_000, root).sweep()
    expect(existsSync(young)).toBe(true)
    vi.advanceTimersByTime(61_000)
    expect(existsSync(young)).toBe(false)
  })

  it('sweeps only leftovers past their time', () => {
    const root = tempDir()
    const old = join(root, `${TOKEN_DIR_PREFIX}old`)
    const recent = join(root, `${TOKEN_DIR_PREFIX}new`)
    const other = join(root, 'something-else')
    for (const d of [old, recent, other]) mkdirSync(d)
    const past = (Date.now() - 3_600_000) / 1000
    utimesSync(old, past, past)
    utimesSync(other, past, past)
    new TokenFiles(60_000, root).sweep()
    expect(existsSync(old)).toBe(false)
    expect(existsSync(recent)).toBe(true)
    expect(existsSync(other)).toBe(true)
  })
})

describe('approvals', () => {
  it('answers, times out and cancels', async () => {
    vi.useFakeTimers()
    const changes: boolean[] = []
    const approvals = new Approvals(1000, (added) => changes.push(added))
    const a = approvals.request('Claude Code', { id: 'a', email: 'a@example.com' })
    const [req] = approvals.list()
    expect(req).toMatchObject({ client: 'Claude Code', accountId: 'a', email: 'a@example.com' })
    expect(approvals.settle(req.id, 'approved')).toBe(true)
    expect(approvals.settle(req.id, 'approved')).toBe(false)
    await expect(a).resolves.toBe('approved')

    const b = approvals.request('x', { id: 'b', email: 'b@example.com' })
    vi.advanceTimersByTime(1000)
    await expect(b).resolves.toBe('timeout')

    const c = approvals.request('x', { id: 'c', email: 'c@example.com' })
    approvals.cancelAll()
    await expect(c).resolves.toBe('cancelled')
    expect(approvals.list()).toEqual([])
    expect(changes).toEqual([true, false, true, false, true, false])

    const abort = new AbortController()
    const d = approvals.request('x', { id: 'd', email: 'd@example.com' }, abort.signal)
    abort.abort()
    await expect(d).resolves.toBe('cancelled')
    expect(approvals.list()).toEqual([])
    await expect(approvals.request('x', { id: 'e', email: 'e@example.com' }, abort.signal)).resolves.toBe('cancelled')
  })
})

describe('update_accounts planning', () => {
  const slackOn = { linked: true, session: true, profile: { display_name: 'old', real_name: 'Old Name' }, fetchedAt: '2026-01-01T00:00:00Z' }
  const accounts = (): Account[] => [
    account('a', { firstName: 'Ada', lastName: 'L', slack: { ...slackOn, id: 'UA' } }),
    account('b', { firstName: 'Bo', lastName: 'K', status: 'signed-out', slack: { linked: true, session: false, profile: {} } }),
    account('c', { firstName: 'Cy', lastName: 'M', slack: { ...slackOn, id: 'UC', profile: { display_name: 'cy', real_name: 'Cy M' } } })
  ]

  it('renders per account, numbering among the accounts that can take the field', async () => {
    const plan = await planEdits(accounts(), { 'slack.display_name': '{{ account.hca.first }}-{{ index }}of{{ total }}', local: 'L {{ account.email }}' }, [], fakeRender)
    const rows = plan.rows.map((r) => [r.account, r.field, r.status, r.after])
    expect(rows).toEqual([
      ['a', 'slack.display_name', 'change', 'Ada-1of2'],
      ['b', 'slack.display_name', 'skip', 'Not signed in to Slack (use slack_sign_in)'],
      ['c', 'slack.display_name', 'change', 'Cy-2of2'],
      ['a', 'local', 'change', 'L a@example.com'],
      ['b', 'local', 'change', 'L b@example.com'],
      ['c', 'local', 'change', 'L c@example.com']
    ])
    expect(plan.changes.map((c) => [c.account.id, c.values.map(([f, v]) => `${f.id}=${v}`)])).toEqual([
      ['a', ['display_name=Ada-1of2', 'local=L a@example.com']],
      ['c', ['display_name=Cy-2of2', 'local=L c@example.com']],
      ['b', ['local=L b@example.com']]
    ])
  })

  it('marks invalid values, template errors and unchanged values', async () => {
    const plan = await planEdits(accounts(), { 'hca.first': '', 'slack.tz': 'Not/AZone', 'slack.title': '{% bad %}' }, [], fakeRender)
    const byField = (f: string) => plan.rows.filter((r) => r.field === f).map((r) => r.status)
    expect(byField('hca.first')).toEqual(['invalid', 'skip', 'invalid'])
    expect(byField('slack.tz')).toEqual(['invalid', 'skip', 'invalid'])
    expect(byField('slack.title')).toEqual(['invalid', 'skip', 'invalid'])
    expect(plan.templateErrors).toEqual({ 'slack.title': 'unknown block tag: bad' })
    const same = await planEdits(accounts(), { 'hca.first': '{{ current }}' }, [], fakeRender)
    expect(same.rows.map((r) => r.status)).toEqual(['same', 'skip', 'same'])
  })

  it('checks link fields against their other half, staged or saved', async () => {
    const schema = [{ id: 'Xw', section: 'S', sectionLabel: 'About', label: 'Website', hint: '', kind: 'link' as const, editable: true, key: 'website' }]
    const textOnly = await planEdits(accounts(), { 'slack.fields.website_text': 'My site' }, schema, fakeRender)
    expect(textOnly.rows.filter((r) => r.status !== 'skip').map((r) => r.after)).toEqual(['Needs a URL', 'Needs a URL'])
    const both = await planEdits(accounts(), { 'slack.fields.website_text': 'My site', 'slack.fields.website_url': 'https://example.com' }, schema, fakeRender)
    expect(both.rows.filter((r) => r.status !== 'skip').map((r) => r.status)).toEqual(['change', 'change', 'change', 'change'])
  })

  it('refuses unknown and admin-only fields', async () => {
    await expect(planEdits(accounts(), { 'slack.nope': 'x' }, [], fakeRender)).rejects.toBeInstanceOf(EditError)
    const schema = [{ id: 'Xf1', section: 'S', sectionLabel: 'About', label: 'Manager', hint: '', kind: 'person' as const, editable: false, key: 'manager' }]
    await expect(planEdits(accounts(), { 'slack.fields.manager': 'x' }, schema, fakeRender)).rejects.toThrow(/admins/)
  })

  it('saves like the grid: local name, one Hack Club save and one Slack save per account', async () => {
    const list = accounts()
    const plan = await planEdits(list, { local: 'x', 'hca.last': 'New', 'slack.title': 'T', 'slack.pronouns': 'they/them' }, [], fakeRender)
    const saver = {
      list: () => list,
      setLocalName: vi.fn(),
      save: vi.fn(async () => ({ ok: true as const, account: list[0] })),
      saveSlack: vi.fn(async () => ({ ok: false as const, reason: 'rejected' as const, message: 'nope' }))
    }
    const out = await applyEdits(saver, plan)
    expect(saver.save).toHaveBeenCalledWith('a', { firstName: 'Ada', lastName: 'New', phone: '' })
    expect(saver.saveSlack).toHaveBeenCalledWith('a', { title: 'T', pronouns: 'they/them' })
    expect(saver.saveSlack).toHaveBeenCalledTimes(2)
    expect(out.find((o) => o.account === 'a')).toEqual({ account: 'a', email: 'a@example.com', local: 'saved', hca: 'saved', slack: 'failed: nope' })
    expect(out.find((o) => o.account === 'b')).toEqual({ account: 'b', email: 'b@example.com', local: 'saved' })
  })
})

describe('request checks', () => {
  const req = (headers: Record<string, string>) => ({ headers }) as never
  it('needs the key', () => {
    expect(hasKey(req({ authorization: 'Bearer k1' }), 'k1')).toBe(true)
    expect(hasKey(req({ authorization: 'bearer k1 ' }), 'k1')).toBe(true)
    expect(hasKey(req({ authorization: 'Bearer k2' }), 'k1')).toBe(false)
    expect(hasKey(req({}), 'k1')).toBe(false)
    expect(hasKey(req({ authorization: 'Bearer ' }), '')).toBe(false)
  })
  it('takes loopback hosts only, and nothing from a web page', () => {
    expect(fromLocalClient(req({ host: '127.0.0.1:5000' }), 5000)).toBe(true)
    expect(fromLocalClient(req({ host: 'localhost:5000' }), 5000)).toBe(true)
    expect(fromLocalClient(req({ host: 'evil.example:5000' }), 5000)).toBe(false)
    expect(fromLocalClient(req({ host: '127.0.0.1:5000', origin: 'https://evil.example' }), 5000)).toBe(false)
  })
})

async function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const s = createServer()
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as { port: number }).port
      s.close(() => resolve(port))
    })
  })
}

describe('MCP server', () => {
  let settings: McpSettings
  let locked: boolean
  let list: Account[]
  let service: InstanceType<typeof McpService>
  let root: string
  let deps: Omit<ToolDeps, 'approve'>
  const clients: InstanceType<typeof Client>[] = []

  beforeEach(async () => {
    settings = { enabled: false, port: await freePort(), key: '', approveTokens: true }
    locked = false
    root = tempDir()
    list = [
      account('a', { firstName: 'Ada', slack: { linked: true, session: true, id: 'UA', profile: { display_name: 'ada' }, fetchedAt: 'x' } }),
      account('b', { status: 'signed-out', tagIds: ['t1'] })
    ]
    const fakeAccounts = {
      list: () => list,
      tags: [{ id: 't1', name: 'Club', color: 'red' }],
      groups: [{ id: 'g1', name: 'Team' }],
      setLocalName: vi.fn((id: string, name: string) => (list = list.map((a) => (a.id === id ? { ...a, localName: name } : a)))),
      setPinned: vi.fn((ids: string[], pinned: boolean) => (list = list.map((a) => (ids.includes(a.id) ? { ...a, pinned } : a)))),
      setGroup: vi.fn((ids: string[], groupId: string | null) => (list = list.map((a) => (ids.includes(a.id) ? { ...a, groupId, pinned: false } : a)))),
      createTag: vi.fn(() => 't2'),
      submitEmailCode: vi.fn(async () => ({ ok: false as const, message: 'This sign-in has moved on' }))
    }
    deps = {
      accounts: fakeAccounts as never,
      slackFields: () => [],
      view: () => DEFAULT_VIEW,
      isLocked: () => locked,
      render: fakeRender,
      slackTokens: vi.fn(async () => ({ ok: true as const, tokens })),
      tokenFiles: new TokenFiles(60_000, root),
      showAccount: vi.fn(),
      launchSlack: vi.fn(async () => true),
      openDashboard: vi.fn(async () => true),
      signOutSlack: vi.fn(async () => undefined),
      remove: vi.fn(async () => ({ serverSignedOut: true, removed: true }))
    }
    service = new McpService({
      version: '1.0.0',
      settings: () => settings,
      saveSettings: (s) => (settings = s),
      deps,
      onChange: () => {},
      onApprovalRequest: () => {}
    })
    await service.setEnabled(true)
  })

  afterEach(async () => {
    for (const c of clients.splice(0)) await c.close().catch(() => {})
    await service.stop()
  })

  async function connect(key = settings.key, name = 'test-agent') {
    const client = new Client({ name, version: '1.0.0' })
    await client.connect(new StreamableHTTPClientTransport(new URL(service.status().url), { requestInit: { headers: { Authorization: `Bearer ${key}` } } }))
    clients.push(client)
    return client
  }
  const textOf = (r: unknown) => ((r as { content: { text: string }[] }).content[0]?.text ?? '')

  it('starts with a key, on loopback, and refuses requests without the key or from web pages', async () => {
    expect(settings.key).toMatch(/^[\w-]{43}$/)
    expect(service.status()).toMatchObject({ state: 'running', url: `http://127.0.0.1:${settings.port}/mcp` })
    const url = service.status().url
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })
    const post = (headers: Record<string, string>) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers }, body })
    expect((await post({})).status).toBe(401)
    expect((await post({ authorization: 'Bearer wrong' })).status).toBe(401)
    expect((await post({ authorization: `Bearer ${settings.key}`, origin: 'https://evil.example' })).status).toBe(403)
    await expect(connect('wrong')).rejects.toThrow()
  })

  it('lists tools and answers list_accounts', async () => {
    const client = await connect()
    const tools = (await client.listTools()).tools.map((t) => t.name)
    expect(tools).toEqual(
      expect.arrayContaining(['list_accounts', 'get_account', 'list_fields', 'update_accounts', 'organize_accounts', 'get_slack_tokens', 'remove_accounts', 'open_slack'])
    )
    const all = JSON.parse(textOf(await client.callTool({ name: 'list_accounts', arguments: {} })))
    expect(all.accounts.map((a: { email: string }) => a.email)).toEqual(['a@example.com', 'b@example.com'])
    expect(all.accounts.map((a: { slack: { id: string | null } }) => a.slack.id)).toEqual(['UA', null])
    const bySlackQuery = JSON.parse(textOf(await client.callTool({ name: 'list_accounts', arguments: { query: 'ua' } })))
    expect(bySlackQuery.accounts.map((a: { id: string }) => a.id)).toEqual(['a'])
    // A 1-char query like 'u' doesn't match every Slack ID starting with U.
    const shortQuery = JSON.parse(textOf(await client.callTool({ name: 'list_accounts', arguments: { query: 'u' } })))
    expect(shortQuery.accounts).toEqual([])
    const bySlackId = JSON.parse(textOf(await client.callTool({ name: 'get_account', arguments: { account: 'ua' } })))
    expect(bySlackId).toMatchObject({ id: 'a', email: 'a@example.com', slack: { id: 'UA' } })
    // Direct id/email match wins over Slack ID, stale IDs on unlinked accounts are ignored, and duplicate Slack IDs error.
    list.push(
      account('c', { slack: { linked: true, session: false, id: 'U0PREFIX9', profile: {} } }),
      account('d', { slack: { linked: false, session: false, id: 'U0STALE99', profile: {} } }),
      account('ua', { email: 'ua@example.com' })
    )
    expect(JSON.parse(textOf(await client.callTool({ name: 'list_accounts', arguments: { query: 'u0pre' } }))).accounts.map((x: { id: string }) => x.id)).toEqual(['c'])
    expect(JSON.parse(textOf(await client.callTool({ name: 'get_account', arguments: { account: 'ua' } }))).email).toBe('ua@example.com')
    expect(JSON.parse(textOf(await client.callTool({ name: 'get_account', arguments: { account: 'd' } }))).slack.id).toBeNull()
    expect((await client.callTool({ name: 'get_account', arguments: { account: 'U0STALE99' } })).isError).toBe(true)
    list.splice(-3, 3, account('c', { slack: { linked: true, session: false, id: 'UA', profile: {} } }))
    const ambiguous = await client.callTool({ name: 'get_account', arguments: { account: 'UA' } })
    expect(ambiguous.isError).toBe(true)
    expect(textOf(ambiguous)).toMatch(/More than one account has Slack ID/)
    list.pop()
    const tagged = JSON.parse(textOf(await client.callTool({ name: 'list_accounts', arguments: { tags: ['club'] } })))
    expect(tagged.accounts.map((a: { id: string }) => a.id)).toEqual(['b'])
    const missing = await client.callTool({ name: 'get_account', arguments: { account: 'nobody@example.com' } })
    expect(missing.isError).toBe(true)
    expect(service.status().recent[0]).toMatchObject({ client: 'test-agent', tool: 'get_account', ok: false })
  })

  it('opens Slack for a signed-out account only while it has a Slack session', async () => {
    const client = await connect()
    const openSlack = () => client.callTool({ name: 'open_slack', arguments: { account: 'b' } })
    const refused = await openSlack()
    expect(refused.isError).toBe(true)
    expect(textOf(refused)).toMatch(/signed out of Hack Club and Slack/)
    expect(deps.launchSlack).not.toHaveBeenCalled()
    list = list.map((a) => (a.id === 'b' ? { ...a, slack: { ...a.slack, session: true } } : a))
    expect((await openSlack()).isError).toBeFalsy()
    expect(deps.launchSlack).toHaveBeenCalledWith('b')
    // The session turned out to be gone: it doesn't claim to have opened.
    vi.mocked(deps.launchSlack).mockResolvedValueOnce(false)
    const gone = await openSlack()
    expect(gone.isError).toBe(true)
    expect(textOf(gone)).toMatch(/didn’t open/)
  })

  it('previews and saves update_accounts', async () => {
    const client = await connect()
    const preview = await client.callTool({ name: 'update_accounts', arguments: { accounts: ['a'], set: { local: 'Mine' }, preview: true } })
    expect(JSON.parse(textOf(preview)).saved).toMatch(/Preview/)
    expect(list[0].localName).toBe('')
    await client.callTool({ name: 'update_accounts', arguments: { accounts: ['a@example.com'], set: { local: 'Mine' } } })
    expect(list[0].localName).toBe('Mine')
  })

  it('pins after grouping, refuses duplicate tags and reports code results', async () => {
    const client = await connect()
    await client.callTool({ name: 'organize_accounts', arguments: { accounts: ['a'], group: 'team', pinned: true } })
    expect(list[0]).toMatchObject({ groupId: 'g1', pinned: true })
    const dupe = await client.callTool({ name: 'manage_tags', arguments: { action: 'create', name: 'club' } })
    expect(dupe.isError).toBe(true)
    expect(textOf(dupe)).toMatch(/already a tag/)
    const code = await client.callTool({ name: 'submit_sign_in_code', arguments: { account: 'a', code: '123456', kind: 'email' } })
    expect(code.isError).toBe(true)
    expect(textOf(code)).toBe('This sign-in has moved on')
  })

  it('stops asking when the agent gives up', async () => {
    const client = await connect()
    const abort = new AbortController()
    const call = client.callTool({ name: 'get_slack_tokens', arguments: { account: 'a' } }, undefined, { signal: abort.signal })
    await vi.waitFor(() => expect(service.approvals.list()).toHaveLength(1))
    abort.abort()
    await expect(call).rejects.toThrow()
    await vi.waitFor(() => expect(service.approvals.list()).toEqual([]))
    expect(deps.slackTokens).not.toHaveBeenCalled()
  })

  it('fails every tool while HAM is locked', async () => {
    const client = await connect()
    locked = true
    const r = await client.callTool({ name: 'list_accounts', arguments: {} })
    expect(r.isError).toBe(true)
    expect(textOf(r)).toMatch(/locked/)
  })

  it('asks before writing Slack tokens to a file, and never returns them', async () => {
    const client = await connect(settings.key, 'Claude Code')
    const call = client.callTool({ name: 'get_slack_tokens', arguments: { account: 'a@example.com' } })
    await vi.waitFor(() => expect(service.approvals.list()).toHaveLength(1))
    const [req] = service.approvals.list()
    expect(req).toMatchObject({ client: 'Claude Code', email: 'a@example.com' })
    expect(req.reason).toBeUndefined()
    service.approvals.settle(req.id, 'approved')
    const r = await call
    const body = textOf(r)
    expect(r.isError).toBeFalsy()
    expect(body).not.toContain('xoxc-team')
    expect(body).not.toContain('xoxd-abc')
    expect(body).toMatch(/Don’t read/)
    const path = (r.structuredContent as { path: string }).path
    expect(path.startsWith(root)).toBe(true)
    expect(readFileSync(path, 'utf8')).toContain('SLACK_TEAM_XOXC="xoxc-team"')
  })

  it.each([
    ['  Summarize the project channel.  ', 'Summarize the project channel.'],
    ['  \n ', undefined]
  ])('shows the agent’s reason only on the pending request (%j)', async (reason, expected) => {
    const client = await connect()
    const call = client.callTool({ name: 'get_slack_tokens', arguments: { account: 'a', reason } })
    await vi.waitFor(() => expect(service.approvals.list()).toHaveLength(1))
    const [req] = service.approvals.list()
    expect(req.reason).toBe(expected)
    service.approvals.settle(req.id, 'denied')
    await call
    expect(service.status().recent[0].detail).toBe('The person said no in HAM.')
  })

  it('rejects reasons over 500 characters before prompting', async () => {
    const client = await connect()
    const result = await client.callTool({ name: 'get_slack_tokens', arguments: { account: 'a', reason: 'a'.repeat(501) } })
    expect(result.isError).toBe(true)
    expect(textOf(result)).toContain('500')
    expect(service.approvals.list()).toEqual([])
  })

  it('reports a denied request, and skips asking when that’s turned off', async () => {
    const client = await connect()
    const call = client.callTool({ name: 'get_slack_tokens', arguments: { account: 'a' } })
    await vi.waitFor(() => expect(service.approvals.list()).toHaveLength(1))
    service.approvals.settle(service.approvals.list()[0].id, 'denied')
    const denied = await call
    expect(denied.isError).toBe(true)
    expect(textOf(denied)).toMatch(/said no/)
    expect(deps.slackTokens).not.toHaveBeenCalled()

    service.setApproveTokens(false)
    const r = await client.callTool({ name: 'get_slack_tokens', arguments: { account: 'a' } })
    expect(r.isError).toBeFalsy()
    expect(service.approvals.list()).toEqual([])
  })

  it('stops when turned off and reports a port in use', async () => {
    await service.setEnabled(false)
    expect(service.status().state).toBe('off')
    const blocker = createServer().listen(settings.port, '127.0.0.1')
    await new Promise((r) => blocker.once('listening', r))
    try {
      await service.setEnabled(true)
      expect(service.status()).toMatchObject({ state: 'error', error: `Port ${settings.port} is in use` })
    } finally {
      blocker.close()
    }
  })
})
