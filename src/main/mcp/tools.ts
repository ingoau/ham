// The MCP server's tools: what agents can see and do in HAM. Every tool works
// without asking, except get_slack_tokens, which asks in HAM first (unless that's
// turned off in Settings) and writes the tokens to a temp file instead of
// returning them.
import { writeFile } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { RequestHandlerExtra } from '@modelcontextprotocol/sdk/shared/protocol.js'
import type { CallToolResult, ServerNotification, ServerRequest } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { allFields, fieldValue, templatePath } from '@shared/fields'
import { matchesFilter, viewFilter } from '@shared/filter'
import { MCP_TOKEN_FILE_MINUTES, NO_TAGS, STATUS_FILTERS, TAG_COLORS, canOpenSlack, slackIdOf, type Account, type AccountGroup, type AccountTag, type SlackFieldDef, type SlackTokensResult, type StatusFilter, type TagColor, type ViewSettings } from '@shared/types'
import { buildExport } from '../account-export'
import type { AccountService } from '../accounts'
import type { ApprovalAnswer } from './approvals'
import { EditError, applyEdits, planEdits } from './edits'
import type { TemplateJob, TemplateResult } from './template-window'
import type { TokenFiles } from './token-files'

export interface ToolDeps {
  accounts: AccountService
  slackFields(): SlackFieldDef[]
  view(): ViewSettings
  isLocked(): boolean
  render(jobs: TemplateJob[]): Promise<TemplateResult[]>
  /** Ask in HAM (or 'skipped' with approval turned off). `signal`: the agent gave up. */
  approve(client: string, account: Account, signal?: AbortSignal, reason?: string): Promise<ApprovalAnswer | 'skipped'>
  slackTokens(id: string): Promise<SlackTokensResult>
  tokenFiles: TokenFiles
  /** Open HAM's window on an account. */
  showAccount(id: string): void
  /** The window-only actions, as HAM's own UI runs them. */
  launchSlack(id: string): Promise<boolean>
  openDashboard(id: string): Promise<boolean>
  signOutSlack(id: string): Promise<void>
  remove(id: string): Promise<{ serverSignedOut: boolean; removed: boolean }>
}

export interface ToolCall {
  tool: string
  detail: string
  ok: boolean
}

class ToolError extends Error {}

type Extra = RequestHandlerExtra<ServerRequest, ServerNotification>

const text = (value: unknown): CallToolResult => ({
  content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }]
})
const failure = (message: string): CallToolResult => ({ content: [{ type: 'text', text: message }], isError: true })

const accountRef = z.string().describe('An account id, email address or Slack user ID')
const accountRefs = z.array(accountRef).min(1).max(1000).describe('Account ids, email addresses or Slack user IDs')

export function displayName(a: Account): string {
  return a.localName || a.slack.profile.display_name || a.slack.profile.real_name || `${a.firstName} ${a.lastName}`.trim() || a.email
}

