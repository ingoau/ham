import { useEffect, useRef, useState } from 'react'
import type { ApprovalWindowState } from '@shared/types'
import { McpApprovalDialog } from './McpApprovalDialog'

/**
 * The whole of the approval window (main/mcp/approval-window.ts): an agent's request for Slack tokens that came in
 * while HAM wasn't in front, in the same dialog the main window shows. It only knows the waiting requests and the lock.
 */
export function ApprovalWindow() {
  const [state, setState] = useState<ApprovalWindowState | null>(null)
  useEffect(() => {
    const off = window.ham.onEvent((event) => {
      if (event.type === 'approvals') setState(event.state)
    })
    void window.ham.approval.state().then(setState)
    return off
  }, [])

  // The window fits its content.
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = root.current
    if (!el) return
    const fit = () => void window.ham.approval.fit(el.offsetHeight)
    const observer = new ResizeObserver(fit)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const request = state?.pending[0]
  return (
    <div ref={root} className="approval-window">
      {request && state && (
        <McpApprovalDialog
          key={request.id}
          request={request}
          account={state.accounts.find((a) => a.id === request.accountId)}
          lock={state.lock}
          more={state.pending.length - 1}
          standalone
        />
      )}
    </div>
  )
}
