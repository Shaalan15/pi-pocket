package com.pipocket.net

import com.pipocket.Config
import com.pipocket.data.Prefs
import com.pipocket.data.Settings
import com.pipocket.model.MessagesPage
import com.pipocket.model.PairQr
import com.pipocket.model.PingResponse
import com.pipocket.model.PostMessageRequest
import com.pipocket.model.PostMessageResponse
import com.pipocket.model.StateResponse
import com.pipocket.model.TranscribeResponse
import java.util.Base64
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

/**
 * REST client for the pi-pocket leader endpoint (DESIGN.md "REST API").
 * All authenticated calls go through the pinned TLS client built from stored pairing data.
 */
class PocketApi(private val prefs: Prefs) {

    val json: Json = Json {
        ignoreUnknownKeys = true
        encodeDefaults = true
    }

    // TOFU client is used only for the single ca-pem fetch during pairing (DESIGN.md).
    private val tofuClient: OkHttpClient = Tls.trustAllClient()

    // Large uploads need longer timeouts, but must still run through the pinned TLS stack;
    // derived from pinnedClient(settings) at call time.
    private suspend fun uploadClient(settings: Settings): OkHttpClient =
        pinnedClient(settings).newBuilder()
            .readTimeout(0, TimeUnit.SECONDS) // unlimited: upload of up to ~10 MB on LAN
            .callTimeout(120, TimeUnit.SECONDS)
            .build()

    private val pinnedBuilderCache = mutableMapOf<String, OkHttpClient>()
    private val cacheMutex = Mutex()

    suspend fun pinnedClient(settings: Settings): OkHttpClient = cacheMutex.withLock {
        val key = "${settings.url}|${settings.pinHex}"
        pinnedBuilderCache.getOrPut(key) { Tls.pinnedClient(settings) }
    }

    /**
     * Pairing (DESIGN.md): fetch CA PEM over TOFU, verify SHA-256 of its SPKI equals the
     * scanned pin, then persist url/token/CA-DER. Throws ApiException on mismatch/failure.
     */
    suspend fun pair(qr: PairQr): Settings {
        val pem = withContext(Dispatchers.IO) {
            val request = Request.Builder()
                .url(qr.url.trimEnd('/') + Config.PATH_CA_PEM)
                .build()
            tofuClient.newCall(request).execute().use { response ->
                if (!response.isSuccessful) throw ApiException("ca-pem fetch failed: HTTP ${response.code}")
                response.body?.string() ?: throw ApiException("ca-pem fetch returned empty body")
            }
        }
        val der = Tls.certificateDerFromPem(pem)
        if (!Tls.spkiSha256Hex(der).equals(qr.pin.trim(), ignoreCase = true)) {
            throw ApiException("pin mismatch — server CA does not match the scanned pin")
        }
        val settings = Settings(
            url = qr.url.trimEnd('/'),
            token = qr.token,
            caDerBase64 = Base64.getEncoder().encodeToString(der),
            pinHex = qr.pin.trim().lowercase(),
        )
        prefs.savePairing(settings.url, settings.token, settings.caDerBase64, settings.pinHex)
        cacheMutex.withLock { pinnedBuilderCache.clear() }
        return settings
    }

    // --- Authenticated API ---

    suspend fun getState(): StateResponse =
        json.decodeFromString(StateResponse.serializer(), get(Config.PATH_STATE, emptyMap()))

    /** History page, oldest -> newest (DESIGN order); `before` = oldest entryId already shown. */
    suspend fun getMessages(sessionId: String, limit: Int = 200, before: String? = null): MessagesPage {
        val query = mutableMapOf("limit" to limit.toString())
        if (before != null) query["before"] = before
        return json.decodeFromString(
            MessagesPage.serializer(),
            get("${Config.PATH_SESSIONS}/$sessionId/messages", query),
        )
    }

    /** POST a message; returns "immediate" or "steer". 409 -> SessionNotLiveException. */
    suspend fun postMessage(sessionId: String, text: String): String {
        val body = json.encodeToString(PostMessageRequest.serializer(), PostMessageRequest(text))
        val response = json.decodeFromString(
            PostMessageResponse.serializer(),
            post("${Config.PATH_SESSIONS}/$sessionId/messages", body, JSON_MEDIA),
        )
        return response.delivered
    }

    /** Raw WAV upload (DESIGN: max 10 MB server-side; caller caps earlier). 503 -> BusyException. */
    suspend fun transcribe(sessionId: String, wav: ByteArray): String {
        val response = postRaw("${Config.PATH_SESSIONS}/$sessionId/transcribe", wav, WAV_MEDIA, uploadClient(requireSettings()))
        return json.decodeFromString(TranscribeResponse.serializer(), response).text
    }

    suspend fun ping(): Boolean = try {
        json.decodeFromString(PingResponse.serializer(), get(Config.PATH_PING, emptyMap())).ok
    } catch (e: ApiException) {
        false
    }

    // --- plumbing ---

    private suspend fun get(path: String, query: Map<String, String>): String {
        val settings = requireSettings()
        val urlBuilder = (settings.url.trimEnd('/') + path).toHttpUrl().newBuilder()
        query.forEach { (k, v) -> urlBuilder.addQueryParameter(k, v) }
        val request = Request.Builder()
            .url(urlBuilder.build())
            .header("Authorization", "Bearer ${settings.token}")
            .get()
            .build()
        return execute(pinnedClient(settings), request)
    }

    private suspend fun post(path: String, jsonBody: String, mediaType: okhttp3.MediaType): String {
        val settings = requireSettings()
        val request = Request.Builder()
            .url(settings.url.trimEnd('/') + path)
            .header("Authorization", "Bearer ${settings.token}")
            .post(jsonBody.toRequestBody(mediaType))
            .build()
        return execute(pinnedClient(settings), request)
    }

    private suspend fun postRaw(path: String, body: ByteArray, mediaType: okhttp3.MediaType, client: OkHttpClient): String {
        val settings = requireSettings()
        val request = Request.Builder()
            .url(settings.url.trimEnd('/') + path)
            .header("Authorization", "Bearer ${settings.token}")
            .post(body.toRequestBody(mediaType))
            .build()
        return execute(client, request)
    }

    private suspend fun execute(client: OkHttpClient, request: Request): String =
        withContext(Dispatchers.IO) {
            try {
                client.newCall(request).execute().use { response ->
                    val text = response.body?.string().orEmpty()
                    when {
                        response.isSuccessful -> text
                        response.code == 401 -> throw UnauthorizedException()
                        response.code == 409 -> throw SessionNotLiveException()
                        response.code == 503 -> throw BusyException()
                        else -> throw ApiException("HTTP ${response.code}")
                    }
                }
            } catch (e: java.io.IOException) {
                throw NetworkException("network failure", e)
            }
        }

    private suspend fun requireSettings(): Settings {
        val settings = prefs.current()
        if (!settings.isPaired) throw ApiException("not paired")
        return settings
    }

    private companion object {
        val JSON_MEDIA = "application/json; charset=utf-8".toMediaType()
        val WAV_MEDIA = "audio/wav".toMediaType()
    }
}
