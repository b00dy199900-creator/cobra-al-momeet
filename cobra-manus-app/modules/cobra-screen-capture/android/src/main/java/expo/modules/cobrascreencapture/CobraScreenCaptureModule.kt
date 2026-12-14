package expo.modules.cobrascreencapture

import android.app.Activity
import android.content.Intent
import android.media.projection.MediaProjectionManager
import android.os.Build
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class CobraScreenCaptureModule : Module() {
  private var pendingStart: Promise? = null
  private val requestCode = 4817

  override fun definition() = ModuleDefinition {
    Name("CobraScreenCapture")
    Events("onCaptureState", "onCaptureFrame")

    OnCreate {
      CobraScreenCaptureService.stateEmitter = { state, reason ->
        val payload = mutableMapOf<String, Any>("state" to state)
        if (reason != null) payload["reason"] = reason
        sendEvent("onCaptureState", payload)
      }
      CobraScreenCaptureService.frameEmitter = { imageBase64, capturedAt ->
        sendEvent("onCaptureFrame", mapOf("imageBase64" to imageBase64, "capturedAt" to capturedAt))
      }
    }

    OnDestroy {
      pendingStart?.reject("E_MODULE_DESTROYED", "تم إغلاق وحدة الالتقاط قبل اكتمال الإذن.", null)
      pendingStart = null
      CobraScreenCaptureService.stateEmitter = null
      CobraScreenCaptureService.frameEmitter = null
    }

    AsyncFunction("startCapture") { promise: Promise ->
      val activity = appContext.activityProvider?.currentActivity
      if (activity == null) {
        promise.reject("E_ACTIVITY_MISSING", "افتح تطبيق كوبرا قبل طلب مشاركة الشاشة.", null)
        return@AsyncFunction
      }
      if (CobraScreenCaptureService.isRunning) {
        promise.resolve(null)
        return@AsyncFunction
      }
      if (pendingStart != null) {
        promise.reject("E_CAPTURE_BUSY", "يوجد طلب إذن مشاركة شاشة قيد التنفيذ.", null)
        return@AsyncFunction
      }
      try {
        pendingStart = promise
        val manager = activity.getSystemService(Activity.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
        activity.startActivityForResult(manager.createScreenCaptureIntent(), requestCode)
      } catch (error: Exception) {
        pendingStart = null
        promise.reject("E_CAPTURE_PERMISSION", "تعذر فتح نافذة إذن مشاركة الشاشة.", error)
      }
    }

    AsyncFunction("stopCapture") {
      val context = appContext.reactContext ?: throw IllegalStateException("تعذر الوصول إلى سياق التطبيق.")
      context.startService(Intent(context, CobraScreenCaptureService::class.java).setAction(CobraScreenCaptureService.ACTION_STOP))
    }

    AsyncFunction("getStatus") {
      mapOf("active" to CobraScreenCaptureService.isRunning, "supported" to true)
    }

    AsyncFunction("setAnalysisInterval") { interval: String ->
      CobraScreenCaptureService.setFrameInterval(interval)
    }

    OnActivityResult { activity, payload ->
      if (payload.requestCode != requestCode) return@OnActivityResult
      val promise = pendingStart
      pendingStart = null
      if (promise == null) return@OnActivityResult
      if (payload.resultCode != Activity.RESULT_OK || payload.data == null) {
        CobraScreenCaptureService.stateEmitter?.invoke("stopped", "permission_denied")
        promise.reject("E_CAPTURE_DENIED", "تم رفض إذن مشاركة الشاشة.", null)
        return@OnActivityResult
      }
      try {
        val intent = Intent(activity, CobraScreenCaptureService::class.java).apply {
          putExtra(CobraScreenCaptureService.EXTRA_RESULT_CODE, payload.resultCode)
          putExtra(CobraScreenCaptureService.EXTRA_RESULT_DATA, payload.data)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) activity.startForegroundService(intent) else activity.startService(intent)
        promise.resolve(null)
      } catch (error: Exception) {
        CobraScreenCaptureService.stateEmitter?.invoke("error", "service_start_failed")
        promise.reject("E_CAPTURE_START", "تعذر تشغيل خدمة التقاط الشاشة.", error)
      }
    }
  }
}
