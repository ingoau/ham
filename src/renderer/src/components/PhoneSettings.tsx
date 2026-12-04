// Settings › Phone: HAM for Android. Turn the phone server on, choose where
// phones may connect from, pair one with a QR code, and remove paired phones.
import { useEffect, useState } from 'react'
import * as AlertDialog from '@radix-ui/react-alert-dialog'
import { Plus, Smartphone } from 'lucide-react'
import QRCode from 'qrcode'
import type { RemoteNetworks, RemoteState } from '@shared/types'
import { Switch } from './AppLockSettings'
import '../settings.css'

const NETWORKS: { id: RemoteNetworks; label: string }[] = [
  { id: 'tailscale', label: 'Tailscale only' },
  { id: 'lan', label: 'LAN and Tailscale' }
]

/** An IPC call from a click: a failure shows as the section's error. */
type Run = (call: Promise<unknown>, message: string) => void

function ago(iso: string): string {
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000)
  if (!Number.isFinite(s)) return ''
  if (s < 90) return 'just now'
  if (s < 3600) return `${Math.round(s / 60)} min ago`
  if (s < 86_400 * 2) return `${Math.round(s / 3600)} h ago`
  return `${Math.round(s / 86_400)} days ago`
}

function PairQr({ link }: { link: string }) {
  const [src, setSrc] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    void QRCode.toDataURL(link, { margin: 1, width: 232, errorCorrectionLevel: 'M', color: { dark: '#1c1917', light: '#ffffff' } }).then((url) => live && setSrc(url))
    return () => {
      live = false
    }
  }, [link])
  return src ? <img className="st-qr" src={src} width={232} height={232} alt="Pairing QR code" /> : <div className="st-qr" aria-hidden />
}

function Pairing({ pairing, run }: { pairing: NonNullable<RemoteState['pairing']>; run: Run }) {
  const [, tick] = useState(0)
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 1000)
    return () => clearInterval(t)
  }, [])
  const left = Math.max(0, Math.round((Date.parse(pairing.expiresAt) - Date.now()) / 1000))
  if (pairing.confirming) {
    return (
      <div className="st-pair" role="group" aria-labelledby="st-pair-confirm">
        <Smartphone size={28} aria-hidden />
        <h3 className="st-pair-title" id="st-pair-confirm">
          Pair {pairing.confirming}?
        </h3>
        <div className="st-actions">
          <button type="button" className="st-btn st-btn-primary" onClick={() => run(window.ham.remote.pairDecide(true), 'Couldn’t pair the phone.')}>
            Pair
          </button>
          <button type="button" className="st-btn" onClick={() => run(window.ham.remote.pairDecide(false), 'Couldn’t cancel pairing.')}>
            Cancel
          </button>
        </div>
      </div>
    )
  }
  return (
    <div className="st-pair" role="group" aria-labelledby="st-pair-title">
      <PairQr link={pairing.link} />
      <h3 className="st-pair-title" id="st-pair-title">
        Scan with HAM for Android
      </h3>
      <span className="st-sub">
        {Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')}
      </span>
      <div className="st-actions">
        <button type="button" className="st-btn" onClick={() => run(navigator.clipboard.writeText(pairing.link), 'Couldn’t copy the link.')}>
          Copy link
        </button>
        <button type="button" className="st-btn" onClick={() => run(window.ham.remote.pairCancel(), 'Couldn’t cancel pairing.')}>
          Cancel
        </button>
      </div>
    </div>
  )
}

function PortInput({ port, run }: { port: number; run: Run }) {
  const [text, setText] = useState(String(port))
  const [seen, setSeen] = useState(port)
  if (seen !== port) {
    setSeen(port)
    setText(String(port))
  }
  const commit = () => {
    const n = Number(text)
    if (Number.isInteger(n) && n >= 1024 && n <= 65535 && n !== port) run(window.ham.remote.setPort(n), 'Couldn’t change the port.')
    else setText(String(port))
  }
  return (
    <input
      id="st-phone-port"
      className="st-input st-port"
      inputMode="numeric"
      value={text}
      onChange={(e) => setText(e.target.value.replace(/\D/g, '').slice(0, 5))}
      onBlur={commit}
      onKeyDown={(e) => e.key === 'Enter' && commit()}
    />
  )
}

