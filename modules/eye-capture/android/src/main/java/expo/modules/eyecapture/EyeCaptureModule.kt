package expo.modules.eyecapture

import android.app.Activity
import android.content.Intent
import android.database.Cursor
import android.media.projection.MediaProjectionManager
import android.net.Uri
import android.os.Build
import android.provider.OpenableColumns
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.io.FileOutputStream
import java.util.concurrent.Executors

class EyeCaptureModule : Module() {
  private var pendingStartPromise: Promise? = null
  private var pendingModelPromise: Promise? = null
  private val modelImportExecutor = Executors.newSingleThreadExecutor { runnable ->
    Thread(runnable, "EyeModelImport").apply { isDaemon = true }
  }

  override fun definition() = ModuleDefinition {
    Name("EyeCapture")
    Events("onCaptureState", "onAnalysisResult")

    OnCreate {
      setStateEmitter { state -> sendEvent("onCaptureState", mapOf("state" to state)) }
      setAnalysisEmitter { result -> sendEvent("onAnalysisResult", result) }
    }

    OnDestroy {
      pendingStartPromise?.reject("E_MODULE_DESTROYED", "The screen-capture permission request was interrupted.", null)
      pendingStartPromise = null
      pendingModelPromise?.reject("E_MODULE_DESTROYED", "The model selection was interrupted.", null)
      pendingModelPromise = null
      setStateEmitter(null)
      setAnalysisEmitter(null)
      modelImportExecutor.shutdownNow()
    }

    AsyncFunction("startCapture") { promise: Promise ->
      val activity = appContext.activityProvider?.currentActivity
      if (activity == null) {
        promise.reject("E_ACTIVITY_MISSING", "Open the app before starting screen capture.", null)
        return@AsyncFunction
      }
      if (ScreenCaptureService.isRunning) {
        promise.resolve(null)
        return@AsyncFunction
      }
      if (pendingStartPromise != null) {
        promise.reject("E_CAPTURE_BUSY", "A screen-capture permission request is already open.", null)
        return@AsyncFunction
      }

      try {
        pendingStartPromise = promise
        val manager = activity.getSystemService(Activity.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
        activity.startActivityForResult(manager.createScreenCaptureIntent(), REQUEST_CAPTURE_PERMISSION)
      } catch (error: Exception) {
        pendingStartPromise = null
        promise.reject("E_CAPTURE_PERMISSION", "Could not request Android screen-capture permission.", error)
      }
    }

    OnActivityResult { activity, payload ->
      if (payload.requestCode == REQUEST_MODEL_IMPORT) {
        val promise = pendingModelPromise
        pendingModelPromise = null
        if (promise == null) return@OnActivityResult
        val uri = if (payload.resultCode == Activity.RESULT_OK) payload.data?.data else null
        if (uri == null) {
          promise.reject("E_MODEL_PICKER_CANCELLED", "لم يتم اختيار ملف النموذج.", null)
        } else {
          importModel(uri, promise)
        }
        return@OnActivityResult
      }
      if (payload.requestCode != REQUEST_CAPTURE_PERMISSION) return@OnActivityResult
      val promise = pendingStartPromise
      pendingStartPromise = null
      if (promise == null) return@OnActivityResult

      if (payload.resultCode != Activity.RESULT_OK || payload.data == null) {
        emitState("stopped")
        promise.reject("E_CAPTURE_DENIED", "Screen-capture permission was declined.", null)
        return@OnActivityResult
      }

      try {
        val serviceIntent = Intent(activity, ScreenCaptureService::class.java).apply {
          putExtra(ScreenCaptureService.EXTRA_RESULT_CODE, payload.resultCode)
          putExtra(ScreenCaptureService.EXTRA_RESULT_DATA, payload.data)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
          activity.startForegroundService(serviceIntent)
        } else {
          activity.startService(serviceIntent)
        }
        promise.resolve(null)
      } catch (error: Exception) {
        emitState("error")
        promise.reject("E_CAPTURE_START", "Could not start the local capture service.", error)
      }
    }

    AsyncFunction("stopCapture") {
      val context = appContext.reactContext ?: throw IllegalStateException("The app context is unavailable.")
      context.startService(Intent(context, ScreenCaptureService::class.java).setAction(ScreenCaptureService.ACTION_STOP))
    }

    AsyncFunction("getStatus") { mapOf("active" to ScreenCaptureService.isRunning) }

    AsyncFunction("getModelStatus") {
      val context = appContext.reactContext ?: throw IllegalStateException("The app context is unavailable.")
      val installed = ScreenCaptureService.isLocalModelInstalled(context)
      val model = File(context.filesDir, "eye-models/${LocalChartAnalysisEngine.MODEL_FILENAME}")
      mapOf("installed" to installed, "sizeBytes" to if (installed) model.length() else 0L)
    }

    AsyncFunction("selectModelFile") { promise: Promise ->
      val activity = appContext.activityProvider?.currentActivity
      if (activity == null) {
        promise.reject("E_ACTIVITY_MISSING", "افتح التطبيق أولًا لاختيار ملف النموذج.", null)
        return@AsyncFunction
      }
      if (ScreenCaptureService.isRunning) {
        promise.reject("E_CAPTURE_ACTIVE", "أوقف جلسة الالتقاط قبل استبدال ملف النموذج.", null)
        return@AsyncFunction
      }
      if (pendingModelPromise != null) {
        promise.reject("E_MODEL_IMPORT_BUSY", "يوجد اختيار ملف جارٍ بالفعل.", null)
        return@AsyncFunction
      }
      try {
        pendingModelPromise = promise
        val picker = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
          addCategory(Intent.CATEGORY_OPENABLE)
          type = "*/*"
        }
        activity.startActivityForResult(picker, REQUEST_MODEL_IMPORT)
      } catch (error: Exception) {
        pendingModelPromise = null
        promise.reject("E_MODEL_PICKER", "تعذر فتح مستعرض ملفات Android.", error)
      }
    }

    AsyncFunction("prepareAnalysis") { assetName: String, timeframe: String, sessionId: String, marketVariant: String ->
      val error = ScreenCaptureService.prepareAnalysis(assetName, timeframe, sessionId, marketVariant)
      if (error != null) throw IllegalStateException(error)
    }
  }

