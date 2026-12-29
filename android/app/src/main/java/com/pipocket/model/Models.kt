package com.pipocket.model

import com.pipocket.Config
import kotlinx.serialization.Serializable

/** QR payload printed by the pi extension (`/pocket`): {"v":1,"url":...,"token":...,"pin":...}. */
@Serializable
data class PairQr(
    val v: Int = 0,
    val url: String = "",
    val token: String = "",
    val pin: String = "",
)

/** GET /api/v1/state response. */
@Serializable
data class StateResponse(
    val machine: String = "",
    val sessions: List<SessionInfo> = emptyList(),
)

/** Session entry as served by the leader (DESIGN.md REST API section). */
@Serializable
data class SessionInfo(
    val id: String = "",
    val file: String = "",
    val cwd: String = "",
    val name: String? = null,
    val mtime: String = "",
    val live: Boolean = false,
    val ownedByPid: Long? = null,
    val model: String? = null,
)

/** GET /api/v1/sessions/:id/messages response (ordered oldest -> newest). */
@Serializable
data class MessagesPage(
    val messages: List<Msg> = emptyList(),
)

/** A single user/assistant message entry. */
@Serializable
data class Msg(
    val entryId: String = "",
    val ts: String = "",
    val role: String = "",
    val text: String = "",
)

/** POST /api/v1/sessions/:id/messages request body. */
@Serializable
data class PostMessageRequest(
    val text: String,
    val source: String = Config.SOURCE_APP,
)

/** POST /api/v1/sessions/:id/messages response (202). */
@Serializable
data class PostMessageResponse(
    val delivered: String = "",
)

/** POST /api/v1/sessions/:id/transcribe response. */
@Serializable
data class TranscribeResponse(
    val text: String = "",
)

/** Error envelope: {"error": "session-not-live" | "busy" | ...}. */
@Serializable
data class ErrorResponse(
    val error: String = "",
)

/** GET /api/v1/ping response (health, no auth). */
@Serializable
data class PingResponse(
    val ok: Boolean = false,
    val pid: Long = 0,
    val isLeader: Boolean = false,
)

/** Client -> server WebSocket op: {"op":"subscribe"|"unsubscribe","sessionId":...}. */
@Serializable
data class WsClientOp(
    val op: String,
    val sessionId: String? = null,
)

/** Server -> client WebSocket event: {"type":"message","sessionId":...,"message":Msg} or {"type":"state"}. */
@Serializable
data class WsServerEvent(
    val type: String = "",
    val sessionId: String? = null,
    val message: Msg? = null,
)