export function PhoneSettings({ remote, mac }: { remote: RemoteState; mac: boolean }) {
  const [error, setError] = useState<string | null>(null)
  const [confirmRemoveAll, setConfirmRemoveAll] = useState(false)
  // A new pairing state or server state makes an earlier error moot.
  const moment = `${remote.listening} ${remote.pairing?.link ?? ''} ${remote.pairing?.confirming ?? ''}`
  const [seenMoment, setSeenMoment] = useState(moment)
  if (seenMoment !== moment) {
    setSeenMoment(moment)
    setError(null)
  }
  const run: Run = (call, message) => void call.catch(() => setError(message))
  const pair = async () => {
    setError(null)
    const r = await window.ham.remote.pairStart()
    if (!r.ok) setError(r.message)
  }
  const live = remote.enabled && remote.listening
  const addressesId = 'st-phone-addresses'
  return (
    <div className="st-stack">
      <div className="st-group">
        <div className="st-row">
          <label className="st-row-label" id="st-phone-label" htmlFor="st-phone">
            Sync with HAM for Android
          </label>
          <Switch id="st-phone" checked={remote.enabled} onChange={(on) => run(window.ham.remote.setEnabled(on), on ? 'Couldn’t turn on Phone.' : 'Couldn’t turn off Phone.')} />
        </div>
        {remote.enabled && (
          <>
            <div className="st-row">
              <span className="st-row-label st-linked">
                <label htmlFor="st-phone-network">Network</label>
                <span className="st-sub" id={addressesId}>
                  {remote.addresses.length ? remote.addresses.join(', ') : remote.networks === 'tailscale' ? 'No Tailscale address' : 'No network address'}
                </span>
              </span>
              <select
                id="st-phone-network"
                className="st-select"
                aria-describedby={addressesId}
                value={remote.networks}
                onChange={(e) => run(window.ham.remote.setNetworks(e.target.value as RemoteNetworks), 'Couldn’t change the network.')}
              >
                {NETWORKS.map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="st-row">
              <label className="st-row-label" htmlFor="st-phone-port">
                Port
              </label>
              <PortInput port={remote.port} run={run} />
            </div>
            <div className="st-row">
              <label className="st-row-label" id="st-phone-locked-label" htmlFor="st-phone-locked">
                Sync while HAM is locked
              </label>
              <Switch id="st-phone-locked" checked={remote.worksWhileLocked} onChange={(on) => run(window.ham.remote.setWorksWhileLocked(on), 'Couldn’t change the setting.')} />
            </div>
            {!mac && (
              <div className="st-row">
                <label className="st-row-label" id="st-phone-keep-label" htmlFor="st-phone-keep">
                  Keep running when the window is closed
                </label>
                <Switch id="st-phone-keep" checked={remote.keepRunning} onChange={(on) => run(window.ham.remote.setKeepRunning(on), 'Couldn’t change the setting.')} />
              </div>
            )}
          </>
        )}
      </div>
      {(remote.error || error) && (
        <p className="st-error" role="alert">
          {remote.error ?? error}
        </p>
      )}
      {(live || remote.devices.length > 0) && (
        <section className="st-stack-tight" aria-labelledby="st-phones">
          <h3 className="st-caption" id="st-phones">
            Paired phones
          </h3>
          {remote.devices.length > 0 && (
            <ul className="st-group" aria-label="Paired phones">
              {remote.devices.map((d) => (
                <li key={d.id} className="st-row">
                  <Smartphone size={16} aria-hidden className="st-row-icon" />
                  <span className="st-row-label st-linked">
                    <strong>{d.name}</strong>
                    <span className="st-sub">Synced {ago(d.lastSeenAt)}</span>
                  </span>
                  <button type="button" className="st-btn" aria-label={`Remove ${d.name}`} onClick={() => run(window.ham.remote.removeDevice(d.id), `Couldn’t remove ${d.name}.`)}>
                    Remove
                  </button>
                </li>
              ))}
            </ul>
          )}
          {live && remote.pairing ? (
            <Pairing pairing={remote.pairing} run={run} />
          ) : (
            (live || remote.devices.length > 1) && (
              <div className="st-actions">
                {live && (
                  <button type="button" className="st-btn" onClick={() => void pair().catch(() => setError('Couldn’t start pairing.'))}>
                    <Plus size={13} aria-hidden />
                    Pair phone
                  </button>
                )}
                {remote.devices.length > 1 && (
                  <button type="button" className="st-btn st-btn-danger" onClick={() => setConfirmRemoveAll(true)}>
                    Remove all
                  </button>
                )}
              </div>
            )
          )}
        </section>
      )}

      <AlertDialog.Root open={confirmRemoveAll} onOpenChange={setConfirmRemoveAll}>
        <AlertDialog.Portal>
          <AlertDialog.Overlay className="overlay" />
          <AlertDialog.Content className="sheet" aria-describedby={undefined}>
            <div className="sheet-head">
              <AlertDialog.Title>Remove all paired phones?</AlertDialog.Title>
            </div>
            <div className="dialog-actions">
              <AlertDialog.Cancel className="btn">Cancel</AlertDialog.Cancel>
              <AlertDialog.Action className="btn btn-danger-solid" onClick={() => run(window.ham.remote.removeAll(), 'Couldn’t remove the phones.')}>
                Remove all
              </AlertDialog.Action>
            </div>
          </AlertDialog.Content>
        </AlertDialog.Portal>
      </AlertDialog.Root>
    </div>
  )
}
