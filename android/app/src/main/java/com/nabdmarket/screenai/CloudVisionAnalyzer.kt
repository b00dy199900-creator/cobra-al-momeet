package com.nabdmarket.screenai

import android.util.Base64
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

/** Forwards one in-memory JPEG to the app server; Gemini credentials never enter the APK. */
object CloudVisionAnalyzer {
    private const val API_BASE_URL = BuildConfig.SCREENAI_API_BASE_URL
    private const val ENDPOINT = "$API_BASE_URL/api/screen/analyze"
    private const val STATUS_ENDPOINT = "$API_BASE_URL/api/screen/status"

    fun analyze(jpegBytes: ByteArray, durationMinutes: Int): String {
        checkCloudReady()
        val connection = (URL(ENDPOINT).openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            connectTimeout = 10_000
            readTimeout = 35_000
            doOutput = true
            setRequestProperty("Content-Type", "application/json; charset=utf-8")
            setRequestProperty("Accept", "application/json")
        }
        try {
            val payload = JSONObject()
                .put("imageBase64", Base64.encodeToString(jpegBytes, Base64.NO_WRAP))
                .put("durationMinutes", durationMinutes.coerceIn(1, 5))
                .toString()
                .toByteArray(Charsets.UTF_8)
            connection.setFixedLengthStreamingMode(payload.size)
            connection.outputStream.use { it.write(payload) }
            val code = connection.responseCode
            val stream = if (code in 200..299) connection.inputStream else connection.errorStream
            val body = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() }.orEmpty()
            val json = try { JSONObject(body) } catch (_: Throwable) { JSONObject() }
            if (code !in 200..299) {
                throw IllegalStateException(json.optString("error").ifBlank { "فشل طلب التحليل السحابي (HTTP $code)." })
            }
            return json.optString("analysis").trim().ifBlank { "لم تُرجع خدمة الذكاء السحابي تحليلًا." }
        } finally {
            connection.disconnect()
        }
    }

    private fun checkCloudReady() {
        val connection = (URL(STATUS_ENDPOINT).openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            connectTimeout = 8_000
            readTimeout = 8_000
            setRequestProperty("Accept", "application/json")
        }
        try {
            val code = connection.responseCode
            val body = if (code in 200..299) connection.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() } else ""
            val ready = try { JSONObject(body).optBoolean("ready", false) } catch (_: Throwable) { false }
            if (!ready) throw IllegalStateException("خدمة Gemini غير مفعّلة حاليًا؛ لم تُرسل لقطة الشاشة.")
        } finally {
            connection.disconnect()
        }
    }
}
