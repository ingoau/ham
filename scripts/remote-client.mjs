#!/usr/bin/env node
// A stand-in for HAM for Android, for testing the desktop's phone server.
//
//   node scripts/remote-client.mjs pair '<ham-pair:1?… link>' [state.json]
//   node scripts/remote-client.mjs ping [state.json]
//   node scripts/remote-client.mjs sync [state.json] [outbox.json]
//
// `pair` keeps the desktop's address, pin and this client's device token in
// state.json (default: .remote-client.json, git-ignored). `sync` prints the reply
// with cookie values shortened.
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { request } from 'node:https'
import { hostname } from 'node:os'

const [cmd, ...args] = process.argv.slice(2)

function call(state, method, path, body, token) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body)
    const req = request(
      {
        host: state.host,
        port: state.port,
        method,
        path,
        rejectUnauthorized: false,
        minVersion: 'TLSv1.3',
        servername: undefined,
        timeout: 150_000,
        headers: { 'Content-Type': 'application/json', ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) }
      },
      (res) => {
        const der = res.socket.getPeerX509Certificate()?.publicKey.export({ type: 'spki', format: 'der' })
        const pin = der ? createHash('sha256').update(der).digest('base64url') : ''
        if (pin !== state.pin) {
          res.destroy()
          return reject(new Error(`Pin mismatch: got ${pin}, expected ${state.pin}`))
        }
        let text = ''
        res.on('data', (c) => (text += c))
        res.on('end', () => resolve({ status: res.statusCode, body: text ? JSON.parse(text) : null }))
      }
    )
    req.on('error', reject)
    req.end(data)
  })
}

const load = (file) => JSON.parse(readFileSync(file, 'utf8'))

async function main() {
  if (cmd === 'pair') {
    const [link, file = '.remote-client.json'] = args
    const q = new URLSearchParams(link.slice(link.indexOf('?') + 1))
    const hosts = (q.get('h') || '127.0.0.1').split(',').filter(Boolean)
    const base = { port: Number(q.get('p')), pin: q.get('fp') }
    for (const host of [...hosts, '127.0.0.1']) {
      try {
        console.error(`Pairing via ${host}:${base.port}… (confirm on the desktop)`)
        const r = await call({ ...base, host }, 'POST', '/v1/pair', { token: q.get('t'), deviceName: `CLI on ${hostname()}` })
        console.log(r.status, JSON.stringify(r.body))
        if (r.status === 200) writeFileSync(file, JSON.stringify({ ...base, host, token: r.body.deviceToken }, null, 2))
        return
      } catch (err) {
        console.error(`  ${host}: ${err.message}`)
      }
    }
    process.exitCode = 1
  } else if (cmd === 'ping' || cmd === 'sync') {
    const [file = '.remote-client.json', outboxFile] = args
    const state = load(file)
    const body = cmd === 'sync' ? { outbox: outboxFile ? load(outboxFile) : [], touched: [] } : undefined
    const r = await call(state, cmd === 'sync' ? 'POST' : 'GET', `/v1/${cmd}`, body, state.token)
    const short = (k, v) => (k === 'value' && typeof v === 'string' && v.length > 12 ? `${v.slice(0, 6)}…(${v.length})` : v)
    console.log(r.status, JSON.stringify(r.body, short, 2))
  } else {
    console.error('Usage: remote-client.mjs pair <link> [state.json] | ping [state.json] | sync [state.json] [outbox.json]')
    process.exitCode = 2
  }
}

await main()
