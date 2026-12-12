package com.circus.standardmobile.data

import android.webkit.CookieManager
import android.webkit.WebView
import androidx.webkit.ProfileStore
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import kotlinx.coroutines.suspendCancellableCoroutine
import org.json.JSONObject
import kotlin.coroutines.resume

/**
 * Isolates PlayNC/NCSoft login sessions across up to 6 account slots.
 *
 * Primary path (modern System WebView with MULTI_PROFILE):
 *   Uses AndroidX WebKit ProfileStore ("circus_acc_1" .. "circus_acc_6") so each account
 *   has its own native CookieManager, HttpOnly cookies, and Web Storage without ever
 *   clearing or rewriting live cookies.
 *
 * Fallback path (older WebView without MULTI_PROFILE):
 *   Tracks the currently active slot and only swaps cookies when switching to a DIFFERENT
 *   account, preserving domain-wide (.plaync.com / .ncsoft.com / .nc.com) cookie attributes
 *   and never wiping cookies for the account already loaded in WebView.
 */
object AccountCookieStore {
    private val COOKIE_DOMAINS = listOf(
        "https://lineageclassic.plaync.com",
        "https://plaync.com",
        "https://id.plaync.com",
        "https://login.plaync.com",
        "https://accounts.plaync.com",
        "https://ncsoft.com",
        "https://id.ncsoft.com",
        "https://login.ncsoft.com",
        "https://nc.com"
    )

    @Volatile
    private var activeLegacySlot: Int = -1

    fun supportsMultiProfile(): Boolean =
        WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)

    fun profileName(accountIndex: Int): String =
        "circus_acc_${accountIndex.coerceIn(1, SecurePrefs.MAX_ACCOUNTS)}"

    /**
     * Must be called on the UI thread BEFORE [webView] loads any URL.
     */
    fun bindProfileToWebView(webView: WebView, accountIndex: Int) {
        val cm = getCookieManagerForAccount(accountIndex)
        cm.setAcceptCookie(true)
        cm.setAcceptThirdPartyCookies(webView, true)

        if (supportsMultiProfile()) {
            val name = profileName(accountIndex)
            runCatching {
                ProfileStore.getInstance().getOrCreateProfile(name)
                WebViewCompat.setProfile(webView, name)
            }
        }
    }

    fun getCookieManagerForAccount(accountIndex: Int): CookieManager {
        if (supportsMultiProfile()) {
            val name = profileName(accountIndex)
            val profileCm = runCatching {
                ProfileStore.getInstance().getOrCreateProfile(name).cookieManager
            }.getOrNull()
            if (profileCm != null) return profileCm
        }
        return CookieManager.getInstance()
    }

    fun saveCurrentCookiesForAccount(prefs: SecurePrefs, accountIndex: Int) {
        val cm = getCookieManagerForAccount(accountIndex)
        cm.flush()
        val obj = JSONObject()
        for (domain in COOKIE_DOMAINS) {
            val raw = runCatching { cm.getCookie(domain) }.getOrNull()
            if (!raw.isNullOrBlank()) {
                obj.put(domain, raw)
            }
        }
        if (obj.length() > 0) {
            prefs.setCookieSnapshot(accountIndex, obj.toString())
        }
        if (!supportsMultiProfile()) {
            activeLegacySlot = accountIndex.coerceIn(1, SecurePrefs.MAX_ACCOUNTS)
        }
    }

    suspend fun prepareAccountSession(prefs: SecurePrefs, accountIndex: Int) {
        val idx = accountIndex.coerceIn(1, SecurePrefs.MAX_ACCOUNTS)
        if (supportsMultiProfile()) {
            // Native profile already isolates cookies & storage for this account; never wipe them.
            runCatching { getCookieManagerForAccount(idx).flush() }
            return
        }

        val cm = CookieManager.getInstance()
        cm.setAcceptCookie(true)

        // CRITICAL: Never wipe cookies when collecting/opening the SAME account already in WebView.
        if (activeLegacySlot == idx) {
            val currentLive = runCatching { cm.getCookie("https://lineageclassic.plaync.com") }.getOrNull()
            if (!currentLive.isNullOrBlank()) {
                cm.flush()
                return
            }
        } else if (activeLegacySlot in 1..SecurePrefs.MAX_ACCOUNTS) {
            saveCurrentCookiesForAccount(prefs, activeLegacySlot)
        }

        val raw = prefs.getCookieSnapshot(idx)
        // If no other account has been loaded yet and live cookies already exist for PlayNC, keep them.
        if (activeLegacySlot == -1 && raw.isBlank()) {
            val currentLive = runCatching { cm.getCookie("https://lineageclassic.plaync.com") }.getOrNull()
            if (!currentLive.isNullOrBlank()) {
                activeLegacySlot = idx
                cm.flush()
                return
            }
        }

        clearAllCookiesAwait(cm)
        if (raw.isNotBlank()) {
            val obj = runCatching { JSONObject(raw) }.getOrNull()
            if (obj != null) {
                for (domain in COOKIE_DOMAINS) {
                    val cookieLine = obj.optString(domain, "")
                    if (cookieLine.isBlank()) continue
                    val sharedRoot = sharedCookieDomain(domain)
                    val pairs = cookieLine.split(";").map { it.trim() }.filter { it.contains("=") }
                    for (pair in pairs) {
                        if (sharedRoot != null) {
                            cm.setCookie(domain, "$pair; Domain=$sharedRoot; Path=/; Secure")
                        }
                        cm.setCookie(domain, "$pair; Path=/; Secure")
                    }
                }
            }
        }
        activeLegacySlot = idx
        cm.flush()
    }

    suspend fun clearAccountSession(prefs: SecurePrefs, accountIndex: Int) {
        val idx = accountIndex.coerceIn(1, SecurePrefs.MAX_ACCOUNTS)
        prefs.setCookieSnapshot(idx, "")
        prefs.setLoggedInSession(idx, false)

        val cm = getCookieManagerForAccount(idx)
        clearAllCookiesAwait(cm)
        cm.flush()

        if (!supportsMultiProfile() && activeLegacySlot == idx) {
            activeLegacySlot = -1
        }
    }

    fun hasStoredSession(prefs: SecurePrefs, accountIndex: Int): Boolean {
        val idx = accountIndex.coerceIn(1, SecurePrefs.MAX_ACCOUNTS)
        if (prefs.hasLoggedInSession(idx)) return true

        val cm = getCookieManagerForAccount(idx)
        val livePlayNc = runCatching { cm.getCookie("https://lineageclassic.plaync.com") }.getOrNull() ?: ""
        val liveRoot = runCatching { cm.getCookie("https://plaync.com") }.getOrNull() ?: ""
        if (livePlayNc.isNotBlank() || liveRoot.isNotBlank()) {
            if (supportsMultiProfile() || activeLegacySlot == idx || activeLegacySlot == -1) {
                return true
            }
        }

        val raw = prefs.getCookieSnapshot(idx)
        return raw.length > 20 && raw.contains("plaync.com")
    }

    private fun sharedCookieDomain(originUrl: String): String? = when {
        originUrl.endsWith("plaync.com") -> ".plaync.com"
        originUrl.endsWith("ncsoft.com") -> ".ncsoft.com"
        originUrl.endsWith("nc.com") -> ".nc.com"
        else -> null
    }

    private suspend fun clearAllCookiesAwait(cm: CookieManager) {
        suspendCancellableCoroutine { cont ->
            cm.removeAllCookies {
                if (cont.isActive) cont.resume(Unit)
            }
        }
    }
}
