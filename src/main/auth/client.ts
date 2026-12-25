// Talks to auth.hackclub.com the way its own pages do: form posts with the
// Rails CSRF token, inside one account's cookie partition.
import { session, type Session } from 'electron'
import type { ProfileInput, SlackProfile } from '@shared/types'
import { request, NetworkError } from '../http'
import { SlackApi, SlackNetworkError, SlackRejected, SlackSignedOut, type SlackRead } from '../slack-api'
import type { AuthBackend, ProfileOutcome, SaveOutcome, SlackOutcome, StartOutcome, VerifyOutcome } from './backend'
import { AUTH_ORIGIN, classifyLoginRedirect, isSignedOutRedirect, normalizeBackupCode, normalizeCode, type RawResponse } from './flow'
import { parseCsrf, parseErrors, parseProfile, parseSlackId } from './pages'

const RATE_LIMITED = 429

export class AuthClient implements AuthBackend {
  private readonly ses: Session
  private csrf: string | null = null
  private attemptPathValue: string | null = null
  private readonly slack: SlackApi

  constructor(partition: string) {
    this.ses = session.fromPartition(partition)
    this.slack = new SlackApi(this.ses)
  }

  // --- requests -----------------------------------------------------------

  private async get(path: string): Promise<RawResponse> {
    const res = await request(this.ses, path)
    this.remember(res)
    return res
  }

  private async post(path: string, fields: Record<string, string>): Promise<RawResponse> {
    const res = await request(this.ses, path, {
      form: { authenticity_token: this.csrf ?? '', ...fields }
    })
    this.remember(res)
    return res
  }

  /** Keep the newest CSRF token: it rotates when the session is reset at sign-in. */
  private remember(res: RawResponse) {
    if (res.body) {
      const token = parseCsrf(res.body)
      if (token) this.csrf = token
    }
  }

  private firstError(res: RawResponse, fallback: string): string {
    // Drop the server's trailing "please try again": the form being back says that.
    return parseErrors(res.body)[0]?.replace(/,?\s*please try again\.?$/i, '') || fallback
  }

  // --- sign-in ------------------------------------------------------------

  async startLogin(email: string): Promise<StartOutcome> {
    let sent = false
    return guard(
      async () => {
        this.attemptPathValue = null
        const page = await this.get('/login')
        if (page.status === RATE_LIMITED) return { kind: 'rate-limited' }
        if (!this.csrf) return { kind: 'unexpected', message: "Couldn't load the Hack Club sign-in page" }

        sent = true
        const res = await this.post('/login', {
          email: email.trim().toLowerCase(),
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone
        })
        return this.afterLoginStart(res)
      },
      startError,
      (message) => ({ kind: 'network', message, sent })
    )
  }

  /** Load a code form for its CSRF token. If that fails, the next submit loads it first. */
  private async loadForm(path: string) {
    try {
      await this.get(path)
    } catch (err) {
      if (!(err instanceof NetworkError)) throw err
      this.csrf = null
    }
  }

  /** The flash error on /login, if it can be read. */
  private async loginError(fallback: string): Promise<string> {
    try {
      return this.firstError(await this.get('/login'), fallback)
    } catch {
      return fallback
    }
  }

  private async afterLoginStart(res: RawResponse): Promise<StartOutcome> {
    if (res.status === RATE_LIMITED) return { kind: 'rate-limited' }
    if (!res.location) {
      return { kind: 'unexpected', message: this.firstError(res, `Unexpected response (${res.status})`) }
    }
    const next = classifyLoginRedirect(res.location)
    switch (next.kind) {
      case 'signup':
        return { kind: 'no-account' }
      case 'attempt':
        this.attemptPathValue = next.attemptPath
        await this.loadForm(next.attemptPath) // the code page carries the CSRF token for /verify
        return { kind: 'code' }
      case 'webauthn': {
        // Passkey accounts are sent to WebAuthn first. HAM never uses passkeys:
        // skip straight to an emailed code, as the page's "use email" link does.
        this.attemptPathValue = next.attemptPath
        await this.get(`${next.attemptPath}/webauthn`)
        const skipped = await this.post(`${next.attemptPath}/webauthn/skip`, {})
        if (skipped.status === RATE_LIMITED) return { kind: 'rate-limited' }
        await this.loadForm(next.attemptPath)
        return { kind: 'code' }
      }
      case 'login': {
        // Errors such as a locked account come back as a flash on /login.
        return { kind: 'locked', message: await this.loginError("Hack Club couldn't start a sign-in for this email") }
      }
      default:
        return { kind: 'unexpected', message: `Unexpected redirect to ${res.location}.` }
    }
  }

  async resend(): Promise<StartOutcome> {
    let sent = false
    return guard(
      async () => {
        if (!this.attemptPathValue) return { kind: 'unexpected', message: 'This sign-in has expired. Start again.' }
        sent = true
        const res = await this.post(`${this.attemptPathValue}/resend`, {})
        if (res.status === RATE_LIMITED) return { kind: 'rate-limited' }
        await this.loadForm(this.attemptPathValue)
        return { kind: 'code' }
      },
      startError,
      (message) => ({ kind: 'network', message, sent })
    )
  }

