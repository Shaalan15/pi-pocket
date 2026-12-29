# pi-pocket extension (PC side)

A [pi](https://github.com/badlogic/pi-mono) extension: exposes an HTTPS/WS
bridge on your LAN so the pi-pocket Android app can read every pi session on
the machine, type into live sessions, and get local (on-device) voice
transcription through pi-voice's model. One process becomes the **leader**
(port 8443 by default, `0.0.0.0`); every other pi process runs a loopback
peer that proxies session-scoped work to whoever owns it.

## Install

```sh
cd extension
npm install          # node >= 22
```

Then point pi at this directory (from the pi-pocket checkout):

```sh
pi install ./extension          # or add to settings.json "packages"
# or per-session for testing:
pi -e ./extension/index.ts
```

No configuration needed. State lives in `~/.pi/agent/pi-pocket/` (0700):

| file | what |
|---|---|
| `token` | machine bearer secret (created on first start, all instances share it) |
| `leader.lock` | leader election (O_EXCL; content = leader record; takeover if holder pid dies) |
| `leader.json` | leader heartbeat (touched every 30 s; 90 s stale → takeover race) |
| `instances/<pid>.json` | peer registrations `{pid,port,sessionId,cwd,startedAt}` |
| `ca-*.pem`, `leaf-*.pem` | local CA + TLS leaf (RSA-2048; SAN = current LAN IPv4s) |

## Use

1. Start any pi session, type `/pocket` → ASCII QR (+ text fallback) with
   `{v, url, token, pin}`.
2. Scan it with the app. First pair is TOFU: the app fetches `/api/v1/ca-pem`,
   verifies the SPKI SHA-256 matches the pin, then stores the CA — every later
   connection validates chain + hostname.
3. If the machine's LAN IP changes, re-pair (`/pocket` again).

## API (all bearer-authed unless noted)

- `GET /api/v1/state` — sessions scanned from `~/.pi/agent/sessions/**/*.jsonl`
  (current branch only, `before=` pagination) joined with live instances.
- `GET /api/v1/sessions/:id/messages?limit&before` — transcript page.
- `POST /api/v1/sessions/:id/messages {text}` — inject (routed to the owning
  process; 202 `{delivered}`).
- `POST /api/v1/sessions/:id/transcribe` — WAV ≤10 MB → `{text}` (503 when
  busy; model lazy-loaded from the path in `~/.pi/agent/pi-voice.json`).
- `GET /api/v1/live` (WebSocket, header or `?token=`) — subscribe to a session,
  get appended `{type:"message"}` events + `{type:"state"}` on live-set changes.
- `GET /api/v1/ca-pem`, `GET /api/v1/ping` — unauthenticated.
- `GET/POST /internal/*` — loopback only (peer↔leader plumbing; same handler,
  proxied by the leader when needed).

## Deviations from DESIGN.md

- TLS key is **RSA-2048**, not ECDSA P-256: node-forge can't parse EC private
  keys from disk. Pinning math is identical.
- `pi.sendUserMessage` has no `triggerTurn` option (plain call already starts a
  turn when idle); mid-stream sends use `{deliverAs:"steer"}`.

## Test

```sh
npm run check   # tsc --noEmit
npm test        # node --test test/  (13 tests, ~1 s)
```

The end-to-end transcribe test against the real pi-voice model is manual (it
takes ~85 s on this box); quick check:

```sh
node --input-type=module -e '
const tc = await import("transcribe-cpp");
const cfg = JSON.parse(await import("node:fs/promises").then(fs => fs.readFile(process.env.HOME + "/.pi/agent/pi-voice.json", "utf8")));
const m = await tc.TranscribeModel.load(cfg.model.path);
console.log((await m.transcribe(new Float32Array(0), {})).text);'  # empty audio → fast sanity, ~85 s model load
```
```
