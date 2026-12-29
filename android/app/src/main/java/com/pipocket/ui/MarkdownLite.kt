package com.pipocket.ui

import androidx.compose.foundation.layout.Column
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontFamily

/** A run of message text; `code == true` means it came from a ``` fence and renders monospace. */
data class Segment(val text: String, val code: Boolean)

/**
 * Minimal markdown handling for v1 (no markdown library): only fenced code blocks are split
 * out for monospace rendering; everything else stays plain text. An unterminated fence
 * (possible in a live-streamed message) is left as plain text.
 */
object MarkdownLite {

    private val FENCE = Regex("```[a-zA-Z0-9_+.-]*\\n(.*?)```", RegexOption.DOT_MATCHES_ALL)

    fun segments(text: String): List<Segment> {
        val out = mutableListOf<Segment>()
        var last = 0
        for (match in FENCE.findAll(text)) {
            if (match.range.first > last) {
                out += Segment(text.substring(last, match.range.first).trimEnd('\n'), false)
            }
            out += Segment(match.groupValues[1].trimEnd('\n'), true)
            last = match.range.last + 1
        }
        if (last < text.length) out += Segment(text.substring(last), false)
        return if (out.isEmpty()) listOf(Segment(text, false)) else out
    }
}

/** Renders a message body with code-fence segments in monospace. */
@Composable
fun MessageBodySegments(text: String, contentColor: Color, modifier: Modifier = Modifier) {
    Column(modifier) {
        MarkdownLite.segments(text).forEach { segment ->
            if (segment.code) {
                Text(
                    segment.text,
                    style = MaterialTheme.typography.bodyMedium,
                    fontFamily = FontFamily.Monospace,
                    color = contentColor,
                )
            } else {
                Text(segment.text, style = MaterialTheme.typography.bodyMedium, color = contentColor)
            }
        }
    }
}
