package com.pipocket

import android.app.Application
import com.pipocket.data.Prefs
import com.pipocket.net.PocketApi

/**
 * Manual DI container (the whole app: no Dagger needed at this size).
 * Singletons live on the Application; ViewModels receive this instance.
 */
class PiPocketApplication : Application() {

    lateinit var prefs: Prefs
        private set
    lateinit var api: PocketApi
        private set

    override fun onCreate() {
        super.onCreate()
        prefs = Prefs(this)
        api = PocketApi(prefs)
    }
}
