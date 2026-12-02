// update_accounts: set fields on accounts, by the same paths templates use
// (local, hca.first, slack.display_name, slack.fields.<key>). Each value is a
// Jinja template, so plain text sets the same value everywhere and a template
// can make one per account. Saving works like the grid's Apply: the local name
// in HAM, Hack Club Auth fields in one save, Slack fields in another.
import { allFields, checkValue, fieldValue, isSlackField, linkProblem, slackCustomFields, templateAccount, templatePath, type FieldDef } from '@shared/fields'
import type { Account, ProfileInput, SaveResult, SlackFieldDef, SlackProfile, SlackSaveResult } from '@shared/types'
import type { TemplateJob, TemplateResult } from './template-window'

export interface EditRow {
  account: string
  email: string
  field: string
  before: string
  /** The new value; for a skipped or invalid row, why. */
  after: string
  status: 'change' | 'same' | 'skip' | 'invalid'
}

export interface EditPlan {
  rows: EditRow[]
  /** The first error from each template that failed, by path. */
  templateErrors: Record<string, string>
  /** Changes per account, ready to save. */
  changes: { account: Account; values: [FieldDef, string][] }[]
}

export interface EditSaver {
  setLocalName(id: string, name: string): void
  save(id: string, input: ProfileInput): Promise<SaveResult>
  saveSlack(id: string, changes: SlackProfile): Promise<SlackSaveResult>
  list(): Account[]
}

export class EditError extends Error {}

/** Fields by template path. */
export function fieldsByPath(schema: readonly SlackFieldDef[]): Map<string, FieldDef> {
  return new Map(allFields(schema).map((f) => [templatePath(f), f]))
}

/** Why an account can't take this field, or null. */
export function skipReason(a: Account, field: FieldDef): string | null {
  if (field.local) return null
  if (isSlackField(field)) {
    if (!a.slack.session) return a.slack.linked === false ? 'Not on Slack' : 'Not signed in to Slack (use slack_sign_in)'
    return a.slack.fetchedAt ? null : 'Slack profile not read yet (use refresh_account)'
  }
  if (a.status !== 'signed-in') return 'Signed out of Hack Club'
  return null
}

export async function planEdits(
  targets: Account[],
  set: Record<string, string>,
  schema: readonly SlackFieldDef[],
  render: (jobs: TemplateJob[]) => Promise<TemplateResult[]>
): Promise<EditPlan> {
  const byPath = fieldsByPath(schema)
  const entries = Object.entries(set)
  if (!entries.length) throw new EditError('Nothing to set')
  const fields = entries.map(([path, tpl]) => {
    const field = byPath.get(path)
    if (!field) throw new EditError(`Unknown field "${path}". list_fields lists them.`)
    if (field.locked) throw new EditError(`"${path}" is set by Slack admins and can’t be changed`)
    return { path, tpl, field }
  })
  const custom = slackCustomFields(schema)

  // One job per account that can take each field, numbered among those accounts (like bulk edit).
  const jobs: TemplateJob[] = []
  const slots: { path: string; field: FieldDef; account: Account; job: number | null; skip: string | null }[] = []
  for (const { path, tpl, field } of fields) {
    const takers = targets.filter((a) => !skipReason(a, field))
    for (const account of targets) {
      const skip = skipReason(account, field)
      const index = takers.indexOf(account)
      let job: number | null = null
      if (!skip) {
        job = jobs.length
        jobs.push({ tpl, ctx: { index: index + 1, total: takers.length, current: fieldValue(account, field), account: templateAccount(account, custom) } })
      }
      slots.push({ path, field, account, job, skip })
    }
  }
  const results = await render(jobs)

  const rendered = new Map<string, string>()
  for (const s of slots) {
    const r = s.job === null ? null : results[s.job]
    if (r?.ok) rendered.set(`${s.account.id}\n${s.field.id}`, r.value)
  }
  const staged = (accountId: string, fieldId: string) => rendered.get(`${accountId}\n${fieldId}`)

  const rows: EditRow[] = []
  const templateErrors: Record<string, string> = {}
  const perAccount = new Map<string, { account: Account; values: [FieldDef, string][] }>()
  for (const s of slots) {
    const before = fieldValue(s.account, s.field)
    const row = { account: s.account.id, email: s.account.email, field: s.path, before }
    if (s.skip) {
      rows.push({ ...row, after: s.skip, status: 'skip' })
      continue
    }
    const r = results[s.job!]
    if (!r.ok) {
      templateErrors[s.path] ??= r.error
      rows.push({ ...row, after: r.error, status: 'invalid' })
      continue
    }
    const problem = checkValue(s.field, r.value) || linkProblem(s.account, s.field, r.value, staged)
    if (problem) rows.push({ ...row, after: problem, status: 'invalid' })
    else if (r.value === before) rows.push({ ...row, after: r.value, status: 'same' })
    else {
      rows.push({ ...row, after: r.value, status: 'change' })
      const entry = perAccount.get(s.account.id) ?? { account: s.account, values: [] }
      entry.values.push([s.field, r.value])
      perAccount.set(s.account.id, entry)
    }
  }
  return { rows, templateErrors, changes: [...perAccount.values()] }
}

export interface SaveOutcome {
  account: string
  email: string
  /** What happened to each part that had changes. */
  local?: 'saved'
  hca?: string
  slack?: string
}

function saveProblem(r: SaveResult | SlackSaveResult): string {
  if (r.ok) return 'saved'
  if (r.reason === 'validation') return `rejected: ${r.messages.join('; ')}`
  if (r.reason === 'signed-out') return 'failed: signed out of Hack Club'
  if (r.reason === 'slack-signed-out') return 'failed: signed out of Slack'
  return `failed: ${r.message}`
}

/** Save the planned changes, an account at a time. */
export async function applyEdits(saver: EditSaver, plan: EditPlan): Promise<SaveOutcome[]> {
  const out: SaveOutcome[] = []
  for (const { account, values } of plan.changes) {
    const outcome: SaveOutcome = { account: account.id, email: account.email }
    for (const [, value] of values.filter(([f]) => f.local)) {
      saver.setLocalName(account.id, value)
      outcome.local = 'saved'
    }
    const hca = values.filter(([f]) => f.hca)
    if (hca.length) {
      // Merged over the latest values: an earlier save may have changed them.
      const latest = saver.list().find((a) => a.id === account.id) ?? account
      const input: ProfileInput = { firstName: latest.firstName, lastName: latest.lastName, phone: latest.phone }
      for (const [field, value] of hca) {
        if (field.key === 'first') input.firstName = value
        else if (field.key === 'last') input.lastName = value
        else if (field.key === 'phone') input.phone = value
      }
      outcome.hca = saveProblem(await saver.save(account.id, input))
    }
    const slack = values.filter(([f]) => isSlackField(f))
    if (slack.length) outcome.slack = saveProblem(await saver.saveSlack(account.id, Object.fromEntries(slack.map(([f, v]) => [f.id, v]))))
    out.push(outcome)
  }
  return out
}
