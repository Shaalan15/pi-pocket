package com.pipocket.net

import com.pipocket.Config
import com.pipocket.data.Settings
import com.pipocket.model.WsClientOp
import com.pipocket.model.WsServerEvent
import java.util.concurrent.TimeUnit
import kotlinx.serialization.json.Json
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener

/**
 * Live tail over the DESIGN.md WebSocket (GET /api/v1/live, Bearer auth header or ?token=).
 * Client sends {"op":"subscribe","sessionId":...}; server pushes {"type":"message",...} and
 * {"type":"state"}. The server heartbeats every 30 s (2 missed -> close), so the VM drives
 * reconnects through [Listener.onClosed]; this class owns exactly one connection attempt.
 */
class LiveSocket(
    private val settings: Settings,
    private val json: Json,
    private val baseClient: OkHttpClient,
    private val listener: Listener,
) {

    interface Listener {
        fun onOpen()
        fun onEvent(event: WsServerEvent)
        /** cause == null: clean close from server. Non-null: failure/loss -> caller should reconnect. */
        fun onClosed(cause: String?)
    }

    // Ping interval well under the server's 30 s heartbeat so idle connections stay alive.
    private val client = baseClient.newBuilder()
        .pingInterval(20, TimeUnit.SECONDS)
        .build()

    private var webSocket: WebSocket? = null

    fun connect() {
        val url = (settings.url.trimEnd('/') + Config.PATH_WS).toHttpUrl()
        val request = Request.Builder()
            .url(url)
            .header("Authorization", "Bearer ${settings.token}")
            .build()
        webSocket = client.newWebSocket(request, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                listener.onOpen()
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                val event = runCatching { json.decodeFromString(WsServerEvent.serializer(), text) }
                    .getOrNull() ?: return
                listener.onEvent(event)
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                listener.onClosed(null)
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                listener.onClosed(t.message ?: "websocket failure")
            }
        })
    }

    fun send(op: WsClientOp) {
        webSocket?.send(json.encodeToString(WsClientOp.serializer(), op))
    }

    fun subscribe(sessionId: String) {
        send(WsClientOp(Config.OP_SUBSCRIBE, sessionId))
    }

    fun close() {
        webSocket?.close(1000, null)
        webSocket = null
    }
}
