# HAM desktop ↔ Android protocol, v1

The types are in `src/shared/remote.ts`. Examples are in `tests/fixtures/remote/`, and both test suites parse them.

## Transport

- **HTTPS, TLS 1.3**, with the desktop's self-signed ECDSA P-256 certificate. The phone pins the SHA-256 of its SubjectPublicKeyInfo, given in the QR code as unpadded base64url. It ignores the certificate chain, names and dates.
- **JSON** with UTF-8 bodies. Requests send `Content-Type: application/json`.
- **Auth:** every request except `POST /v1/pair` sends `Authorization: Bearer <deviceToken>`.
- **Errors:** a non-2xx status with `{"error": {"code", "message"}}`.

| Status | Code |
| --- | --- |
| 400 | `bad-request` |
| 401 | `unpaired` |
| 403 | `declined` |
| 404 | `not-found` |
| 409 | `busy` |
| 410 | `expired` |
| 413 | `too-large` |
| 423 | `locked` |
| 503 | `unavailable` |

## QR code

```
ham-pair:1?h=100.101.102.103,ham-desktop.tail1234.ts.net&p=47173&fp=<spki sha256, base64url>&t=<pairing token, base64url>&n=<desktop name, URL-encoded>
```

- `h` lists hosts in the order to try.
- The pairing token is 32 random bytes. It lasts 5 minutes and works once.

## Endpoints

### `POST /v1/pair`

Body: `{"token": "<from QR>", "deviceName": "Pixel 8"}`, at most 4 KB.

- The desktop holds the request open while it asks the user, for up to 2 minutes. The 5-minute code stops counting once the desktop is asking.
- If the phone disconnects while the desktop is asking, the question goes away and nothing is paired.
- **Confirmed:** `200` with `{v, deviceId, deviceToken, desktopName}`.
- **Failures:**
  - `403 declined`: the user cancelled.
  - `410 expired`: the token is wrong, used or timed out, or no pairing is open (answered before the body is read).
  - `409 busy`: another pairing is already waiting for confirmation.
  - `423 locked`: HAM is locked. Pairing always needs HAM unlocked, whatever "Sync while HAM is locked" says.

### `GET /v1/ping`

Returns `{v, desktopName, locked}`. A cheap check that the desktop is reachable, and that this device is still paired.

### `POST /v1/sync`

Body: `{"outbox": OutboxEdit[], "touched": string[]}`.

**`outbox`** holds edits to HAM-only fields, oldest first:

- `{"id", "accountId", "kind": "field", "field": "localName" | "groupId" | "pinned", "base", "value"}`. `base` is the value the phone showed before the edit.
- `{"id", "accountId", "kind": "tag", "tagId", "on"}`.

The desktop decides each edit like this:

- A field edit counts as **applied** if the desktop's current value already equals `value`. That covers a resend after a lost reply.
- Otherwise it's **applied** if `base` equals the account's value **before this batch**, or its value now. So several edits to one field in one batch chain onto each other.
- Otherwise it's **rejected** with `reason: "changed"` and `current`.
- Tag ops always apply (they're idempotent).
- An unknown account, group or tag gets **rejected** with `reason: "not-found"`.
- An edit the desktop can't read (a missing or wrong-typed field, an unknown `kind` or `field`) gets **rejected** with `reason: "malformed"` and `current: null`, if it has a string `id` of 1 to 100 characters. Without one it's dropped. The rest of the batch still applies.
- Only the first 500 edits are considered. Any edit whose `id` is neither in `applied` nor in `rejected` stays pending: the phone sends it again next time.

**`touched`** lists the account ids the phone saved on Hack Club Auth or Slack, or saw signed out. The desktop refreshes them now. Its own refresh decides the account's status: the phone's word alone never marks an account signed out.

**Reply:** `200` with `SyncReply`.

- `applied` and `rejected` report the outbox.
- `accounts`, `groups`, `tags` and `slackFields` are the desktop's full current state. The phone replaces its own copy with them.
- `sessions` is present only when `locked` is false. It's keyed by account id, and for each account holds:
  - Hack Club Auth: the `session_token` cookie from `auth.hackclub.com` (host-only), and nothing else from that host.
  - Slack: every cookie whose domain is `slack.com` or ends in `.slack.com`.
  - Accounts signed in to neither are left out (a Slack session outlives Hack Club's). The phone replaces its cookie jars for the accounts listed and keeps its jars for the others.
- `addresses` and `port` are where to reach the desktop next time.

While HAM is locked:

- **Sync while locked on:** `200` with `locked: true` and no `sessions`. The outbox is still applied.
- **Off** (the default): `423 locked`, and nothing is applied.

## The phone's own Hack Club Auth session

The phone never sends the desktop's Rails session cookie (`_identity_vault_session_v2`), because the desktop never sends it. The phone's first GET to `https://auth.hackclub.com/identity/edit` with `session_token` gets the phone its own Rails session and CSRF token. Cookies only ever flow desktop → phone.
