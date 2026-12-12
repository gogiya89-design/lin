package com.circus.standardmobile.service

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.core.app.NotificationCompat
import com.circus.standardmobile.ui.MainActivity

object Notifier {
    const val CHANNEL_SERVICE = "circus_collect_service"
    const val CHANNEL_ALERT = "circus_collect_alert"
    const val NOTIF_SERVICE_ID = 4001
    const val NOTIF_LOGIN_ID = 4002

    fun ensureChannels(context: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val nm = context.getSystemService(NotificationManager::class.java) ?: return
        val serviceChannel = NotificationChannel(
            CHANNEL_SERVICE,
            "서커스단 자동 수집 상태",
            NotificationManager.IMPORTANCE_LOW
        ).apply {
            description = "백그라운드 자동 수집 대기 및 마지막 전송 시간 표시"
            setShowBadge(false)
        }
        val alertChannel = NotificationChannel(
            CHANNEL_ALERT,
            "PlayNC 세션 · 수집 알림",
            NotificationManager.IMPORTANCE_HIGH
        ).apply {
            description = "PlayNC 로그인이 풀렸을 때 재로그인 안내"
        }
        nm.createNotificationChannel(serviceChannel)
        nm.createNotificationChannel(alertChannel)
    }

    fun buildServiceNotification(context: Context, text: String): Notification {
        ensureChannels(context)
        val openIntent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val pi = PendingIntent.getActivity(
            context,
            0,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        return NotificationCompat.Builder(context, CHANNEL_SERVICE)
            .setSmallIcon(android.R.drawable.stat_notify_sync)
            .setContentTitle("서커스단 모바일 보급형")
            .setContentText(text)
            .setOngoing(true)
            .setContentIntent(pi)
            .build()
    }

    fun updateServiceNotification(context: Context, text: String) {
        val nm = context.getSystemService(NotificationManager::class.java) ?: return
        nm.notify(NOTIF_SERVICE_ID, buildServiceNotification(context, text))
    }

    fun notifyLoginNeeded(context: Context, accountLabel: String) {
        ensureChannels(context)
        val openIntent = Intent(context, MainActivity::class.java).apply {
            putExtra(MainActivity.EXTRA_OPEN_LOGIN, true)
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val pi = PendingIntent.getActivity(
            context,
            1,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val n = NotificationCompat.Builder(context, CHANNEL_ALERT)
            .setSmallIcon(android.R.drawable.stat_sys_warning)
            .setContentTitle("[$accountLabel] PlayNC 재로그인 필요")
            .setContentText("세션이 만료되었습니다. 눌러서 내장 브라우저에서 다시 로그인해 주세요.")
            .setAutoCancel(true)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setContentIntent(pi)
            .build()
        context.getSystemService(NotificationManager::class.java)?.notify(NOTIF_LOGIN_ID, n)
    }
}
