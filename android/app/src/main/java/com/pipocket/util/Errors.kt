package com.pipocket.util

import com.pipocket.net.ApiException
import com.pipocket.net.BusyException
import com.pipocket.net.NetworkException
import com.pipocket.net.SessionNotLiveException
import com.pipocket.net.UnauthorizedException

/** User-facing rendering of server/API failures (surfaced via banners and snackbars). */
fun Throwable.toUserMessage(): String = when (this) {
    is UnauthorizedException -> "Server rejected the pairing token — re-pair."
    is SessionNotLiveException -> "Session is not live on the PC — start `pi` there first."
    is BusyException -> "Server busy — another transcription is still running."
    is NetworkException -> "Can't reach the server (offline?)."
    is ApiException -> message ?: "Request failed."
    else -> "Unexpected error: ${message ?: this}"
}
