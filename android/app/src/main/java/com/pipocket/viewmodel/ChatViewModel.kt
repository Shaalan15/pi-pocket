package com.pipocket.viewmodel

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.pipocket.Config
import com.pipocket.PiPocketApplication
import com.pipocket.audio.WavRecorder
import com.pipocket.net.LiveSocket
import com.pipocket.model.Msg
import com.pipocket.model.WsServerEvent
import com.pipocket.util.toUserMessage
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class ChatUiState(
    val messages: List<Msg> = emptyList(),
    val loadingHistory: Boolean = false,
    val canLoadEarlier: Boolean = false,
    val composer: String = "",
    val sending: Boolean = false,
    val recording: Boolean = false,
    val transcribing: Boolean = false,
    val live: Boolean = false,
    val wsConnected: Boolean = false,
    val error: String? = null,
    val info: String? = null,
)

/**
 * One open chat: history from GET messages (paginated `before`), live tail over the DESIGN.md
 * WebSocket with auto-reconnect backoff, composer sends via POST (409/503 surfaced), and
 * tap-start/tap-stop WAV recording uploaded to the transcribe endpoint (transcript lands in
 * the composer for review before the user sends it).
 */
class ChatViewModel(
    private val app: PiPocketApplication,
    private val sessionId: String,
    sessionLive: Boolean,
) : ViewModel(), LiveSocket.Listener {

    private val recorder = WavRecorder(viewModelScope)
    private var socket: LiveSocket? = null
    private var reconnectDelaySeconds = 2L
    private var started = false

    private val _state = MutableStateFlow(ChatUiState(live = sessionLive))
    val state: StateFlow<ChatUiState> = _state.asStateFlow()

    fun start() {
        if (started) return
        started = true
        viewModelScope.launch {
            loadHistory()
            openSocket()
        }
    }

    private suspend fun loadHistory(before: String? = null) {
        if (before == null) _state.update { it.copy(loadingHistory = true) }
        try {
            val page = app.api.getMessages(sessionId, PAGE_LIMIT, before)
            _state.update { current ->
                val merged = if (before == null) {
                    page.messages
                } else {
                    // Dedupe defensively: a live-tail message could also appear in the page.
                    val seen = current.messages.mapTo(HashSet()) { it.entryId }
                    page.messages.filterNot { it.entryId in seen } + current.messages
                }
                current.copy(
                    loadingHistory = false,
                    messages = merged,
                    canLoadEarlier = page.messages.size >= PAGE_LIMIT,
                    error = null,
                )
            }
        } catch (e: Exception) {
            _state.update { it.copy(loadingHistory = false, error = e.toUserMessage()) }
        }
    }

    fun loadEarlier() {
        val oldest = _state.value.messages.minByOrNull { it.ts }?.entryId ?: return
        if (_state.value.loadingHistory) return
        viewModelScope.launch { loadHistory(oldest) }
    }

    fun onComposerChange(text: String) {
        _state.update { it.copy(composer = text) }
    }

    fun send() {
        val text = _state.value.composer.trim()
        if (text.isEmpty() || _state.value.sending) return
        viewModelScope.launch {
            _state.update { it.copy(sending = true, error = null) }
            try {
                val delivered = app.api.postMessage(sessionId, text)
                _state.update { it.copy(sending = false, composer = "") }
                // pi echoes every appended message back over the socket (source=app marks ours),
                // so we don't append locally — that would double-render while live.
                if (delivered == "steer") _state.update { it.copy(info = "Message steered into the running turn.") }
            } catch (e: Exception) {
                _state.update { it.copy(sending = false, error = e.toUserMessage()) }
            }
        }
    }

    /** Mic button: tap starts capture, tap again stops and uploads for transcription. */
    fun toggleRecording() {
        viewModelScope.launch {
            if (!_state.value.recording) {
                _state.update { it.copy(error = null) }
                if (recorder.start()) _state.update { it.copy(recording = true) }
                else _state.update { it.copy(error = "Microphone unavailable on this device.") }
                return@launch
            }
            val wav = recorder.stop()
            val trimmed = recorder.lastStoppedByCap
            _state.update { it.copy(recording = false) }
            if (wav == null) {
                _state.update { it.copy(error = "Recording was empty.") }
                return@launch
            }
            _state.update { it.copy(transcribing = true, error = null) }
            try {
                val text = app.api.transcribe(sessionId, wav)
                _state.update { current ->
                    current.copy(
                        transcribing = false,
                        composer = if (current.composer.isBlank()) text else current.composer + "\n" + text,
                        info = if (trimmed) "Recording trimmed to the max upload size." else current.info,
                    )
                }
            } catch (e: Exception) {
                _state.update { it.copy(transcribing = false, error = e.toUserMessage()) }
            }
        }
    }

    fun cancelRecording() {
        viewModelScope.launch {
            recorder.cancel()
            _state.update { it.copy(recording = false) }
        }
    }

    fun consumeError() {
        _state.update { it.copy(error = null) }
    }

    /** Banner "Retry": re-read history and re-establish the live socket (DESIGN.md backoff). */
    fun retry() {
        viewModelScope.launch {
            loadHistory()
            socket?.close()
        }
    }

    fun consumeInfo() {
        _state.update { it.copy(info = null) }
    }

    // --- WebSocket plumbing (DESIGN.md: subscribe op in, message/state events out) ---

    private suspend fun openSocket() {
        val settings = app.prefs.current()
        if (!settings.isPaired) return
        val newSocket = LiveSocket(settings, app.api.json, app.api.pinnedClient(settings), this)
        socket = newSocket
        newSocket.connect()
    }

    override fun onOpen() {
        reconnectDelaySeconds = INITIAL_RECONNECT_DELAY_SECONDS
        _state.update { it.copy(wsConnected = true) }
        socket?.subscribe(sessionId)
    }

    override fun onEvent(event: WsServerEvent) {
        when (event.type) {
            Config.EVENT_MESSAGE -> {
                if (event.sessionId != sessionId) return
                val msg = event.message ?: return
                if (_state.value.messages.any { it.entryId == msg.entryId }) return
                _state.update { it.copy(messages = it.messages + msg) }
            }
            // DESIGN: server emits {"type":"state"} when the session set changes; we re-read
            // state so this chat's live flag and the sessions screen stay accurate.
            Config.EVENT_STATE -> viewModelScope.launch {
                try {
                    val response = app.api.getState()
                    val me = response.sessions.firstOrNull { it.id == sessionId }
                    _state.update { it.copy(live = me?.live ?: it.live, error = null) }
                } catch (e: Exception) {
                    _state.update { it.copy(error = e.toUserMessage()) }
                }
            }
        }
    }

    override fun onClosed(cause: String?) {
        _state.update { it.copy(wsConnected = false) }
        // Reconnect on every close — the server may close after missed heartbeats (DESIGN.md).
        // viewModelScope is already cancelled by the time onCleared() tears the socket down,
        // so this launch simply does not run when the screen is gone.
        viewModelScope.launch {
            delay(reconnectDelaySeconds * 1000)
            reconnectDelaySeconds = (reconnectDelaySeconds * 2).coerceAtMost(MAX_RECONNECT_DELAY_SECONDS)
            openSocket()
        }
    }

    override fun onCleared() {
        socket?.close()
        socket = null
    }

    private companion object {
        const val PAGE_LIMIT = 200
        const val INITIAL_RECONNECT_DELAY_SECONDS = 2L
        const val MAX_RECONNECT_DELAY_SECONDS = 30L
    }
}

class ChatViewModelFactory(
    private val app: PiPocketApplication,
    private val sessionId: String,
    private val sessionLive: Boolean,
) : ViewModelProvider.Factory {
    @Suppress("UNCHECKED_CAST")
    override fun <T : ViewModel> create(modelClass: Class<T>): T =
        ChatViewModel(app, sessionId, sessionLive) as T
}
