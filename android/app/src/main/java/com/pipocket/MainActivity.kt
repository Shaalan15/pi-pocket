package com.pipocket

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import com.pipocket.ui.AppRoot
import com.pipocket.ui.PiPocketTheme

class MainActivity : ComponentActivity() {

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        val app = application as PiPocketApplication
        setContent {
            PiPocketTheme {
                AppRoot(app)
            }
        }
    }
}
