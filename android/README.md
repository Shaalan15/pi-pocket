# pi-pocket Android app

Kotlin + Jetpack Compose client for the pi-pocket protocol (see `../DESIGN.md`).
Single activity, state-based navigation: Pair -> Sessions -> Chat.

## Features (v1)

- Pairing: scan the QR printed by `/pocket` in pi on the PC (zxing-android-embedded, no Play
  Services), or enter url/token/pin manually. The certificate pin is verified TOFU against
  `GET /api/v1/ca-pem`; afterwards the stored CA is trusted normally and its SPKI SHA-256
  is pinned on every connection. Pairing data lives in DataStore.
- Sessions: list from `GET /api/v1/state` (name/cwd, relative mtime, LIVE badge, manual refresh).
- Chat: history (paginated 200/page) + live tail over `GET /api/v1/live` WebSocket with
  auto-reconnect backoff; sends via `POST messages` (202; 409/503 surfaced as banners);
  basic markdown (fenced code in monospace only, no library).
- Voice: mic button = tap-start/tap-stop, 16 kHz mono PCM16 WAV recorded in memory, uploaded
  to `POST /api/v1/sessions/:id/transcribe`; the transcript lands in the composer for review
  before you send it.
- Offline banner with re-pair fallback after repeated network failures.

## Building

Requires JDK 17; the Gradle wrapper (9.8.1) fetches everything else. CI (repo-root workflow)
provides the Android SDK via `android-actions/setup-android`. Local builds need an Android SDK
(`ANDROID_HOME` or `local.properties` `sdk.dir`).

```
./gradlew :app:assembleDebug
```

Release builds are signed via the repo-root GitHub workflow (`.github/workflows/android.yml`),
which runs `assembleRelease` when the `RELEASE_SIGNING` repo variable and `KEYSTORE_BASE64`
secret are present (decoding the keystore and passing `PI_POCKET_KEYSTORE`,
`PI_POCKET_KEYSTORE_PASSWORD`, `PI_POCKET_KEY_ALIAS`, `PI_POCKET_KEY_PASSWORD` to Gradle) and
falls back to `assembleDebug` otherwise. `app/build.gradle.kts` also accepts the
`KEYSTORE_BASE64`/`KEYSTORE_PASSWORD`/`KEY_ALIAS`/`KEY_PASSWORD` spellings directly as env
vars or `-P` properties. R8/minify is off for v1.

Toolchain: AGP 9.4.1, Kotlin 2.5.0, Compose BOM 2026.12.00, compileSdk/targetSdk 36, minSdk 33.
