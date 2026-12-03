// HAM's MCP server for agents: Streamable HTTP on 127.0.0.1, off until it's
// turned on in Settings. Every request needs the bearer key from Settings, and
// requests from web pages (an Origin header, or a Host that isn't loopback:
// DNS rebinding) are refused. Agents keep a session each, so HAM knows the
// client's name when it asks about Slack tokens.
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js'
import { MCP_APPROVAL_SECONDS, type McpLogEntry, type McpStatus } from '@shared/types'
import { validPort, type McpSettings } from '../store'
import { Approvals, type ApprovalAnswer } from './approvals'
import { registerTools, type ToolCall, type ToolDeps } from './tools'

const MAX_BODY = 4 * 1024 * 1024
const MAX_SESSIONS = 64
const SESSION_IDLE_MS = 12 * 60 * 60 * 1000
const LOG_SIZE = 30

export interface McpHost {
  version: string
  settings(): McpSettings
  saveSettings(settings: McpSettings): void
  /** The tools' view of HAM, without approve (the service does that). */
  deps: Omit<ToolDeps, 'approve'>
  /** Something in status() changed. */
  onChange(): void
  /** A request for Slack tokens arrived: bring HAM forward. */
  onApprovalRequest(): void
}

interface Session {
  transport: StreamableHTTPServerTransport
  server: McpServer
  lastUsed: number
}

/** The name the client gave when it connected (it can say anything). */
function clientName(server: McpServer): string {
  const info = server.server.getClientVersion()
  const name = (info?.title || info?.name || '').replace(/\s+/g, ' ').trim()
  return name ? (name.length > 60 ? `${name.slice(0, 59)}…` : name) : 'Unknown client'
}

export const newKey = () => randomBytes(32).toString('base64url')

const digest = (s: string) => createHash('sha256').update(s).digest()

/** Whether the request carries the key, compared in constant time. */
export function hasKey(req: IncomingMessage, key: string): boolean {
  const header = req.headers.authorization
  if (!key || typeof header !== 'string') return false
  const m = /^Bearer\s+(\S+)\s*$/i.exec(header)
  return !!m && timingSafeEqual(digest(m[1]), digest(key))
}

/** Loopback only, and never from a web page. */
export function fromLocalClient(req: IncomingMessage, port: number): boolean {
  if (req.headers.origin !== undefined) return false
  const host = req.headers.host
  return host === `127.0.0.1:${port}` || host === `localhost:${port}` || host === `[::1]:${port}`
}

function send(res: ServerResponse, status: number, message: string, extra: Record<string, string> = {}) {
  if (res.headersSent) return res.end()
  res.writeHead(status, { 'content-type': 'application/json', ...extra })
  res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message }, id: null }))
}

function readBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (c: Buffer) => {
      size += c.length
      if (size > MAX_BODY) {
        reject(new Error('Request too large'))
        req.destroy()
      } else chunks.push(c)
    })
    req.on('end', () => {
      try {
        resolve(size ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : undefined)
      } catch {
        reject(new Error('Invalid JSON'))
      }
    })
    req.on('error', reject)
  })
}

export class McpService {
  private http: Server | null = null
  private listening: { port: number } | null = null
  private error: string | null = null
  /** Shutting down: new requests are turned away. */
  private stopping = false
  private readonly sessions = new Map<string, Session>()
  private readonly log: McpLogEntry[] = []
  readonly approvals: Approvals
  /** Serialises start and stop. */
  private turn: Promise<void> = Promise.resolve()

  constructor(private readonly host: McpHost) {
    this.approvals = new Approvals(MCP_APPROVAL_SECONDS * 1000, (added) => {
      if (added) host.onApprovalRequest()
      host.onChange()
    })
  }

  status(): McpStatus {
    const s = this.host.settings()
    return {
      enabled: s.enabled,
      port: s.port,
      key: s.key,
      approveTokens: s.approveTokens,
      state: !s.enabled ? 'off' : this.listening ? 'running' : this.error ? 'error' : 'off',
      error: this.error,
      url: `http://127.0.0.1:${s.port}/mcp`,
      pending: this.approvals.list(),
      recent: [...this.log]
    }
  }

  /** Start or stop to match the settings. */
  sync(): Promise<void> {
    const run = this.turn.then(() => this.syncNow())
    this.turn = run.catch(() => undefined)
    return run
  }

  async setEnabled(on: boolean) {
    const s = this.host.settings()
    this.host.saveSettings({ ...s, enabled: on, key: s.key || newKey() })
    await this.sync()
  }

  async setPort(port: number): Promise<{ ok: true } | { ok: false; message: string }> {
    if (!validPort(port)) return { ok: false, message: 'Use a port from 1024 to 65535' }
    this.host.saveSettings({ ...this.host.settings(), port })
    await this.sync()
    return this.error ? { ok: false, message: this.error } : { ok: true }
  }

  async resetKey() {
    this.host.saveSettings({ ...this.host.settings(), key: newKey() })
    // Sessions made with the old key end with it.
    await this.closeSessions()
    this.host.onChange()
  }

  setApproveTokens(on: boolean) {
    this.host.saveSettings({ ...this.host.settings(), approveTokens: on })
    this.host.onChange()
  }

