# pi-pocket — design contract

Phone app + pi, same LAN, nothing else running on the PC. The PC side is a pi
extension that loads in EVERY pi process on the machine (like pi-voice); the
Android app connects to ONE endpoint (the "leader" instance).

## Decisions (locked)
- Native Kotlin/Jetpack Compose app (no PWA, no Flutter). minSdk 33 (Android 13+), target/compile 37, Material 3 dark.
- Voice: phone records (AudioRecord 16 kHz mono PCM16 WAV) → uploads to PC → PC transcribes locally via `transcribe-cpp@0.4.0` (same package + GGUF model pi-voice uses; model on disk at `~/.cache/huggingface/hub/models--handy-computer--parakeet-unified-en-0.6b-gguf/snapshots/*/parakeet-unified-en-0.6b-Q8_0.gguf`, language en). Transcript fills the composer for review; user taps send.
- Auth: QR pairing + long random bearer token; HTTPS with per-machine local CA; app trusts-on-first-use during the pairing call, then pins the CA SPKI SHA-256. No manual CA install on the phone.
- Live updates only while the app is open (WebSocket). No background notifications.
- Repo public MIT, structure: `extension/`, `android/`, `.github/workflows/`.

## Topology & state (extension side)
State dir: `~/.pi/agent/pi-pocket/` (0700). Files, all 0600:
- `ca-key.pem`, `ca-cert.pem` — ECDSA P-256 local CA, 10 y (node-forge).
- `leaf-key.pem`, `leaf-cert.pem` — server leaf signed by CA; SAN = all current non-internal IPv4s + 127.0.0.1; regenerate if interface set changes.
- `token` — 32-byte base64url machine token (created by first instance; all instances read it).
- `leader.lock` — O_EXCL-created; winner is leader; content `{pid, port, startedAt}` JSON.
- `leader.json` — written by leader at startup, refreshed every 30 s (mtime = heartbeat). Leader binds LAN TCP port **8443** (config override `pi-pocket.json:{"port":...}` — actually just env `PI_POCKET_PORT` for v1). If bind fails, leader picks ephemeral and records actual port in leader.json (QR carries the port, so this is transparent).
- `instances/<pid>.json` — every non-leader instance binds 127.0.0.1:0, writes `{pid, port, sessionId, cwd, startedAt}`; refreshes mtime every 30 s; deletes own file on session_shutdown/exit. Stale entries (pid dead) pruned by leader.

Losing the LAN race does NOT mean losing service: peers keep their own loopback
server; the leader proxies to them. If the leader dies (pid dead / heartbeat
>90 s), survivors re-race the lock on their next heartbeat tick (delete
leader.lock + leader.json then O_EXCL; race-safe via mkdir lockdir alternative —
pick O_EXCL recreate and accept small TOCTOU; double-check claim after bind).

Startup MUST be deferred to `session_start` (docs rule: no sockets/timers from
the factory); idempotent `session_shutdown` cleanup. Every instance registers
`/pocket` command.

## REST API (app ↔ leader; same paths served by peers on loopback, leader proxies)
Auth: `Authorization: Bearer <token>` on everything except `/api/v1/ca-pem` (only reachable during pairing TOFU).

