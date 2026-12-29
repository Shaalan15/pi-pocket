package com.pipocket.util

import java.time.Duration
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

/** Compact English relative time for the sessions list (v1 hardcodes English; only
 *  app_name lives in strings.xml). Returns "" for unparseable timestamps. */
object RelativeTime {

    fun format(iso: String?, now: Instant = Instant.now()): String {
        if (iso.isNullOrBlank()) return ""
        val then = runCatching { Instant.parse(iso) }.getOrNull() ?: return ""
        val seconds = Duration.between(then, now).coerceAtLeast(Duration.ZERO).seconds
        return when {
            seconds < 60 -> "now"
            seconds < 3600 -> "${seconds / 60}m ago"
            seconds < 86400 -> "${seconds / 3600}h ago"
            seconds < 604800 -> "${seconds / 86400}d ago"
            else -> DateTimeFormatter.ofPattern("MMM d").format(then.atZone(ZoneId.systemDefault()))
        }
    }
}
