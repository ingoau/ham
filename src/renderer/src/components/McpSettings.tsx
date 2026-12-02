import { useState, type FormEvent } from 'react'
import * as AlertDialog from '@radix-ui/react-alert-dialog'
import { Check, Copy, RotateCcw, X } from 'lucide-react'
import { toast } from 'sonner'
import type { McpStatus } from '@shared/types'
import { Switch } from './AppLockSettings'

/** The command that adds HAM to Claude Code. */
export const claudeCommand = (s: McpStatus) => `claude mcp add --transport http ham ${s.url} --header "Authorization: Bearer ${s.key}"`

/** The usual mcpServers JSON, for other clients. */
export const jsonConfig = (s: McpStatus) =>
  JSON.stringify({ mcpServers: { ham: { type: 'http', url: s.url, headers: { Authorization: `Bearer ${s.key}` } } } }, null, 2)

const copy = async (text: string, what: string) => {
  await window.ham.copyText(text)
  toast.success(`${what} copied`)
}

const time = (at: number) => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' })

export function McpSettings({ mcp }: { mcp: McpStatus }) {
  const [port, setPort] = useState(String(mcp.port))
  const [portError, setPortError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [confirmReset, setConfirmReset] = useState(false)
  const [seenPort, setSeenPort] = useState(mcp.port)
  if (mcp.port !== seenPort) {
    setSeenPort(mcp.port)
    setPort(String(mcp.port))
  }

  const savePort = async (e: FormEvent) => {
    e.preventDefault()
    setSaving(true)
    try {
      const r = await window.ham.mcp.setPort(Number(port))
      setPortError(r.ok ? null : r.message)
    } finally {
      setSaving(false)
    }
  }

  const state = mcp.state === 'running' ? 'Running' : mcp.state === 'error' ? 'Not running' : 'Starting…'
  // The server's own error already says what's wrong with the port.
  const shownPortError = portError && portError !== mcp.error ? portError : null

  return (
    <div className="st-stack">
      <div className="st-group">
        <div className="st-row">
          <label className="st-row-label" id="st-mcp-on-label" htmlFor="st-mcp-on">
            MCP server
          </label>
          {mcp.enabled && <span className={mcp.state === 'running' ? 'st-state st-state-on' : 'st-state'}>{state}</span>}
          <Switch id="st-mcp-on" checked={mcp.enabled} onChange={(on) => void window.ham.mcp.setEnabled(on)} />
        </div>
        {mcp.enabled && mcp.error && (
          <div className="st-row st-row-short">
            <p className="st-error" role="alert">
              {mcp.error}
            </p>
          </div>
        )}
        <form className="st-row" onSubmit={(e) => void savePort(e)}>
          <label className="st-row-label" htmlFor="st-mcp-port">
            Port
          </label>
          <input
            id="st-mcp-port"
            className="st-input st-mcp-port"
            inputMode="numeric"
            value={port}
            aria-invalid={portError ? true : undefined}
            onChange={(e) => (setPort(e.target.value.replace(/\D/g, '').slice(0, 5)), setPortError(null))}
          />
          <button type="submit" className="st-btn" disabled={saving || !port || (port === String(mcp.port) && mcp.state !== 'error')}>
            Save
          </button>
        </form>
        {shownPortError && (
          <div className="st-row st-row-short">
            <p className="st-error" role="alert">
              {shownPortError}
            </p>
          </div>
        )}
        <div className="st-row">
          <label className="st-row-label" id="st-mcp-approve-label" htmlFor="st-mcp-approve">
            Ask before giving Slack tokens
          </label>
          <Switch id="st-mcp-approve" checked={mcp.approveTokens} onChange={(on) => void window.ham.mcp.setApproveTokens(on)} />
        </div>
      </div>

      {mcp.key && (
        <section className="st-stack-tight" aria-labelledby="st-mcp-setup">
          <h3 className="st-caption" id="st-mcp-setup">
            Setup
          </h3>
          <div className="st-group">
            <div className="st-row">
              <span className="st-row-label">URL</span>
              <code className="st-mcp-value">{mcp.url}</code>
              <button type="button" className="st-icon-btn" aria-label="Copy URL" onClick={() => void copy(mcp.url, 'URL')}>
                <Copy size={14} aria-hidden />
              </button>
            </div>
            <div className="st-row">
              <span className="st-row-label">Key</span>
              <code className="st-mcp-value">{`${mcp.key.slice(0, 4)}…${mcp.key.slice(-4)}`}</code>
              <button type="button" className="st-icon-btn" aria-label="Copy key" onClick={() => void copy(mcp.key, 'Key')}>
                <Copy size={14} aria-hidden />
              </button>
              <button type="button" className="st-icon-btn" aria-label="Reset key" title="Reset key" onClick={() => setConfirmReset(true)}>
                <RotateCcw size={14} aria-hidden />
              </button>
            </div>
            <div className="st-row">
              <span className="st-row-label">Claude Code</span>
              <button type="button" className="st-btn" onClick={() => void copy(claudeCommand(mcp), 'Command')}>
                Copy command
              </button>
            </div>
            <div className="st-row">
              <span className="st-row-label">Other clients</span>
              <button type="button" className="st-btn" onClick={() => void copy(jsonConfig(mcp), 'JSON config')}>
                Copy JSON
              </button>
            </div>
          </div>
        </section>
      )}

      <AlertDialog.Root open={confirmReset} onOpenChange={setConfirmReset}>
        <AlertDialog.Portal>
          <AlertDialog.Overlay className="overlay" />
          <AlertDialog.Content className="sheet" aria-describedby={undefined}>
            <div className="sheet-head">
              <AlertDialog.Title>Reset the MCP key?</AlertDialog.Title>
            </div>
            <div className="dialog-actions">
              <AlertDialog.Cancel className="btn">Cancel</AlertDialog.Cancel>
              <AlertDialog.Action
                className="btn btn-danger-solid"
                onClick={() =>
                  void window.ham.mcp.resetKey().then(
                    () => toast.success('Key reset'),
                    () => toast.error('Couldn’t reset the key')
                  )
                }
              >
                Reset key
              </AlertDialog.Action>
            </div>
          </AlertDialog.Content>
        </AlertDialog.Portal>
      </AlertDialog.Root>

      {mcp.recent.length > 0 && (
        <section className="st-stack-tight" aria-labelledby="st-mcp-recent">
          <h3 className="st-caption" id="st-mcp-recent">
            Recent requests
          </h3>
          <ul className="st-group">
            {mcp.recent.map((r, i) => (
              <li key={`${r.at}-${i}`} className="st-row st-row-short st-mcp-log">
                {r.ok ? <Check size={13} className="st-mcp-ok" aria-label="Done" /> : <X size={13} className="st-mcp-failed" aria-label="Failed" />}
                <span className="st-mcp-tool">{r.tool}</span>
                <span className="st-row-label st-mcp-detail" title={r.detail}>
                  {r.detail}
                </span>
                <span className="st-sub" title={r.client}>
                  {time(r.at)}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}
