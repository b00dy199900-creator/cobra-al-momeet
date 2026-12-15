package expo.modules.cobrascreencapture

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.content.res.Resources
import android.graphics.Bitmap
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.Image
import android.media.ImageReader
import android.media.projection.MediaProjection
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import android.util.Base64
import androidx.core.app.NotificationCompat
import java.io.ByteArrayOutputStream

class CobraScreenCaptureService : Service() {
  private var projection: MediaProjection? = null
  private var virtualDisplay: VirtualDisplay? = null
  private var imageReader: ImageReader? = null
  private var worker: HandlerThread? = null
  private var handler: Handler? = null
  private var lastFrameAt = 0L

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
    val resultData = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      intent?.getParcelableExtra(EXTRA_RESULT_DATA, Intent::class.java)
    } else {
      @Suppress("DEPRECATION")
      intent?.getParcelableExtra(EXTRA_RESULT_DATA)
    }
    if (resultCode < 0 || resultData == null) {
      stopCapture("invalid_permission_data")
      return START_NOT_STICKY
    }
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        startForeground(
          NOTIFICATION_ID,
          buildNotification(),
          ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION,
        )
      } else {
        startForeground(NOTIFICATION_ID, buildNotification())
      }
      startProjection(resultCode, resultData)
    } catch (_: Throwable) {
      stopCapture("capture_start_failed")
    }
    return START_NOT_STICKY
  }

  private fun startProjection(resultCode: Int, resultData: Intent) {
    if (isRunning) return
    try {
      val manager = getSystemService(MEDIA_PROJECTION_SERVICE) as android.media.projection.MediaProjectionManager
      projection = manager.getMediaProjection(resultCode, resultData)
        ?: throw IllegalStateException("MediaProjection غير متاحة بعد منح الإذن")
      val metrics = Resources.getSystem().displayMetrics
      val sourceWidth = metrics.widthPixels.coerceAtLeast(320)
      val sourceHeight = metrics.heightPixels.coerceAtLeast(320)
      // Keep the bridge payload small enough for low-memory Android devices.
      // The service still captures once per minute; this only changes image size.
      val maxDimension = 720f
      val scale = minOf(1f, maxDimension / maxOf(sourceWidth, sourceHeight).toFloat())
      val width = (sourceWidth * scale).toInt().coerceAtLeast(320)
      val height = (sourceHeight * scale).toInt().coerceAtLeast(320)
      val density = (metrics.densityDpi * scale).toInt().coerceAtLeast(160)
      worker = HandlerThread("CobraCapture").also { it.start() }
      handler = Handler(worker!!.looper)
      imageReader = ImageReader.newInstance(width, height, PixelFormat.RGBA_8888, 2)
      imageReader?.setOnImageAvailableListener({ reader ->
        try {
          reader.acquireLatestImage()?.use { image ->
            val now = System.currentTimeMillis()
            if (now - lastFrameAt < FRAME_INTERVAL_MS) return@setOnImageAvailableListener
            val encoded = encodeJpeg(image) ?: return@setOnImageAvailableListener
            lastFrameAt = now
            frameEmitter?.invoke(encoded, now.toString())
          }
        } catch (_: Throwable) {
          stateEmitter?.invoke("error", "frame_processing_failed")
        }
      }, handler)
      virtualDisplay = projection?.createVirtualDisplay(
        "CobraChartCapture", width, height, density,
        DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
        imageReader!!.surface, null, handler,
      )
      isRunning = true
      stateEmitter?.invoke("started", null)
    } catch (_: Throwable) {
      stopCapture("capture_init_failed")
    }
  }

  private fun encodeJpeg(image: Image): String? {
    return try {
      val plane = image.planes.firstOrNull() ?: return null
      val pixelStride = plane.pixelStride
      val rowStride = plane.rowStride
      if (pixelStride <= 0) return null
      val rowPadding = rowStride - pixelStride * image.width
      val paddedWidth = image.width + rowPadding / pixelStride
      val bitmap = Bitmap.createBitmap(paddedWidth, image.height, Bitmap.Config.ARGB_8888)
      bitmap.copyPixelsFromBuffer(plane.buffer)
      val cropped = if (paddedWidth != image.width) Bitmap.createBitmap(bitmap, 0, 0, image.width, image.height) else bitmap
      val output = ByteArrayOutputStream()
      cropped.compress(Bitmap.CompressFormat.JPEG, JPEG_QUALITY, output)
      if (cropped !== bitmap) cropped.recycle()
      bitmap.recycle()
      Base64.encodeToString(output.toByteArray(), Base64.NO_WRAP)
    } catch (_: Throwable) {
      null
    }
  }

  private fun stopCapture(reason: String) {
    virtualDisplay?.release(); virtualDisplay = null
    imageReader?.close(); imageReader = null
    projection?.stop(); projection = null
    worker?.quitSafely(); worker = null; handler = null
    lastFrameAt = 0L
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
    const val JPEG_QUALITY = 30
    @Volatile var isRunning: Boolean = false
    @Volatile var stateEmitter: ((String, String?) -> Unit)? = null
    @Volatile var frameEmitter: ((String, String) -> Unit)? = null
    const val FRAME_INTERVAL_MS = 60_000L
  }
}
