import { useEffect, useMemo, useRef, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { Check, Inbox, Loader2, X } from 'lucide-react'
import type { Account, FoundAddress, LinkedInbox } from '@shared/types'
import { isEmail, parseEmailList, splitEmailList } from '../emails'

export type AddMode = 'one' | 'paste' | 'inbox'

const TABS: [AddMode, string][] = [
  ['one', 'Email'],
  ['paste', 'Paste a list'],
  ['inbox', 'Find in inbox']
]
/** With one inbox linked, the search starts straight away and covers it. */
const SEARCH_ALL: { ids?: string[] } = {}

interface Props {
  open?: boolean
  mode: AddMode
  accounts: Account[]
  inboxOn: boolean
  /** With two or more, the user picks which to search first. */
  inboxes?: LinkedInbox[]
  onMode(mode: AddMode): void
  onClose(): void
  onAdd(emails: string[]): void
  onOpenSettings(): void
}

export function AddAccountsDialog({ open = true, mode, accounts, inboxOn, inboxes = [], onMode, onClose, onAdd, onOpenSettings }: Props) {
  const [email, setEmail] = useState('')
  const [paste, setPaste] = useState('')
  const [found, setFound] = useState<FoundAddress[] | null>(null)
  const [findError, setFindError] = useState<string | null>(null)
  const [failed, setFailed] = useState<{ email: string; message: string }[]>([])
  const [foundSel, setFoundSel] = useState<Set<string> | null>(null)
  /** The inboxes ticked to search; null is every connected one. */
  const [chosen, setChosen] = useState<Set<string> | null>(null)
  /** The search asked for, once the user has picked inboxes. */
  const [query, setQuery] = useState<{ ids?: string[] } | null>(null)
  const emailRef = useRef<HTMLInputElement>(null)
  const have = useMemo(() => new Set(accounts.map((a) => a.email.toLowerCase())), [accounts])
  const pick = inboxes.length >= 2
  const usable = inboxes.filter((i) => i.state === 'connected').map((i) => i.id)
  const ticked = usable.filter((id) => (chosen ? chosen.has(id) : true))
  const search = query ?? (inboxOn && !pick ? SEARCH_ALL : null)

  useEffect(() => {
    if (mode !== 'inbox' || !search || found !== null || findError !== null) return
    let live = true
    void window.ham.inbox.findAddresses(search.ids).then((r) => {
      if (!live) return
      if (r.ok) {
        setFound(r.addresses)
        setFailed(r.failed ?? [])
      } else setFindError(r.message)
    })
    return () => {
      live = false
    }
  }, [mode, search, found, findError])

  const toggleInbox = (id: string) => {
    const next = new Set(ticked)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setChosen(next)
  }
  const changeInboxes = () => {
    setQuery(null)
    setFound(null)
    setFindError(null)
    setFailed([])
    setFoundSel(null)
  }
  const searching = search?.ids?.length ?? 1

  const pasted = parseEmailList(paste)
  const pastedNew = pasted.filter((e, i) => !have.has(e) && pasted.indexOf(e) === i)
  const pastedInvalid = splitEmailList(paste).filter((s) => !isEmail(s)).length
  const pastedCount = [
    `${pastedNew.length} new`,
    pasted.length > pastedNew.length && `${pasted.length - pastedNew.length} already in HAM or repeated`,
    pastedInvalid > 0 && `${pastedInvalid} invalid`
  ]
    .filter(Boolean)
    .join(' · ')
  // New addresses; ones HCA says have no account start unticked.
  const foundOpen = (found ?? []).filter((f) => !have.has(f.email)).map((f) => f.email)
  const foundNew = (found ?? []).filter((f) => !have.has(f.email) && f.hasAccount !== false).map((f) => f.email)
  const selected = foundSel ?? new Set(foundNew)
  const foundPicked = foundOpen.filter((e) => selected.has(e))
  const one = email.trim().toLowerCase()
  const toAdd = mode === 'one' ? (isEmail(one) ? [one] : []) : mode === 'paste' ? pastedNew : inboxOn ? foundPicked : []
  const button =
    mode === 'one' ? 'Add' : toAdd.length ? `Add ${toAdd.length} ${toAdd.length === 1 ? 'account' : 'accounts'}` : 'Add accounts'

  return (
    <Dialog.Root open={open} onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="overlay" />
        <Dialog.Content
          className="sheet sheet-wide"
          aria-describedby={undefined}
          onOpenAutoFocus={(e) => {
            if (mode === 'one') {
              e.preventDefault()
              emailRef.current?.focus()
            }
          }}
        >
          <Dialog.Close className="icon-btn sheet-close" aria-label="Close">
            <X size={18} aria-hidden />
          </Dialog.Close>
          <div className="sheet-head">
            <Dialog.Title>Add accounts</Dialog.Title>
          </div>
          <div className="segmented" role="tablist" aria-label="How to add">
            {TABS.map(([id, name]) => (
              <button key={id} role="tab" aria-selected={mode === id} className="seg" onClick={() => onMode(id)}>
                {name}
              </button>
            ))}
          </div>

          <form
            className="add-body"
            onSubmit={(e) => {
              e.preventDefault()
              if (toAdd.length) onAdd(toAdd)
            }}
          >
            {mode === 'one' && (
              <div className="field">
                <label htmlFor="add-email">Email</label>
                <input ref={emailRef} id="add-email" type="email" autoComplete="email" placeholder="you@example.com" value={email} onChange={(e) => setEmail(e.target.value)} />
              </div>
            )}

            {mode === 'paste' && (
              <div className="field">
                <label htmlFor="add-paste">Emails</label>
                <textarea id="add-paste" rows={6} value={paste} onChange={(e) => setPaste(e.target.value)} autoFocus />
                <span className="hint">
                  {pasted.length || pastedInvalid ? pastedCount : 'Nothing pasted yet'}
                </span>
              </div>
            )}

            {mode === 'inbox' && inboxOn && pick && !query && (
              <div className="found">
                <div className="found-head">
                  <span className="muted small" id="inbox-pick-label">
                    Inboxes to search
                  </span>
                </div>
                <ul className="found-list inbox-pick" aria-labelledby="inbox-pick-label">
                  {inboxes.map((i) => {
                    const ok = i.state === 'connected'
                    const on = ok && ticked.includes(i.id)
                    return (
                      <li key={i.id}>
                        <button type="button" role="checkbox" aria-checked={on} disabled={!ok} className={`found-item${ok ? '' : ' dim'}`} onClick={() => toggleInbox(i.id)}>
                          <span className={`checkbox${on ? ' on' : ''}`} aria-hidden>
                            {on && <Check size={13} strokeWidth={3} />}
                          </span>
                          <span className="found-text">
                            <span className="found-email">{i.email}</span>
                            <span className="found-source">{ok ? i.host : i.state === 'connecting' ? 'Connecting…' : i.error}</span>
                          </span>
                        </button>
                      </li>
                    )
                  })}
                </ul>
                <div>
                  <button type="button" className="btn" disabled={ticked.length === 0} onClick={() => setQuery({ ids: ticked })}>
                    {ticked.length === 1 ? 'Search 1 inbox' : `Search ${ticked.length} inboxes`}
                  </button>
                </div>
              </div>
            )}

            {mode === 'inbox' &&
              (!inboxOn ? (
                <div className="inbox-needed">
                  <div className="glyph">
                    <Inbox size={22} strokeWidth={1.8} aria-hidden />
                  </div>
                  <h3>No linked inbox</h3>
                  <button type="button" className="btn btn-primary" onClick={onOpenSettings}>
                    Link inbox
                  </button>
                </div>
              ) : !search ? null : findError ? (
                <p className="error-text">{findError}</p>
              ) : found === null ? (
                <div className="loading-list" role="status" aria-live="polite">
                  <span className="loading-head">
                    <Loader2 size={15} className="spin" aria-hidden />
                    {searching > 1 ? `Searching ${searching} inboxes for Hack Club emails…` : 'Searching your inbox for Hack Club emails…'}
                  </span>
                  <ul className="skeleton-list" aria-hidden>
                    {[68, 52, 74, 46, 60].map((w, i) => (
                      <li key={i} className="skeleton-row">
                        <span className="skeleton box" />
                        <span className="skeleton" style={{ width: `${w}%`, animationDelay: `${i * 0.12}s` }} />
                      </li>
                    ))}
                  </ul>
                </div>
              ) : found.length === 0 ? (
                <p className="muted">No Hack Club emails found.</p>
              ) : (
                <div className="found">
                  <div className="found-head">
                    <span className="muted small">
                      {found.length} addresses · {foundNew.length} new
                    </span>
                    <button
                      type="button"
                      className="text-action"
                      onClick={() => setFoundSel(foundPicked.length > 0 ? new Set() : new Set(foundNew))}
                    >
                      {foundPicked.length > 0 ? 'Select none' : 'Select all'}
                    </button>
                  </div>
                  <ul className="found-list">
                    {found.map(({ email: e, sources, hasAccount }) => {
                      const already = have.has(e)
                      const on = !already && selected.has(e)
                      const note = already ? 'Already in HAM' : hasAccount === false ? 'No Hack Club account' : null
                      return (
                        <li key={e}>
                          <button
                            type="button"
                            role="checkbox"
                            aria-checked={on}
                            disabled={already}
                            className={`found-item${note ? ' dim' : ''}`}
                            onClick={() => {
                              const next = new Set(selected)
                              if (next.has(e)) next.delete(e)
                              else next.add(e)
                              setFoundSel(next)
                            }}
                          >
                            <span className={`checkbox${on ? ' on' : ''}`} aria-hidden>
                              {on && <Check size={13} strokeWidth={3} />}
                            </span>
                            <span className="found-text">
                              <span className="found-email">{e}</span>
                              <span className="found-source">{sources.map((s) => (s === 'hca' ? 'Hack Club Auth' : 'Slack')).join(' · ')}</span>
                            </span>
                            {note && <span className="muted small">{note}</span>}
                          </button>
                        </li>
                      )
                    })}
                  </ul>
                </div>
              ))}

            {mode === 'inbox' && inboxOn && search && (findError !== null || found !== null) && (failed.length > 0 || pick) && (
              <div className="found">
                {failed.map((f) => (
                  <p key={f.email} className="error-text">
                    Couldn’t search {f.email}: {f.message}
                  </p>
                ))}
                {pick && (
                  <div>
                    <button type="button" className="text-action" onClick={changeInboxes}>
                      Change inboxes
                    </button>
                  </div>
                )}
              </div>
            )}

            {!(mode === 'inbox' && !inboxOn) && (
              <div className="form-actions">
                <button type="submit" className="btn btn-primary" disabled={toAdd.length === 0}>
                  {button}
                </button>
              </div>
            )}
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
