package com.circus.standardmobile.sync

import com.circus.standardmobile.data.SecurePrefs
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL

data class IngestResponse(
    val ok: Boolean,
    val statusCode: Int,
    val message: String,
    val syncIntervalMin: Int? = null
)

object HomepageIngestClient {
    suspend fun sendIngest(prefs: SecurePrefs, payload: JSONObject): IngestResponse =
        withContext(Dispatchers.IO) {
            val token = prefs.uploadToken
            if (token.length < 24) {
                return@withContext IngestResponse(false, 401, "연동 토큰이 입력되지 않았거나 너무 짧습니다.")
            }
            val base = prefs.serverUrl
            if (!base.startsWith("https://")) {
                return@withContext IngestResponse(false, 400, "서버 주소는 https:// 로 시작해야 합니다.")
            }
            val endpoint = "$base/api/ingest"
            val conn = (URL(endpoint).openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 15_000
                readTimeout = 20_000
                doOutput = true
                useCaches = false
                setRequestProperty("Content-Type", "application/json; charset=utf-8")
                setRequestProperty("Authorization", "Bearer $token")
                setRequestProperty("X-Device-Hwid", prefs.getOrCreateDeviceHwid())
                setRequestProperty("X-Device-Label", prefs.getDeviceLabel())
            }
            try {
                OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use { writer ->
                    writer.write(payload.toString())
                    writer.flush()
                }
                val code = conn.responseCode
                val stream = if (code in 200..299) conn.inputStream else conn.errorStream
                val raw = stream?.use {
                    BufferedReader(InputStreamReader(it, Charsets.UTF_8)).readText()
                } ?: ""
                val json = runCatching { JSONObject(raw) }.getOrNull()
                if (code in 200..299 && (json?.optBoolean("ok", true) != false)) {
                    val rawInterval = when {
                        json != null && json.has("sync_interval_min") -> json.optInt("sync_interval_min", 0)
                        json != null && json.has("server_sync_interval_min") -> json.optInt("server_sync_interval_min", 0)
                        else -> 0
                    }
                    val syncMin = rawInterval.takeIf { it in SecurePrefs.ALLOWED_INTERVALS }
                    if (syncMin != null) {
                        prefs.autoIntervalMinutes = syncMin
                    }
                    IngestResponse(true, code, "홈페이지 연동 성공", syncMin)
                } else {
                    val err = json?.optString("error", "")?.takeIf { it.isNotBlank() } ?: "전송 실패 (HTTP $code)"
                    IngestResponse(false, code, err)
                }
            } catch (e: Exception) {
                IngestResponse(false, 0, "네트워크 오류: ${e.message ?: "연결 실패"}")
            } finally {
                conn.disconnect()
            }
        }
}