  private fun importModel(uri: Uri, promise: Promise) {
    val context = appContext.reactContext
    if (context == null) {
      promise.reject("E_APP_CONTEXT", "تعذر الوصول لمساحة التطبيق الداخلية.", null)
      return
    }
    try {
      modelImportExecutor.execute {
        var temporary: File? = null
        try {
          val metadata = queryModelMetadata(uri)
          if (metadata.first != LocalChartAnalysisEngine.MODEL_FILENAME) {
            throw IllegalArgumentException("اختر الملف الأصلي ${LocalChartAnalysisEngine.MODEL_FILENAME} فقط.")
          }
          val directory = File(context.filesDir, "eye-models")
          if (!directory.exists() && !directory.mkdirs()) throw IllegalStateException("تعذر إنشاء مساحة النموذج المحلية.")
          val estimate = MODEL_FILE_BYTES
          if (directory.usableSpace < estimate + STORAGE_RESERVE_BYTES) {
            throw IllegalStateException("المساحة الحرة غير كافية لنسخة النموذج؛ يلزم نحو 3.9 GB إضافية.")
          }

          temporary = File(directory, "${LocalChartAnalysisEngine.MODEL_FILENAME}.part")
          var total = 0L
          context.contentResolver.openInputStream(uri)?.use { input ->
            FileOutputStream(temporary).use { output ->
              val buffer = ByteArray(COPY_BUFFER_BYTES)
              while (true) {
                val count = input.read(buffer)
                if (count < 0) break
                total += count
                if (total > MAX_MODEL_BYTES) throw IllegalArgumentException("ملف النموذج أكبر من الحد المسموح.")
                output.write(buffer, 0, count)
              }
              output.fd.sync()
            }
          } ?: throw IllegalStateException("تعذر قراءة الملف المختار.")
          if (total != MODEL_FILE_BYTES || (metadata.second > 0L && metadata.second != MODEL_FILE_BYTES)) {
            throw IllegalArgumentException("حجم الملف لا يطابق النسخة الرسمية الحالية من Gemma 3n E2B.")
          }

          val destination = File(directory, LocalChartAnalysisEngine.MODEL_FILENAME)
          val backup = File(directory, "${LocalChartAnalysisEngine.MODEL_FILENAME}.previous")
          if (backup.exists()) backup.delete()
          val hadPrevious = destination.exists()
          if (hadPrevious && !destination.renameTo(backup)) throw IllegalStateException("تعذر تجهيز النموذج السابق للاستبدال.")
          if (!temporary.renameTo(destination)) {
            if (hadPrevious) backup.renameTo(destination)
            throw IllegalStateException("تعذر تثبيت النموذج في مساحة التطبيق.")
          }
          backup.delete()
          temporary = null
          promise.resolve(mapOf("installed" to true, "sizeBytes" to total))
        } catch (error: Exception) {
          temporary?.delete()
          promise.reject("E_MODEL_IMPORT", error.message ?: "فشل استيراد النموذج المحلي.", error)
        }
      }
    } catch (error: Exception) {
      promise.reject("E_MODEL_IMPORT", "تعذر بدء استيراد النموذج المحلي.", error)
    }
  }

  private fun queryModelMetadata(uri: Uri): Pair<String?, Long> {
    val context = appContext.reactContext ?: throw IllegalStateException("The app context is unavailable.")
    var cursor: Cursor? = null
    try {
      cursor = context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)
      if (cursor == null || !cursor.moveToFirst()) return Pair(uri.lastPathSegment, -1L)
      val nameIndex = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
      val sizeIndex = cursor.getColumnIndex(OpenableColumns.SIZE)
      val name = if (nameIndex >= 0) cursor.getString(nameIndex) else uri.lastPathSegment
      val size = if (sizeIndex >= 0 && !cursor.isNull(sizeIndex)) cursor.getLong(sizeIndex) else -1L
      return Pair(name, size)
    } finally {
      cursor?.close()
    }
  }

  companion object {
    private const val REQUEST_CAPTURE_PERMISSION = 8912
    private const val REQUEST_MODEL_IMPORT = 8913
    private const val MODEL_FILE_BYTES = 3_655_827_456L
    private const val MAX_MODEL_BYTES = 5_000_000_000L
    private const val STORAGE_RESERVE_BYTES = 256_000_000L
    private const val COPY_BUFFER_BYTES = 1024 * 1024

    @Volatile
    private var stateEmitter: ((String) -> Unit)? = null

    @Volatile
    private var analysisEmitter: ((Map<String, Any?>) -> Unit)? = null

    internal fun setStateEmitter(emitter: ((String) -> Unit)?) { stateEmitter = emitter }
    internal fun emitState(state: String) { stateEmitter?.invoke(state) }
    internal fun setAnalysisEmitter(emitter: ((Map<String, Any?>) -> Unit)?) { analysisEmitter = emitter }
    internal fun emitAnalysisResult(result: Map<String, Any?>) { analysisEmitter?.invoke(result) }
  }
}
