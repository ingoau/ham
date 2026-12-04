# HAM for Android

The phone companion to HAM. Pairs with the desktop over Tailscale or the LAN, syncs accounts and their sessions, and edits Hack Club Auth and Slack profiles directly. Design: [`docs/mobile-plan.md`](../docs/mobile-plan.md). Wire protocol: [`docs/mobile-protocol.md`](../docs/mobile-protocol.md).

## Build

JDK 21 and the Android SDK (`android/local.properties` with `sdk.dir=…`, not committed).

```sh
cd android
./gradlew :app:assembleDebug          # app/build/outputs/apk/debug/app-debug.apk
./gradlew :app:testDebugUnitTest      # JVM tests
./gradlew :app:lintDebug
./gradlew --stop                      # when done
```

The unit tests read the fixtures shared with the desktop's tests from `../tests/fixtures` (the `ham.fixtures` system property), so run them from a full checkout.

## Demo mode

Debug builds only. Seeds eight fake accounts and fakes the desktop, Hack Club Auth and Slack, so every screen works without a network. Screenshots are allowed in demo mode (`FLAG_SECURE` is off).

```sh
adb install -r app/build/outputs/apk/debug/app-debug.apk
adb shell am start -S -n com.ingoau.ham/.MainActivity --ez demo true
```

Extras:

| Extra | Shows |
| --- | --- |
| `--es screen pair` | Pairing (any valid link works; the fake desktop confirms after 2.5 s) |
| `--es screen unlock` | The lock screen |
| `--es screen nolock` | The "Set a screen lock" screen |
| `--es account a1` | Account `a1`'s page (`a1`–`a8`) |
| `--ez offline true` | The desktop unreachable |

`-S` restarts the app, so a new set of extras takes effect. A link to paste on the pairing screen:

```
ham-pair:1?h=100.101.102.103,ham-desktop.tail1234.ts.net&p=47173&fp=n4bQgYhMfWWaL-qgxVrQFaO_TxsrC4Is0V1sFbDwCgg&t=q8s0b5mZ0pXcVbGQ6n9n1Xb0b2r8u4nQ6r1x2y3z4A0&n=Ingo%E2%80%99s%20MacBook
```

## Layout

```
app/src/main/java/com/ingoau/ham/
  sync/   Protocol.kt (mirrors src/shared/remote.ts), PairingLink, Pinning (SPKI pin, TLS 1.3), DesktopClient, Outbox
  net/    AccountCookieJar (one per account), Http, UserAgent
  hca/    Pages (Jsoup parsers), Flow, HcaClient (profile read and save)
  slack/  SlackProfile (pure parsing), SlackApi
  data/   SecureStore (Keystore + AES-GCM), StoreData, HamRepository, Views, Validation, Services
  demo/   Demo mode fakes
  ui/     Compose screens (Material 3 Expressive)
```

## Store

One file, `files/ham.store`. A random data key encrypts the data with AES-GCM; a Keystore AES key that needs fingerprint, face or the screen lock in the last 30 seconds wraps the data key. Unlocking unwraps it once and keeps it in memory until the app locks (a minute in the background). Backups and device transfer exclude everything. Unpairing deletes the file and the key.

The Outfit font is under the SIL Open Font License ([`OFL-Outfit.txt`](OFL-Outfit.txt)).
