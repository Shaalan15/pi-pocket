package com.pipocket.ui

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

// Dark-first fixed palette (v1; no dynamic color).
private val PocketColorScheme = darkColorScheme(
    primary = Color(0xFF9CCC65),
    onPrimary = Color(0xFF1B2210),
    secondary = Color(0xFFB0BEC5),
    onSecondary = Color(0xFF1C2127),
    tertiary = Color(0xFF4FC3F7),
    background = Color(0xFF0F1210),
    onBackground = Color(0xFFE3E7E2),
    surface = Color(0xFF171B18),
    onSurface = Color(0xFFE3E7E2),
    surfaceVariant = Color(0xFF232821),
    onSurfaceVariant = Color(0xFFBDC5B9),
    error = Color(0xFFEF9A9A),
    onError = Color(0xFF3A1210),
)

@Composable
fun PiPocketTheme(content: @Composable () -> Unit) {
    MaterialTheme(colorScheme = PocketColorScheme, content = content)
}