export function registerTools(server: McpServer, deps: ToolDeps, client: () => string, record: (call: ToolCall) => void) {
  const { accounts } = deps

  const find = (ref: string): Account => {
    const list = accounts.list()
    const needle = ref.trim().toLowerCase()
    const direct = list.find((x) => x.id === ref) ?? list.find((x) => x.email.toLowerCase() === needle)
    if (direct) return direct
    if (needle) {
      const bySlack = list.filter((x) => slackIdOf(x)?.toLowerCase() === needle)
      if (bySlack.length > 1) throw new ToolError(`More than one account has Slack ID "${ref}". Use its id or email (list_accounts).`)
      if (bySlack.length === 1) return bySlack[0]
    }
    throw new ToolError(`No account "${ref}". list_accounts lists them.`)
  }
  const findAll = (refs: string[]): Account[] => {
    const seen = new Set<string>()
    return refs.map(find).filter((a) => !seen.has(a.id) && (seen.add(a.id), true))
  }
  /** By id, else by name (ignoring case). Two with that name: ask for the id. */
  const byIdOrName = <T extends { id: string; name: string }>(list: T[], ref: string, what: 'tag' | 'group'): T => {
    const exact = list.find((x) => x.id === ref)
    if (exact) return exact
    const named = list.filter((x) => x.name.toLowerCase() === ref.trim().toLowerCase())
    if (named.length > 1) throw new ToolError(`More than one ${what} is called "${ref}". Use its id (list_${what}s).`)
    if (!named.length) throw new ToolError(`No ${what} "${ref}". list_${what}s lists them.`)
    return named[0]
  }
  const findTag = (ref: string): AccountTag => byIdOrName(accounts.tags, ref, 'tag')
  const findGroup = (ref: string): AccountGroup => byIdOrName(accounts.groups, ref, 'group')
  /** Refuse a name another tag or group already has: agents that retry would make duplicates. */
  const nameFree = (list: { id: string; name: string }[], name: string, what: string, except?: string) => {
    if (list.some((x) => x.id !== except && x.name.toLowerCase() === name.trim().toLowerCase())) throw new ToolError(`There’s already a ${what} called "${name.trim()}"`)
  }
  const emails = (list: Account[]) => (list.length <= 3 ? list.map((a) => a.email).join(', ') : `${list.length} accounts`)

  const summary = (a: Account) => ({
    id: a.id,
    email: a.email,
    name: displayName(a),
    local_name: a.localName,
    status: a.status,
    hca: { first: a.firstName, last: a.lastName },
    slack: { id: slackIdOf(a) ?? null, on_slack: a.slack.linked, signed_in: a.slack.session, display_name: a.slack.profile.display_name ?? '' },
    tags: a.tagIds.map((id) => accounts.tags.find((t) => t.id === id)?.name).filter(Boolean),
    group: accounts.groups.find((g) => g.id === a.groupId)?.name ?? null,
    pinned: a.pinned
  })

  const detail = (a: Account) => {
    const fields: Record<string, string> = {}
    for (const f of allFields(deps.slackFields())) fields[templatePath(f)] = fieldValue(a, f)
    return {
      ...summary(a),
      fields,
      hca: { first: a.firstName, last: a.lastName, phone: a.phone, has_legal_name: a.hasLegalName },
      session_expires: a.expiresAt,
      added: a.addedAt,
      sign_in: a.pending ? { step: a.status, message: a.pending.message ?? null } : null,
      slack: {
        id: slackIdOf(a) ?? null,
        on_slack: a.slack.linked,
        signed_in: a.slack.session,
        profile_read: a.slack.fetchedAt ?? null,
        people: a.slack.users ?? {}
      }
    }
  }

  /** Register a tool whose handler throws ToolError for answers the agent should see. */
  function tool<Shape extends z.ZodRawShape>(
    name: string,
    config: { title: string; description: string; input: Shape; readOnly?: boolean; destructive?: boolean },
    run: (args: z.infer<z.ZodObject<Shape>>, extra: Extra) => Promise<{ result: CallToolResult; detail: string }>
  ) {
    server.registerTool(
      name,
      {
        title: config.title,
        description: config.description,
        inputSchema: config.input,
        annotations: { readOnlyHint: !!config.readOnly, destructiveHint: !!config.destructive, openWorldHint: false }
      },
      // The SDK's own types for this callback are too deep for TypeScript to check here.
      (async (args: z.infer<z.ZodObject<Shape>>, extra: Extra): Promise<CallToolResult> => {
        if (deps.isLocked()) {
          record({ tool: name, detail: 'HAM is locked', ok: false })
          return failure('HAM is locked. Ask the person to unlock HAM, then try again.')
        }
        try {
          const { result, detail } = await run(args, extra)
          record({ tool: name, detail, ok: !result.isError })
          return result
        } catch (err) {
          const message = err instanceof ToolError || err instanceof EditError ? err.message : `Something went wrong: ${(err as Error).message}`
          record({ tool: name, detail: message, ok: false })
          return failure(message)
        }
      }) as never
    )
  }

  // ── Reading ────────────────────────────────────────────────────────────────

  tool(
    'list_accounts',
    {
      title: 'List accounts',
      description:
        'The accounts in HAM, with id, email, name, status, Hack Club and Slack basics (including slack.id), tags, group and pin. Everything is optional and narrows the list. Status is one of: signed-in, signed-out, adding, attention (or the attention parts needs2fa, passkey, no-account, failed).',
      readOnly: true,
      input: {
        query: z.string().optional().describe('Text to find in the email, names, local name or Slack user ID'),
        view: z.string().optional().describe('A view id from list_views ("all", "attention" or a saved view)'),
        tags: z.array(z.string()).optional().describe('Tag names or ids; "none" for untagged accounts'),
        tag_mode: z.enum(['any', 'all']).optional().describe('With several tags: accounts with any of them (default) or all of them'),
        group: z.string().optional().describe('A group name or id, or "none" for ungrouped accounts'),
        status: z.array(z.enum(STATUS_FILTERS as unknown as [StatusFilter, ...StatusFilter[]])).optional()
      }
    },
    async (args) => {
      let list = accounts.list()
      const known = new Set(accounts.tags.map((t) => t.id))
      if (args.view) {
        const filter = viewFilter(deps.view(), args.view)
        if (!filter) throw new ToolError(`No view "${args.view}". list_views lists them.`)
        list = list.filter((a) => matchesFilter(a, filter, known))
      }
      if (args.tags?.length || args.status?.length) {
        const tags = (args.tags ?? []).map((t) => (t.toLowerCase() === NO_TAGS ? NO_TAGS : findTag(t).id))
        list = list.filter((a) => matchesFilter(a, { tags, tagMode: args.tag_mode ?? 'any', status: args.status ?? [] }, known))
      }
      if (args.group) {
        const id = args.group.toLowerCase() === 'none' ? null : findGroup(args.group).id
        list = list.filter((a) => a.groupId === id)
      }
      const q = args.query?.trim().toLowerCase()
      if (q) {
        list = list.filter((a) => {
          const slackId = slackIdOf(a)?.toLowerCase()
          return (
            [a.email, a.localName, a.firstName, a.lastName, `${a.firstName} ${a.lastName}`, a.slack.profile.display_name, a.slack.profile.real_name].some((v) =>
              v?.toLowerCase().includes(q)
            ) || (!!slackId && (slackId === q || (q.length >= 3 && slackId.startsWith(q))))
          )
        })
      }
      return { result: text({ count: list.length, accounts: list.map(summary) }), detail: `${list.length} accounts` }
    }
  )

  tool(
    'get_account',
    {
      title: 'Get an account',
      description:
        'Everything HAM knows about one account. `fields` holds every editable field by the path update_accounts takes (local, hca.first, slack.display_name, slack.fields.<key> and so on). Slack fields are blank until the Slack profile has been read (slack.profile_read).',
      readOnly: true,
      input: { account: accountRef }
    },
    async ({ account }) => {
      const a = find(account)
      return { result: text(detail(a)), detail: a.email }
    }
  )

  tool(
    'list_fields',
    {
      title: 'List fields',
      description:
        'Every field update_accounts can set, by path: the local name (HAM only), Hack Club Auth (hca.*), the standard Slack profile (slack.*) and the workspace’s own Slack fields (slack.fields.*, known after any account’s Slack profile has been read). Templates see the same paths under `account`, plus account.email and account.slack.id.',
      readOnly: true,
      input: {}
    },
    async () => {
      const fields = allFields(deps.slackFields()).map((f) => ({
        path: templatePath(f),
        name: f.name,
        group: f.group,
        kind: f.kind,
        required: !!f.required,
        editable: !f.locked,
        hint: f.hint ?? null
      }))
      return { result: text(fields), detail: `${fields.length} fields` }
    }
  )

  tool(
    'list_tags',
    { title: 'List tags', description: 'The tags, in order, with how many accounts have each.', readOnly: true, input: {} },
    async () => {
      const list = accounts.list()
      const tags = accounts.tags.map((t) => ({ ...t, accounts: list.filter((a) => a.tagIds.includes(t.id)).length }))
      return { result: text(tags), detail: `${tags.length} tags` }
    }
  )

  tool(
    'list_groups',
    { title: 'List groups', description: 'The groups, in order, with how many accounts are in each.', readOnly: true, input: {} },
    async () => {
      const list = accounts.list()
      const groups = accounts.groups.map((g) => ({ ...g, accounts: list.filter((a) => a.groupId === g.id).length }))
      return { result: text(groups), detail: `${groups.length} groups` }
    }
  )

  tool(
    'list_views',
    {
      title: 'List views',
      description: 'The built-in views (all, attention) and the saved views, with each one’s filter. Pass an id to list_accounts as `view`.',
      readOnly: true,
      input: {}
    },
    async () => {
      const tagName = (id: string) => (id === NO_TAGS ? 'none' : (accounts.tags.find((t) => t.id === id)?.name ?? null))
      const views = [
        { id: 'all', name: 'All accounts', builtin: true },
        { id: 'attention', name: 'Needs attention', builtin: true },
        ...deps.view().savedViews.map((s) => ({ id: s.id, name: s.name, builtin: false }))
      ].map((v) => {
        const f = viewFilter(deps.view(), v.id)!
        return { ...v, filter: { tags: f.tags.map(tagName).filter(Boolean), tag_mode: f.tagMode, status: f.status } }
      })
      return { result: text(views), detail: `${views.length} views` }
    }
  )

  // ── Editing ────────────────────────────────────────────────────────────────

  tool(
    'update_accounts',
    {
      title: 'Update accounts',
      description: [
        'Set fields on one or more accounts. `set` maps field paths (from list_fields or get_account: local, hca.first, hca.last, hca.phone, slack.display_name, slack.fields.<key> …) to values.',
        'Each value is a Jinja (Nunjucks) template, rendered per account: plain text sets the same value everywhere. Templates see `account` (local, email, hca.first/last/phone, slack.<field>, slack.id, slack.fields.<key>), `index` and `total` (the account’s place among those that can take the field, from 1) and `current` (the field’s value now). Example: "{{ account.hca.first | lower }}-alt{{ index }}".',
        'local is kept in HAM only. hca.* saves to Hack Club Auth and needs the account signed in. slack.* saves to Slack and needs a Slack sign-in and a read profile.',
        'With preview: true nothing is saved and each row shows before → after. If any value is invalid or a template fails, nothing is saved. Accounts that can’t take a field are skipped and the rest are saved. Slack’s status_expiration is an ISO time; tz an IANA timezone; dates YYYY-MM-DD.'
      ].join('\n\n'),
      input: {
        accounts: accountRefs,
        set: z.record(z.string(), z.string()).describe('Field path → value (a Jinja template)'),
        preview: z.boolean().optional().describe('Show the changes without saving them')
      }
    },
    async (args) => {
      const targets = findAll(args.accounts)
      const plan = await planEdits(targets, args.set, deps.slackFields(), deps.render)
      const counts = { change: 0, same: 0, skip: 0, invalid: 0 }
      for (const r of plan.rows) counts[r.status]++
      const what = `${Object.keys(args.set).join(', ')} on ${emails(targets)}`
      if (args.preview || counts.invalid || !plan.changes.length) {
        const saved = args.preview ? 'Preview: nothing saved.' : counts.invalid ? 'Nothing saved: fix the invalid values first.' : 'Nothing to change.'
        return {
          result: text({ saved, counts, template_errors: plan.templateErrors, rows: plan.rows }),
          detail: `${args.preview ? 'Preview ' : ''}${what}`
        }
      }
      const outcomes = await applyEdits(accounts, plan)
      const failed = outcomes.filter((o) => (o.hca && o.hca !== 'saved') || (o.slack && o.slack !== 'saved'))
      return {
        result: {
          ...text({ counts, saved: outcomes, skipped: plan.rows.filter((r) => r.status === 'skip') }),
          isError: failed.length === outcomes.length && outcomes.length > 0
        },
        detail: what
      }
    }
  )

  tool(
    'organize_accounts',
    {
      title: 'Organize accounts',
      description:
        'Pin, group, tag and order accounts (HAM only; nothing leaves this computer). Every option is optional. group: a group name or id, or null for none; moving accounts into or out of a group unpins them, unless pinned is given too. Tags by name or id; they must exist (manage_tags makes them). position moves the accounts, in the order given, to the top or bottom of the manual order (what HAM shows when the list is sorted by Manual).',
      input: {
        accounts: accountRefs,
        pinned: z.boolean().optional(),
        group: z.string().nullable().optional(),
        add_tags: z.array(z.string()).optional(),
        remove_tags: z.array(z.string()).optional(),
        position: z.enum(['top', 'bottom']).optional()
      }
    },
    async (args) => {
      const list = findAll(args.accounts)
      const ids = list.map((a) => a.id)
      const add = (args.add_tags ?? []).map(findTag)
      const remove = (args.remove_tags ?? []).map(findTag)
      const group = args.group === undefined ? undefined : args.group === null ? null : findGroup(args.group).id
      // Grouping unpins, so the group goes first and an explicit pin wins.
      if (group !== undefined) accounts.setGroup(ids, group)
      if (args.pinned !== undefined) accounts.setPinned(ids, args.pinned)
      for (const t of add) accounts.setTag(ids, t.id, true)
      for (const t of remove) accounts.setTag(ids, t.id, false)
      if (args.position) {
        const rest = accounts.list().map((a) => a.id).filter((id) => !ids.includes(id))
        accounts.reorder(args.position === 'top' ? [...ids, ...rest] : [...rest, ...ids])
      }
      return { result: text({ updated: list.map(summary) }), detail: emails(list) }
    }
  )

  tool(
    'manage_tags',
    {
      title: 'Manage tags',
      description: `Create, rename, recolour or delete a tag (HAM only). create takes name, optional color and optional accounts to tag. rename takes tag and name; recolor takes tag and color; delete takes tag (accounts just lose it). Colors: ${TAG_COLORS.join(', ')}.`,
      input: {
        action: z.enum(['create', 'rename', 'recolor', 'delete']),
        tag: z.string().optional().describe('The tag’s name or id (not for create)'),
        name: z.string().optional(),
        color: z.enum(TAG_COLORS as unknown as [TagColor, ...TagColor[]]).optional(),
        accounts: z.array(accountRef).optional().describe('create only: accounts to tag')
      }
    },
    async (args) => {
      if (args.action === 'create') {
        if (!args.name?.trim()) throw new ToolError('create needs a name')
        nameFree(accounts.tags, args.name, 'tag')
        const ids = findAll(args.accounts ?? []).map((a) => a.id)
        const id = accounts.createTag(args.name, args.color ?? 'gray', ids)
        if (!id) throw new ToolError('Couldn’t make that tag')
        return { result: text(accounts.tags.find((t) => t.id === id)), detail: `create ${args.name}` }
      }
      if (!args.tag) throw new ToolError(`${args.action} needs a tag`)
      const tag = findTag(args.tag)
      if (args.action === 'delete') accounts.deleteTag(tag.id)
      else if (args.action === 'rename') {
        if (!args.name?.trim()) throw new ToolError('rename needs a name')
        nameFree(accounts.tags, args.name, 'tag', tag.id)
        accounts.updateTag(tag.id, { name: args.name })
      } else {
        if (!args.color) throw new ToolError('recolor needs a color')
        accounts.updateTag(tag.id, { color: args.color })
      }
      return { result: text(args.action === 'delete' ? `Deleted ${tag.name}` : accounts.tags.find((t) => t.id === tag.id)), detail: `${args.action} ${tag.name}` }
    }
  )

  tool(
    'manage_groups',
    {
      title: 'Manage groups',
      description:
        'Create, rename or delete a group (HAM only). An account is in at most one group. create takes name and optional accounts to move in; rename takes group and name; delete takes group (its accounts become ungrouped).',
      input: {
        action: z.enum(['create', 'rename', 'delete']),
        group: z.string().optional().describe('The group’s name or id (not for create)'),
        name: z.string().optional(),
        accounts: z.array(accountRef).optional().describe('create only: accounts to move into it')
      }
    },
    async (args) => {
      if (args.action === 'create') {
        if (!args.name?.trim()) throw new ToolError('create needs a name')
        nameFree(accounts.groups, args.name, 'group')
        const id = accounts.createGroup(args.name, findAll(args.accounts ?? []).map((a) => a.id))
        if (!id) throw new ToolError('Couldn’t make that group')
        return { result: text(accounts.groups.find((g) => g.id === id)), detail: `create ${args.name}` }
      }
      if (!args.group) throw new ToolError(`${args.action} needs a group`)
      const group = findGroup(args.group)
      if (args.action === 'delete') accounts.deleteGroup(group.id)
      else {
        if (!args.name?.trim()) throw new ToolError('rename needs a name')
        nameFree(accounts.groups, args.name, 'group', group.id)
        accounts.renameGroup(group.id, args.name)
      }
      return { result: text(args.action === 'delete' ? `Deleted ${group.name}` : accounts.groups.find((g) => g.id === group.id)), detail: `${args.action} ${group.name}` }
    }
  )

  // ── Accounts and sessions ──────────────────────────────────────────────────

  tool(
    'add_accounts',
    {
      title: 'Add accounts',
      description:
        'Add Hack Club accounts by email. Each is queued to sign in (HAM keeps to Hack Club Auth’s rate limits). A linked inbox fills in emailed codes; otherwise, or for authenticator codes, use submit_sign_in_code. Check progress with list_accounts or get_account.',
      input: { emails: z.array(z.string()).min(1).max(500) }
    },
    async ({ emails: list }) => {
      const r = accounts.add(list)
      const byId = (ids: string[]) => ids.map((id) => accounts.list().find((a) => a.id === id)).filter((a): a is Account => !!a).map((a) => ({ id: a.id, email: a.email, status: a.status }))
      return { result: text({ added: byId(r.added), already_in_ham: byId(r.existing) }), detail: `${list.length} emails` }
    }
  )

  tool(
    'submit_sign_in_code',
    {
      title: 'Submit a sign-in code',
      description:
        'Finish a sign-in that’s waiting for a code: kind "email" for the code Hack Club emailed (status waiting), "totp" for an authenticator code or "backup" for a backup code (status needs2fa).',
      input: { account: accountRef, code: z.string().min(1).max(64), kind: z.enum(['email', 'totp', 'backup']) }
    },
    async ({ account, code, kind }) => {
      const a = find(account)
      const r = kind === 'email' ? await accounts.submitEmailCode(a.id, code) : await accounts.submitSecondFactor(a.id, kind, code)
      if (!r.ok) throw new ToolError(r.message)
      return { result: text(`Checked. get_account shows where the sign-in is now (${a.email}).`), detail: `${kind} code for ${a.email}` }
    }
  )

  tool(
    'sign_in_again',
    {
      title: 'Sign in again',
      description: 'Queue signed-out accounts (or ones that need attention) to sign in to Hack Club again.',
      input: { accounts: accountRefs }
    },
    async (args) => {
      const list = findAll(args.accounts)
      accounts.signInAgain(list.map((a) => a.id))
      return { result: text(`Queued ${list.length} ${list.length === 1 ? 'account' : 'accounts'}.`), detail: emails(list) }
    }
  )

  tool(
    'refresh_account',
    {
      title: 'Refresh an account',
      description: 'Read the account’s Hack Club profile, session and Slack profile again, then return it.',
      input: { account: accountRef }
    },
    async ({ account }) => {
      const a = find(account)
      const r = await accounts.refresh(a.id)
      if (!r.ok) return { result: failure(r.message || (r.reason === 'signed-out' ? `${a.email} is signed out of Hack Club` : 'Couldn’t refresh')), detail: a.email }
      return { result: text(detail(r.account)), detail: a.email }
    }
  )

  tool(
    'slack_sign_in',
    {
      title: 'Sign in to Slack',
      description:
        'Sign accounts in to Hack Club Slack in the background (in hidden windows, through Hack Club Auth), so their Slack profiles can be read and edited. The accounts must be signed in to Hack Club. For an account that isn’t on Slack yet (slack.on_slack not true), this makes its Slack account.',
      input: { accounts: accountRefs }
    },
    async (args) => {
      const list = findAll(args.accounts)
      const results = await Promise.all(list.map(async (a) => ({ account: a.id, email: a.email, result: await accounts.signInSlack(a.id) })))
      return { result: text(results), detail: emails(list) }
    }
  )

  tool(
    'sign_out_slack',
    {
      title: 'Sign out of Slack',
      description: 'Sign accounts out of Slack in HAM. They stay signed in to Hack Club, and automatic Slack sign-in leaves them alone until Slack is opened again.',
      destructive: true,
      input: { accounts: accountRefs }
    },
    async (args) => {
      const list = findAll(args.accounts)
      for (const a of list) await deps.signOutSlack(a.id)
      return { result: text(`Signed ${list.length} ${list.length === 1 ? 'account' : 'accounts'} out of Slack.`), detail: emails(list) }
    }
  )

  tool(
    'remove_accounts',
    {
      title: 'Sign out and remove accounts',
      description:
        'Sign accounts out of Hack Club and remove them from HAM, with their local name, tags and Slack session. An account part-way through signing in is only stopped (back to signed out).',
      destructive: true,
      input: { accounts: accountRefs }
    },
    async (args) => {
      const list = findAll(args.accounts)
      const results = []
      for (const a of list) {
        const r = await deps.remove(a.id)
        results.push({ email: a.email, removed: r.removed, signed_out_on_server: r.serverSignedOut })
      }
      return { result: text(results), detail: emails(list) }
    }
  )

  tool(
    'export_accounts',
    {
      title: 'Export accounts',
      description:
        'Write the account list to a JSON file HAM can import: emails, local names, groups, tags, pins and order, plus the sort and filter. No sessions or tokens. All accounts unless some are given. Overwrites the file.',
      input: { path: z.string().describe('An absolute path for the .json file'), accounts: z.array(accountRef).min(1).optional() }
    },
    async (args) => {
      if (!isAbsolute(args.path)) throw new ToolError('Give an absolute path')
      const ids = args.accounts ? findAll(args.accounts).map((a) => a.id) : null
      const file = buildExport({ accounts: accounts.list(), groups: accounts.groups, tags: accounts.tags, view: deps.view() }, ids)
      await writeFile(args.path, `${JSON.stringify(file, null, 2)}\n`)
      return { result: text(`Exported ${file.accounts.length} accounts to ${args.path}`), detail: args.path }
    }
  )

  // ── Windows in HAM ─────────────────────────────────────────────────────────

  tool(
    'open_account',
    { title: 'Show an account in HAM', description: 'Bring HAM’s window forward with the account open in its panel, for the person to look at.', input: { account: accountRef } },
    async ({ account }) => {
      const a = find(account)
      deps.showAccount(a.id)
      return { result: text(`Showing ${a.email} in HAM.`), detail: a.email }
    }
  )

  tool(
    'open_slack',
    {
      title: 'Open Slack for an account',
      description: 'Open Hack Club Slack in its own HAM window, signed in as the account, for the person to use. You can’t see or control the window.',
      input: { account: accountRef }
    },
    async ({ account }) => {
      const a = find(account)
      if (!canOpenSlack(a)) throw new ToolError(`${a.email} is signed out of Hack Club and Slack. Sign it in first.`)
      if (!(await deps.launchSlack(a.id))) throw new ToolError(`Slack didn’t open for ${a.email}. Sign it in to Hack Club again first.`)
      return { result: text(`Opened Slack for ${a.email}.`), detail: a.email }
    }
  )

  tool(
    'open_dashboard',
    {
      title: 'Open Hack Club Auth for an account',
      description: 'Open the account’s Hack Club Auth dashboard in its own HAM window, for the person to use. You can’t see or control the window.',
      input: { account: accountRef }
    },
    async ({ account }) => {
      const a = find(account)
      if (a.status !== 'signed-in') throw new ToolError(`${a.email} is signed out of Hack Club. Sign it in first.`)
      if (!(await deps.openDashboard(a.id))) throw new ToolError('HAM’s window is closed. Open HAM first.')
      return { result: text(`Opened Hack Club Auth for ${a.email}.`), detail: a.email }
    }
  )

  // ── Slack tokens ───────────────────────────────────────────────────────────

  const envFormat =
    'The file is a .env file: one KEY="value" line per token, values double-quoted with \\ and " backslash-escaped. Keys: SLACK_XOXD (the `d` cookie, URL-encoded as Slack set it), SLACK_TEAM_XOXC (the Hack Club workspace token) and SLACK_ENTERPRISE_XOXC (the Enterprise Grid token); a key is left out if Slack didn’t give that token. The names match hc-slack-auth.'
  const dontRead =
    'Don’t read, print, cat, grep or otherwise open the file yourself, and don’t paste the tokens into anything: that would put them in your context and logs. Hand the path to the program that needs them (dotenv, `set -a; . <path>; set +a`, or `cat <path> >> project/.env` without showing the output).'

  tool(
    'get_slack_tokens',
    {
      title: 'Get Slack tokens',
      description: [
        'Sign the account in to Slack afresh and write its web client tokens (xoxd cookie, workspace and enterprise xoxc) to a new private temp file, then return the file’s path. The tokens themselves are never returned.',
        'HAM usually asks the person first (and may need their app lock password), so this can wait up to two minutes; if they say no, you get an error.',
        `The file is deleted after ${MCP_TOKEN_FILE_MINUTES} minutes, or when HAM quits: load or copy it before then.`,
        envFormat,
        dontRead
      ].join('\n\n'),
      input: {
        account: accountRef,
        reason: z.string().trim().max(500).optional().describe('Briefly explain why you need Slack tokens. HAM shows this to the person deciding whether to approve the request.')
      }
    },
    async ({ account, reason }, extra) => {
      const a = find(account)
      if (a.status !== 'signed-in') throw new ToolError(`${a.email} is signed out of Hack Club. Sign it in first (sign_in_again).`)
      if (a.slack.linked === false && !a.slack.session) throw new ToolError(`${a.email} isn’t on Slack yet. Open Slack for it (open_slack) to join.`)
      // While the person decides, tell clients that asked for progress, so their request doesn't time out.
      const progressToken = extra._meta?.progressToken
      let beats = 0
      const heartbeat =
        progressToken === undefined
          ? null
          : setInterval(() => {
              beats++
              void extra.sendNotification({ method: 'notifications/progress', params: { progressToken, progress: beats, message: 'Waiting for an answer in HAM' } }).catch(() => {})
            }, 10_000)
      let answer: Awaited<ReturnType<ToolDeps['approve']>>
      try {
        answer = await deps.approve(client(), a, extra.signal, reason || undefined)
      } finally {
        if (heartbeat) clearInterval(heartbeat)
      }
      if (extra.signal.aborted) throw new ToolError('The request was cancelled.')
      if (answer === 'denied') throw new ToolError('The person said no in HAM.')
      if (answer === 'timeout') throw new ToolError('Nobody answered in HAM in time. Ask the person to watch for HAM’s prompt, then try again.')
      if (answer === 'cancelled') throw new ToolError('HAM locked or stopped before the request was answered.')
      const r = await deps.slackTokens(a.id)
      if (!r.ok) throw new ToolError(r.message)
      if (deps.isLocked()) throw new ToolError('HAM locked before the tokens were written.')
      // Nobody is waiting for them: don't leave a file behind.
      if (extra.signal.aborted) throw new ToolError('The request was cancelled.')
      const file = deps.tokenFiles.write(r.tokens)
      const expires = new Date(file.expiresAt).toISOString()
      const body = [
        `Wrote Slack tokens for ${a.email} to:`,
        file.path,
        `Keys: ${file.keys.join(', ')}. Slack user ${r.tokens.userId}${r.tokens.team ? `, workspace ${r.tokens.team.id}` : ''}${r.tokens.enterprise ? `, enterprise ${r.tokens.enterprise.id}` : ''}.`,
        `HAM deletes the file at ${expires} (in ${MCP_TOKEN_FILE_MINUTES} minutes).`,
        envFormat,
        dontRead
      ].join('\n\n')
      return {
        result: { ...text(body), structuredContent: { path: file.path, expires_at: expires, keys: file.keys, user_id: r.tokens.userId, team_id: r.tokens.team?.id ?? null, enterprise_id: r.tokens.enterprise?.id ?? null } },
        detail: a.email
      }
    }
  )
}
