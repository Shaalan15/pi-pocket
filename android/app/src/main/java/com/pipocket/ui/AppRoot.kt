package com.pipocket.ui

import androidx.activity.compose.BackHandler
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import com.pipocket.PiPocketApplication
import com.pipocket.data.Settings
import com.pipocket.model.SessionInfo
import com.pipocket.viewmodel.ChatViewModel
import com.pipocket.viewmodel.ChatViewModelFactory
import com.pipocket.viewmodel.PairViewModel
import com.pipocket.viewmodel.PairViewModelFactory
import com.pipocket.viewmodel.SessionsViewModel
import com.pipocket.viewmodel.SessionsViewModelFactory

/**
 * State-based navigation (no navigation library): Pair while unpaired, then Sessions;
 * opening a session stacks Chat over it. The branch reacts to persisted pairing state, so
 * unpair() from the sessions screen falls back to Pair.
 */
@Composable
fun AppRoot(app: PiPocketApplication) {
    val settings by app.prefs.flow.collectAsStateWithLifecycle(initialValue = Settings())
    if (!settings.isPaired) {
        val pairViewModel = viewModel<PairViewModel>(factory = PairViewModelFactory(app))
        PairScreen(pairViewModel)
    } else {
        PairedBranch(app)
    }
}

@Composable
private fun PairedBranch(app: PiPocketApplication) {
    var openSession by remember { mutableStateOf<SessionInfo?>(null) }
    val session = openSession
    if (session == null) {
        val sessionsViewModel = viewModel<SessionsViewModel>(factory = SessionsViewModelFactory(app))
        SessionsScreen(
            viewModel = sessionsViewModel,
            onOpen = { openSession = it },
            onRePair = { sessionsViewModel.unpair() },
        )
    } else {
        BackHandler { openSession = null }
        // Keyed per session id: the factory only runs on first creation, so the store must
        // hold one ChatViewModel per session.
        val chatViewModel = viewModel<ChatViewModel>(
            key = session.id,
            factory = ChatViewModelFactory(app, session.id, session.live),
        )
        ChatScreen(viewModel = chatViewModel, session = session, onBack = { openSession = null })
    }
}