- `GET /api/v1/state` → `{ machine: hostname, sessions: SessionInfo[] }`
  - `SessionInfo`: `{ id (uuid), file (abs path), cwd, name|null, mtime (ISO), live: bool, ownedByPid: number|null, model|null }`
  - Sessions = disk scan of `~/.pi/agent/sessions/**/*.jsonl` (first line = header: `{"type":"session","version":3,"id":...,"cwd":...,"timestamp":...,"parentSession"?...}`), joined with live registry (own session + peers' instances files). Sort mtime desc.
- `GET /api/v1/sessions/:id/messages?limit=200&before=<entryId>` → `{ messages: Msg[] }`
  - Parse JSONL, walk parentId chain from the newest leaf branch back, reverse. `Msg`: `{ entryId, ts (ISO), role: "user"|"assistant", text }` (user/assistant message entries only; tool results folded into assistant text as one-line `[tool: name]` summaries? — v1: SKIP tool entries entirely, text blocks only). Pagination: `before` = oldest entryId already shown (tree position).
- `POST /api/v1/sessions/:id/messages` `{ text, source?: "app" }` → 202 `{ delivered: "immediate"|"steer" }`
  - Only if session is LIVE and owned by this instance: `pi.sendUserMessage(text, { triggerTurn: true })` (steer default covers mid-stream). Owned by peer: proxy to peer's loopback same path. Not live: 409 `{ error: "session-not-live" }`.
- `POST /api/v1/sessions/:id/transcribe` — raw WAV body (content-type `audio/wav`), max 10 MB → `{ text }`. Runs on whichever instance owns the session (model loaded lazily there, resident once loaded; first call 2–10 s). 503 `{ error: "busy" }` while a transcribe is running (sequential).
- `GET /api/v1/ca-pem` — PEM CA (used once during TOFU pairing; verify SHA-256 SPKI == pin).
- `GET /api/v1/ping` → `{ ok, pid, isLeader }` (health; no auth).
- Internal (loopback only, Bearer token): `POST /internal/events` `{ pid, sessionId, event: Event }` where `Event` = `{"type":"message","message":Msg}` — peer pushes every user/assistant message it sees via pi event handlers for its session; leader fans out to app WS subscribers. `GET /internal/state` → same as `/api/v1/state` but just this instance's session + its JSONL reads happen at leader (leader already reads all files itself; only live routing + events need peers).

## WebSocket (app ↔ leader)
`GET /api/v1/live` (Bearer token; header or `?token=`). Client: `{"op":"subscribe","sessionId":...}` / `{"op":"unsubscribe",...}`. Server → `{"type":"message","sessionId":...,"message":Msg}` (echoes app-sent messages too, via the owner's event hook — if the owner is a peer, peer POSTs them to leader). Plus `{"type":"state"}` whenever the live set changes (peer registered/pruned). App may re-request `/api/v1/state` after seeing `state`. Heartbeat: server pings 30 s; 2 missed → close.

## Pairing
`/pocket` in pi terminal → asks leader (`GET /internal/pair` if not leader — leader-only endpoint returning `{ url, token, pin }`; url uses primary LAN IPv4 + actual bound port). Prints ASCII QR (qrcode-terminal dep) + text fallback. QR JSON: `{"v":1,"url":"https://<ip>:<port>","token":"...","pin":"<sha256-of-CA-cert-SPKI-hex>"}`. App scans → fetches `/api/v1/ca-pem` trusting any cert (TOFU), verifies SPKI == pin → stores `url`, `token`, CA DER (keystore-encrypted prefs) → subsequent TLS validates chain to stored CA + hostname. App must also handle IP change (re-pair hint on persistent failure).

## Message injection semantics
`pi.sendUserMessage(content, options)` — see docs/extensions.md "pi.sendUserMessage" (~line 1651): checks commands only with `expandPromptTemplates: true` (leave default). Default `deliverAs: "steer"` = delivered after current turn's tool calls before next LLM call; `triggerTurn: true` fires LLM when idle. This is exactly "type whenever, it lands".

## Events to hook (verify exact names against docs/extensions.md events sections 307–1110)
- `session_start` (deferred startup, idempotent) / `session_shutdown` (cleanup).
- Message events for the own session → forward to leader when live (`turn_end`/assistant message complete + user/echo input events with source `rpc`/`interactive`/`extension`).

## App (android/)
Single activity, Compose, nav by state: Pair → Sessions → Chat.
- Pair screen: zxing-android-embedded scanner (pure-jvm core, no GMS) + manual entry fallback (url/token/pin fields).
- Sessions screen: list from `/api/v1/state` (name/cwd, LIVE badge, relative mtime); tap → Chat.
- Chat screen: thread (user right / assistant left, simple markdown-lite = monospace code blocks; no full MD lib), composer + mic button (tap start, tap stop → transcribe → fills composer → send). Live tail via WS (leader at stored url). Re-fetch history on open.
- Storage: DataStore + EncryptedSharedPreferences-or-tink-free: just use EncryptedSharedPreferences? If androidx.security-crypto friction, store token+pin in DataStore (LAN-only tool; acceptable) — worker decides, prefer DataStore to dodge deprecated lib.
- Deps: compose BOM latest, okhttp, kotlinx-serialization, zxing-android-embedded, activity-compose, lifecycle-viewmodel, camera-camera2 (zxing-embedded includes what it needs). INTERNET permission (LAN), RECORD_AUDIO, CAMERA.
- No background services. Minimize deps; everything must build on GitHub-hosted ubuntu-latest.

## CI (.github/workflows/android.yml)
push main + tags v* + workflow_dispatch: JDK 17 (temurin), gradle wrapper, `assembleRelease` when signing secrets exist (`KEYSTORE_BASE64`, `KEYSTORE_PASSWORD`, `KEY_ALIAS`, `KEY_PASSWORD`) else `assembleDebug`; upload artifact; on tag: soft GitHub Release with APK. Also `generate-keystore` dispatch job: keytool-generate, print base64 + values + instructions to add secrets.

## Extension packaging
`extension/` = pi extension package: package.json with `"pi": { "extensions": ["./index.ts"] }` style entry (mirror `@earendil-works/pi-voice` layout: plain TS sources, pi loads via its loader — check "Extension Locations" docs line 123 for local-path install UX; README says `pi install` from checkout path). Runtime deps: `node-forge`, `qrcode-terminal`, `ws`, `transcribe-cpp@0.4.0` (native prebuilds). Peer dep: `@earendil-works/pi-coding-agent`. Node >= 22. tsc typecheck must pass; keep modules small and testable (state dir, jsonl parser, election, http server, ws hub injectable-pi so a node smoke test can exercise it without running pi).

## Testing bar before "done"
- Extension: `tsc --noEmit` clean + node smoke tests for: jsonl parse/branch walk, state scan, pair payload shape, transcribe end-to-end against a tiny generated WAV (use the cached model; if load is too slow, mark test manual), leader election file dance (two fake instances via API injection).
- Android: builds in CI green → APK artifact. Local compile not possible (no SDK) — code must be conservative.

## Non-goals v1
Notifications/push, branch switching from phone, tool-call rendering, image attachments, multi-machine, write access outside state dir, per-device tokens, rate limiting beyond maxBody.
