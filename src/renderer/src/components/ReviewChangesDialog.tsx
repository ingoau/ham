import * as Dialog from '@radix-ui/react-dialog'
import { ArrowRight } from 'lucide-react'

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
}

/** What Apply will change, cell by cell. */
export function ReviewChangesDialog({ open, rows, onApply, onClose }: Props) {
  const ok = rows.filter((r) => !r.problem).length
  return (
    <Dialog.Root open={open} onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="overlay" />
        <Dialog.Content className="sheet review-sheet" aria-describedby={undefined}>
          <div className="sheet-head">
            <Dialog.Title>
              Apply {ok} {ok === 1 ? 'change' : 'changes'}
            </Dialog.Title>
          </div>
          <div className="review-list" role="table" aria-label="Changes">
            {rows.map((r) => (
              <div key={r.key} role="row" className={`review-row${r.problem ? ' invalid' : ''}`}>
                <span role="cell" className="review-who">
                  {r.who}
                </span>
                <span role="cell" className="review-field">
                  {r.field}
                </span>
                <span role="cell" className="review-change">
                  <s className="muted">{r.before || 'Empty'}</s>
                  <ArrowRight size={12} aria-hidden />
                  <strong>{r.after || 'Empty'}</strong>
                  {r.problem && <span className="error-text small">{r.problem}</span>}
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
