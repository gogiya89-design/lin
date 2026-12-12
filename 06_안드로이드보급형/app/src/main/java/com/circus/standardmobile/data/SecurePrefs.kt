package com.circus.standardmobile.data

import android.content.Context
import android.content.SharedPreferences
import android.os.Build
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import java.util.UUID

class SecurePrefs(context: Context) {
    private val appContext = context.applicationContext

    private val prefs: SharedPreferences by lazy {
        val masterKey = MasterKey.Builder(appContext)
            .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
            .build()
        EncryptedSharedPreferences.create(
            appContext,
            "circus_mobile_secure_prefs",
            masterKey,
            EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
            EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM
        )
    }

    var serverUrl: String
        get() = (prefs.getString(KEY_SERVER_URL, DEFAULT_SERVER_URL) ?: DEFAULT_SERVER_URL)
            .trim()
            .trimEnd('/')
            .ifEmpty { DEFAULT_SERVER_URL }
        set(value) {
            val cleaned = value.trim().trimEnd('/')
            if (cleaned.startsWith("https://")) {
                prefs.edit().putString(KEY_SERVER_URL, cleaned).apply()
            }
        }

    var uploadToken: String
        get() = (prefs.getString(KEY_UPLOAD_TOKEN, "") ?: "").trim()
        set(value) {
            prefs.edit().putString(KEY_UPLOAD_TOKEN, value.trim()).apply()
        }

    var activeAccountIndex: Int
        get() = prefs.getInt(KEY_ACTIVE_ACCOUNT, 1).coerceIn(1, MAX_ACCOUNTS)
        set(value) {
            prefs.edit().putInt(KEY_ACTIVE_ACCOUNT, value.coerceIn(1, MAX_ACCOUNTS)).apply()
        }

    var autoEnabled: Boolean
        get() = prefs.getBoolean(KEY_AUTO_ENABLED, false)
        set(value) {
            prefs.edit().putBoolean(KEY_AUTO_ENABLED, value).apply()
        }

    var autoIntervalMinutes: Int
        get() {
            val raw = prefs.getInt(KEY_AUTO_INTERVAL_MIN, 30)
            return if (raw in ALLOWED_INTERVALS) raw else 30
        }
        set(value) {
            val chosen = if (value in ALLOWED_INTERVALS) value else 30
            prefs.edit().putInt(KEY_AUTO_INTERVAL_MIN, chosen).apply()
        }

    fun getOrCreateDeviceHwid(): String {
        val existing = (prefs.getString(KEY_DEVICE_HWID, "") ?: "").trim()
        if (existing.length >= 16) return existing
        val created = "AND1_" + UUID.randomUUID().toString().replace("-", "")
        prefs.edit().putString(KEY_DEVICE_HWID, created).apply()
        return created
    }

    fun getDeviceLabel(): String {
        val manufacturer = (Build.MANUFACTURER ?: "").trim()
        val model = (Build.MODEL ?: "Android").trim()
        return listOf(manufacturer, model).filter { it.isNotEmpty() }.joinToString(" ").take(48)
    }

    fun accountLabel(index: Int = activeAccountIndex): String = "계정${index.coerceIn(1, MAX_ACCOUNTS)}"

    fun getLastStatus(index: Int = activeAccountIndex): String =
        prefs.getString("acc_status_${index.coerceIn(1, MAX_ACCOUNTS)}", "대기 중 (PlayNC 로그인 필요)") ?: "대기 중"

    fun setLastStatus(index: Int, status: String) {
        prefs.edit().putString("acc_status_${index.coerceIn(1, MAX_ACCOUNTS)}", status).apply()
    }

    fun getLastCharacterName(index: Int = activeAccountIndex): String =
        prefs.getString("acc_char_${index.coerceIn(1, MAX_ACCOUNTS)}", "") ?: ""

    fun setLastCharacterName(index: Int, name: String) {
        prefs.edit().putString("acc_char_${index.coerceIn(1, MAX_ACCOUNTS)}", name.trim()).apply()
    }

    fun getLastSyncTime(index: Int = activeAccountIndex): String =
        prefs.getString("acc_sync_at_${index.coerceIn(1, MAX_ACCOUNTS)}", "") ?: ""

    fun setLastSyncTime(index: Int, isoOrReadable: String) {
        prefs.edit().putString("acc_sync_at_${index.coerceIn(1, MAX_ACCOUNTS)}", isoOrReadable).apply()
    }

    fun getCookieSnapshot(index: Int): String =
        prefs.getString("acc_cookies_${index.coerceIn(1, MAX_ACCOUNTS)}", "") ?: ""

    fun setCookieSnapshot(index: Int, rawJson: String) {
        prefs.edit().putString("acc_cookies_${index.coerceIn(1, MAX_ACCOUNTS)}", rawJson).apply()
    }

    fun hasLoggedInSession(index: Int): Boolean =
        prefs.getBoolean("acc_logged_in_${index.coerceIn(1, MAX_ACCOUNTS)}", false)

    fun setLoggedInSession(index: Int, loggedIn: Boolean) {
        prefs.edit().putBoolean("acc_logged_in_${index.coerceIn(1, MAX_ACCOUNTS)}", loggedIn).apply()
    }

    fun getLastRunMessage(): String = prefs.getString(KEY_LAST_RUN_MSG, "") ?: ""

    fun setLastRunMessage(msg: String) {
        prefs.edit().putString(KEY_LAST_RUN_MSG, msg).apply()
    }

    fun getLastLog(index: Int = activeAccountIndex): String =
        prefs.getString("acc_log_${index.coerceIn(1, MAX_ACCOUNTS)}", "") ?: ""

    fun setLastLog(index: Int, log: String) {
        prefs.edit().putString("acc_log_${index.coerceIn(1, MAX_ACCOUNTS)}", log).apply()
    }

    companion object {
        const val DEFAULT_SERVER_URL = "https://lin.pierrot.workers.dev"
        const val MAX_ACCOUNTS = 6
        val ALLOWED_INTERVALS = setOf(10, 20, 30, 60)

        private const val KEY_SERVER_URL = "server_url"
        private const val KEY_UPLOAD_TOKEN = "upload_token"
        private const val KEY_ACTIVE_ACCOUNT = "active_account_index"
        private const val KEY_AUTO_ENABLED = "auto_enabled"
        private const val KEY_AUTO_INTERVAL_MIN = "auto_interval_minutes"
        private const val KEY_DEVICE_HWID = "device_hwid"
        private const val KEY_LAST_RUN_MSG = "last_run_msg"
    }
}