  async verifyEmailCode(code: string): Promise<VerifyOutcome> {
    let sent = false
    return guard(
      async () => {
        if (!this.attemptPathValue) return expired()
        if (!this.csrf) await this.get(this.attemptPathValue)
        sent = true
        const res = await this.post(`${this.attemptPathValue}/verify`, { code: normalizeCode(code) })
        return this.afterVerify(res)
      },
      verifyError,
      (message) => ({ kind: 'network', message, sent })
    )
  }

  async verifySecondFactor(kind: 'totp' | 'backup', code: string): Promise<VerifyOutcome> {
    let sent = false
    return guard(
      async () => {
        if (!this.attemptPathValue) return expired()
        const path = kind === 'totp' ? `${this.attemptPathValue}/totp` : `${this.attemptPathValue}/backup_code`
        if (!this.csrf) await this.get(path)
        const value = kind === 'totp' ? normalizeCode(code) : normalizeBackupCode(code)
        sent = true
        const res = await this.post(path, { code: value })
        return this.afterVerify(res)
      },
      verifyError,
      (message) => ({ kind: 'network', message, sent })
    )
  }

  private async afterVerify(res: RawResponse): Promise<VerifyOutcome> {
    if (res.status === RATE_LIMITED) return { kind: 'rate-limited' }
    if (!res.location) {
      // A wrong code re-renders the form (422) with a flash error.
      return { kind: 'invalid', message: this.firstError(res, 'Invalid or expired code') }
    }
    const next = classifyLoginRedirect(res.location)
    switch (next.kind) {
      case 'done':
        return { kind: 'done' }
      // The code was accepted: past here, a failed page load mustn't lose that.
      case 'totp':
        await this.loadForm(`${next.attemptPath}/totp`)
        return { kind: 'totp' }
      case 'backup':
        await this.loadForm(`${next.attemptPath}/backup_code`)
        return { kind: 'backup' }
      case 'webauthn':
        // The server asks for a passkey as the second factor. A backup code
        // may still work, so prepare that form in case the user has one.
        await this.loadForm(`${next.attemptPath}/backup_code`)
        return { kind: 'passkey-only' }
      case 'attempt':
        await this.loadForm(next.attemptPath)
        return { kind: 'invalid', message: 'Invalid or expired code' }
      case 'login':
        return { kind: 'unexpected', message: await this.loginError('This sign-in has expired. Start again.') }
      default:
        return { kind: 'unexpected', message: `Unexpected redirect to ${res.location}.` }
    }
  }

  // --- profile ------------------------------------------------------------

  async readProfile(): Promise<ProfileOutcome> {
    return guard(async () => {
      const res = await this.get('/identity/edit')
      if (isSignedOutRedirect(res)) return { kind: 'signed-out' }
      const profile = res.status === 200 ? parseProfile(res.body) : null
      if (!profile) return { kind: 'unexpected', message: `Couldn't read the account page (${res.status}).` }
      return { kind: 'ok', profile }
    }, (message) => ({ kind: 'unexpected', message }))
  }

  async saveProfile(input: ProfileInput): Promise<SaveOutcome> {
    return guard(async () => {
      for (let attempt = 0; attempt < 2; attempt++) {
        if (!this.csrf || attempt > 0) {
          const fresh = await this.readProfile()
          if (fresh.kind !== 'ok') return fresh
        }
        // Only these three fields: leaving developer_mode out keeps it unchanged.
        const res = await this.post('/identity', {
          _method: 'patch',
          'identity[first_name]': input.firstName.trim(),
          'identity[last_name]': input.lastName.trim(),
          'identity[phone_number]': input.phone.trim()
        })
        if (isSignedOutRedirect(res)) return { kind: 'signed-out' }
        if (res.location) {
          // Saved: the server redirects back to the edit page. Read it to confirm.
          const after = await this.readProfile()
          if (after.kind === 'ok') return { kind: 'ok', profile: after.profile }
          return after
        }
        if (res.status === 422) continue // stale CSRF token: fetch a new one and retry once
        const messages = parseErrors(res.body)
        if (messages.length > 0) return { kind: 'validation', messages }
        return { kind: 'unexpected', message: `Unexpected response (${res.status})` }
      }
      return { kind: 'unexpected', message: 'Hack Club rejected the save. Refresh and try again.' }
    }, (message) => ({ kind: 'unexpected', message }))
  }

  // --- session ------------------------------------------------------------

  async signOut(): Promise<boolean> {
    try {
      if (!this.csrf) {
        const home = await this.get('/')
        if (isSignedOutRedirect(home)) return true
      }
      const res = await this.post('/logout', { _method: 'delete' })
      return res.status >= 300 && res.status < 400
    } catch {
      return false
    }
  }

