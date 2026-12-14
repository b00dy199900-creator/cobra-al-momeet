package expo.modules.cobrascreencapture

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.res.Resources
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.ImageReader
import android.media.projection.MediaProjection
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import androidx.core.app.NotificationCompat

class CobraScreenCaptureService : Service() {
  private var projection: MediaProjection? = null
  private var virtualDisplay: VirtualDisplay? = null
  private var imageReader: ImageReader? = null
  private var worker: HandlerThread? = null
  private var handler: Handler? = null

  override fun onCreate() {
    super.onCreate()
    createChannel()
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (intent?.action == ACTION_STOP) {
      stopCapture("stopped")
      return START_NOT_STICKY
    }
    val resultCode = intent?.getIntExtra(EXTRA_RESULT_CODE, -1) ?: -1
    val resultData = intent?.getParcelableExtra<Intent>(EXTRA_RESULT_DATA)
    if (resultCode < 0 || resultData == null) {
      stopCapture("invalid_permission_data")
      return START_NOT_STICKY
    }
    startForeground(NOTIFICATION_ID, buildNotification())
    startProjection(resultCode, resultData)
    return START_NOT_STICKY
  }

  private fun startProjection(resultCode: Int, resultData: Intent) {
    if (isRunning) return
    try {
      val manager = getSystemService(MEDIA_PROJECTION_SERVICE) as android.media.projection.MediaProjectionManager
      projection = manager.getMediaProjection(resultCode, resultData)
      val metrics = Resources.getSystem().displayMetrics
      val width = metrics.widthPixels.coerceAtLeast(320)
      val height = metrics.heightPixels.coerceAtLeast(320)
      val density = metrics.densityDpi
      worker = HandlerThread("CobraCapture").also { it.start() }
      handler = Handler(worker!!.looper)
      imageReader = ImageReader.newInstance(width, height, PixelFormat.RGBA_8888, 2)
      imageReader?.setOnImageAvailableListener({ reader ->
        reader.acquireLatestImage()?.use { image ->
          // المرحلة التالية ستضغط الإطار وترسله لعقد التحليل السحابي بشكل متحكم.
          // عدم الاحتفاظ بالصور هنا يمنع تراكم الذاكرة على أجهزة 8GB مثل HOT 40 Pro.
        }
      }, handler)
      virtualDisplay = projection?.createVirtualDisplay(
        "CobraChartCapture", width, height, density,
        DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
        imageReader!!.surface, null, handler,
      )
      isRunning = true
      stateEmitter?.invoke("started", null)
    } catch (error: Exception) {
      stopCapture("capture_init_failed")
    }
  }

  private fun stopCapture(reason: String) {
    virtualDisplay?.release(); virtualDisplay = null
    imageReader?.close(); imageReader = null
    projection?.stop(); projection = null
    worker?.quitSafely(); worker = null; handler = null
    if (isRunning) stateEmitter?.invoke("stopped", reason)
    isRunning = false
    stopForeground(STOP_FOREGROUND_REMOVE)
    stopSelf()
  }

  override fun onDestroy() {
    stopCapture("service_destroyed")
    super.onDestroy()
  }

  override fun onBind(intent: Intent?): IBinder? = null

  private fun createChannel() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val channel = NotificationChannel(CHANNEL_ID, "مراقبة شاشة كوبرا", NotificationManager.IMPORTANCE_LOW)
      getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
    }
  }

  private fun buildNotification(): Notification = NotificationCompat.Builder(this, CHANNEL_ID)
    .setSmallIcon(android.R.drawable.ic_menu_view)
    .setContentTitle("كوبرا يراقب الشارت")
    .setContentText("تحليل الشاشة يعمل في الخلفية")
    .setOngoing(true)
    .setCategory(NotificationCompat.CATEGORY_SERVICE)
    .build()

  companion object {
    const val ACTION_STOP = "expo.modules.cobrascreencapture.STOP"
    const val EXTRA_RESULT_CODE = "cobra_result_code"
    const val EXTRA_RESULT_DATA = "cobra_result_data"
    const val CHANNEL_ID = "cobra-screen-capture"
    const val NOTIFICATION_ID = 8108
    @Volatile var isRunning: Boolean = false
    @Volatile var stateEmitter: ((String, String?) -> Unit)? = null
  }
}
