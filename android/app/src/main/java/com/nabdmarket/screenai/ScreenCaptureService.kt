package com.nabdmarket.screenai

import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.Image
import android.media.ImageReader
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Environment
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import android.os.PowerManager
import android.os.SystemClock
import android.view.WindowManager
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.concurrent.atomic.AtomicBoolean

class ScreenCaptureService : Service() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val busy = AtomicBoolean(false)
    @Volatile private var modelReady = false
    @Volatile private var cloudMode = false
    @Volatile private var analyzer: LocalVisionAnalyzer? = null
    private var projection: MediaProjection? = null
    private var virtualDisplay: VirtualDisplay? = null
    private var imageReader: ImageReader? = null
    private var readerThread: HandlerThread? = null
    private var lastInferenceAt = 0L
    @Volatile private var thermalPaused = false
    private var powerManager: PowerManager? = null
    private var thermalListener: PowerManager.OnThermalStatusChangedListener? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            stopCapture()
            return START_NOT_STICKY
        }
        cloudMode = getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
            .getString(MainActivity.PREF_ANALYSIS_MODE, MainActivity.MODE_LOCAL) == MainActivity.MODE_CLOUD
        createNotificationChannel()
        val initial = buildNotification(if (cloudMode) "يتم بدء التحليل السحابي…" else "يتم تهيئة التحليل المحلي…")
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIFICATION_ID, initial, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION)
        } else {
            startForeground(NOTIFICATION_ID, initial)
        }

        val code = intent?.getIntExtra(EXTRA_RESULT_CODE, Activity.RESULT_CANCELED) ?: Activity.RESULT_CANCELED
        val data: Intent? = if (Build.VERSION.SDK_INT >= 33) {
            intent?.getParcelableExtra(EXTRA_RESULT_DATA, Intent::class.java)
        } else {
            @Suppress("DEPRECATION")
            intent?.getParcelableExtra(EXTRA_RESULT_DATA)
        }
        if (code != Activity.RESULT_OK || data == null) {
            publishState("لم تصل موافقة مشاركة الشاشة؛ أُوقفت الخدمة.")
            stopSelf()
            return START_NOT_STICKY
        }
        beginCapture(code, data)
        return START_NOT_STICKY
    }

    private fun beginCapture(resultCode: Int, data: Intent) {
        val manager = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
        try {
            projection = manager.getMediaProjection(resultCode, data)
            val wm = getSystemService(Context.WINDOW_SERVICE) as WindowManager
            val metrics = resources.displayMetrics
            val sourceWidth = metrics.widthPixels.coerceAtLeast(1)
            val sourceHeight = metrics.heightPixels.coerceAtLeast(1)
            val captureScale = minOf(1f, CAPTURE_MAX_SIDE.toFloat() / maxOf(sourceWidth, sourceHeight))
            val width = (sourceWidth * captureScale).toInt().coerceAtLeast(1)
            val height = (sourceHeight * captureScale).toInt().coerceAtLeast(1)
            val dpi = metrics.densityDpi
            readerThread = HandlerThread("local-screen-reader").apply { start() }
            val handler = Handler(readerThread!!.looper)
            imageReader = ImageReader.newInstance(width, height, PixelFormat.RGBA_8888, 2)
            imageReader!!.setOnImageAvailableListener({ reader -> onFrame(reader) }, handler)
            projection!!.registerCallback(object : MediaProjection.Callback() {
                override fun onStop() {
                    publishState("أوقف Android مشاركة الشاشة.")
                    stopCapture()
                }
            }, handler)
            virtualDisplay = projection!!.createVirtualDisplay(
                "NabdScreenAI",
                width,
                height,
                dpi,
                DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
                imageReader!!.surface,
                null,
                handler,
            )
            monitorThermalState()
            scope.launch {
                try {
                    if (cloudMode) {
                        modelReady = true
                        updateNotification("وضع Gemini السحابي؛ تُرسل لقطة كل دقيقة")
                        publishState("وضع السحابي جاهز. سترسل لقطة الشاشة إلى Gemini كل دقيقة حتى توقف الجلسة.")
                    } else {
                        val file = File(getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), MODEL_NAME)
                        val localAnalyzer = LocalVisionAnalyzer(applicationContext, file.absolutePath)
                        localAnalyzer.initialize()
                        analyzer = localAnalyzer
                        modelReady = true
                        updateNotification("يحلل محليًا؛ لا تُرسل إطارات الشاشة")
                        publishState("المحرك المحلي جاهز بوضع أقل حملًا؛ التحليل كل 60 ثانية تقريبًا. أوقفه إذا ثقل الهاتف.")
                    }
                } catch (t: Throwable) {
                    modelReady = false
                    publishState("تعذر تشغيل النموذج على هذا الهاتف: ${t.message ?: "خطأ غير معروف"}. لم تُرفع أي صورة.")
                    stopCapture()
                }
            }
        } catch (t: Throwable) {
            publishState("تعذر بدء الالتقاط: ${t.message ?: "خطأ من Android"}.")
            stopCapture()
        }
    }

    private fun onFrame(reader: ImageReader) {
        val image = try { reader.acquireLatestImage() } catch (_: Throwable) { null } ?: return
        try {
            val now = SystemClock.elapsedRealtime()
            if (!modelReady || thermalPaused || now - lastInferenceAt < MIN_INFERENCE_INTERVAL_MS || !busy.compareAndSet(false, true)) return
            lastInferenceAt = now
            val jpeg = imageToJpeg(image)
            if (jpeg == null) {
                busy.set(false)
                return
            }
            scope.launch {
                try {
                    val durationMinutes = getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
                        .getInt(MainActivity.PREF_TRADE_DURATION_MINUTES, 1).coerceIn(1, 5)
                    val text = if (cloudMode) {
                        CloudVisionAnalyzer.analyze(jpeg, durationMinutes)
                    } else {
                        analyzer?.analyze(jpeg, durationMinutes) ?: "المحرك المحلي غير جاهز."
                    }
                    val stamp = java.text.SimpleDateFormat("HH:mm:ss", java.util.Locale.getDefault()).format(java.util.Date())
                    val intent = Intent(ACTION_ANALYSIS).setPackage(packageName)
                        .putExtra(EXTRA_TEXT, text)
                        .putExtra(EXTRA_TIME, stamp)
                    sendBroadcast(intent)
                    updateNotification(text.take(110))
                    showAnalysisFinishedNotification(text)
                } catch (t: Throwable) {
                    publishState("تعثر التحليل ${if (cloudMode) "السحابي" else "المحلي"}: ${t.message ?: "خطأ غير معروف"}.")
                } finally {
                    jpeg.fill(0)
                    busy.set(false)
                }
            }
        } finally {
            image.close()
        }
    }

    private fun imageToJpeg(image: Image): ByteArray? {
        return try {
            val plane = image.planes.firstOrNull() ?: return null
            val width = image.width
            val height = image.height
            val pixelStride = plane.pixelStride
            val rowPadding = plane.rowStride - pixelStride * width
            val paddedWidth = width + (rowPadding / pixelStride)
            val raw = Bitmap.createBitmap(paddedWidth, height, Bitmap.Config.ARGB_8888)
            raw.copyPixelsFromBuffer(plane.buffer)
            val bitmap = if (paddedWidth != width) Bitmap.createBitmap(raw, 0, 0, width, height) else raw
            val maxSide = 1024
            val scale = maxSide.toFloat() / maxOf(width, height).toFloat()
            val scaled = if (scale < 1f) Bitmap.createScaledBitmap(bitmap, (width * scale).toInt().coerceAtLeast(1), (height * scale).toInt().coerceAtLeast(1), true) else bitmap
            ByteArrayOutputStream().use { out ->
                scaled.compress(Bitmap.CompressFormat.JPEG, 75, out)
                if (scaled !== bitmap && scaled !== raw) scaled.recycle()
                if (bitmap !== raw) bitmap.recycle()
                raw.recycle()
                out.toByteArray()
            }
        } catch (_: Throwable) {
            null
        }
    }

    private fun stopCapture() {
        modelReady = false
        removeThermalMonitor()
        try { imageReader?.setOnImageAvailableListener(null, null) } catch (_: Throwable) { }
        try { virtualDisplay?.release() } catch (_: Throwable) { }
        virtualDisplay = null
        try { imageReader?.close() } catch (_: Throwable) { }
        imageReader = null
        try { projection?.stop() } catch (_: Throwable) { }
        projection = null
        try { analyzer?.close() } catch (_: Throwable) { }
        analyzer = null
        try { readerThread?.quitSafely() } catch (_: Throwable) { }
        readerThread = null
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    private fun monitorThermalState() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return
        val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
        powerManager = pm
        val listener = PowerManager.OnThermalStatusChangedListener { status ->
            val shouldPause = status >= PowerManager.THERMAL_STATUS_MODERATE
            if (shouldPause != thermalPaused) {
                thermalPaused = shouldPause
                publishState(
                    if (shouldPause) "أُوقف التحليل مؤقتًا لأن حرارة الهاتف ارتفعت. اتركه يبرد؛ لن تُعالج لقطات أثناء ذلك."
                    else "انخفضت حرارة الهاتف؛ استؤنف التحليل ${if (cloudMode) "السحابي" else "المحلي"} بفاصل لا يقل عن 60 ثانية."
                )
            }
        }
        thermalListener = listener
        try {
            pm.addThermalStatusListener(listener)
            listener.onThermalStatusChanged(pm.currentThermalStatus)
        } catch (_: Throwable) {
            thermalListener = null
        }
    }

    private fun removeThermalMonitor() {
        val pm = powerManager
        val listener = thermalListener
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && pm != null && listener != null) {
            try { pm.removeThermalStatusListener(listener) } catch (_: Throwable) { }
        }
        powerManager = null
        thermalListener = null
        thermalPaused = false
    }

    private fun publishState(text: String) {
        sendBroadcast(Intent(ACTION_STATE).setPackage(packageName).putExtra(EXTRA_TEXT, text))
        updateNotification(text.take(110))
    }

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= 26) {
            val channel = NotificationChannel(CHANNEL_ID, "تحليل الشاشة", NotificationManager.IMPORTANCE_LOW).apply {
                description = "إشعار دائم أثناء موافقة المستخدم على مشاركة الشاشة"
            }
            val resultChannel = NotificationChannel(
                RESULT_CHANNEL_ID,
                "اكتمال التحليل",
                NotificationManager.IMPORTANCE_HIGH,
            ).apply {
                description = "تنبيه منبثق عند انتهاء تحليل الشارت"
                enableVibration(true)
                lockscreenVisibility = Notification.VISIBILITY_PRIVATE
            }
            val manager = getSystemService(NOTIFICATION_SERVICE) as NotificationManager
            manager.createNotificationChannel(channel)
            manager.createNotificationChannel(resultChannel)
        }
    }

    private fun showAnalysisFinishedNotification(result: String) {
        val openIntent = PendingIntent.getActivity(
            this,
            89,
            Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val builder = if (Build.VERSION.SDK_INT >= 26) {
            Notification.Builder(this, RESULT_CHANNEL_ID)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(this).setPriority(Notification.PRIORITY_HIGH)
        }
        val notification = builder
            .setSmallIcon(android.R.drawable.ic_menu_view)
            .setContentTitle("اكتمل تحليل الشارت")
            .setContentText(result.take(180))
            .setStyle(Notification.BigTextStyle().bigText(result))
            .setCategory(Notification.CATEGORY_STATUS)
            .setContentIntent(openIntent)
            .setAutoCancel(true)
            .setDefaults(Notification.DEFAULT_ALL)
            .build()
        try {
            (getSystemService(NOTIFICATION_SERVICE) as NotificationManager)
                .notify(RESULT_NOTIFICATION_ID, notification)
        } catch (_: Throwable) { }
    }

    private fun buildNotification(line: String): Notification {
        val stopIntent = Intent(this, ScreenCaptureService::class.java).setAction(ACTION_STOP)
        val stopPending = PendingIntent.getService(this, 87, stopIntent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val openIntent = PendingIntent.getActivity(this, 88, Intent(this, MainActivity::class.java), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val builder = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(this, CHANNEL_ID) else Notification.Builder(this)
        return builder
            .setSmallIcon(android.R.drawable.ic_menu_view)
            .setContentTitle(if (cloudMode) "نبض الشاشة — تحليل سحابي" else "نبض الشاشة — تحليل محلي")
            .setContentText(line)
            .setStyle(Notification.BigTextStyle().bigText(line))
            .setContentIntent(openIntent)
            .setOngoing(true)
            .addAction(Notification.Action.Builder(null, "إيقاف", stopPending).build())
            .build()
    }

    private fun updateNotification(line: String) {
        try { (getSystemService(NOTIFICATION_SERVICE) as NotificationManager).notify(NOTIFICATION_ID, buildNotification(line)) } catch (_: Throwable) { }
    }

    override fun onDestroy() {
        modelReady = false
        removeThermalMonitor()
        try { imageReader?.close() } catch (_: Throwable) { }
        try { virtualDisplay?.release() } catch (_: Throwable) { }
        try { projection?.stop() } catch (_: Throwable) { }
        try { analyzer?.close() } catch (_: Throwable) { }
        scope.cancel()
        try { readerThread?.quitSafely() } catch (_: Throwable) { }
        super.onDestroy()
    }

    companion object {
        const val EXTRA_RESULT_CODE = "projection_result_code"
        const val EXTRA_RESULT_DATA = "projection_result_data"
        const val ACTION_ANALYSIS = "com.nabdmarket.screenai.ANALYSIS"
        const val ACTION_STATE = "com.nabdmarket.screenai.STATE"
        const val ACTION_STOP = "com.nabdmarket.screenai.STOP"
        const val EXTRA_TEXT = "text"
        const val EXTRA_TIME = "time"
        private const val PREFS_NAME = "local_model"
        private const val CHANNEL_ID = "screen_analysis"
        private const val RESULT_CHANNEL_ID = "analysis_results"
        private const val NOTIFICATION_ID = 90
        private const val RESULT_NOTIFICATION_ID = 91
        private const val CAPTURE_MAX_SIDE = 800
        private const val MIN_INFERENCE_INTERVAL_MS = 60_000L
        private const val MODEL_NAME = "gemma-4-E2B-it.litertlm"
    }
}
