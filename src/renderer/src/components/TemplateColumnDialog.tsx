import { useMemo, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import type { FieldDef } from '@shared/fields'
import type { Account, TemplateColumn } from '@shared/types'
import { contextFor } from '../bulk'
import { useTemplates } from '../templates'
import { bestName } from '../util'
import { TemplateInput } from './TemplateInput'

interface Props {
  open: boolean
  /** null: a new column. */
  column: TemplateColumn | null
  accounts: Account[]
  custom: FieldDef[]
  onSave(column: { name: string; tpl: string }): void
  onDelete(): void
  onClose(): void
}

const PREVIEW = 4

/** Add or edit a template column, with a live preview on a few accounts. */
export function TemplateColumnDialog({ open, column, accounts, custom, onSave, onDelete, onClose }: Props) {
  const [name, setName] = useState(column?.name ?? '')
  const [tpl, setTpl] = useState(column?.tpl ?? '{{ account.slack.title }}')
  const sample = useMemo(() => accounts.slice(0, PREVIEW), [accounts])
  const jobs = useMemo(() => sample.map((a, i) => ({ tpl, ctx: contextFor(a, i + 1, sample.length, '', custom) })), [sample, tpl, custom])
  const results = useTemplates(jobs)
  const error = results?.find((r) => !r.ok)
  const clean = name.trim()
  return (
    <Dialog.Root open={open} onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="overlay" />
        <Dialog.Content className="sheet tpl-sheet" aria-describedby={undefined}>
          <div className="sheet-head">
            <Dialog.Title>{column ? 'Edit template column' : 'Template column'}</Dialog.Title>
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              if (clean) onSave({ name: clean, tpl })
            }}
          >
            <div className="field">
              <label htmlFor="tpl-col-name">Column name</label>
              <input id="tpl-col-name" value={name} maxLength={60} autoFocus onChange={(e) => setName(e.target.value)} />
            </div>
            <div className="field">
              <span className="label" id="tpl-col-label">
                Template
              </span>
              <TemplateInput id="tpl-col-tpl" ariaLabel="Template" value={tpl} onChange={setTpl} invalid={!!error} />
              {error && !error.ok && <p className="error-text small">{error.error}</p>}
            </div>
            {sample.length > 0 && (
              <div className="preview tpl-preview" role="region" aria-label="Preview">
                <table>
                  <thead>
                    <tr>
                      <th>Account</th>
                      <th>Result</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sample.map((a, i) => {
                      const r = results?.[i]
                      return (
                        <tr key={a.id}>
                          <td className="muted" title={a.email}>
                            {bestName(a)}
                          </td>
                          <td>{r ? (r.ok ? r.value || '—' : '—') : '…'}</td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
            <div className="dialog-actions">
              {column && (
                <button type="button" className="btn btn-danger-solid" onClick={onDelete}>
                  Delete column
                </button>
              )}
              <span className="spacer" />
              <Dialog.Close className="btn" type="button">
                Cancel
              </Dialog.Close>
              <button className="btn btn-primary" type="submit" disabled={!clean}>
                {column ? 'Save' : 'Add column'}
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
