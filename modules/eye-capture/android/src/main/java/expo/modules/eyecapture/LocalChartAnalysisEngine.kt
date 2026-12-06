package expo.modules.eyecapture

import android.content.Context
import android.graphics.Bitmap
import com.google.android.gms.tasks.Tasks
import com.google.ai.edge.litertlm.Backend
import com.google.ai.edge.litertlm.Content
import com.google.ai.edge.litertlm.Contents
import com.google.ai.edge.litertlm.Engine
import com.google.ai.edge.litertlm.EngineConfig
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.TextRecognizer
import com.google.mlkit.vision.text.latin.TextRecognizerOptions
import org.json.JSONObject
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

internal data class LocalChartAnalysisResult(
  val direction: String,
  val confidence: Double,
  val analyzedAt: String,
  val modelVersion: String,
  val chartMatch: String,
)

internal fun containsExactOcrLabel(line: String, expected: String): Boolean {
  val normalizedLine = normalizeOcrLabel(line)
  val normalizedExpected = normalizeOcrLabel(expected)
  if (normalizedExpected.isEmpty()) return false
  val exactLabel = Regex("(?<![\\p{L}\\p{N}])${Regex.escape(normalizedExpected)}(?![\\p{L}\\p{N}])")
  return exactLabel.containsMatchIn(normalizedLine)
}

private fun normalizeOcrLabel(value: String): String = value.trim().replace(Regex("\\s+"), " ").lowercase(Locale.ROOT)

/** Runs vision inference locally. Image bytes are accepted in memory and never written to disk. */
internal class LocalChartAnalysisEngine(context: Context) {
  private val appContext = context.applicationContext
  private val executor = Executors.newSingleThreadExecutor { runnable ->
    Thread(runnable, "EyeLocalModel").apply { isDaemon = true }
  }
  private val closed = AtomicBoolean(false)
  private val modelFile = File(appContext.filesDir, "eye-models/$MODEL_FILENAME")

  // Engine access and lifecycle are confined to executor's single worker thread.
  private var engine: Engine? = null
  private var textRecognizer: TextRecognizer? = null

  fun isModelInstalled(): Boolean = modelFile.isFile && modelFile.length() > 0L

  fun analyze(
    imageJpeg: ByteArray,
    imageBitmap: Bitmap,
    expectedAsset: String,
    timeframe: String,
    callback: (Result<LocalChartAnalysisResult>) -> Unit,
  ) {
    if (closed.get()) {
      imageJpeg.fill(0)
      callback(Result.failure(IllegalStateException("المحرك المحلي متوقف.")))
      return
    }
    if (imageJpeg.isEmpty() || imageJpeg.size > MAX_IMAGE_BYTES) {
      imageJpeg.fill(0)
      callback(Result.failure(IllegalArgumentException("صورة الشارت غير صالحة أو أكبر من الحد المسموح.")))
      return
    }
    if (expectedAsset.isBlank() || expectedAsset.length > MAX_CONTEXT_TEXT || timeframe.isBlank() || timeframe.length > MAX_CONTEXT_TEXT) {
      imageJpeg.fill(0)
      callback(Result.failure(IllegalArgumentException("بيانات الأصل أو الفريم غير صالحة.")))
      return
    }

    executor.execute {
      try {
        if (!isModelInstalled()) {
          throw IllegalStateException("نموذج الرؤية المحلي غير مثبت. أضف ملف Gemma 3n E2B المعتمد داخل مساحة التطبيق.")
        }
        verifyVisibleLabels(imageBitmap, expectedAsset, timeframe)
        if (!imageBitmap.isRecycled) imageBitmap.recycle()
        val activeEngine = engine ?: createEngine().also { engine = it }
        val prompt = buildPrompt(expectedAsset, timeframe)
        val response = activeEngine.createConversation().use { conversation ->
          conversation.sendMessage(
            Contents.of(
              Content.ImageBytes(imageJpeg),
              Content.Text(prompt),
            ),
          )
        }
        callback(Result.success(parseResponse(response.text, expectedAsset, timeframe)))
      } catch (error: Exception) {
        callback(Result.failure(error))
      } finally {
        imageJpeg.fill(0)
      }
    }
  }

  /** Closes the model after already-queued inference work completes. */
  fun close() {
    if (!closed.compareAndSet(false, true)) return
    executor.execute {
      textRecognizer?.close()
      textRecognizer = null
      engine?.close()
      engine = null
    }
    executor.shutdown()
  }

  private fun createEngine(): Engine {
    val config = EngineConfig(
      modelPath = modelFile.absolutePath,
      backend = Backend.CPU(),
      visionBackend = Backend.CPU(),
      cacheDir = File(appContext.cacheDir, "eye-litert-cache").apply { mkdirs() }.absolutePath,
    )
    val candidate = Engine(config)
    try {
      candidate.initialize()
      return candidate
    } catch (error: Exception) {
      try { candidate.close() } catch (_: Exception) { }
      throw error
    }
  }

