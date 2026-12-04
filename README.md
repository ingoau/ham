<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="build/wordmark-dark.png">
    <img src="build/wordmark-light.png" width="196" alt="HAM">
  </picture>
</h1>

<p align="center">Hack Club Account Manager: all your Hack Club accounts in one desktop app.</p>

![HAM's account grid with an account open in the panel](docs/screenshots/profile.png)

HAM signs in to [Hack Club Auth](https://auth.hackclub.com) with your email, keeps each account signed in on its own, and lets you change the name and phone number on each one, plus its Hack Club Slack profile. It runs on macOS, Windows and Linux.

## Features

- **Add accounts by email, a pasted list, or straight from your inbox.** Accounts appear at once and sign in inline. A queue keeps within Hack Club Auth's rate limits.
- **Link an inbox** (Gmail, iCloud, Fastmail or any IMAP over TLS, read-only) and sign-in codes fill themselves in. You only ever type authenticator codes.
- **Every account in one grid**, with its Slack profile picture (from [Cachet](https://cachet.hackclub.com)) and a badge when a session has ended or a sign-in needs you. Pick the columns (any Hack Club or Slack field, status, tags, group, session expiry), their order and their widths (drag a header's edge, or double-click it to fit), sort by any column (click its header), choose compact or comfortable rows, and put the account panel on the right or along the bottom, dragging its border to size it.
- **Edit like a spreadsheet:** type into a cell, copy and paste blocks to and from a spreadsheet, drag the fill handle or press Cmd+D to fill down. Edits wait, marked, until you review and apply them, with undo and redo along the way (and Undo after applying, too).
- **Saved views:** a filter, sort, grouping and columns under a name, next to the built-in All accounts and Needs attention.
- **A command palette** (Cmd+K) to jump to any account or run an action.
- **Edit name and phone number.** Changes save straight to auth.hackclub.com.
- **Edit the Slack profile:** full name, display name, title, pronouns, status (and when it clears), timezone, and every field Hack Club Slack adds (Manager, Website, School, Birthday and so on). HAM reads the field list from Slack, so new fields show up by themselves. It saves with the account's own Slack sign-in, after you've opened Slack once in HAM.
- **Local names** that only HAM keeps ("Personal", "Club leads"), to tell look-alike accounts apart. The grid names each account by its local name, then its Slack display name, Slack full name, and finally its Hack Club name. Search for them, set them in bulk, or use `{{ account.local }}` in templates.
- **Select and bulk edit** any of those fields with Jinja templates (`{{ account.hca.first | lower }}-alt{{ index }}`, with Slack fields under `account.slack`, Slack's own fields under `account.slack.fields`, and the Slack user ID as `account.slack.id`): preview every change, apply in the background, undo. Sign out of a whole selection at once, too.
- **Template columns** (turn them on in Settings › Advanced): columns worked out from a Jinja template for each account.
- **Organise the list:** pin accounts to the top, drag them into your own order, sort them into groups, and add coloured tags (as many per account as you like). Deleting a group or tag can be undone.
- **Filters** by tag (any or all of them, or untagged) and by status: signed in, signed out, needs attention, adding.
- **Export and import the account list** as a JSON file: emails, local names, groups, tags, pins and order, plus the sort, grouping and filter. The grid's columns and saved views stay on this computer. No sessions or tokens go in it, so imported accounts sign in again through the queue. Accounts already in HAM are left as they are.
- **Launch Slack** for any account in its own window, signed in through Hack Club. Sign a whole selection or group in to Slack at once from the right-click menu (hidden windows finish Hack Club's Slack sign-in, then close), or turn on **Sign in to Slack automatically** in Settings for every account that's on Slack. Sign out of Slack on one account without signing out of Hack Club.
- **Slack tokens:** sign an account in to Slack afresh and copy its `xoxd` cookie and workspace and enterprise `xoxc` tokens, one at a time or all at once as a `.env` (`SLACK_XOXD`, `SLACK_TEAM_XOXC`, `SLACK_ENTERPRISE_XOXC`, the same names as [hc-slack-auth](https://github.com/ingoau/hc-slack-auth)).
- **The Hack Club Auth dashboard** for each account in its own window, already signed in. It's locked to auth.hackclub.com: it can't be used to sign in to other apps, and other links open in your browser.
- **App lock:** set a password in Settings and HAM locks when idle (after 1 to 60 minutes, or never), when the computer sleeps or its screen locks, and with Cmd+L. Unlock with the password, or with Touch ID on macOS and Windows Hello on Windows. Locking closes every Slack, dashboard and pop-out window. Forgot the password? Reset signs every account out and unlinks the inbox, but keeps the account list. Nothing real sits behind the lock screen: the blurred list there is made-up text.
- **HAM for Android** ([`android/`](android)): pair a phone in Settings › Phone with a QR code, over Tailscale (or your LAN too), and edit Hack Club and Slack profiles from it, local names, groups, tags and pins too, even while the computer is off. The phone gets a copy of each account's sessions when it syncs, only while HAM is unlocked, and keeps them encrypted behind its fingerprint or screen lock.
- **Light and dark** themes that follow your system (or pick one from the gear menu), plus keyboard shortcuts, listed in Settings.

| | |
| --- | --- |
| ![Editing cells, waiting to be applied](docs/screenshots/grid-editing.png) | ![Reviewing changes before applying them](docs/screenshots/apply-review.png) |
| ![Bulk editing a selection](docs/screenshots/bulk-edit.png) | ![Dark mode, with the panel along the bottom](docs/screenshots/profile-dark.png) |
| ![Settings](docs/screenshots/settings.png) | ![The gear menu](docs/screenshots/quick-settings.png) |
| ![The lock screen](docs/screenshots/lock.png) | ![Adding an account](docs/screenshots/sign-in-code.png) |
| ![Editing the Slack profile](docs/screenshots/slack-profile.png) | ![A signed-out account](docs/screenshots/signed-out.png) |

## Install

Download the latest build from [Releases](https://github.com/ingoau/ham/releases). The builds aren't code-signed yet:

- **macOS:** open HAM once, then go to System Settings › Privacy & Security and click **Open Anyway**. Or run `xattr -dr com.apple.quarantine /Applications/HAM.app`.
- **Windows:** in the SmartScreen dialog, click **More info › Run anyway**.
- **Linux:** `chmod +x HAM-*.AppImage`, then run it.

## Keyboard shortcuts

Cmd on macOS, Ctrl on Windows and Linux. Alt is Option on macOS.

| Shortcut | Action |
| --- | --- |
| Cmd+N | Add accounts |
| Cmd+K or Cmd+F | Command palette: find an account or run an action |
| Cmd+, | Settings |
| Cmd+/ | Keyboard shortcuts |
| Cmd+S | Apply the grid's changes (or save the open profile) |
| Esc | Revert unsaved changes, close the account panel, or close a dialog |
| Cmd+R | Refresh the account |
| Cmd+Shift+D | Open Hack Club Auth |
| Cmd+I or Space | Show or hide the account panel |
| Shift+Space | Select or deselect the account the cursor is on |
| Cmd+L | Lock HAM (with an app lock password set) |
| Cmd+1 to Cmd+9 | Open account 1 to 9 |
| Arrows, Tab | Move between cells |
| Shift+arrows | Extend the cell selection |
| Enter or F2 | Edit a cell (typing starts editing too) |
| Cmd+C / Cmd+X / Cmd+V | Copy, cut and paste cells |
| Backspace | Clear cells |
| Cmd+D | Fill down |
| Cmd+Z / Cmd+Shift+Z | Undo and redo the grid's changes |
| Click / Shift+click a checkbox | Select an account / a range |
| Cmd+A | Select all accounts (or the text in a field) |
| Cmd+Shift+A | Deselect all |
| Cmd+Shift+P | Pin or unpin |
| Cmd+Alt+Up / Down | Move the account up or down (manual sort) |
| Cmd+Shift+N | New group |
| Cmd+Shift+T | New tag |
| Cmd+Shift+L | Filter accounts |

## How it works

Hack Club Auth has no API for editing a profile, so HAM uses the same form endpoints as the website. The maintainers approved this.

- **One cookie partition per account** (`persist:acct-<uuid>`). Electron keeps each account's session cookies there, encrypted with the OS keychain (the `enableCookieEncryption` fuse). HAM itself never stores cookies, codes or tokens. Its `accounts.json` holds only emails, cached names, phone numbers and Slack profile values, and session expiry dates.
- **The main process makes every request** with `net.request` in the account's partition. The renderer only talks to it over typed IPC.
- **Sign-in:** `POST /login`, `/login/:id/verify`, `/totp` and `/backup_code`, following the server's redirects by hand. Passkey prompts are skipped through `/login/:id/webauthn/skip`.
- **Profiles:** read from `/identity/edit` and saved with `PATCH /identity` plus the Rails CSRF token. All HTML parsing lives in [`src/main/auth/pages.ts`](src/main/auth/pages.ts) and is tested against saved fixtures.
- **Slack profiles:** with the Slack session the account got from Launch Slack, HAM reads the web client's token from `app.slack.com/auth` and calls Slack's API the way its web client does: `users.profile.getSections` for the workspace's fields and values, `users.profile.setSections` to save them a section at a time, `users.profile.set` for names, pronouns and status, and `users.prefs.set` for the timezone. The token is never stored. Signing out of Slack calls `auth.signout`, then wipes Slack's cookies and storage from the partition. See [`src/main/slack-profile.ts`](src/main/slack-profile.ts).
- **Slack tokens:** HAM copies the account's Hack Club Auth cookies into a throwaway in-memory partition, runs the same Slack SSO as Launch Slack in a hidden window there, then reads both `xoxc` tokens from `app.slack.com/auth` and the `d` cookie (as Slack set it, URL-encoded). The partition is wiped afterwards, so the tokens belong to a Slack session of their own, separate from the one HAM uses. HAM doesn't keep them. See [`src/main/slack-tokens.ts`](src/main/slack-tokens.ts).
- **App lock:** a gate, not encryption: sessions stay encrypted with the OS keychain as above. `accounts.json` keeps only a salted scrypt hash of the password. While locked, the main process answers just the lock's own IPC calls, sends the window nothing but lock events, and closes every window and view that shows an account; the renderer unmounts the app until it's unlocked. Five wrong passwords in a row start a wait (30 s, doubling up to 15 min) that survives restarts. Touch ID uses Electron's `systemPreferences.promptTouchID`; Windows Hello is a small Rust add-on ([`native/hello`](native/hello), Node-API via napi-rs) that calls `UserConsentVerifier` for HAM's window. Either only confirms it's the person; the password stays the real unlock. See [`src/main/lock.ts`](src/main/lock.ts).
- **Phone sync:** off until it's turned on. An HTTPS server (TLS 1.3, a self-signed P-256 certificate whose key is kept with `safeStorage`) that drops connections from networks that aren't allowed before the handshake. Phones pin the key from the pairing QR code; pairing needs a one-time code and a click on Pair, and gives the phone a token the desktop only keeps a hash of. A sync hands over each account's Hack Club `session_token` and Slack cookies (never the Rails session or sign-in codes) and applies the phone's edits to HAM-only fields. The two devices share sessions, so the phone never signs out. Turning on Phone is the one exception to "nothing leaves the main process": see [`docs/mobile-plan.md`](docs/mobile-plan.md), [`docs/mobile-protocol.md`](docs/mobile-protocol.md) and [`src/main/remote/`](src/main/remote).
- **Dashboard:** a sandboxed `WebContentsView`. [`src/main/lockdown.ts`](src/main/lockdown.ts) blocks pages on other hosts and the SSO paths `/oauth/authorize` and `/saml/*`.

## Development

HAM uses [pnpm](https://pnpm.io) (the version is pinned in `package.json`).

```sh
pnpm install
pnpm dev             # run the app with hot reload
HAM_MOCK=1 HAM_MOCK_SEED=1 pnpm dev   # demo mode: a fake server with sample accounts
pnpm typecheck
pnpm test            # unit tests (parsers, lockdown rules, versions)
pnpm build && node scripts/smoke.mjs  # UI smoke test in demo mode
pnpm screenshots     # regenerate docs/screenshots (demo mode)
pnpm dist            # package for the current platform into dist/
pnpm native          # Windows only: build the Windows Hello add-on (needs Rust and MSVC)
```

The phone server can be exercised without a phone: `node scripts/remote-client.mjs pair '<ham-pair:1?… link>'` (copy the link under the QR code), then `… sync`. On Linux without a keyring, dev builds need `HAM_INSECURE_STORAGE=1` to turn Phone on (packaged builds ignore it). The Android app's build and its demo mode are in [`android/README.md`](android/README.md).

In demo mode:

- an email containing `new` has no account
- `2fa…` asks for an authenticator code
- `passkey…` needs a passkey as the only second factor
- the code `000000` is always wrong

Against the real servers (not in CI):

- `scripts/real-signin.mjs` signs in a test account with a typed code, edits it, checks the dashboard lockdown and signs out (`HAM_TEST_EMAIL=…`, then write the emailed code to `.screenshots-tmp/code.txt`).
- `scripts/real-autofill.mjs` links an IMAP inbox and checks that the code fills itself in (`HAM_TEST_EMAIL`, `HAM_IMAP_HOST`, `HAM_IMAP_USER_FILE`, `HAM_IMAP_PASS_FILE`).

## Releasing

1. Bump `version` in `package.json` and commit.
2. Tag and push: `git tag v0.2.0 && git push origin v0.2.0`.

The [Release workflow](.github/workflows/release.yml) builds every platform, attaches the installers to a GitHub Release and publishes it. [CI](.github/workflows/ci.yml) typechecks, tests and smoke-tests every push, and packages all three platforms on `main`.

## Brand

The logo is the wordmark "HAM" in [Outfit](https://fonts.google.com/specimen/Outfit) ExtraBold (800) with -0.04em letter-spacing: ink `#1c1917` on light, white on dark. The app icon is the wordmark in white on an ink rounded square, cut down to "H" at 32 px and below. `pnpm icons` regenerates every icon and the README wordmark from it. Outfit is also the UI font. It's bundled with the app and licensed under the SIL Open Font License.

## License

[MIT](LICENSE)