  /** Quitting, or the settings say off. */
  stop(): Promise<void> {
    const run = this.turn.then(() => this.stopNow())
    this.turn = run.catch(() => undefined)
    return run
  }

  private async syncNow() {
    const s = this.host.settings()
    if (!s.enabled) {
      this.error = null
      return this.stopNow()
    }
    if (this.listening?.port === s.port) return
    await this.stopNow()
    try {
      await this.listen(s.port)
      this.error = null
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      this.error = code === 'EADDRINUSE' ? `Port ${s.port} is in use` : `Couldn’t start: ${(err as Error).message}`
    }
    this.host.onChange()
  }

  private listen(port: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const http = createServer((req, res) => void this.handle(req, res).catch(() => res.destroy()))
      http.once('error', reject)
      http.listen(port, '127.0.0.1', () => {
        http.off('error', reject)
        http.on('error', (err) => console.warn('MCP server:', err.message))
        this.http = http
        this.listening = { port: (http.address() as AddressInfo).port }
        resolve()
      })
    })
  }

  private async stopNow() {
    const http = this.http
    this.http = null
    const was = this.listening
    this.listening = null
    this.stopping = true
    try {
      // The listener first, so nothing new starts while sessions close.
      if (http) {
        await new Promise<void>((resolve) => {
          http.close(() => resolve())
          http.closeAllConnections()
        })
      }
      this.approvals.cancelAll()
      await this.closeSessions()
    } finally {
      this.stopping = false
    }
    if (was) this.host.onChange()
  }

  private async closeSessions() {
    const all = [...this.sessions.values()]
    this.sessions.clear()
    await Promise.all(all.map((s) => s.transport.close().catch(() => undefined)))
  }

  private record(client: string, call: ToolCall) {
    this.log.unshift({ at: Date.now(), client, ...call })
    this.log.length = Math.min(this.log.length, LOG_SIZE)
    this.host.onChange()
  }

  private approve(client: string, account: { id: string; email: string }, signal?: AbortSignal): Promise<ApprovalAnswer | 'skipped'> {
    if (!this.host.settings().approveTokens) return Promise.resolve('skipped')
    return this.approvals.request(client, account, signal)
  }

  private async handle(req: IncomingMessage, res: ServerResponse) {
    if (this.stopping || !this.http) return send(res, 503, 'HAM’s MCP server is stopping')
    const settings = this.host.settings()
    const port = this.listening?.port ?? settings.port
    if (!fromLocalClient(req, port)) return send(res, 403, 'Forbidden')
    const path = (req.url ?? '').split('?')[0]
    if (path !== '/mcp') return send(res, 404, 'Not found')
    if (!hasKey(req, settings.key)) return send(res, 401, 'Wrong or missing key. Copy the setup from HAM › Settings › MCP server.')

    let body: unknown
    if (req.method === 'POST') {
      try {
        body = await readBody(req)
      } catch (err) {
        return send(res, 400, (err as Error).message)
      }
    }

    const id = req.headers['mcp-session-id']
    let session = typeof id === 'string' ? this.sessions.get(id) : undefined
    if (typeof id === 'string' && !session) return send(res, 404, 'Session not found')
    try {
      if (!session) {
        if (req.method !== 'POST' || !isInitializeRequest(body)) return send(res, 400, 'Start a session first')
        session = await this.openSession()
      }
      session.lastUsed = Date.now()
      await session.transport.handleRequest(req, res, body)
    } catch (err) {
      send(res, 500, (err as Error).message)
    }
  }

  private async openSession(): Promise<Session> {
    this.prune()
    const server = new McpServer(
      { name: 'ham', title: 'HAM', version: this.host.version },
      {
        instructions:
          'HAM (Hack Club Account Manager) holds several Hack Club Auth accounts and their Hack Club Slack sessions. Start with list_accounts. Accounts can be named by id, email or Slack user ID. get_slack_tokens writes tokens to a file and asks the person in HAM first; never read that file yourself.'
      }
    )
    const session: Session = {
      server,
      lastUsed: Date.now(),
      transport: new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: (sid) => {
          this.sessions.set(sid, session)
        },
        onsessionclosed: (sid) => {
          this.sessions.delete(sid)
        }
      })
    }
    session.transport.onclose = () => {
      const sid = session.transport.sessionId
      if (sid) this.sessions.delete(sid)
    }
    registerTools(
      server,
      { ...this.host.deps, approve: (client, account, signal) => this.approve(client, account, signal) },
      () => clientName(server),
      (call) => this.record(clientName(server), call)
    )
    await server.connect(session.transport)
    return session
  }

  /** Drop idle sessions, and the oldest when there are too many. A dropped client starts a new one. */
  private prune() {
    const now = Date.now()
    const byAge = [...this.sessions.entries()].sort((a, b) => a[1].lastUsed - b[1].lastUsed)
    for (const [sid, s] of byAge) {
      if (now - s.lastUsed < SESSION_IDLE_MS && this.sessions.size < MAX_SESSIONS) break
      this.sessions.delete(sid)
      void s.transport.close().catch(() => undefined)
    }
  }
}
