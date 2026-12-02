import * as Dialog from '@radix-ui/react-dialog'
import { ArrowRight } from 'lucide-react'
import { StatusChip } from './StatusChip'

export interface ReviewRow {
  key: string
  who: string
  field: string
  before: string
  after: string
  /** Why the value won't be applied (it's invalid), or ''. */
  problem: string
}

interface Props {
  open: boolean
  rows: ReviewRow[]
  onApply(): void
  onClose(): void
  /** Where focus goes once it's closed (by default, back to what opened it). */
  onCloseAutoFocus?(e: Event): void
}

/** What Apply will change, cell by cell. */
export function ReviewChangesDialog({ open, rows, onApply, onClose, onCloseAutoFocus }: Props) {
  const ok = rows.filter((r) => !r.problem).length
  const invalid = rows.length - ok
  return (
    <Dialog.Root open={open} onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="overlay" />
        <Dialog.Content className="sheet review-sheet" aria-describedby={undefined} onCloseAutoFocus={onCloseAutoFocus}>
          <div className="sheet-head">
            <Dialog.Title>Review changes</Dialog.Title>
            {invalid > 0 && (
              <span className="error-chip">
                {invalid} {invalid === 1 ? 'error' : 'errors'}
              </span>
            )}
          </div>
          <div className="review-list" role="table" aria-label="Changes">
            <div role="row" className="review-row review-head">
              <span role="columnheader">Account</span>
              <span role="columnheader">Field</span>
              <span role="columnheader">Change</span>
            </div>
            {rows.map((r) => (
              <div key={r.key} role="row" className={`review-row${r.problem ? ' invalid' : ''}`}>
                <span role="cell" className="review-who" title={r.who}>
                  {r.who}
                </span>
                <span role="cell" className="review-field" title={r.field}>
                  {r.field}
                </span>
                <span role="cell" className="review-change">
                  <s className="muted" title={r.before || undefined}>
                    {r.before || '—'}
                  </s>
                  <ArrowRight size={12} aria-hidden />
                  {/* An invalid blank shows why ("Can't be blank") where (empty) would be. */}
                  {r.after ? <strong title={r.after}>{r.after}</strong> : !r.problem && <em className="review-empty">(empty)</em>}
                  {r.problem && (
                    <>
                      <span className="review-problem">{r.problem}</span>
                      <StatusChip label="Skipped" tone="neutral" title={r.problem} className="review-skip" />
                    </>
                  )}
                </span>
              </div>
            ))}
          </div>
          <div className="dialog-actions">
            <Dialog.Close className="btn" type="button">
              Cancel
            </Dialog.Close>
            <button className="btn btn-primary" disabled={ok === 0} onClick={onApply} autoFocus>
              Apply {ok} {ok === 1 ? 'change' : 'changes'}
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
