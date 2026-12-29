# pi-pocket

Phone app + pi on the same network — nothing else running on the PC.

- **`extension/`** — a pi extension that loads inside every pi process on the
  machine. One instance becomes the LAN "leader", the others report to it, so
  the phone sees **all sessions on the machine** through one connection.
- **`android/`** — native Kotlin/Compose app (Android 13+). GitHub Actions
  builds the APK; install it directly.

## What you can do from the phone

- See every pi session on the machine (live ones flagged), read any chat
  transcript.
- Type into any **live** session and hit send — it lands in pi like a typed
  prompt (steers mid-turn, triggers when idle).
- Tap the mic, talk, tap stop — audio is uploaded, **transcribed on the PC**
  with pi-voice's local model (`transcribe-cpp` + cached GGUF — nothing leaves
  the machine), the transcript fills the composer for review, then send.
- Live updates stream over WebSocket while the app is open. (No background
  push — that would need Firebase, i.e. Google in the loop.)

## Quick start

1. PC: `pi install ./extension` (from this checkout; see [extension/README](extension/README.md)).
2. In any pi session: `/pocket` — shows a QR code pairing card (URL, token, cert pin).
3. Phone: install the latest APK from [Releases](../../releases), open it, scan the QR. Done — the app pins the PC's certificate on first pair, everything after is TLS + bearer token on your LAN.

## Signing

CI builds unsigned release APKs via `assembleDebug` by default. For real signed
releases (needed if you ever update the app in place), generate a keystore:

```sh
keytool -genkeypair -v -keystore pi-pocket.jks -alias pi-pocket \
  -keyalg EC -groupname secp256r1 -keysize 256 -validity 10000 -storetype JKS
base64 -w0 pi-pocket.jks   # → repo secret KEYSTORE_BASE64
```

Then set repo secrets `KEYSTORE_PASSWORD`, `KEY_ALIAS`, `KEY_PASSWORD` and the
workflow variable `RELEASE_SIGNING=1` (Settings → Secrets and variables →
Actions). Builds on `main` produce artifacts; pushes of `v*` tags publish a
GitHub Release with the APK attached.

## Design

Full contract in [DESIGN.md](DESIGN.md) — leader election, state dir layout,
pairing flow, TLS pinning, REST/WS API.

## Status

Built for one person on one LAN. v1 skips: iOS, background notifications,
multiple machines, and typing into dead (non-live) sessions.
