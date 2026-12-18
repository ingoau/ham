import { useEffect, useMemo, useState } from 'react'
import * as Popover from '@radix-ui/react-popover'
import { Command } from 'cmdk'
import { Check, ChevronDown, Folder, MoreHorizontal, Search, Tag, Trash2, X } from 'lucide-react'
import { FIELD_GROUPS, HCA_FIELDS, fieldEditable, fieldLabel, type FieldDef } from '@shared/fields'
import type { Account, AccountTag } from '@shared/types'
import { bulkJobs, planBulk, type BulkPlan, type Staged } from '../bulk'
import { tokenTargets } from '../menus'
import { useTemplates } from '../templates'
import { gridName, nameless } from '../util'
import { Avatar } from './Avatar'
import { TemplateInput } from './TemplateInput'

interface Props {
  picked: Account[]
  busy: boolean
  onClear(): void
  onPin(pinned: boolean): void
  /** Opens the Move to Group menu. */
  onGroup(): void
  tags: AccountTag[]
  /** Opens the tag checklist. */
  onTags(): void
  onSignInAgain(): void
  /** Opens Slack tokens for the selection (shown when some are signed in and on Slack). */
  onSlackTokens(): void
  /** Asks to sign out of and remove every selected account. */
  onSignOut(): void
  /** Stages the plan's changes as unapplied edits (applied with the toolbar's Apply). */
  onStage(field: FieldDef, plan: BulkPlan): void
  /** The grid's unapplied edits: bulk edit starts from them. */
  staged: Staged
  /** Every field (allFields), and the workspace's own Slack ones among them. */
  fields: FieldDef[]
  customFields: FieldDef[]
  /** The field of the one column a cell range spans: the field to start on. */
  rangeField?: FieldDef
}

