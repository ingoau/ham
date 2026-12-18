import { useEffect, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { Check, Copy, Eye, EyeOff, LoaderCircle, Plus, RotateCw, X } from 'lucide-react'
import { toast } from 'sonner'
import type { Account, SlackTokens, SlackTokensResult } from '@shared/types'
import { DEFAULT_TOKEN_COLUMNS, TOKEN_COLUMNS, maskToken, parseTokenColumns, toTokenLines, type TokenColumn } from '@shared/slack-env'
import { gridName, nameless, remembered } from '../util'
import { StatusChip } from './StatusChip'

interface Props {
  open?: boolean
  /** The accounts to get tokens for: signed in and on Slack. */
  accounts: Account[]
  onClose(): void
}

/** Hidden Slack sign-ins at once (each one a window in the main process). */
const CONCURRENCY = 3
const COLUMNS_KEY = 'tokenColumns'

type Row = { state: 'waiting' } | { state: 'running' } | { state: 'done'; result: SlackTokensResult }

function savedColumns(): TokenColumn[] {
  try {
    return parseTokenColumns(JSON.parse(remembered.get(COLUMNS_KEY) ?? 'null')) ?? DEFAULT_TOKEN_COLUMNS
  } catch {
    return DEFAULT_TOKEN_COLUMNS
  }
}

/** Signs each account in to Slack afresh (as the one-account dialog does) and lists their tokens one account to a line, in the chosen columns. */
export function BulkSlackTokensDialog({ open = true, accounts, onClose }: Props) {
  const [columns, setColumns] = useState<TokenColumn[]>(savedColumns)
  const [rows, setRows] = useState<Record<string, Row>>({})
  // Which accounts to (re)run; a new object starts another round.
  const [round, setRound] = useState(() => ({ ids: accounts.map((a) => a.id) }))
  const [shown, setShown] = useState(false)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    // Closed (it stays mounted while it animates out): start no more sign-ins.
    if (!open) return
    let live = true
    const queue = [...round.ids]
    setRows((prev) => ({ ...prev, ...Object.fromEntries(queue.map((id) => [id, { state: 'waiting' } as Row])) }))
    const worker = async () => {
      while (live && queue.length > 0) {
        const id = queue.shift()!
        setRows((prev) => ({ ...prev, [id]: { state: 'running' } }))
        const result = await window.ham.accounts
          .slackTokens(id)
          .catch((): SlackTokensResult => ({ ok: false, reason: 'failed', message: 'Couldn’t get Slack tokens. Try again.' }))
        if (live) setRows((prev) => ({ ...prev, [id]: { state: 'done', result } }))
      }
    }
    for (let i = 0; i < Math.min(CONCURRENCY, queue.length); i++) void worker()
    return () => {
      live = false
    }
  }, [round, open])

  useEffect(() => {
    if (!copied) return
    const t = setTimeout(() => setCopied(false), 1500)
    return () => clearTimeout(t)
  }, [copied])

  const setCols = (next: TokenColumn[]) => {
    setColumns(next)
    remembered.set(COLUMNS_KEY, JSON.stringify(next))
  }

  const resultOf = (id: string) => {
    const row = rows[id]
    return row?.state === 'done' ? row.result : null
  }
  const tokens = accounts.map((a) => resultOf(a.id)).flatMap((r): SlackTokens[] => (r?.ok ? [r.tokens] : []))
  const finished = accounts.filter((a) => resultOf(a.id)).length
  const running = finished < accounts.length
  const retry = accounts.filter((a) => {
    const r = resultOf(a.id)
    return r && !r.ok && r.reason === 'failed'
  })
  const preview = toTokenLines(tokens, columns, (v, c) => (shown || c === 'user' || !v ? v : maskToken(v)))
  const lines = tokens.length === 1 ? '1 line' : `${tokens.length} lines`

  const copy = async () => {
    await window.ham.copyText(toTokenLines(tokens, columns))
    setCopied(true)
    toast.success(`Copied ${lines}`)
  }

  return (
    <Dialog.Root open={open} onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="overlay" />
        <Dialog.Content className="sheet sheet-tokens" aria-describedby="bulk-tokens-lead">
          <div className="sheet-head">
            <Dialog.Title>Slack tokens</Dialog.Title>
            <Dialog.Description className="lead" id="bulk-tokens-lead" role="status">
              {running ? `${finished} of ${accounts.length} accounts` : `${accounts.length} ${accounts.length === 1 ? 'account' : 'accounts'}`}
            </Dialog.Description>
          </div>
          <Dialog.Close className="icon-btn sheet-close" aria-label="Close">
            <X size={18} aria-hidden />
          </Dialog.Close>

          <fieldset className="token-columns">
            <legend>Columns</legend>
            {columns.map((col, i) => (
              <span key={i} className="token-column">
                <select
                  className="select"
                  aria-label={`Column ${i + 1}`}
                  value={col}
                  onChange={(e) => setCols(columns.map((c, j) => (j === i ? (e.target.value as TokenColumn) : c)))}
                >
                  {TOKEN_COLUMNS.map((c) => (
                    // Each kind once: one used in another column can't be picked here.
                    <option key={c.id} value={c.id} disabled={c.id !== col && columns.includes(c.id)}>
                      {c.label}
                    </option>
                  ))}
                </select>
                {columns.length > 1 && (
                  <button
                    type="button"
                    className="icon-btn small"
                    aria-label={`Remove column ${i + 1}`}
                    title="Remove column"
                    onClick={() => setCols(columns.filter((_, j) => j !== i))}
                  >
                    <X size={14} aria-hidden />
                  </button>
                )}
              </span>
            ))}
            {columns.length < TOKEN_COLUMNS.length && (
              <button
                type="button"
                className="btn btn-small"
                onClick={() => {
                  const next = TOKEN_COLUMNS.find((c) => !columns.includes(c.id))
                  if (next) setCols([...columns, next.id])
                }}
              >
                <Plus size={13} aria-hidden />
                Add column
              </button>
            )}
          </fieldset>

          <ul className="signout-list" aria-label="Accounts">
            {accounts.map((a) => (
              <li key={a.id}>
                <span className={nameless(a) ? 'email muted' : 'email'} title={a.email}>
                  {gridName(a)}
                </span>
                <RowChip row={rows[a.id]} />
              </li>
            ))}
          </ul>

          {tokens.length > 0 && (
            <pre className={`token-value token-lines${shown ? ' shown' : ''}`} role="region" aria-label="Tokens" tabIndex={0}>
              {preview}
            </pre>
          )}

          <div className="dialog-actions split">
            {tokens.length > 0 ? (
              <button type="button" className="btn" aria-pressed={shown} onClick={() => setShown((s) => !s)}>
                {shown ? <EyeOff size={15} aria-hidden /> : <Eye size={15} aria-hidden />}
                {shown ? 'Hide' : 'Show'}
              </button>
            ) : (
              <span />
            )}
            <div className="dialog-actions">
              {!running && retry.length > 0 && (
                <button type="button" className="btn" onClick={() => setRound({ ids: retry.map((a) => a.id) })}>
                  <RotateCw size={15} aria-hidden />
                  Try {retry.length === 1 ? '1 account' : `${retry.length} accounts`} again
                </button>
              )}
              <button type="button" className="btn btn-primary" disabled={running || tokens.length === 0} onClick={() => void copy()}>
                {copied ? <Check size={15} aria-hidden /> : <Copy size={15} aria-hidden />}
                {!running && tokens.length > 0 ? `Copy ${lines}` : 'Copy'}
              </button>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

function RowChip({ row }: { row: Row | undefined }) {
  if (!row || row.state === 'waiting') return <StatusChip label="Waiting" tone="neutral" />
  if (row.state === 'running')
    return (
      <StatusChip label="Signing in" tone="neutral">
        <LoaderCircle size={11} aria-hidden className="spin" />
        Signing in
      </StatusChip>
    )
  const r = row.result
  if (r.ok) return <StatusChip label="Done" tone="signed-in" />
  return r.reason === 'signed-out' ? <StatusChip label="Signed out" tone="warn" title={r.message} /> : <StatusChip label="Failed" tone="danger" title={r.message} />
}
