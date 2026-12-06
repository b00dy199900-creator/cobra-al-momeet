package expo.modules.eyecapture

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
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import android.os.Looper
import android.os.SystemClock
import android.util.DisplayMetrics
import android.view.WindowManager
import java.io.ByteArrayOutputStream

class ScreenCaptureService : Service() {
  private var projection: MediaProjection? = null
  private var imageReader: ImageReader? = null
  private var virtualDisplay: VirtualDisplay? = null
  private var frameThread: HandlerThread? = null
  private lateinit var localAnalysisEngine: LocalChartAnalysisEngine
  private val analysisLock = Any()
  private var preparedAnalysis: PendingAnalysis? = null
  private var pendingAnalysis: PendingAnalysis? = null
  private var analysisReadyAtMillis = 0L
  private var analysisBusy = false
  private var notificationMessage = "التقاط الشاشة نشط على هذا الهاتف فقط"

  override fun onCreate() {
    super.onCreate()
    localAnalysisEngine = LocalChartAnalysisEngine(this)
    activeService = this
  }

  private val projectionCallback = object : MediaProjection.Callback() {
    override fun onStop() {
      releaseSession(stopProjection = false, publish = true)
      stopSelf()
    }
  }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (intent?.action == ACTION_STOP) {
      stopCapture()
      return START_NOT_STICKY
    }
    if (intent?.action == ACTION_ANALYZE) {
      startPreparedAnalysis()
      return START_NOT_STICKY
    }
    if (isRunning) return START_NOT_STICKY

