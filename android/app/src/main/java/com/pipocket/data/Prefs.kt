package com.pipocket.data

import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import java.util.Base64
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map

// Pairing state per DESIGN.md: DataStore (no EncryptedSharedPreferences; deprecated lib).
// Values are not secrets at rest on a personal phone for a LAN-only tool — decision recorded
// in DESIGN ("worker decides, prefer DataStore to dodge deprecated lib").
private val Context.dataStore: DataStore<Preferences> by preferencesDataStore(name = "pi_pocket")

data class Settings(
    val url: String = "",
    val token: String = "",
    val caDerBase64: String = "",
    val pinHex: String = "",
) {
    val isPaired: Boolean
        get() = url.isNotBlank() && token.isNotBlank() && caDerBase64.isNotBlank()

    fun caDerBytes(): ByteArray = Base64.getDecoder().decode(caDerBase64)
}

class Prefs(context: Context) {

    private val store = context.applicationContext.dataStore

    val flow: Flow<Settings> = store.data.map { prefs ->
        Settings(
            url = prefs[KEY_URL].orEmpty(),
            token = prefs[KEY_TOKEN].orEmpty(),
            caDerBase64 = prefs[KEY_CA_DER].orEmpty(),
            pinHex = prefs[KEY_PIN].orEmpty(),
        )
    }

    suspend fun current(): Settings = flow.first()

    suspend fun savePairing(url: String, token: String, caDerBase64: String, pinHex: String) {
        store.edit { prefs ->
            prefs[KEY_URL] = url
            prefs[KEY_TOKEN] = token
            prefs[KEY_CA_DER] = caDerBase64
            prefs[KEY_PIN] = pinHex
        }
    }

    suspend fun clear() {
        store.edit { it.clear() }
    }

    private companion object {
        val KEY_URL = stringPreferencesKey("url")
        val KEY_TOKEN = stringPreferencesKey("token")
        val KEY_CA_DER = stringPreferencesKey("caDerBase64")
        val KEY_PIN = stringPreferencesKey("pin")
    }
}