  private fun parseResponse(text: String, expectedAsset: String, expectedTimeframe: String): LocalChartAnalysisResult {
    val json = try {
      JSONObject(text)
    } catch (_: Exception) {
      throw IllegalStateException("لم يُرجع نموذج العين نتيجة JSON صالحة.")
    }
    if (json.has("error")) {
      if (json.length() != 1 || json.opt("error") !is String) {
        throw IllegalStateException("لم يُرجع نموذج العين JSON مطابقًا للعقد.")
      }
      throw IllegalStateException("تعذر التحقق من مطابقة الشارت للأصل والفريم.")
    }

    val requiredKeys = setOf("direction", "confidence", "matchedAsset", "matchedTimeframe")
    if (json.keys().asSequence().toSet() != requiredKeys) {
      throw IllegalStateException("لم يُرجع نموذج العين JSON مطابقًا للعقد.")
    }
    if (json.opt("direction") !is String || json.opt("confidence") !is Number || json.opt("matchedAsset") !is String || json.opt("matchedTimeframe") !is String) {
      throw IllegalStateException("أنواع حقول JSON غير صالحة؛ لم تُصدر إشارة.")
    }
    val direction = json.getString("direction")
    if (direction != "BUY" && direction != "SELL") {
      throw IllegalStateException("نتيجة النموذج لا تحتوي اتجاهًا صالحًا؛ لم تُصدر إشارة.")
    }
    val confidence = json.getDouble("confidence")
    if (!confidence.isFinite() || confidence < 0.0 || confidence > 1.0) {
      throw IllegalStateException("درجة ثقة النموذج غير صالحة؛ لم تُصدر إشارة.")
    }
    if (json.getString("matchedAsset") != expectedAsset || json.getString("matchedTimeframe") != expectedTimeframe) {
      throw IllegalStateException("لم يتم تأكيد مطابقة الرسم؛ لم تُصدر إشارة.")
    }

    return LocalChartAnalysisResult(
      direction = direction,
      confidence = confidence,
      analyzedAt = timestampUtc(),
      modelVersion = MODEL_VERSION,
      chartMatch = "matched",
    )
  }

  private fun verifyVisibleLabels(bitmap: Bitmap, expectedAsset: String, timeframe: String) {
    val recognizer = textRecognizer ?: TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS).also { textRecognizer = it }
    val text = try {
      Tasks.await(recognizer.process(InputImage.fromBitmap(bitmap, 0)), OCR_TIMEOUT_SECONDS, TimeUnit.SECONDS)
    } catch (_: Exception) {
      throw IllegalStateException("تعذر قراءة نصوص الشارت محليًا؛ لم تُصدر إشارة.")
    }
    val lines = text.textBlocks.flatMap { block -> block.lines }.map { it.text }
    val assetVisible = lines.any { line -> containsExactOcrLabel(line, expectedAsset) }
    val timeframeVisible = lines.any { line -> containsExactOcrLabel(line, timeframe) }
    if (expectedAsset.isBlank() || timeframe.isBlank() || !assetVisible || !timeframeVisible) {
      throw IllegalStateException("لم يتأكد OCR المحلي من ظهور اسم الأصل والفريم؛ لم تُصدر إشارة.")
    }
  }

  private fun buildPrompt(expectedAsset: String, timeframe: String): String = """
    You are an on-device chart-image classifier. Inspect only the provided screenshot in memory.
    Expected platform asset: $expectedAsset
    Expected timeframe: $timeframe
    First confirm that a readable financial candlestick chart is visible and that its visible labels exactly match the expected asset and timeframe. If the chart or either label cannot be verified, return exactly {"error":"CHART_NOT_MATCHED"}.
    If verified, assess the visible chart's immediate technical direction from the image only. Do not invent unseen candles or external market facts. Return exactly one JSON object with these fields: {"direction":"BUY" or "SELL","confidence":number from 0 to 1,"matchedAsset":"exact visible asset label","matchedTimeframe":"exact visible timeframe label"}. Never return WAIT, markdown, prose, or extra fields. This output is decision support, not an order; do not execute or suggest an order action.
  """.trimIndent()

  private fun timestampUtc(): String = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US).apply {
    timeZone = TimeZone.getTimeZone("UTC")
  }.format(Date())

  companion object {
    internal const val MODEL_FILENAME = "gemma-3n-E2B-it-int4.litertlm"

    internal fun isModelInstalled(context: Context): Boolean {
      val file = File(context.applicationContext.filesDir, "eye-models/$MODEL_FILENAME")
      return file.isFile && file.length() > 0L
    }

    private const val MAX_IMAGE_BYTES = 20 * 1024 * 1024
    private const val MAX_CONTEXT_TEXT = 128
    private const val OCR_TIMEOUT_SECONDS = 20L
    private const val MODEL_VERSION = "gemma-3n-E2B-it-int4"
  }
}
