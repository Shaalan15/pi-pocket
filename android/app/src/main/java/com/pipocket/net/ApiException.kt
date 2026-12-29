package com.pipocket.net

open class ApiException(message: String, cause: Throwable? = null) : Exception(message, cause)

/** HTTP 401: token rejected -> app should re-pair. */
class UnauthorizedException : ApiException("unauthorized")

/** HTTP 409 from POST messages: the session is not live on the PC (DESIGN.md). */
class SessionNotLiveException : ApiException("session-not-live")

/** HTTP 503 from POST transcribe: another transcription is running (DESIGN.md). */
class BusyException : ApiException("busy")

/** Network-level failure (offline, DNS, TLS handshake, timeout). */
class NetworkException(message: String, cause: Throwable? = null) : ApiException(message, cause)
