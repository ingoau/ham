// Requests for Slack tokens waiting for the person to answer in HAM. Each one
// is refused if nobody answers in time, or when HAM locks.
import { randomUUID } from 'node:crypto'
import type { McpApproval } from '@shared/types'

export type ApprovalAnswer = 'approved' | 'denied' | 'timeout' | 'cancelled'

interface Waiting {
  info: McpApproval
  done(answer: ApprovalAnswer): void
}

export class Approvals {
  private readonly waiting = new Map<string, Waiting>()

  constructor(
    private readonly timeoutMs: number,
    /** The list changed (tell the window, and bring it forward for a new one). */
    private readonly onChange: (added: boolean) => void,
    private readonly now: () => number = Date.now
  ) {}

  list(): McpApproval[] {
    return [...this.waiting.values()].map((w) => w.info)
  }

  has(id: string): boolean {
    return this.waiting.has(id)
  }

  request(client: string, account: { id: string; email: string }): Promise<ApprovalAnswer> {
    const id = randomUUID()
    const info: McpApproval = { id, client, accountId: account.id, email: account.email, expiresAt: this.now() + this.timeoutMs }
    return new Promise<ApprovalAnswer>((resolve) => {
      const timer = setTimeout(() => this.settle(id, 'timeout'), this.timeoutMs)
      timer.unref?.()
      this.waiting.set(id, {
        info,
        done: (answer) => {
          clearTimeout(timer)
          resolve(answer)
        }
      })
      this.onChange(true)
    })
  }

  /** Answer one request. False if it's no longer waiting. */
  settle(id: string, answer: ApprovalAnswer): boolean {
    const w = this.waiting.get(id)
    if (!w) return false
    this.waiting.delete(id)
    w.done(answer)
    this.onChange(false)
    return true
  }

  /** Refuse everything waiting (HAM locked, or the server stopped). */
  cancelAll() {
    if (!this.waiting.size) return
    for (const [id, w] of [...this.waiting]) {
      this.waiting.delete(id)
      w.done('cancelled')
    }
    this.onChange(false)
  }
}
