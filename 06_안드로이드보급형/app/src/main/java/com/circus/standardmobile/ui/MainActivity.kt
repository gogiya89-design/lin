package com.circus.standardmobile.ui

import android.Manifest
import android.annotation.SuppressLint
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import android.widget.LinearLayout
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.lifecycle.lifecycleScope
import com.circus.standardmobile.collector.CollectResult
import com.circus.standardmobile.collector.PlayNcWebCollector
import com.circus.standardmobile.data.AccountCookieStore
import com.circus.standardmobile.data.SecurePrefs
import com.circus.standardmobile.databinding.ActivityMainBinding
import com.circus.standardmobile.service.AutoCollectService
import com.circus.standardmobile.sync.HomepageIngestClient
import com.google.android.material.button.MaterialButton
import kotlinx.coroutines.launch
import java.text.NumberFormat
import java.time.LocalTime
import java.time.format.DateTimeFormatter
import java.util.Locale

class MainActivity : AppCompatActivity() {
    private lateinit var binding: ActivityMainBinding
    private lateinit var prefs: SecurePrefs

    private var activeWebView: WebView? = null
    private var collector: PlayNcWebCollector? = null
    private var boundAccountIndex: Int = -1

    private var showingWeb = false
    private var collecting = false

    private val notifPermLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        if (granted) {
            prefs.autoEnabled = true
            AutoCollectService.start(this)
            renderUiState()
        } else {
            binding.swAutoCollect.isChecked = false
            prefs.autoEnabled = false
            Toast.makeText(this, "자동 수집 알림을 표시하려면 알림 권한이 필요합니다.", Toast.LENGTH_LONG).show()
        }
    }

    private val statusReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            renderUiState()
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        binding = ActivityMainBinding.inflate(layoutInflater)
        setContentView(binding.root)

        prefs = SecurePrefs(this)
        ensureCollectorForAccount(prefs.activeAccountIndex)

        setupUiControls()
        handleIntent(intent)
        renderUiState()

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                val wv = activeWebView
                if (showingWeb) {
                    if (wv != null && wv.canGoBack()) {
                        wv.goBack()
                    } else {
                        setWebPaneVisible(false)
                    }
                } else {
                    isEnabled = false
                    onBackPressedDispatcher.onBackPressed()
                }
            }
        })
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleIntent(intent)
    }

    override fun onStart() {
        super.onStart()
        ContextCompat.registerReceiver(
            this,
            statusReceiver,
            IntentFilter(AutoCollectService.ACTION_STATUS_UPDATED),
            ContextCompat.RECEIVER_NOT_EXPORTED
        )
        renderUiState()
    }

    override fun onStop() {
        super.onStop()
        runCatching { unregisterReceiver(statusReceiver) }
    }

    override fun onDestroy() {
        destroyActiveWebView()
        super.onDestroy()
    }

    private fun destroyActiveWebView() {
        binding.webViewContainer.removeAllViews()
        activeWebView?.destroy()
        activeWebView = null
        collector = null
        boundAccountIndex = -1
    }

    private fun ensureCollectorForAccount(accountIndex: Int): PlayNcWebCollector {
        val idx = accountIndex.coerceIn(1, SecurePrefs.MAX_ACCOUNTS)
        val existing = collector
        if (existing != null && boundAccountIndex == idx && activeWebView != null) {
            return existing
        }

        if (boundAccountIndex in 1..SecurePrefs.MAX_ACCOUNTS) {
            AccountCookieStore.saveCurrentCookiesForAccount(prefs, boundAccountIndex)
        }
        destroyActiveWebView()

        val wv = WebView(this).apply {
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        }
        val col = PlayNcWebCollector(
            webView = wv,
            prefs = prefs,
            boundAccountIndex = idx,
            onPageUrlChanged = { url -> binding.tvWebUrl.text = url },
            onLoginDetected = {
                prefs.setLoggedInSession(idx, true)
                if (!prefs.getLastStatus(idx).startsWith("수집 정상")) {
                    prefs.setLastStatus(idx, "PlayNC 로그인 확인됨 (수집 가능)")
                }
                renderUiState()
            }
        )
        // Must bind profile & document-start hook BEFORE loading any URL
        col.attach()
        binding.webViewContainer.addView(wv)
        activeWebView = wv
        collector = col
        boundAccountIndex = idx
        return col
    }

    private fun handleIntent(intent: Intent?) {
        if (intent?.getBooleanExtra(EXTRA_OPEN_LOGIN, false) == true) {
            openPlayNcLoginForActiveAccount()
        }
    }

    private fun setupUiControls() {
        binding.etServerUrl.setText(prefs.serverUrl)
        binding.etUploadToken.setText(prefs.uploadToken)

        binding.btnToggleWeb.setOnClickListener {
            if (!showingWeb) {
                openPlayNcLoginForActiveAccount()
            } else {
                AccountCookieStore.saveCurrentCookiesForAccount(prefs, prefs.activeAccountIndex)
                setWebPaneVisible(false)
            }
        }

        binding.btnOpenLogin.setOnClickListener {
            openPlayNcLoginForActiveAccount()
        }

        binding.btnWebCollectDone.setOnClickListener {
            AccountCookieStore.saveCurrentCookiesForAccount(prefs, prefs.activeAccountIndex)
            setWebPaneVisible(false)
            runSingleCollectionNow()
        }

        binding.btnCollectNow.setOnClickListener {
            runSingleCollectionNow()
        }

        binding.btnSaveConfig.setOnClickListener {
            val url = binding.etServerUrl.text?.toString()?.trim() ?: ""
            val tok = binding.etUploadToken.text?.toString()?.trim() ?: ""
            if (!url.startsWith("https://")) {
                Toast.makeText(this, "서버 주소는 https:// 로 시작해야 합니다.", Toast.LENGTH_SHORT).show()
                return@setOnClickListener
            }
            if (tok.length < 24) {
                Toast.makeText(this, "연동 토큰(24자 이상)을 정확히 입력해 주세요.", Toast.LENGTH_SHORT).show()
                return@setOnClickListener
            }
            prefs.serverUrl = url
            prefs.uploadToken = tok
            Toast.makeText(this, "홈페이지 연동 설정이 안전하게 저장되었습니다.", Toast.LENGTH_SHORT).show()
        }

        binding.btnClearAccountSession.setOnClickListener {
            val idx = prefs.activeAccountIndex
            lifecycleScope.launch {
                destroyActiveWebView()
                AccountCookieStore.clearAccountSession(prefs, idx)
                prefs.setLastStatus(idx, "로그아웃됨 (PlayNC 로그인 필요)")
                prefs.setLastCharacterName(idx, "")
                prefs.setLastLog(idx, "")
                ensureCollectorForAccount(idx)
                renderUiState()
                Toast.makeText(this@MainActivity, "${prefs.accountLabel(idx)} 세션이 초기화되었습니다.", Toast.LENGTH_SHORT).show()
            }
        }

        binding.btnBatteryOpt.setOnClickListener {
            openBatteryOptimizationSettings()
        }

        buildAccountTabs()
        buildIntervalButtons()
    }

    private fun handleAutoCollectToggle(isChecked: Boolean) {
        if (isChecked) {
            if (prefs.uploadToken.length < 24) {
                binding.swAutoCollect.isChecked = false
                Toast.makeText(this, "먼저 홈페이지 연동 토큰을 저장해 주세요.", Toast.LENGTH_SHORT).show()
                return
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
                ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
            ) {
                notifPermLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
                return
            }
            prefs.autoEnabled = true
            AutoCollectService.start(this)
        } else {
            prefs.autoEnabled = false
            AutoCollectService.stop(this)
        }
        renderUiState()
    }

    private fun buildAccountTabs() {
        binding.llAccountTabs.removeAllViews()
        val active = prefs.activeAccountIndex
        for (idx in 1..SecurePrefs.MAX_ACCOUNTS) {
            val isSelected = idx == active
            val btn = MaterialButton(this, null, com.google.android.material.R.attr.materialButtonOutlinedStyle).apply {
                text = prefs.accountLabel(idx)
                textSize = 12f
                minHeight = 0
                minimumHeight = 0
                setPadding(24, 12, 24, 12)
                val lp = LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.WRAP_CONTENT,
                    LinearLayout.LayoutParams.WRAP_CONTENT
                ).apply {
                    marginEnd = 12
                }
                layoutParams = lp
                if (isSelected) {
                    setBackgroundColor(ContextCompat.getColor(context, com.circus.standardmobile.R.color.circus_accent))
                    setTextColor(ContextCompat.getColor(context, com.circus.standardmobile.R.color.circus_bg))
                } else {
                    setBackgroundColor(ContextCompat.getColor(context, com.circus.standardmobile.R.color.circus_surface_alt))
                    setTextColor(ContextCompat.getColor(context, com.circus.standardmobile.R.color.circus_text))
                }
                setOnClickListener {
                    if (collecting) {
                        Toast.makeText(this@MainActivity, "수집이 끝난 뒤 계정을 전환해 주세요.", Toast.LENGTH_SHORT).show()
                        return@setOnClickListener
                    }
                    AccountCookieStore.saveCurrentCookiesForAccount(prefs, prefs.activeAccountIndex)
                    prefs.activeAccountIndex = idx
                    lifecycleScope.launch {
                        AccountCookieStore.prepareAccountSession(prefs, idx)
                        ensureCollectorForAccount(idx)
                        buildAccountTabs()
                        renderUiState()
                    }
                }
            }
            binding.llAccountTabs.addView(btn)
        }
    }

    private fun buildIntervalButtons() {
        binding.llIntervalButtons.removeAllViews()
        val cur = prefs.autoIntervalMinutes
        for (min in listOf(10, 20, 30, 60)) {
            val sel = min == cur
            val btn = MaterialButton(this, null, com.google.android.material.R.attr.materialButtonOutlinedStyle).apply {
                text = "${min}분"
                textSize = 12f
                val lp = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply {
                    if (min != 60) marginEnd = 10
                }
                layoutParams = lp
                if (sel) {
                    setBackgroundColor(ContextCompat.getColor(context, com.circus.standardmobile.R.color.circus_accent))
                    setTextColor(ContextCompat.getColor(context, com.circus.standardmobile.R.color.circus_bg))
                } else {
                    setBackgroundColor(ContextCompat.getColor(context, com.circus.standardmobile.R.color.circus_surface_alt))
                    setTextColor(ContextCompat.getColor(context, com.circus.standardmobile.R.color.circus_text))
                }
                setOnClickListener {
                    prefs.autoIntervalMinutes = min
                    buildIntervalButtons()
                    if (prefs.autoEnabled) {
                        AutoCollectService.start(this@MainActivity)
                    }
                }
            }
            binding.llIntervalButtons.addView(btn)
        }
    }

    private fun openPlayNcLoginForActiveAccount() {
        val idx = prefs.activeAccountIndex
        lifecycleScope.launch {
            AccountCookieStore.prepareAccountSession(prefs, idx)
            val col = ensureCollectorForAccount(idx)
            setWebPaneVisible(true)
            col.loadPlayNcCharacterPage()
        }
    }

    private fun setWebPaneVisible(visible: Boolean) {
        showingWeb = visible
        binding.scrollDashboard.visibility = if (visible) View.GONE else View.VISIBLE
        binding.llWebPane.visibility = if (visible) View.VISIBLE else View.GONE
        binding.btnToggleWeb.text = if (visible) "대시보드" else "브라우저 열기"
    }

    private fun runSingleCollectionNow() {
        if (collecting) return
        if (prefs.uploadToken.length < 24) {
            Toast.makeText(this, "먼저 3번 항목에 연동 토큰을 입력·저장해 주세요.", Toast.LENGTH_LONG).show()
            return
        }
        val idx = prefs.activeAccountIndex
        val label = prefs.accountLabel(idx)
        val col = ensureCollectorForAccount(idx)
        collecting = true
        binding.btnCollectNow.isEnabled = false
        binding.btnCollectNow.text = "수집 중..."
        binding.tvRunLog.text = "[$label] 내장 브라우저로 PlayNC 데이터를 확인하고 있습니다..."

        lifecycleScope.launch {
            try {
                when (val res = col.collectAccountData(idx) { stepMsg ->
                    binding.tvRunLog.text = stepMsg
                }) {
                    is CollectResult.Success -> {
                        binding.tvRunLog.text = "[$label] ${res.characterName} 데이터를 홈페이지로 전송 중..."
                        val ingest = HomepageIngestClient.sendIngest(prefs, res.payload)
                        val stamp = LocalTime.now().format(DateTimeFormatter.ofPattern("HH:mm:ss"))
                        if (ingest.ok) {
                            val adenaText = res.totalAdena?.let {
                                NumberFormat.getNumberInstance(Locale.KOREA).format(it) + " 아데나"
                            } ?: "-"
                            val logMsg = "✅ [$label] 전송 완료 ($stamp)\n" +
                                "• 캐릭터: ${res.characterName} (${res.serverName} · Lv.${res.level ?: "-"})\n" +
                                "• 아데나: $adenaText · 장비 ${res.equipCount} / 인벤 ${res.invCount} / 창고 ${res.whCount} / 부캐 ${res.subCount}"
                            prefs.setLastCharacterName(idx, res.characterName)
                            prefs.setLastSyncTime(idx, stamp)
                            prefs.setLastStatus(idx, "수집 정상 · ${res.characterName} (Lv.${res.level ?: "-"}) · $stamp")
                            prefs.setLastLog(idx, logMsg)
                            binding.tvRunLog.text = logMsg
                            if (ingest.syncIntervalMin != null) {
                                buildIntervalButtons()
                            }
                        } else {
                            val errMsg = "❌ [$label] 전송 실패: ${ingest.message}"
                            prefs.setLastStatus(idx, "전송 오류: ${ingest.message}")
                            prefs.setLastLog(idx, errMsg)
                            binding.tvRunLog.text = errMsg
                        }
                    }
                    is CollectResult.LoginRequired -> {
                        val warnMsg = "⚠️ [$label] ${res.reason}"
                        prefs.setLastStatus(idx, "PlayNC 로그인 필요")
                        prefs.setLastLog(idx, warnMsg)
                        binding.tvRunLog.text = warnMsg
                        openPlayNcLoginForActiveAccount()
                    }
                    is CollectResult.Error -> {
                        val errMsg = "❌ [$label] 수집 오류: ${res.message}"
                        prefs.setLastStatus(idx, "수집 오류: ${res.message}")
                        prefs.setLastLog(idx, errMsg)
                        binding.tvRunLog.text = errMsg
                    }
                }
            } finally {
                collecting = false
                binding.btnCollectNow.isEnabled = true
                binding.btnCollectNow.text = "지금 수집 · 전송"
                renderUiState()
            }
        }
    }

    @SuppressLint("BatteryLife")
    private fun openBatteryOptimizationSettings() {
        val pm = getSystemService(PowerManager::class.java)
        if (pm != null && pm.isIgnoringBatteryOptimizations(packageName)) {
            Toast.makeText(this, "이미 배터리 최적화 제외로 설정되어 있습니다.", Toast.LENGTH_SHORT).show()
            return
        }
        val intent = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
            data = Uri.parse("package:$packageName")
        }
        runCatching { startActivity(intent) }.onFailure {
            startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
        }
    }

    private fun renderUiState() {
        val idx = prefs.activeAccountIndex
        val label = prefs.accountLabel(idx)
        val hasSession = AccountCookieStore.hasStoredSession(prefs, idx)
        val st = prefs.getLastStatus(idx)
        binding.tvAccountStatus.text = "[$label] ${if (hasSession) "세션 저장됨" else "미로그인"} · $st"
        binding.swAutoCollect.setOnCheckedChangeListener(null)
        binding.swAutoCollect.isChecked = prefs.autoEnabled
        binding.swAutoCollect.setOnCheckedChangeListener { _, isChecked ->
            handleAutoCollectToggle(isChecked)
        }
        val lastRun = prefs.getLastRunMessage()
        if (lastRun.isNotBlank() && !collecting) {
            binding.tvHeaderSub.text = lastRun
        }
        if (!collecting) {
            val savedLog = prefs.getLastLog(idx)
            binding.tvRunLog.text = if (savedLog.isNotBlank()) savedLog else DEFAULT_RUN_LOG
        }
    }

    companion object {
        const val EXTRA_OPEN_LOGIN = "extra_open_login"
        private const val DEFAULT_RUN_LOG = "PlayNC 로그인 후 [지금 수집 · 전송]을 누르면 즉시 1회 수집되어 홈페이지에 반영됩니다."
    }
}
