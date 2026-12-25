# HAM for Android: plan

Status: v4, built (desktop in `src/main/remote/`, phone in `android/`). Android only. No hosted service. Editing works while the desktop is off.

## Goal

An Android app that pairs with HAM on the desktop and lets you browse your accounts and edit their profiles from your phone, **whether the desktop is on or not**:

- Hack Club Auth: first name, last name, phone.
- Slack: the profile fields HAM already edits (standard fields, status and expiry, timezone, Hack Club's custom sections).
- HAM-only fields: local name, tags, group, pin.

Out of scope for v1: adding accounts, signing in, signing out, launching Slack, the dashboard, Slack tokens, bulk and template edits, sync between desktops.

## Shape

- **The desktop owns accounts and sessions.** It adds accounts, signs them in (sign-in queue, inbox codes, rate limits) and signs in to Slack.
- **The phone gets a copy of each account's sessions** when it syncs with the desktop, and **talks to Hack Club Auth and Slack itself**. Profile edits need only the internet.
- **The two devices share sessions.** The phone uses the same Hack Club Auth `session_token` and Slack cookies as the desktop.
- **HAM-only fields** live only in HAM. The phone queues edits to them in an outbox and hands them to the desktop at the next sync.

**This drops a rule HAM has today.** Partitions and cookies never leave the main process (`src/main/account-records.ts:20`). With the phone setting on, they go to the paired phone. That's a deliberate trade for offline editing, and the settings and README should say so.

### Hack Club Auth: why sharing works

Checked against `hackclub/auth` at `af6c8b5`:

- `session_token` is an encrypted cookie set **only** in `sign_in`, with a fixed one-month expiry. It's never rotated or extended. `current_session` looks it up with no IP or fingerprint check (`app/helpers/sessions_helper.rb:20-29`, `65-72`).
- Rails' session (`_identity_vault_session_v2`) is the stateless cookie store (`config/application.rb:63`). It holds the CSRF token, flash, `return_to` and fingerprint info.
- `identities#update` has no step-up, and permits `first_name`, `last_name` and `phone_number` (`identities_controller.rb:17-26`, `:242`).
  - Success is a 302 to the edit page; a validation failure renders the edit page with a 200.
  - A bad CSRF token gives a 422 (`application_controller.rb:127`), which matches HAM's retry-once.
- The only rate limit that applies is 1000 requests per hour per IP (`config/initializers/rack_attack.rb:74`). A 429 comes with `Retry-After: 300`.
- No new `IdentitySession` is created, so there's no "new login" email.

### What ends a shared session

Any of these ends it for both devices:

- sign-out on either device;
- an email change (`email_change_request.rb:147`);
- "sign out other sessions" on Hack Club Auth (`identity_sessions_controller.rb:39`);
- an admin revoke;
- expiry, at most a month after sign-in.

The phone **never signs out**. When it sees a session has ended, it shows the account as signed out and tells the desktop at the next sync (see `touched`). The new cookies arrive in the sync after the desktop signs in again.

### A lost phone

- **Remove** the device on the desktop. That stops future syncs, but the phone still holds its copies.
- **Sign those accounts out** on the desktop. HAM's sign-out ends the shared session on Hack Club Auth's side (`AccountService.remove`), so the phone's copy dies too. Then sign them in again.
- **Fallback:** any account the desktop can't sign out at that moment can be ended from Hack Club Auth's Sessions page.
- For Slack, **Sign Out of Slack** or removing the account on the desktop ends the session on Slack's side, if Slack can be reached. Signing in to Hack Club again doesn't end it. Whether ending it also kills the phone's copy depends on the Slack check (Milestone 0).

## Connection and security

- **Opt-in.** Settings › Phone, off by default.
- **Networks:** Tailscale only (the default), or LAN and Tailscale. The server listens dual-stack on `::` (falling back to `0.0.0.0` where IPv6 is off) and destroys connections that aren't allowed, in the `'connection'` event, before the TLS handshake starts. Tailscale only needs both `socket.localAddress` and `socket.remoteAddress` to be Tailscale or loopback addresses.
- **Port:** `47173` by default, and the user can change it. A port that's taken shows as an error. Request bodies are capped at 1 MB (4 KB for pairing) and have timeouts, and the server takes at most 32 connections at once.
- **TLS:** a self-signed ECDSA P-256 certificate made with `@peculiar/x509`, with its key stored with `safeStorage`. The phone pins its SPKI SHA-256 from the QR code.
- **Device token:** 32 bytes issued at pairing. The desktop stores only its SHA-256. Requests send it as `Authorization: Bearer …`.
- **Pairing:**
  1. The desktop shows a QR code: `ham-pair:1?h=…&p=…&fp=…&t=<one-time token>`. The token lasts 5 minutes and works once.
  2. The phone scans it and sends `POST /v1/pair`.
  3. The desktop asks "Pair <deviceName>?".
  4. Pairing needs the desktop unlocked. It's refused if the store is read-only or `safeStorage` isn't available.
  5. Settings › Phone lists devices with when each last synced, and a Remove button, plus **Remove all** (after a confirm) with two or more. **Reset** removes every paired device.
- **Sessions only while unlocked.** Sync replies include `sessions` **only while the desktop is unlocked**, whatever the lock setting says. A stolen device token can then only pull cookies while you're at an unlocked desktop.
- **Works while HAM is locked** (default off) covers everything else: the outbox, `touched`, and account data. Off, the desktop answers `423` while locked. Either way the phone keeps editing with the sessions it already has. The comment in `src/main/lock.ts:4-8` gets updated to name this exception.
- **Mock mode:** everything works under `HAM_MOCK=1`.

**The phone's store:**

- Accounts, sessions and the outbox live in one file in app-private storage, encrypted with AES-GCM.
- The key is in the Android Keystore with `setUserAuthenticationRequired`, and BiometricPrompt (fingerprint or screen lock) unlocks it.
- The store is decrypted once into memory at each unlock, so a key whose validity runs out can't fail in the middle of a sync. It's dropped from memory when the app locks, after 1 minute in the background.
- `android:allowBackup="false"`, with data-extraction rules that exclude everything, so cloud backup and device transfer never copy it.
- Unpairing wipes the file.

## What syncs

The phone starts a sync when it opens, on pull-to-refresh, and after it queues an outbox edit, whenever the desktop is reachable.

`POST /v1/sync`. The phone sends:

- **`outbox`**, oldest first. Each edit is one of:
  - `{id, accountId, field: 'localName' | 'groupId' | 'pinned', base, value}`
  - `{id, accountId, op: 'tag', tagId, on}`
- **`touched`**: the ids of accounts the phone saved on Hack Club Auth or Slack, or saw signed out, since the last sync. The desktop refreshes them now, rather than at its next 5-minute focus refresh, and its own refresh decides each account's status. **The phone's word alone never marks an account signed out**, so a bad response on the phone can't queue real sign-ins against the login rate limit.

The desktop:

1. **Applies the outbox** through the existing Organizer methods, with existence checks:
   - Each field edit's `base` is compared against the account **as it was before this batch**. So a group change, which unpins (`organizer.ts:43-47`), doesn't make a later pin edit in the same batch look stale.
   - If the current value already equals `value`, the edit counts as **applied**. That covers the phone resending after a lost reply.
   - Otherwise, if `base` doesn't match, it's **rejected** and the current value is returned.
   - Tag ops have no `base`. `setTag` is idempotent (`organizer.ts:88`).
   - Unknown accounts, groups or tags are rejected.
2. **Queues refreshes** for `touched`.
3. **Replies** with:
   - `applied`: the outbox ids it applied.
   - `rejected`: `[{id, current}]`.
   - `accounts`: `RemoteAccount[]`.
   - `groups`, `tags` and the Slack field list.
   - `addresses`: the desktop's current reachable addresses.
   - `sessions`, only while the desktop is unlocked. Per account:
     - Hack Club Auth: **only `session_token`**. The phone's first GET creates its own Rails session and CSRF token, so the desktop's Rails session, flash and `return_to` never go over.
     - Slack: every cookie for `.slack.com`.
     - Each cookie as `{name, value, domain, hostOnly, path, expires | null, secure, httpOnly}`, where `expires` is seconds and `null` for a session cookie.

The phone clears applied and rejected entries, shows rejected ones as "Changed on desktop", and replaces its accounts and, when sent, its sessions.

**Cookies only go from desktop to phone.** If the Slack check finds that Slack rotates `d`, this breaks, and Slack's newest cookies would have to flow back from the phone too. That's why the Slack check gates the Kotlin work.

`RemoteAccount` is an **explicit allowlist**, not `toPublic` (which still carries `pending.autoCode`, the inbox sign-in code). It holds id, email, local name, Hack Club names and phone, status, `expiresAt`, pinned, group, tags, and a trimmed `slack` (linked, session, id, profile, `fetchedAt`). Nothing from `pending`. Sessions travel next to it, never inside it.

## Desktop changes

New folder `src/main/remote/`:

- `certs.ts`: the key, the certificate, the SPKI fingerprint.
- `server.ts`: the HTTPS server, the address filter, the limits, Bearer auth, the lock rules.
- `pairing.ts`: the pairing token, the confirm prompt, the device list.
- `project.ts`: `RemoteAccount` and the cookie export (`session.fromPartition(p).cookies.get(…)` for `session_token` on `auth.hackclub.com`, and for the `.slack.com` domain).
- `sync.ts`: applying the outbox (pre-batch `base`, the applied-if-equal rule, tag ops), queuing refreshes, building the reply.

Store and settings:

- `StoreFile.remote = {enabled, networks, port, worksWhileLocked, certPem, keyEnc, devices[]}`, with a default in `migrate()`.
- `AppState.remote`, new IPC methods, Settings › Phone (headings and labels only, no explanatory copy), a QR code dialog (`qrcode`).
- **Keep running when the window is closed** (tray, or a minimised window where there's no tray), on Windows and Linux.

**Tests** (vitest, node environment, real TLS, mock mode):

- Auth, the address filter, pairing, the lock setting.
- No `sessions` in replies while locked, whatever the setting.
- Outbox:
  - edits are applied in order;
  - a stale `base` is rejected with the current value;
  - a resent edit already in place counts as applied;
  - a group change then a pin edit in one batch both apply;
  - tag ops are idempotent;
  - unknown ids are rejected.
- `touched` queues refreshes and never marks status directly.
- Sessions hold only `session_token` for Hack Club Auth, plus `.slack.com` cookies.
- No response contains `pending`, `partition`, `attemptPath` or inbox data, checked against the allowlist.
- Contract fixtures in `tests/fixtures/remote/` for the Android tests.

Also a dev CLI, `scripts/remote-client.mjs`, that pairs and syncs.

## Android app

- **Stack:** Kotlin and Jetpack Compose, OkHttp, BiometricPrompt and the Keystore, CameraX with ZXing.
- **Where:** `android/` in this repo, with a CI job filtered by path.

**Cookie jar:** one per account, persisted in the encrypted store.

- Implements host-only versus domain matching, path and expiry, and session cookies.
- Stores `Set-Cookie` from 302 responses too.
- `followRedirects(false)` and `followSslRedirects(false)`.

**Hack Club Auth client,** ported from `src/main/auth/client.ts`, `flow.ts` and `pages.ts`, profile parts only:

- `readProfile`: GET `/identity/edit` and parse it with Jsoup.
- `saveProfile`: POST `/identity` with `_method=patch` and the CSRF token, retrying once on 422. A 302 to the edit page means saved; a 200 means validation errors to show.
- Signed-out detection: a 3xx to `/welcome`, `/login` or `/login/*`.
- 429 honours `Retry-After`.
- The same Chrome-style user agent as desktop, with `HAM-Android/<version>` appended.

**Slack client,** ported from `slack-api.ts` and `slack-profile.ts`:

- GET `https://app.slack.com/auth?app=client` and parse out the `xoxc` tokens, kept in memory only.
- OkHttp sets `Origin` and the user agent itself, which Chromium did for the desktop.
- `users.profile.get`, `getSections`, `set` and `setSections`, and `users.prefs.set` for the timezone.
- The same `SIGNED_OUT_ERRORS` set and the `Retry-After` loop (`slack-api.ts:22`, `:82-95`).
- Desktop serialises Slack work per account (`account-records.ts:76`), but that can't cover the phone. So the phone re-reads the profile right before each save and sends only the keys that changed.

**Kept in step with desktop:**

- **Parsers:** the Kotlin parsers are tested against the same HTML and JSON fixtures in `tests/fixtures/` as the TypeScript ones.
- **Validation:** `slackChangeProblem` (`accounts.ts:266-279`) and the Hack Club field checks move into a fixture table of inputs and expected messages. The TypeScript and Kotlin tests both run it.

**Edits:**

- Opening an account reads its Hack Club and Slack profile fresh when online.
- Save goes straight to Hack Club Auth or Slack and adds the account to `touched`.
- HAM-only fields go into the outbox and show as pending until a sync applies them.

**Screens:**

- Pair.
- Unlock.
- Accounts: search, filters, status and pending badges, the last sync time, avatars from Cachet.
- Account: the Hack Club, Slack and HAM-only sections.
- Settings: the desktop, Sync now, Unpair.

**minSdk 29.** Releases are a signed APK on GitHub Releases, which needs a signing keystore only the user can create.

## Milestones

0. **Checks.**
   - **Slack, the go/no-go gate.** Use one real account, with your OK. Copy its `.slack.com` cookies into an OkHttp client (not curl, whose TLS and header fingerprint differ). Make profile reads from it and from HAM over several days, watching for a new `d` in any `Set-Cookie`, and confirm the desktop stays signed in. Also check whether signing out of Slack on the desktop kills the phone's copy.
   - The firewall prompt on macOS and Windows.
   - Android's local-network permission (Android 16 and 17).
   - Tailscale reachability from the phone.
1. **Desktop:** certificates, pairing, `/v1/sync` (accounts, plus sessions while unlocked), the lock rules, the settings UI, the tray option, tests, the dev CLI.
2. **Desktop:** the outbox and `touched`.
3. **Android:** pairing, unlock, the encrypted store, sync, the account list and account detail (read-only, from synced data).
4. **Android:** the cookie jar, the Hack Club Auth and Slack clients, the shared fixtures and validation table, editing, the outbox.
5. **Polish and release:** the CI job, the signed APK.

Testing on the agent phone (Pixel 8) only once you say to use it.

## Later

- Choosing which accounts go to the phone.
- Separate phone sessions, so a lost phone can be cut off alone. The desktop would sign each account in again in a fresh partition; Slack already works this way in `slack-tokens.ts`.
- Launching Slack in a WebView.
- Finding the desktop over mDNS.

## Decisions taken

- Direct sync with the desktop, not file sync.
- Shared sessions.
- Editing works offline.
- Kotlin and Compose, in `android/` in this repo.
- Sessions sync only while the desktop is unlocked.
- **Sync while HAM is locked** (everything but sessions) is off by default.
- **Network** is a menu (Tailscale only, or LAN and Tailscale), defaulting to Tailscale only when this computer has a Tailscale address and to LAN and Tailscale otherwise.
- Without a keyring (`safeStorage` unavailable), Phone can't be turned on. Dev builds can use `HAM_INSECURE_STORAGE=1`.

## Checked

- Hack Club Auth and Slack on 2026-12-04, with a real account: a second client using the synced `session_token` and Slack cookies read the profile (`/identity/edit` 200, Slack `auth.test` ok), neither service set a new `session_token` or `d`, and the desktop stayed signed in to both afterwards. A short check, not the multi-day one; Slack cookies can be regenerated through HAM's Slack sign-in if Slack ever rotates them.
