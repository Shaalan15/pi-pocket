package com.pipocket.viewmodel

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.pipocket.PiPocketApplication
import com.pipocket.model.SessionInfo
import com.pipocket.net.NetworkException
import com.pipocket.net.UnauthorizedException
import com.pipocket.util.toUserMessage
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class SessionsUiState(
    val loading: Boolean = false,
    val machine: String = "",
    val sessions: List<SessionInfo> = emptyList(),
    val error: String? = null,
    /** After repeated network failures the UI offers a re-pair path (offline banner). */
    val showRePairHint: Boolean = false,
)

class SessionsViewModel(private val app: PiPocketApplication) : ViewModel() {

    private val _state = MutableStateFlow(SessionsUiState())
    val state: StateFlow<SessionsUiState> = _state.asStateFlow()

    private var networkFailures = 0

    init {
        refresh()
    }

    fun refresh() {
        if (_state.value.loading) return
        viewModelScope.launch {
            _state.update { it.copy(loading = true, error = null) }
            try {
                val response = app.api.getState()
                networkFailures = 0
                _state.update {
                    it.copy(
                        loading = false,
                        machine = response.machine,
                        sessions = response.sessions,
                        error = null,
                        showRePairHint = it.showRePairHint && !response.sessions.isEmpty(),
                    )
                }
            } catch (e: Exception) {
                if (e is NetworkException) networkFailures++
                if (e is UnauthorizedException) networkFailures = 2 // re-pair hint immediately
                val hint = networkFailures >= 2
                _state.update { it.copy(loading = false, error = e.toUserMessage(), showRePairHint = hint) }
            }
        }
    }

    fun unpair() {
        viewModelScope.launch { app.prefs.clear() } // AppRoot falls back to the Pair screen
    }
}

class SessionsViewModelFactory(private val app: PiPocketApplication) : ViewModelProvider.Factory {
    @Suppress("UNCHECKED_CAST")
    override fun <T : ViewModel> create(modelClass: Class<T>): T = SessionsViewModel(app) as T
}
