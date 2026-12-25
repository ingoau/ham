// What the account service's parts share: the stored accounts, one backend
// per partition, and the change notification the UI listens to.
import type { Account, PendingInfo, SlackInfo } from '@shared/types'
import type { AuthBackend, BackendFactory } from './auth/backend'
import type { Store, StoredAccount } from './store'

export type Toast = (text: string, kind: 'success' | 'error' | 'info') => void

export const freshPending = (): PendingInfo => ({
  startedAt: null,
  startsAt: null,
  autoCode: null,
  second: 'totp',
  message: null,
  expired: false
})

export const noSlack = (): SlackInfo => ({ linked: null, session: false, profile: {} })

/**
 * An account for the window. Partitions never reach the renderer; paired
 * phones get their own allowlisted projection, and their sessions, from
 * remote/sync.ts instead.
 */
export function toPublic(a: StoredAccount): Account {
  const { partition, attemptPath, ...rest } = a
  void partition // never sent to the renderer
  void attemptPath
  return rest
}

export class AccountRecords {
  private readonly backends = new Map<string, AuthBackend>()
  private readonly slackQueue = new Map<string, Promise<unknown>>()
  /** Closes a partition's Slack window and stops its hidden sign-in (see slack.ts). */
  closeSlack: (partition: string) => void = () => {}

  constructor(
    readonly store: Store,
    private readonly makeBackend: BackendFactory,
    readonly onChange: () => void
  ) {}

  backend(partition: string): AuthBackend {
    let b = this.backends.get(partition)
    if (!b) {
      b = this.makeBackend(partition)
      this.backends.set(partition, b)
    }
    return b
  }

  /**
   * Clear an account's partition for a new sign-in, or after a cancelled one. Its Slack session
   * outlives Hack Club's, so it stays, unless Slack has said it ended: that cookie would only be
   * in the way of a new one.
   */
  async clear(id: string, partition: string) {
    const backend = this.backend(partition)
    const keepSlack = this.store.find(id)?.slack.session === true && (await backend.hasSlackSession())
    if (!keepSlack) this.closeSlack(partition)
    await backend.clearLocalData(keepSlack)
    if (!keepSlack) this.setSlack(id, { session: false })
  }

  dropBackend(partition: string) {
    this.backends.delete(partition)
  }

  update(id: string, patch: Partial<StoredAccount>): StoredAccount | null {
    const a = this.store.find(id)
    if (!a) return null
    const next = { ...a, ...patch }
    this.store.upsert(next)
    this.onChange()
    return next
  }

  patchPending(id: string, patch: Partial<PendingInfo>) {
    const a = this.store.find(id)
    if (!a) return
    this.update(id, { pending: { ...(a.pending ?? freshPending()), ...patch } })
  }

  setSlack(id: string, patch: Partial<SlackInfo>) {
    const a = this.store.find(id)
    if (a) this.update(id, { slack: { ...a.slack, ...patch } })
  }

  markSignedOut(id: string) {
    const a = this.store.find(id)
    if (a && a.status === 'signed-in') this.update(id, { status: 'signed-out' })
  }

  /** Run Slack reads and saves for one account one at a time, so an older read never lands on a newer save. */
  slackLocked<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const run = (this.slackQueue.get(id) ?? Promise.resolve()).then(fn, fn)
    this.slackQueue.set(id, run.catch(() => undefined))
    return run
  }
}
