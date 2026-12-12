package com.circus.standardmobile.collector

import android.annotation.SuppressLint
import android.graphics.Bitmap
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import com.circus.standardmobile.data.AccountCookieStore
import com.circus.standardmobile.data.SecurePrefs
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

sealed class CollectResult {
    data class Success(
        val characterName: String,
        val serverName: String,
        val level: Int?,
        val totalAdena: Long?,
        val equipCount: Int,
        val invCount: Int,
        val whCount: Int,
        val subCount: Int,
        val payload: JSONObject
    ) : CollectResult()

    data class LoginRequired(val reason: String) : CollectResult()
    data class Error(val message: String) : CollectResult()
}

data class CapturedApiJson(
    val path: String,
    val routeContext: String,
    val body: String,
    val capturedAtMs: Long
)

object CollectorMutex {
    val mutex = Mutex()
}

class PlayNcWebCollector(
    private val webView: WebView,
    private val prefs: SecurePrefs,
    private val boundAccountIndex: Int,
    private val onPageUrlChanged: ((String) -> Unit)? = null,
    private val onLoginDetected: (() -> Unit)? = null
) {
    private val mainHandler = Handler(Looper.getMainLooper())
    private val captures = ConcurrentHashMap<String, MutableList<CapturedApiJson>>()
    private val latestPageUrl = AtomicReference("")
    private val pageFinishedFlag = AtomicBoolean(false)
    private var attached = false

    @SuppressLint("SetJavaScriptEnabled")
    fun attach() {
        if (attached) return
        attached = true

        AccountCookieStore.bindProfileToWebView(webView, boundAccountIndex)

        with(webView.settings) {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            useWideViewPort = true
            loadWithOverviewMode = true
            userAgentString = userAgentString.replace("; wv", "")
        }

        webView.addJavascriptInterface(JsBridge(), "CircusNativeBridge")

        if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            runCatching {
                WebViewCompat.addDocumentStartJavaScript(
                    webView,
                    NETWORK_HOOK_JS,
                    setOf("https://plaync.com", "https://lineageclassic.plaync.com", "https://*.plaync.com")
                )
            }
        }

        webView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                val uri = request?.url ?: return true
                if (request.isForMainFrame == false) return false
                return !isAllowedWebUri(uri)
            }

            override fun onPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {
                super.onPageStarted(view, url, favicon)
                val safeUrl = url ?: ""
                latestPageUrl.set(safeUrl)
                pageFinishedFlag.set(false)
                onPageUrlChanged?.invoke(safeUrl)
                if (isPlayNcOrigin(safeUrl)) {
                    injectNetworkHook()
                }
            }

            override fun onPageCommitVisible(view: WebView?, url: String?) {
                super.onPageCommitVisible(view, url)
                val safeUrl = url ?: ""
                if (safeUrl.isNotEmpty()) latestPageUrl.set(safeUrl)
                if (isPlayNcOrigin(safeUrl)) {
                    injectNetworkHook()
                }
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                val safeUrl = url ?: ""
                latestPageUrl.set(safeUrl)
                pageFinishedFlag.set(true)
                onPageUrlChanged?.invoke(safeUrl)
                if (isPlayNcOrigin(safeUrl)) {
                    injectNetworkHook()
                    AccountCookieStore.saveCurrentCookiesForAccount(prefs, boundAccountIndex)
                    if (!isLoginPageUrl(safeUrl) && safeUrl.contains("/my/profile", ignoreCase = true)) {
                        prefs.setLoggedInSession(boundAccountIndex, true)
                    }
                }
            }
        }
    }

    fun loadPlayNcCharacterPage() {
        latestPageUrl.set("")
        pageFinishedFlag.set(false)
        clearCaptures()
        webView.loadUrl(CHAR_URL)
    }

    fun clearCaptures() {
        captures.clear()
    }

    suspend fun collectAccountData(
        accountIndex: Int,
        onProgress: (String) -> Unit
    ): CollectResult = CollectorMutex.mutex.withLock {
        val accountLabel = prefs.accountLabel(accountIndex)
        var recentListBackup: CapturedApiJson? = null
        var recentProfileBackup: CapturedApiJson? = null
        var recentEquipBackup: CapturedApiJson? = null

        withContext(Dispatchers.Main) {
            attach()
            onProgress("[$accountLabel] 세션 확인 중...")
            AccountCookieStore.prepareAccountSession(prefs, accountIndex)

            val now = System.currentTimeMillis()
            val curWebUrl = webView.url ?: ""
            if (isPlayNcOrigin(curWebUrl) && !isLoginPageUrl(curWebUrl)) {
                recentListBackup = latestCapture("/api/character/list")?.takeIf { now - it.capturedAtMs < 120_000L }
                recentProfileBackup = latestCapture("/api/character/profile")?.takeIf { now - it.capturedAtMs < 120_000L }
                recentEquipBackup = latestCapture("/api/character/equipment")?.takeIf { now - it.capturedAtMs < 120_000L }
            }

            latestPageUrl.set("")
            pageFinishedFlag.set(false)
            clearCaptures()
            webView.loadUrl(CHAR_URL)
        }

        // Wait for character page + /api/character/list (up to 14 seconds)
        val startedAt = System.currentTimeMillis()
        val deadline = startedAt + 14_000L
        var activeFetchTried = false
        var loginUrlSettledTicks = 0

        while (System.currentTimeMillis() < deadline) {
            delay(350)
            val curUrl = latestPageUrl.get()
            val finished = pageFinishedFlag.get()

            if (finished && isLoginPageUrl(curUrl)) {
                loginUrlSettledTicks++
                // Allow brief SSO auto-redirect before declaring session expired
                if (loginUrlSettledTicks >= 2) {
                    prefs.setLoggedInSession(accountIndex, false)
                    return CollectResult.LoginRequired("PlayNC 로그인이 필요합니다.")
                }
                continue
            } else {
                loginUrlSettledTicks = 0
            }

            val listFound = latestCapture("/api/character/list")
            if (listFound != null && !isLoginPageUrl(curUrl)) {
                delay(1200)
                break
            }

            // If page finished on PlayNC character URL without triggering hook, actively fetch JSON via same-origin cookies
            if (!activeFetchTried && finished && isPlayNcOrigin(curUrl) && !isLoginPageUrl(curUrl) &&
                System.currentTimeMillis() - startedAt >= 2800L
            ) {
                activeFetchTried = true
                triggerActiveCharacterFetches()
            }
        }

        val currentUrlAfterWait = latestPageUrl.get()
        if (pageFinishedFlag.get() && isLoginPageUrl(currentUrlAfterWait)) {
            prefs.setLoggedInSession(accountIndex, false)
            return CollectResult.LoginRequired("PlayNC 로그인 세션을 확인하지 못했습니다. 내장 브라우저에서 로그인해 주세요.")
        }

        val finalList = latestCapture("/api/character/list")
            ?: if (!isLoginPageUrl(currentUrlAfterWait)) recentListBackup else null

        if (finalList == null) {
            return CollectResult.LoginRequired("PlayNC 로그인 세션을 확인하지 못했습니다. 내장 브라우저에서 로그인해 주세요.")
        }

        val listJson = runCatching { JSONObject(finalList.body) }.getOrNull()
        val candidates = PlayNcParser.parseCharacterListPayload(listJson)
        if (candidates.isEmpty()) {
            return CollectResult.LoginRequired("캐릭터 목록을 읽지 못했습니다. PlayNC에서 캐릭터를 먼저 선택해 주세요.")
        }

        prefs.setLoggedInSession(accountIndex, true)

        val profileCapture = latestCapture("/api/character/profile") ?: recentProfileBackup
        val profileJson = profileCapture?.let { runCatching { JSONObject(it.body) }.getOrNull() }
        val profile = PlayNcParser.parseCharacterProfilePayload(profileJson)

        val visibleText = evalJsAwait("document.body ? document.body.innerText : ''")
        val activeChar = PlayNcParser.selectActiveCharacter(candidates, profile, visibleText)
            ?: return CollectResult.Error("대표 캐릭터를 판별할 수 없습니다.")

        val equipCapture = latestCapture("/api/character/equipment") ?: recentEquipBackup
        val equipJson = equipCapture?.let { runCatching { JSONObject(it.body) }.getOrNull() }
        val equipItems = PlayNcParser.parseStructuredItems(equipJson, equipment = true)
        val enhSum = PlayNcParser.computeEquipEnhanceSum(equipItems)
        val equipSnapJson = PlayNcParser.buildEquipSnapshotJson(equipItems)

        // Collect Inventory (warehouseType=0)
        onProgress("[$accountLabel] 인벤토리 확인 중...")
        val invScan = scanWarehouseTab(warehouseType = 0)

        // Collect Warehouse (warehouseType=1)
        onProgress("[$accountLabel] 일반창고 확인 중...")
        val whScan = scanWarehouseTab(warehouseType = 1)

        // Save refreshed cookies and restore character page
        withContext(Dispatchers.Main) {
            AccountCookieStore.saveCurrentCookiesForAccount(prefs, accountIndex)
            webView.loadUrl(CHAR_URL)
        }

        val invAdena = invScan.adena
        val whAdena = whScan.adena
        val totalAdena = if (invAdena != null || whAdena != null) {
            (invAdena ?: 0L) + (whAdena ?: 0L)
        } else activeChar.adena

        val level = profile.level ?: activeChar.level
        val expTotal = profile.expTotal ?: activeChar.expTotal
        val expPct = profile.expPercent
        val charClass = profile.characterClass.ifEmpty { activeChar.characterClass }
        val nowIso = DateTimeFormatter.ISO_INSTANT.format(Instant.now().atOffset(ZoneOffset.UTC))

        val charObj = JSONObject().apply {
            put("character_id", activeChar.characterId)
            put("character_name", activeChar.characterName.take(40))
            put("account_label", accountLabel)
            put("is_main", accountIndex == 1)
            put("server_name", activeChar.serverName.take(40))
            put("guild_name", activeChar.guildName.take(40))
            put("party_name", profile.partyName.take(40))
            put("gender_name", activeChar.genderName.take(16))
            if (level != null) put("level", level)
            if (expTotal != null) put("exp_total", expTotal)
            if (expPct != null) put("exp_percent", (kotlin.math.round(expPct * 10000.0) / 10000.0))
            if (invAdena != null) put("inven_adena", invAdena)
            if (whAdena != null) put("warehouse_adena", whAdena)
            if (totalAdena != null) put("total_adena", totalAdena)
            put("hunt_location", activeChar.location.take(80))
            put("current_location", activeChar.location.take(80))
            if (activeChar.isOnline != null) put("is_online", activeChar.isOnline)
            put("login_time", activeChar.loginTime.take(40))
            put("logout_time", activeChar.logoutTime.take(40))
            put("monitor_state", "normal")
            put("advanced_monitor_present", false)
            put("character_class", charClass.take(40))
            put("character_created_at", profile.characterCreatedAt.take(40))
            profile.statStr?.let { put("stat_str", it) }
            profile.statDex?.let { put("stat_dex", it) }
            profile.statInt?.let { put("stat_int", it) }
            profile.statCon?.let { put("stat_con", it) }
            profile.statWis?.let { put("stat_wis", it) }
            profile.statCha?.let { put("stat_cha", it) }
            profile.ac?.let { put("ac", it) }
            profile.mr?.let { put("mr", it) }
            profile.nowHp?.let { put("now_hp", it) }
            profile.maxHp?.let { put("max_hp", it) }
            profile.nowMp?.let { put("now_mp", it) }
            profile.maxMp?.let { put("max_mp", it) }
            profile.pkCount?.let { put("pk_count", it) }
            profile.lawful?.let { put("lawful", it) }
            put("align", profile.align.take(32))
            profile.alignPoint?.let { put("align_point", it) }
            profile.weight?.let { put("weight", it) }
            put("equip_enhance_sum", enhSum)
            put("equip_snapshot", equipSnapJson)
            put("inventory_snapshot", PlayNcParser.buildItemSnapshotJson(invScan.items))
            put("warehouse_snapshot", PlayNcParser.buildItemSnapshotJson(whScan.items))
            put("updated_at", nowIso)
        }

        val subCharsArr = JSONArray()
        val subs = PlayNcParser.filterEligibleSubCharacters(
            candidates = candidates,
            activeCharacterId = activeChar.characterId,
            activeCharacterName = activeChar.characterName
        )
        for (sub in subs) {
            val isAct = (activeChar.characterId.isNotEmpty() && sub.characterId == activeChar.characterId) ||
                sub.characterName == activeChar.characterName
            subCharsArr.put(JSONObject().apply {
                put("account_label", accountLabel)
                put("character_id", sub.characterId)
                put("character_name", sub.characterName.take(40))
                put("server_name", sub.serverName.take(40))
                put("character_class", sub.characterClass.take(40))
                put("guild_name", sub.guildName.take(40))
                if (sub.level != null) put("level", sub.level)
                if (sub.expTotal != null) put("exp_total", sub.expTotal)
                if (sub.adena != null) put("adena", sub.adena)
                put("location", sub.location.take(80))
                put("login_time", sub.loginTime.take(40))
                put("logout_time", sub.logoutTime.take(40))
                if (sub.isOnline != null) put("is_online", sub.isOnline)
                put("is_active", isAct)
                put("updated_at", nowIso)
            })
        }

        val sampleArr = JSONArray().apply {
            put(JSONObject().apply {
                put("account_label", accountLabel)
                put("character_id", activeChar.characterId)
                put("character_name", activeChar.characterName.take(40))
                put("server_name", activeChar.serverName.take(40))
                put("captured_at", nowIso)
                if (level != null) put("level", level)
                if (expTotal != null) put("exp_total", expTotal)
                if (expPct != null) put("exp_percent", expPct)
                if (invAdena != null) put("inventory_adena", invAdena)
                if (whAdena != null) put("warehouse_adena", whAdena)
                if (totalAdena != null) put("total_adena", totalAdena)
                put("location", activeChar.location.take(80))
                if (activeChar.isOnline != null) put("is_online", activeChar.isOnline)
                profile.nowHp?.let { put("now_hp", it) }
                profile.maxHp?.let { put("max_hp", it) }
                profile.nowMp?.let { put("now_mp", it) }
                profile.maxMp?.let { put("max_mp", it) }
            })
        }

        val payload = JSONObject().apply {
            put("client_mode", "standard")
            put("device_hwid", prefs.getOrCreateDeviceHwid())
            put("device_label", prefs.getDeviceLabel())
            put("characters", JSONArray().put(charObj))
            put("sub_characters", subCharsArr)
            put("progress_samples", sampleArr)
        }

        return CollectResult.Success(
            characterName = activeChar.characterName,
            serverName = activeChar.serverName,
            level = level,
            totalAdena = totalAdena,
            equipCount = equipItems.size,
            invCount = invScan.items.size,
            whCount = whScan.items.size,
            subCount = subs.size,
            payload = payload
        )
    }

    private data class WarehouseScanResult(
        val items: List<ParsedItem>,
        val adena: Long?
    )

    private suspend fun scanWarehouseTab(warehouseType: Int): WarehouseScanResult {
        val sinceMs = System.currentTimeMillis()
        val targetUrl = "$WAREHOUSE_URL#warehouseType=$warehouseType"
        withContext(Dispatchers.Main) {
            webView.loadUrl(targetUrl)
        }

        val waitStart = System.currentTimeMillis()
        val waitEnd = waitStart + 8_500L
        var preCap: CapturedApiJson? = null
        var tabClicked = false

        while (System.currentTimeMillis() < waitEnd) {
            delay(350)
            preCap = latestCaptureSince("/api/character/warehouse", sinceMs, "warehouseType=$warehouseType")
                ?: latestCaptureSince("/api/character/warehouse", sinceMs)
            if (preCap != null) {
                delay(450)
                break
            }
            // Hash-only navigation between warehouseType=0 and warehouseType=1 can require clicking tab label
            if (!tabClicked && System.currentTimeMillis() - waitStart >= 2_500L) {
                tabClicked = true
                val label = if (warehouseType == 0) "인벤토리" else "일반창고"
                evalJsAwait(
                    """
                    (function(){
                      var els = Array.from(document.querySelectorAll('button, a, [role="tab"]'));
                      var found = els.find(function(el){
                        var t = (el.innerText || el.textContent || '').trim();
                        return t === '$label' || t.indexOf('$label') === 0;
                      });
                      if (found) { found.click(); return 'CLICKED'; }
                      return 'NONE';
                    })();
                    """.trimIndent()
                )
            }
        }

        val preAdena = preCap?.let { cap ->
            runCatching { PlayNcParser.extractAdena(JSONObject(cap.body)) }.getOrNull()
        }

        // Click "더보기" buttons up to 12 times while PlayNC appends paginated warehouse items
        for (step in 0 until 12) {
            val clicked = evalJsAwait(
                """
                (function(){
                  var btns = Array.from(document.querySelectorAll('button, a'));
                  var target = btns.find(function(b){
                    var t = (b.innerText || b.textContent || '').trim();
                    return t === '더보기' || t.indexOf('더보기') === 0;
                  });
                  if (!target || target.disabled) return 'NO';
                  target.click();
                  return 'YES';
                })();
                """.trimIndent()
            )
            if (!clicked.contains("YES")) break
            delay(750)
        }

        val allAfter = capturesForPathSince("/api/character/warehouse", sinceMs)
        val mergedItems = LinkedHashMap<String, ParsedItem>()
        var postAdena: Long? = null
        for (cap in allAfter) {
            val obj = runCatching { JSONObject(cap.body) }.getOrNull() ?: continue
            val candidateAdena = PlayNcParser.extractAdena(obj)
            if (candidateAdena != null && (postAdena == null || candidateAdena > postAdena)) {
                postAdena = candidateAdena
            }
            for (it in PlayNcParser.parseStructuredItems(obj, equipment = false)) {
                val key = it.instanceId?.let { id -> "inst:$id" }
                    ?: "${it.name}|${it.enchant ?: ""}|${it.bless}"
                if (!mergedItems.containsKey(key)) {
                    mergedItems[key] = it
                }
            }
        }

        // Preserve positive pre-"더보기" adena (PlayNC returns 0 on subsequent pages)
        val finalAdena = when {
            preAdena != null && preAdena > 0 -> preAdena
            postAdena != null && postAdena > 0 -> postAdena
            else -> preAdena ?: postAdena
        }
        return WarehouseScanResult(items = mergedItems.values.toList(), adena = finalAdena)
    }

    private fun triggerActiveCharacterFetches() {
        val script = """
            (function(){
              var paths = ['/api/character/list', '/api/character/profile', '/api/character/equipment'];
              paths.forEach(function(p){
                try {
                  fetch(p, { credentials: 'include' })
                    .then(function(r){ return r && r.ok ? r.text() : ''; })
                    .then(function(txt){
                      var trimmed = (txt || '').trim();
                      if (!trimmed || (trimmed.charAt(0) !== '{' && trimmed.charAt(0) !== '[')) return;
                      if (window.CircusNativeBridge && window.CircusNativeBridge.onApiJson) {
                        window.CircusNativeBridge.onApiJson(window.location.origin + p, String(window.location.href || ''), trimmed);
                      }
                    }).catch(function(){});
                } catch (e) {}
              });
            })();
        """.trimIndent()
        mainHandler.post {
            webView.evaluateJavascript(script, null)
        }
    }

    private fun latestCapture(pathPart: String): CapturedApiJson? {
        val list = captures[pathPart] ?: return null
        synchronized(list) {
            return list.lastOrNull()
        }
    }

    private fun latestCaptureSince(pathPart: String, sinceMs: Long, routeFilter: String = ""): CapturedApiJson? {
        val list = captures[pathPart] ?: return null
        synchronized(list) {
            return list.lastOrNull {
                it.capturedAtMs >= sinceMs &&
                    (routeFilter.isEmpty() || it.routeContext.contains(routeFilter))
            }
        }
    }

    private fun capturesForPathSince(pathPart: String, sinceMs: Long): List<CapturedApiJson> {
        val list = captures[pathPart] ?: return emptyList()
        synchronized(list) {
            return list.filter { it.capturedAtMs >= sinceMs }
        }
    }

    private fun injectNetworkHook() {
        mainHandler.post {
            webView.evaluateJavascript(NETWORK_HOOK_JS, null)
        }
    }

    private suspend fun evalJsAwait(script: String): String = withContext(Dispatchers.Main) {
        kotlinx.coroutines.suspendCancellableCoroutine { cont ->
            webView.evaluateJavascript(script) { result ->
                if (cont.isActive) {
                    val decoded = if (result.isNullOrBlank() || result == "null") {
                        ""
                    } else {
                        runCatching { JSONObject("{\"v\":$result}").optString("v", "") }
                            .getOrElse { result.removeSurrounding("\"") }
                    }
                    cont.resumeWith(Result.success(decoded))
                }
            }
        }
    }

    private inner class JsBridge {
        @JavascriptInterface
        fun onApiJson(url: String?, routeContext: String?, body: String?) {
            if (url.isNullOrBlank() || body.isNullOrBlank() || body.length > 5 * 1024 * 1024) return
            mainHandler.post {
                val curWebUrl = webView.url ?: ""
                if (!isPlayNcOrigin(curWebUrl)) return@post
                val path = runCatching { Uri.parse(url).path ?: "" }.getOrDefault("")
                val matchedKey = MONITORED_PATHS.firstOrNull { path.contains(it, ignoreCase = true) } ?: return@post
                val list = captures.computeIfAbsent(matchedKey) { mutableListOf() }
                synchronized(list) {
                    if (list.size > 40) list.removeAt(0)
                    list.add(CapturedApiJson(matchedKey, routeContext ?: curWebUrl, body, System.currentTimeMillis()))
                }
                if (matchedKey == "/api/character/list") {
                    prefs.setLoggedInSession(boundAccountIndex, true)
                    AccountCookieStore.saveCurrentCookiesForAccount(prefs, boundAccountIndex)
                    onLoginDetected?.invoke()
                }
            }
        }
    }

    companion object {
        const val CHAR_URL = "https://lineageclassic.plaync.com/ko-kr/my/profile/character"
        const val WAREHOUSE_URL = "https://lineageclassic.plaync.com/ko-kr/my/profile/warehouse"

        private val NETWORK_HOOK_JS = """
            (function(){
              if (window.__circusHooked) return;
              window.__circusHooked = true;
              function forward(url, text) {
                try {
                  if (!url || !text || text.length > 5242880) return;
                  var u = String(url);
                  if (u.toLowerCase().indexOf('/api/character/') === -1) return;
                  var trimmed = text.trim();
                  if (!trimmed || (trimmed.charAt(0) !== '{' && trimmed.charAt(0) !== '[')) return;
                  if (window.CircusNativeBridge && window.CircusNativeBridge.onApiJson) {
                    window.CircusNativeBridge.onApiJson(u, String(window.location.href || ''), trimmed);
                  }
                } catch (e) {}
              }
              var origFetch = window.fetch;
              if (origFetch) {
                window.fetch = function(input) {
                  var reqUrl = (typeof input === 'string') ? input : (input && input.url ? input.url : '');
                  return origFetch.apply(this, arguments).then(function(resp) {
                    try {
                      if (resp && resp.ok) {
                        var ct = (resp.headers && resp.headers.get('content-type')) || '';
                        var targetUrl = resp.url || reqUrl || '';
                        if (targetUrl.toLowerCase().indexOf('/api/character/') !== -1 && (ct === '' || ct.toLowerCase().indexOf('json') !== -1)) {
                          resp.clone().text().then(function(txt){ forward(targetUrl, txt); }).catch(function(){});
                        }
                      }
                    } catch (e) {}
                    return resp;
                  });
                };
              }
              var origOpen = XMLHttpRequest.prototype.open;
              var origSend = XMLHttpRequest.prototype.send;
              XMLHttpRequest.prototype.open = function(m, url) {
                this.__circusUrl = url ? String(url) : '';
                return origOpen.apply(this, arguments);
              };
              XMLHttpRequest.prototype.send = function() {
                this.addEventListener('load', function() {
                  try {
                    if (this.status >= 200 && this.status < 300 && typeof this.responseText === 'string') {
                      var ct = this.getResponseHeader('content-type') || '';
                      var targetUrl = this.responseURL || this.__circusUrl || '';
                      if (targetUrl.toLowerCase().indexOf('/api/character/') !== -1 && (ct === '' || ct.toLowerCase().indexOf('json') !== -1)) {
                        forward(targetUrl, this.responseText);
                      }
                    }
                  } catch (e) {}
                });
                return origSend.apply(this, arguments);
              };
            })();
        """.trimIndent()

        private val MONITORED_PATHS = listOf(
            "/api/character/list",
            "/api/character/profile",
            "/api/character/equipment",
            "/api/character/warehouse"
        )

        private val ALLOWED_WEB_SUFFIXES = listOf(
            "plaync.com",
            "plaync.co.kr",
            "ncsoft.com",
            "ncsoft.net",
            "nc.com",
            "google.com",
            "googleusercontent.com",
            "gstatic.com",
            "naver.com",
            "kakao.com",
            "daum.net",
            "apple.com",
            "facebook.com",
            "checkplus.co.kr",
            "ok-name.co.kr",
            "kmcert.com",
            "toss.im"
        )

        fun isPlayNcOrigin(rawUrl: String): Boolean {
            val uri = runCatching { Uri.parse(rawUrl) }.getOrNull() ?: return false
            if (uri.scheme?.lowercase() != "https") return false
            val host = uri.host?.lowercase() ?: return false
            return host == "plaync.com" || host.endsWith(".plaync.com")
        }

        fun isAllowedWebUri(uri: Uri): Boolean {
            val scheme = uri.scheme?.lowercase() ?: return false
            if (scheme == "about") return true
            if (scheme != "https") return false
            val host = uri.host?.lowercase() ?: return false
            return ALLOWED_WEB_SUFFIXES.any { suffix -> host == suffix || host.endsWith(".$suffix") }
        }

        fun isLoginPageUrl(rawUrl: String): Boolean {
            if (rawUrl.isBlank()) return false
            val uri = runCatching { Uri.parse(rawUrl) }.getOrNull() ?: return false
            val host = uri.host?.lowercase() ?: ""
            val path = uri.path?.lowercase() ?: ""
            if (host == "id.plaync.com" || host == "login.plaync.com" || host == "accounts.plaync.com" ||
                host == "id.ncsoft.com" || host == "login.ncsoft.com"
            ) {
                return true
            }
            return path.startsWith("/login") || path.startsWith("/signin") || path.contains("/oauth")
        }
    }
}