  async sessionExpiry(): Promise<string | null> {
    const cookies = await this.ses.cookies.get({ url: AUTH_ORIGIN, name: 'session_token' })
    const expiry = cookies[0]?.expirationDate
    return expiry ? new Date(expiry * 1000).toISOString() : null
  }

  attemptPath(): string | null {
    return this.attemptPathValue
  }

  async resumeAttempt(path: string): Promise<boolean> {
    try {
      const res = await this.get(path)
      if (res.status >= 500) return false
      if (res.location) {
        // Past the email step, the attempt page forwards to the next factor.
        const next = classifyLoginRedirect(res.location)
        if (next.kind === 'totp' || next.kind === 'backup' || next.kind === 'webauthn') {
          await this.get(`${next.attemptPath}/${next.kind === 'totp' ? 'totp' : 'backup_code'}`)
          this.attemptPathValue = next.attemptPath
          return true
        }
        return false // expired: back to /login
      }
      this.attemptPathValue = path
      return true
    } catch {
      return false
    }
  }

  async hasSlackSession(): Promise<boolean> {
    const cookies = await this.ses.cookies.get({ domain: 'slack.com', name: 'd' })
    return cookies.some((c) => !c.expirationDate || c.expirationDate * 1000 > Date.now())
  }

  async slackId(): Promise<string | null | undefined> {
    try {
      const res = await this.get('/slack-id')
      if (res.status !== 200) return undefined
      return parseSlackId(res.body)
    } catch {
      return undefined
    }
  }

  async readSlack(fresh = false): Promise<SlackOutcome> {
    if (fresh) this.slack.reset()
    return slackGuard(() => this.slack.read())
  }

  async saveSlack(changes: SlackProfile): Promise<SlackOutcome> {
    return slackGuard(() => this.slack.save(changes))
  }

  async signOutSlack(): Promise<void> {
    await this.slack.signOut()
    await this.removeCookies(isSlackDomain).catch(() => undefined)
    await Promise.all(SLACK_ORIGINS.map((origin) => this.ses.clearStorageData({ origin, storages: SITE_STORAGES }).catch(() => undefined)))
    this.slack.reset()
  }

  /** Remove the partition's cookies whose domain matches. */
  private async removeCookies(matches: (domain: string) => boolean) {
    const cookies = (await this.ses.cookies.get({})).filter((c) => matches(c.domain ?? ''))
    await Promise.all(cookies.map((c) => this.ses.cookies.remove(`https://${(c.domain ?? '').replace(/^\./, '')}${c.path ?? '/'}`, c.name)))
  }

  /** The current CSRF token, fetching the home page if there isn't one yet. */
  async csrfToken(): Promise<string | null> {
    if (!this.csrf) await this.get('/')
    return this.csrf
  }

  async clearLocalData(keepSlack = false): Promise<void> {
    this.csrf = null
    this.attemptPathValue = null
    if (keepSlack) {
      await this.removeCookies((domain) => !isSlackDomain(domain))
      await this.ses.clearStorageData({ origin: AUTH_ORIGIN, storages: SITE_STORAGES })
    } else {
      this.slack.reset()
      await this.ses.clearStorageData()
    }
    await this.ses.clearCache()
  }
}

const SLACK_ORIGINS = ['https://app.slack.com', 'https://hackclub.slack.com', 'https://hackclub.enterprise.slack.com', 'https://slack.com']
/** What a site keeps besides cookies. */
const SITE_STORAGES: ('localstorage' | 'indexdb' | 'serviceworkers' | 'cachestorage' | 'filesystem')[] = ['localstorage', 'indexdb', 'serviceworkers', 'cachestorage', 'filesystem']
const isSlackDomain = (domain: string) => /(^|\.)slack\.com$/i.test(domain.replace(/^\./, ''))

function expired(): VerifyOutcome {
  return { kind: 'unexpected', message: 'This sign-in has expired. Start again.' }
}

async function slackGuard(fn: () => Promise<SlackRead>): Promise<SlackOutcome> {
  try {
    return { kind: 'ok', ...(await fn()) }
  } catch (err) {
    if (err instanceof SlackSignedOut) return { kind: 'signed-out' }
    if (err instanceof SlackRejected) return { kind: 'rejected', message: err.message }
    if (err instanceof SlackNetworkError) return { kind: 'network', message: err.message }
    return { kind: 'network', message: err instanceof Error ? err.message : String(err) }
  }
}

const startError = (message: string): StartOutcome => ({ kind: 'unexpected', message })
const verifyError = (message: string): VerifyOutcome => ({ kind: 'unexpected', message })

async function guard<T>(fn: () => Promise<T>, onError: (message: string) => T, onNetwork: (message: string) => T = onError): Promise<T> {
  try {
    return await fn()
  } catch (err) {
    if (err instanceof NetworkError) return onNetwork(err.message)
    return onError(err instanceof Error ? err.message : String(err))
  }
}
