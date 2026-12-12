package com.circus.standardmobile.service

import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.webkit.WebView
import androidx.core.app.ServiceCompat
import com.circus.standardmobile.collector.CollectResult
import com.circus.standardmobile.collector.PlayNcWebCollector
import com.circus.standardmobile.data.AccountCookieStore
import com.circus.standardmobile.data.SecurePrefs
import com.circus.standardmobile.sync.HomepageIngestClient
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import java.text.NumberFormat
import java.time.LocalTime
import java.time.format.DateTimeFormatter
import java.util.Locale

class AutoCollectService : Service() {
    private val serviceScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private var loopJob: Job? = null
    private lateinit var prefs: SecurePrefs

    override fun onCreate() {
        super.onCreate()
        prefs = SecurePrefs(this)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            prefs.autoEnabled = false
            stopSelf()
            return START_NOT_STICKY
        }

        val fgType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
        } else 0
        ServiceCompat.startForeground(
            this,
            Notifier.NOTIF_SERVICE_ID,
            Notifier.buildServiceNotification(this, "자동 수집 준비 중 (${prefs.autoIntervalMinutes}분 주기)"),
            fgType
        )

        if (loopJob?.isActive != true) {
            loopJob = serviceScope.launch {
                while (isActive && prefs.autoEnabled) {
                    runAllLinkedAccountsOnce()
                    val waitMin = prefs.autoIntervalMinutes
                    val nextTime = LocalTime.now().plusMinutes(waitMin.toLong())
                        .format(DateTimeFormatter.ofPattern("HH:mm"))
                    Notifier.updateServiceNotification(
                        this@AutoCollectService,
                        "대기 중 · 다음 수집 $nextTime (${waitMin}분 주기)"
                    )
                    delay(waitMin * 60_000L)
                }
                stopSelf()
            }
        }
        return START_STICKY
    }

    private suspend fun runAllLinkedAccountsOnce() {
        val linkedIndices = (1..SecurePrefs.MAX_ACCOUNTS).filter {
            AccountCookieStore.hasStoredSession(prefs, it)
        }
        if (linkedIndices.isEmpty()) {
            prefs.setLastRunMessage("저장된 PlayNC 로그인이 없어 자동 수집을 건너뛰었습니다.")
            sendBroadcast(Intent(ACTION_STATUS_UPDATED).setPackage(packageName))
            return
        }

        var syncedCount = 0
        for (idx in linkedIndices) {
            val label = prefs.accountLabel(idx)
            Notifier.updateServiceNotification(this, "[$label] 데이터 수집 중...")
            val wv = WebView(applicationContext)
            try {
                val c = PlayNcWebCollector(wv, prefs, boundAccountIndex = idx)
                c.attach()
                when (val res = c.collectAccountData(idx) {}) {
                    is CollectResult.Success -> {
                        val ingest = HomepageIngestClient.sendIngest(prefs, res.payload)
                        val nowTime = LocalTime.now()
                        val stamp = nowTime.format(DateTimeFormatter.ofPattern("HH:mm"))
                        val stampSec = nowTime.format(DateTimeFormatter.ofPattern("HH:mm:ss"))
                        if (ingest.ok) {
                            syncedCount++
                            val adenaText = res.totalAdena?.let {
                                NumberFormat.getNumberInstance(Locale.KOREA).format(it) + " 아데나"
                            } ?: "-"
                            prefs.setLastCharacterName(idx, res.characterName)
                            prefs.setLastSyncTime(idx, stamp)
                            prefs.setLastStatus(idx, "수집 정상 · ${res.characterName} Lv.${res.level ?: "-"} ($stamp)")
                            prefs.setLastLog(
                                idx,
                                "✅ [$label] 자동 전송 완료 ($stampSec)\n" +
                                    "• 캐릭터: ${res.characterName} (${res.serverName} · Lv.${res.level ?: "-"})\n" +
                                    "• 아데나: $adenaText · 장비 ${res.equipCount} / 인벤 ${res.invCount} / 창고 ${res.whCount} / 부캐 ${res.subCount}"
                            )
                        } else {
                            prefs.setLastStatus(idx, "전송 오류: ${ingest.message}")
                            prefs.setLastLog(idx, "❌ [$label] 자동 전송 실패 ($stampSec): ${ingest.message}")
                        }
                    }
                    is CollectResult.LoginRequired -> {
                        val stampSec = LocalTime.now().format(DateTimeFormatter.ofPattern("HH:mm:ss"))
                        prefs.setLastStatus(idx, "PlayNC 재로그인 필요")
                        prefs.setLastLog(idx, "⚠️ [$label] 자동 수집 중단 ($stampSec): ${res.reason}")
                        Notifier.notifyLoginNeeded(this, label)
                    }
                    is CollectResult.Error -> {
                        val stampSec = LocalTime.now().format(DateTimeFormatter.ofPattern("HH:mm:ss"))
                        prefs.setLastStatus(idx, "오류: ${res.message}")
                        prefs.setLastLog(idx, "❌ [$label] 자동 수집 오류 ($stampSec): ${res.message}")
                    }
                }
            } finally {
                runCatching { wv.destroy() }
            }
            sendBroadcast(Intent(ACTION_STATUS_UPDATED).setPackage(packageName))
        }
        val stamp = LocalTime.now().format(DateTimeFormatter.ofPattern("HH:mm"))
        prefs.setLastRunMessage("자동 수집 완료 ($syncedCount/${linkedIndices.size}계정 · $stamp)")
        sendBroadcast(Intent(ACTION_STATUS_UPDATED).setPackage(packageName))
    }

    override fun onDestroy() {
        loopJob?.cancel()
        serviceScope.cancel()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    companion object {
        const val ACTION_STOP = "com.circus.standardmobile.STOP_AUTO"
        const val ACTION_STATUS_UPDATED = "com.circus.standardmobile.STATUS_UPDATED"

        fun start(context: Context) {
            val intent = Intent(context, AutoCollectService::class.java)
            context.startForegroundService(intent)
        }

        fun stop(context: Context) {
            val intent = Intent(context, AutoCollectService::class.java).apply {
                action = ACTION_STOP
            }
            context.startService(intent)
        }
    }
}