    try {
      startAsForegroundService()
      val resultCode = intent?.getIntExtra(EXTRA_RESULT_CODE, 0)
      @Suppress("DEPRECATION")
      val resultData: Intent? = if (Build.VERSION.SDK_INT >= 33) {
        intent?.getParcelableExtra(EXTRA_RESULT_DATA, Intent::class.java)
      } else {
        intent?.getParcelableExtra(EXTRA_RESULT_DATA)
      }
      if (resultCode == null || resultData == null) {
        throw IllegalArgumentException("Android did not return a screen-capture permission result.")
      }
      beginCapture(resultCode, resultData)
    } catch (_: Exception) {
      releaseSession(stopProjection = true, publish = false)
      isRunning = false
      EyeCaptureModule.emitState("error")
      stopForeground(STOP_FOREGROUND_REMOVE)
      stopSelf()
    }
    return START_NOT_STICKY
  }

  private fun startAsForegroundService() {
    ensureNotificationChannel()
    val notification = buildNotification()
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION)
    } else {
      startForeground(NOTIFICATION_ID, notification)
    }
  }

  private fun buildNotification(): Notification {
    val stopIntent = Intent(this, ScreenCaptureService::class.java).setAction(ACTION_STOP)
    val stopPendingIntent = PendingIntent.getService(
      this,
      STOP_REQUEST_CODE,
      stopIntent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
    val canAnalyze = synchronized(analysisLock) { preparedAnalysis != null && pendingAnalysis == null && !analysisBusy }
    val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      Notification.Builder(this, CHANNEL_ID)
    } else {
      @Suppress("DEPRECATION")
      Notification.Builder(this)
    }
    builder
      .setSmallIcon(android.R.drawable.ic_menu_view)
      .setContentTitle("العين تعمل محليًا")
      .setContentText(notificationMessage)
      .setCategory(Notification.CATEGORY_SERVICE)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
    if (canAnalyze) {
      val analyzeIntent = Intent(this, ScreenCaptureService::class.java).setAction(ACTION_ANALYZE)
      val analyzePendingIntent = PendingIntent.getService(
        this,
        ANALYZE_REQUEST_CODE,
        analyzeIntent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
      )
      builder.addAction(Notification.Action.Builder(android.R.drawable.ic_menu_view, "تحليل الآن", analyzePendingIntent).build())
    }
    builder.addAction(Notification.Action.Builder(android.R.drawable.ic_media_pause, "إيقاف", stopPendingIntent).build())
    return builder.build()
  }

  private fun refreshNotification() {
    val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    manager.notify(NOTIFICATION_ID, buildNotification())
  }

  private fun ensureNotificationChannel() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    val channel = NotificationChannel(CHANNEL_ID, "التقاط العين المحلي", NotificationManager.IMPORTANCE_LOW)
    channel.description = "إشعار ظاهر طوال جلسة التقاط الشاشة المحلية"
    manager.createNotificationChannel(channel)
  }

  private fun beginCapture(resultCode: Int, resultData: Intent) {
    val manager = getSystemService(MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
    val activeProjection = manager.getMediaProjection(resultCode, resultData)
      ?: throw IllegalStateException("Android did not create a screen projection.")
    projection = activeProjection
    activeProjection.registerCallback(projectionCallback, Handler(Looper.getMainLooper()))

    val (width, height) = displaySize()
    val densityDpi = resources.displayMetrics.densityDpi
    val reader = ImageReader.newInstance(width, height, PixelFormat.RGBA_8888, 2)
    imageReader = reader
    val worker = HandlerThread("EyeLocalFrameRelease").apply { start() }
    frameThread = worker
    reader.setOnImageAvailableListener({ source -> consumeFrame(source) }, Handler(worker.looper))

    virtualDisplay = activeProjection.createVirtualDisplay(
      "EyeLocalCapture",
      width,
      height,
      densityDpi,
      DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
      reader.surface,
      null,
      Handler(Looper.getMainLooper()),
    ) ?: throw IllegalStateException("Android could not create a capture display.")

    isRunning = true
    EyeCaptureModule.emitState("started")
  }

  /** Unrequested frames are immediately closed. Only an explicit user request consumes a frame. */
  private fun consumeFrame(source: ImageReader) {
    val image = try { source.acquireLatestImage() } catch (_: Exception) { null } ?: return
    val request = synchronized(analysisLock) {
      if (analysisBusy || pendingAnalysis == null || SystemClock.uptimeMillis() < analysisReadyAtMillis) null else pendingAnalysis.also {
        if (it != null) {
          pendingAnalysis = null
          analysisBusy = true
        }
      }
    }
    if (request == null) {
      image.close()
      return
    }

    val preparedFrame = try {
      imageToJpeg(image)
    } catch (_: Exception) {
      null
    } finally {
      image.close()
    }
    if (preparedFrame == null) {
      synchronized(analysisLock) { analysisBusy = false }
      notificationMessage = "لم تُقرأ لقطة الشاشة؛ لم تصدر إشارة. جهّز طلبًا جديدًا للمحاولة."
      refreshNotification()
      EyeCaptureModule.emitAnalysisResult(mapOf("status" to "error", "message" to "تعذر قراءة إطار الشاشة محليًا."))
      return
    }
    notificationMessage = "جارٍ فحص لقطة واحدة محليًا…"
    refreshNotification()

    localAnalysisEngine.analyze(preparedFrame.jpeg, preparedFrame.bitmap, request.assetName, request.timeframe) { outcome ->
      preparedFrame.jpeg.fill(0)
      if (!preparedFrame.bitmap.isRecycled) preparedFrame.bitmap.recycle()
      synchronized(analysisLock) { analysisBusy = false }
      if (!isRunning) return@analyze
      outcome.fold(
        onSuccess = { result ->
          EyeCaptureModule.emitAnalysisResult(
            mapOf(
              "status" to "success",
              "sessionId" to request.sessionId,
              "assetName" to request.assetName,
              "timeframe" to request.timeframe,
              "marketVariant" to request.marketVariant,
              "direction" to result.direction,
              "confidence" to result.confidence,
              "analyzedAt" to result.analyzedAt,
              "modelVersion" to result.modelVersion,
              "chartMatch" to result.chartMatch,
            ),
          )
          notificationMessage = "آخر تحليل محلي: ${result.direction}"
        },
        onFailure = { error ->
          EyeCaptureModule.emitAnalysisResult(
            mapOf("status" to "error", "message" to (error.message ?: "فشل التحليل المحلي؛ لم تصدر إشارة.")),
          )
          notificationMessage = "لم تصدر إشارة؛ تأكد من ظهور الشارت واسم الأصل والفريم ثم أعد المحاولة."
        },
      )
      refreshNotification()
    }
  }

  /** Converts the captured RGBA frame to JPEG in memory; neither raw nor encoded bytes reach disk. */
  private fun imageToJpeg(image: Image): PreparedFrame {
    require(image.format == PixelFormat.RGBA_8888 && image.planes.isNotEmpty())
    val plane = image.planes[0]
    val buffer = plane.buffer.duplicate()
    val pixelStride = plane.pixelStride
    val rowStride = plane.rowStride
    require(pixelStride >= 4 && rowStride >= image.width * pixelStride)
    val pixels = IntArray(image.width * image.height)
    for (y in 0 until image.height) {
      val rowStart = y * rowStride
      for (x in 0 until image.width) {
        val offset = rowStart + x * pixelStride
        val red = buffer.get(offset).toInt() and 0xff
        val green = buffer.get(offset + 1).toInt() and 0xff
        val blue = buffer.get(offset + 2).toInt() and 0xff
        val alpha = buffer.get(offset + 3).toInt() and 0xff
        pixels[y * image.width + x] = (alpha shl 24) or (red shl 16) or (green shl 8) or blue
      }
    }
    val bitmap = Bitmap.createBitmap(image.width, image.height, Bitmap.Config.ARGB_8888)
    try {
      bitmap.setPixels(pixels, 0, image.width, 0, 0, image.width, image.height)
      val jpeg = ByteArrayOutputStream().use { output ->
        check(bitmap.compress(Bitmap.CompressFormat.JPEG, 85, output))
        output.toByteArray()
      }
      return PreparedFrame(bitmap, jpeg)
    } catch (error: Exception) {
      bitmap.recycle()
      throw error
    } finally {
      pixels.fill(0)
    }
  }

  private fun prepareAnalysis(
    assetName: String,
    timeframe: String,
    sessionId: String,
    marketVariant: String,
  ): String? {
    val error = synchronized(analysisLock) {
      when {
        !isRunning -> "ابدأ جلسة التقاط الشاشة أولًا."
        assetName.isBlank() || timeframe.isBlank() -> "حدد الأصل والفريم قبل التحليل."
        sessionId.isBlank() || sessionId.length > 64 || !Regex("^[a-zA-Z0-9._:-]+$").matches(sessionId) -> "معرّف جلسة التحليل غير صالح."
        marketVariant !in setOf("normal", "otc", "unspecified") -> "نسخة السوق المختارة غير صالحة."
        pendingAnalysis != null || analysisBusy -> "يوجد تحليل محلي قيد التنفيذ بالفعل."
        else -> {
          preparedAnalysis = PendingAnalysis(sessionId, assetName.trim(), timeframe.trim(), marketVariant)
          notificationMessage = "افتح تطبيق الشارت، ثم اضغط «تحليل الآن» من إشعار العين."
          null
        }
      }
    }
    if (error == null) refreshNotification()
    return error
  }

  private fun startPreparedAnalysis() {
    val changed = synchronized(analysisLock) {
      if (!isRunning || analysisBusy || pendingAnalysis != null) return@synchronized false
      val request = preparedAnalysis
      if (request == null) {
        notificationMessage = "لم يُجهّز طلب تحليل. افتح تطبيق العين وجهّز الأصل والفريم أولًا."
        return@synchronized true
      }
      preparedAnalysis = null
      pendingAnalysis = request
      analysisReadyAtMillis = SystemClock.uptimeMillis() + CAPTURE_SETTLE_DELAY_MS
      notificationMessage = "جارٍ تجهيز لقطة الشاشة؛ اترك الشارت ظاهرًا للحظات."
      true
    }
    if (changed) refreshNotification()
  }

  @Suppress("DEPRECATION")
  private fun displaySize(): Pair<Int, Int> {
    val windowManager = getSystemService(WINDOW_SERVICE) as WindowManager
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      val bounds = windowManager.maximumWindowMetrics.bounds
      return Pair(bounds.width().coerceAtLeast(1), bounds.height().coerceAtLeast(1))
    }
    val metrics = DisplayMetrics()
    windowManager.defaultDisplay.getRealMetrics(metrics)
    return Pair(metrics.widthPixels.coerceAtLeast(1), metrics.heightPixels.coerceAtLeast(1))
  }

  private fun stopCapture() {
    releaseSession(stopProjection = true, publish = true)
    stopForeground(STOP_FOREGROUND_REMOVE)
    stopSelf()
  }

  private fun releaseSession(stopProjection: Boolean, publish: Boolean) {
    val abandoned = synchronized(analysisLock) {
      preparedAnalysis = null
      analysisReadyAtMillis = 0L
      pendingAnalysis.also { pendingAnalysis = null }
    }
    if (abandoned != null) {
      EyeCaptureModule.emitAnalysisResult(mapOf("status" to "error", "message" to "أُوقفت جلسة الالتقاط قبل التحليل."))
    }
    val oldProjection = projection
    projection = null
    if (oldProjection != null && stopProjection) {
      try { oldProjection.unregisterCallback(projectionCallback) } catch (_: Exception) { }
      try { oldProjection.stop() } catch (_: Exception) { }
    }
    try { virtualDisplay?.release() } catch (_: Exception) { }
    virtualDisplay = null
    try { imageReader?.setOnImageAvailableListener(null, null) } catch (_: Exception) { }
    try { imageReader?.close() } catch (_: Exception) { }
    imageReader = null
    frameThread?.quitSafely()
    frameThread = null
    isRunning = false
    if (publish) EyeCaptureModule.emitState("stopped")
  }

  override fun onDestroy() {
    releaseSession(stopProjection = true, publish = false)
    if (::localAnalysisEngine.isInitialized) localAnalysisEngine.close()
    if (activeService === this) activeService = null
    super.onDestroy()
  }

  private data class PendingAnalysis(
    val sessionId: String,
    val assetName: String,
    val timeframe: String,
    val marketVariant: String,
  )
  private data class PreparedFrame(val bitmap: Bitmap, val jpeg: ByteArray)

  companion object {
    const val EXTRA_RESULT_CODE = "eye.capture.RESULT_CODE"
    const val EXTRA_RESULT_DATA = "eye.capture.RESULT_DATA"
    const val ACTION_STOP = "eye.capture.STOP"
    private const val ACTION_ANALYZE = "eye.capture.ANALYZE"
    private const val CHANNEL_ID = "eye-local-capture"
    private const val NOTIFICATION_ID = 7201
    private const val STOP_REQUEST_CODE = 7202
    private const val ANALYZE_REQUEST_CODE = 7203
    private const val CAPTURE_SETTLE_DELAY_MS = 1_500L

    @Volatile
    private var activeService: ScreenCaptureService? = null

    @Volatile
    var isRunning: Boolean = false
      private set

    internal fun prepareAnalysis(
      assetName: String,
      timeframe: String,
      sessionId: String,
      marketVariant: String,
    ): String? = activeService?.prepareAnalysis(assetName, timeframe, sessionId, marketVariant)
      ?: "خدمة الالتقاط المحلي غير نشطة."

    internal fun isLocalModelInstalled(context: Context): Boolean =
      LocalChartAnalysisEngine.isModelInstalled(context)
  }
}