function FieldPicker({ field, fields, onPick }: { field: FieldDef; fields: FieldDef[]; onPick(f: FieldDef): void }) {
  const [open, setOpen] = useState(false)
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button id="bulk-field" className="select field-trigger" aria-haspopup="listbox">
          <span className="field-trigger-text">
            <span>{fieldLabel(field)}</span>
            <span className="muted small">{field.group}</span>
          </span>
          <ChevronDown size={15} aria-hidden />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content className="popover field-menu" align="start" sideOffset={4} collisionPadding={12}>
          <Command label="Fields" loop>
            <label className="menu-search">
              <Search size={12} aria-hidden />
              <Command.Input placeholder="Find a field" aria-label="Find a field" autoFocus />
            </label>
            <Command.List className="cmdk-list">
              <Command.Empty className="cmdk-empty">No matching fields</Command.Empty>
              {FIELD_GROUPS.filter((g) => fields.some((f) => f.group === g)).map((g) => (
                <Command.Group key={g} heading={g} className="cmdk-group">
                  {fields.filter((f) => f.group === g).map((f) => {
                    const editable = fieldEditable(f)
                    return (
                      <Command.Item
                        key={f.id}
                        className="cmdk-item compact"
                        value={`${f.group} ${f.name}`}
                        disabled={!editable}
                        onSelect={() => {
                          onPick(f)
                          setOpen(false)
                        }}
                      >
                        <span className="menu-check">{f.id === field.id && <Check size={13} strokeWidth={2.6} aria-hidden />}</span>
                        <span className="cmdk-label">{fieldLabel(f)}</span>
                        {!editable && <span className="muted small">Admin only</span>}
                      </Command.Item>
                    )
                  })}
                </Command.Group>
              ))}
            </Command.List>
          </Command>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

/** The right pane while accounts are selected: who's selected, quick actions, and bulk edit. */
export function BulkPanel({ picked, busy, onClear, onPin, onGroup, onTags, onSignInAgain, onSlackTokens, onSignOut, onStage, staged, fields, customFields, rangeField }: Props) {
  const startField = rangeField && fieldEditable(rangeField) ? rangeField : undefined
  const [pickedField, setField] = useState<FieldDef>(startField ?? HCA_FIELDS[0])
  // A range moved to another column's cells: follow it.
  const startId = startField?.id
  useEffect(() => {
    if (startField) setField(startField)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startId])
  // Slack's field list can change under the picker: keep the newest copy of the chosen field.
  const field = fields.find((f) => f.id === pickedField.id) ?? pickedField
  const [tpl, setTpl] = useState('{{ current }}')
  const { targets, jobs } = useMemo(() => bulkJobs(picked, field, tpl, customFields, staged), [picked, field, tpl, customFields, staged])
  const results = useTemplates(jobs)
  const fresh = results && results.length === jobs.length ? results : null
  const plan = planBulk(picked, field, targets, fresh, staged)
  const count = plan.changes.length
  const nextValue = new Map(plan.changes.map((c) => [c.account.id, c.next]))
  // The field can leave Slack's list, or turn admin-only, while it's picked.
  const gone = !fieldEditable(field) || (!!field.slack && !fields.some((f) => f.id === field.id))
  const disabled = gone || !fresh || !!plan.templateError || plan.invalid > 0 || count === 0
  // It stages the values as the grid's own edits, for the toolbar's Apply. Counts only the cells it would change (as the toolbar and review do). While templates render, the targets stand in.
  const n = fresh ? count : targets.length
  const label = gone ? 'Can’t change this field' : n === 0 ? 'Add changes' : `Add ${n} ${n === 1 ? 'change' : 'changes'}`
  const allPinned = picked.every((a) => a.pinned)
  const signedOut = picked.filter((a) => a.status === 'signed-out').length
  const tokenCount = tokenTargets(picked).length
  // Less-used actions, so the rest fit on one row.
  const more = async () => {
    const choice = await window.ham.ui.contextMenu([
      { id: 'pin', label: allPinned ? 'Unpin' : 'Pin' },
      ...(signedOut > 0 ? [{ id: 'sign-in', label: 'Sign In Again' }] : []),
      ...(tokenCount > 0 ? [{ id: 'slack-tokens', label: `Get Slack Tokens for ${tokenCount} ${tokenCount === 1 ? 'Account' : 'Accounts'}…` }] : [])
    ])
    if (choice === 'pin') onPin(!allPinned)
    else if (choice === 'sign-in') onSignInAgain()
    else if (choice === 'slack-tokens') onSlackTokens()
  }

  return (
    <div className="bulk-panel">
      <header className="detail-header">
        <div className="avatar-stack" aria-hidden>
          {picked.slice(0, 4).map((a, i) => (
            // The first sits on top, so every avatar's initials stay readable.
            <span key={a.id} className="avatar-stack-item" style={{ zIndex: 4 - i }}>
              <Avatar account={a} size={26} />
            </span>
          ))}
        </div>
        <div className="who">
          <h1>
            {picked.length} {picked.length === 1 ? 'account' : 'accounts'} selected
          </h1>
        </div>
        <button className="icon-btn" aria-label="More actions" title="More actions" aria-haspopup="menu" onClick={() => void more()}>
          <MoreHorizontal size={15} aria-hidden />
        </button>
        <button className="icon-btn" aria-label="Clear selection" title="Clear selection" onClick={onClear}>
          <X size={15} aria-hidden />
        </button>
        <div className="header-actions">
          <button className="btn" onClick={onGroup} aria-haspopup="menu">
            <Folder size={15} aria-hidden />
            Group
          </button>
          <button className="btn" onClick={onTags} aria-haspopup="menu">
            <Tag size={15} aria-hidden />
            Tags
          </button>
          <button className="btn btn-danger" onClick={onSignOut} disabled={busy} title={busy ? 'Another update is running' : undefined}>
            <Trash2 size={14} aria-hidden />
            Remove…
          </button>
        </div>
      </header>

      <section className="card" aria-labelledby="bulk-heading">
        <h2 id="bulk-heading">Bulk edit</h2>
        <div className="field">
          <label htmlFor="bulk-field">Field</label>
          <FieldPicker field={field} fields={fields} onPick={setField} />
        </div>

        <div className="field">
          <div className="label-row">
            <label htmlFor="bulk-tpl">Template</label>
            <button className="text-action" onClick={() => void window.ham.openExternal('https://jinja.palletsprojects.com/en/stable/templates/')}>
              Jinja syntax
            </button>
          </div>
          <TemplateInput id="bulk-tpl" ariaLabel="Template" value={tpl} onChange={setTpl} invalid={!!plan.templateError} />
          {plan.templateError ? (
            <p className="error-text small" role="alert">
              {plan.templateError}
            </p>
          ) : null}
        </div>

        <div className="preview" role="region" aria-label="Preview">
          <table>
            <thead>
              <tr>
                <th>Account</th>
                <th>Now</th>
                <th>After</th>
              </tr>
            </thead>
            <tbody>
              {plan.rows.map((r) => {
                const empty = <span aria-label="Empty">—</span>
                // The After column holds only values: the same value muted, an empty one as a muted dash.
                const after =
                  r.kind === 'same' ? r.now || empty : r.kind === 'change' ? nextValue.get(r.account.id) || empty : r.after
                return (
                  <tr key={r.account.id} className={r.kind === 'skip' ? 'row-skip' : undefined}>
                    <td title={r.account.email} className={nameless(r.account) ? 'muted' : undefined}>
                      {gridName(r.account)}
                    </td>
                    {r.kind === 'skip' ? (
                      // A row it won't change: no Now value, just the reason, muted, across both value columns.
                      <td className="after after-skip" colSpan={2}>
                        {r.after}
                      </td>
                    ) : (
                      <>
                        <td className={r.now ? 'muted now' : 'muted'}>{r.now || empty}</td>
                        <td
                          className={`after after-${r.kind}${r.kind === 'change' && !nextValue.get(r.account.id) ? ' after-empty' : ''}`}
                        >
                          {after}
                        </td>
                      </>
                    )}
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>

        <div className="form-actions">
          {plan.invalid > 0 && (
            <span className="error-text small">{plan.invalid === 1 ? '1 value isn’t valid' : `${plan.invalid} values aren’t valid`}</span>
          )}
          <button className="btn btn-primary" disabled={disabled} onClick={() => onStage(field, plan)}>
            {label}
          </button>
        </div>
      </section>
    </div>
  )
}
