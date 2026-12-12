package com.circus.standardmobile.data

import android.webkit.CookieManager
import kotlinx.coroutines.suspendCancellableCoroutine
import org.json.JSONArray
import org.json.JSONObject
import kotlin.coroutines.resume

/**
 * Android WebView shares one process-wide CookieManager.
 * To support up to 6 PlayNC accounts cleanly without overwriting sessions,
 * this helper snapshots and restores domain cookies per account index (1..6).
 */
object AccountCookieStore {
    private val COOKIE_DOMAINS = listOf(
        "https://lineageclassic.plaync.com",
        "https://plaync.com",
        "https://id.plaync.com",
        "https://login.plaync.com",
        "https://ncsoft.com"
    )

    fun saveCurrentCookiesForAccount(prefs: SecurePrefs, accountIndex: Int) {
        val cm = CookieManager.getInstance()
        cm.flush()
        val obj = JSONObject()
        for (domain in COOKIE_DOMAINS) {
            val raw = cm.getCookie(domain)
            if (!raw.isNullOrBlank()) {
                obj.put(domain, raw)
            }
        }
        prefs.setCookieSnapshot(accountIndex, obj.toString())
    }

    suspend fun restoreCookiesForAccount(prefs: SecurePrefs, accountIndex: Int) {
        val cm = CookieManager.getInstance()
        cm.setAcceptCookie(true)
        clearAllCookiesAwait(cm)

        val raw = prefs.getCookieSnapshot(accountIndex)
        if (raw.isNotBlank()) {
            val obj = runCatching { JSONObject(raw) }.getOrNull()
            if (obj != null) {
                for (domain in COOKIE_DOMAINS) {
                    val cookieLine = obj.optString(domain, "")
                    if (cookieLine.isBlank()) continue
                    val pairs = cookieLine.split(";").map { it.trim() }.filter { it.contains("=") }
                    for (pair in pairs) {
                        cm.setCookie(domain, "$pair; Path=/; Secure")
                    }
                }
            }
        }
        cm.flush()
    }

    suspend fun clearAccountCookies(prefs: SecurePrefs, accountIndex: Int) {
        prefs.setCookieSnapshot(accountIndex, "")
        val cm = CookieManager.getInstance()
        clearAllCookiesAwait(cm)
        cm.flush()
    }

    fun hasStoredSession(prefs: SecurePrefs, accountIndex: Int): Boolean {
        val raw = prefs.getCookieSnapshot(accountIndex)
        return raw.length > 20 && raw.contains("plaync.com")
    }

    private suspend fun clearAllCookiesAwait(cm: CookieManager) {
        suspendCancellableCoroutine { cont ->
            cm.removeAllCookies {
                if (cont.isActive) cont.resume(Unit)
            }
        }
    }
}
