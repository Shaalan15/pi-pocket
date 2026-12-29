package com.pipocket.viewmodel

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.pipocket.PiPocketApplication
import com.pipocket.model.PairQr
import com.pipocket.util.toUserMessage
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class PairUiState(
    val busy: Boolean = false,
    val error: String? = null,
    val lastScan: String? = null,
)

/**
 * Pairing screen model: accepts either a scanned QR payload (DESIGN.md JSON, handled once)
 * or manually entered url/token/pin, then runs the TOFU ca-pem verification in PocketApi.
 */
class PairViewModel(private val app: PiPocketApplication) : ViewModel() {

    private val _state = MutableStateFlow(PairUiState())
    val state: StateFlow<PairUiState> = _state.asStateFlow()

    private var scanHandled = false

    fun submitQr(raw: String) {
        if (scanHandled) return
        scanHandled = true
        val qr = runCatching { app.api.json.decodeFromString(PairQr.serializer(), raw.trim()) }.getOrNull()
        if (qr == null || qr.url.isBlank() || qr.token.isBlank() || qr.pin.isBlank()) {
            scanHandled = false // let the user retry with a different code
            _state.update { it.copy(error = "QR payload is not a pi-pocket pairing code") }
            return
        }
        _state.update { it.copy(lastScan = "Scanned ${qr.url}") }
        submit(qr.url, qr.token, qr.pin)
    }

    fun submitManual(url: String, token: String, pin: String) {
        val problems = mutableListOf<String>()
        if (!url.startsWith("https://")) problems += "url must start with https://"
        if (token.isBlank()) problems += "token is required"
        if (!Regex("^[0-9a-fA-F]{64}$").matches(pin.trim())) problems += "pin must be 64 hex chars"
        if (problems.isNotEmpty()) {
            _state.update { it.copy(error = problems.joinToString("; ")) }
            return
        }
        submit(url.trim(), token.trim(), pin.trim())
    }

    private fun submit(url: String, token: String, pin: String) {
        if (_state.value.busy) return
        viewModelScope.launch {
            _state.update { it.copy(busy = true, error = null) }
            try {
                app.api.pair(PairQr(v = 1, url = url, token = token, pin = pin))
                _state.update { it.copy(busy = false) } // AppRoot navigates on persisted prefs
            } catch (e: Exception) {
                scanHandled = false
                _state.update { it.copy(busy = false, error = e.toUserMessage()) }
            }
        }
    }
}

class PairViewModelFactory(private val app: PiPocketApplication) : ViewModelProvider.Factory {
    @Suppress("UNCHECKED_CAST")
    override fun <T : ViewModel> create(modelClass: Class<T>): T = PairViewModel(app) as T
}
