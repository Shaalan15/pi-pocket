package com.pipocket

/**
 * Server contract paths from DESIGN.md (single source of truth for the app).
 * Note the WebSocket endpoint is GET /api/v1/live per DESIGN.md, not /api/v1/ws.
 */
object Config {
    const val PATH_STATE = "/api/v1/state"
    const val PATH_SESSIONS = "/api/v1/sessions"
    const val PATH_CA_PEM = "/api/v1/ca-pem"
    const val PATH_PING = "/api/v1/ping"
    const val PATH_WS = "/api/v1/live"

    // JSON field values defined by DESIGN.md.
    const val SOURCE_APP = "app"
    const val OP_SUBSCRIBE = "subscribe"
    const val EVENT_MESSAGE = "message"
    const val EVENT_STATE = "state"

    // Extra carried by com.journeyapps.barcodescanner.CaptureActivity results
    // (IntentIntegrator protocol; kept as a literal to avoid depending on lib internals).
    const val ZXING_EXTRA_SCAN_RESULT = "SCAN_RESULT"
}
