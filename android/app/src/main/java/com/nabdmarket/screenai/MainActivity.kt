package com.nabdmarket.screenai

import android.Manifest
import android.app.AlertDialog
import android.app.DownloadManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.database.Cursor
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.RadioButton
import android.widget.RadioGroup
import android.widget.ScrollView
import android.widget.Spinner
import android.widget.TextView
import android.widget.ArrayAdapter
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import android.media.projection.MediaProjectionManager
import java.io.File

class MainActivity : ComponentActivity() {
    private val modelName = "gemma-4-E2B-it.litertlm"
    private val modelBytes = 2_588_147_712L
    private val modelUrl = "https://huggingface.co/litert-community/gemma-4-E2B-it-litert-lm/resolve/main/$modelName"
    private val prefs by lazy { getSharedPreferences("local_model", MODE_PRIVATE) }
    private val handler = Handler(Looper.getMainLooper())
    private lateinit var status: TextView
    private lateinit var analysis: TextView
    private lateinit var modelButton: Button
    private lateinit var startButton: Button
    private lateinit var progress: ProgressBar
    private lateinit var durationSpinner: Spinner
    private lateinit var modeGroup: RadioGroup
    private var receiverRegistered = false

    private val consentLauncher = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        if (result.resultCode == RESULT_OK && result.data != null) {
            val intent = Intent(this, ScreenCaptureService::class.java)
                .putExtra(ScreenCaptureService.EXTRA_RESULT_CODE, result.resultCode)
                .putExtra(ScreenCaptureService.EXTRA_RESULT_DATA, result.data)
            ContextCompat.startForegroundService(this, intent)
            status.text = if (isCloudMode()) {
                "بدأت جلسة التحليل السحابي. تُرسل اللقطة عبر الإنترنت إلى Google Gemini؛ أوقف الجلسة متى شئت."
            } else {
                "بدأت الجلسة. افتح مخطط التداول واتركه ظاهرًا. التحليل يجري داخل الهاتف فقط."
            }
        } else {
            status.text = "لم تُمنح صلاحية مشاركة الشاشة؛ لم يبدأ الالتقاط."
        }
    }

    private val analysisReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            when (intent?.action) {
                ScreenCaptureService.ACTION_ANALYSIS -> {
                    analysis.text = intent.getStringExtra(ScreenCaptureService.EXTRA_TEXT) ?: "لا يوجد نص تحليل."
                    status.text = "آخر تحليل ${if (isCloudMode()) "سحابي" else "محلي"}: ${intent.getStringExtra(ScreenCaptureService.EXTRA_TIME) ?: "الآن"}"
                }
                ScreenCaptureService.ACTION_STATE -> status.text = intent.getStringExtra(ScreenCaptureService.EXTRA_TEXT) ?: status.text
            }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        buildUi()
        refreshModelState()
        val filter = IntentFilter().apply {
            addAction(ScreenCaptureService.ACTION_ANALYSIS)
            addAction(ScreenCaptureService.ACTION_STATE)
        }
        if (Build.VERSION.SDK_INT >= 33) registerReceiver(analysisReceiver, filter, RECEIVER_NOT_EXPORTED)
        else {
            @Suppress("DEPRECATION")
            registerReceiver(analysisReceiver, filter)
        }
        receiverRegistered = true
    }

    private fun buildUi() {
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(20), dp(24), dp(20), dp(20))
            layoutDirection = View.LAYOUT_DIRECTION_RTL
            setBackgroundColor(0xFFF4F7F7.toInt())
        }
        val scroll = ScrollView(this)
        val content = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        val title = TextView(this).apply {
            text = "نبض الشاشة"
            textSize = 28f
            setTextColor(0xFF101820.toInt())
            gravity = Gravity.RIGHT
        }
        content.addView(title, matchWrap())
        content.addView(text("تحليل بصري لمخطط التداول الظاهر على الشاشة", 16f, 0xFF3E5555.toInt()), marginParams(bottom = 14))
        content.addView(text("يلزم إذن Android لكل جلسة وإشعار دائم. على Android 13 تُلتقط الشاشة كاملة؛ أوقف الجلسة قبل عرض محتوى خاص. في الوضع المحلي لا تُرسل اللقطات، وفي السحابي تُرسل بعد اختيارك.", 14f, 0xFF34495E.toInt()), marginParams(bottom = 16))

        content.addView(text("طريقة التحليل", 18f, 0xFF101820.toInt()), marginParams(bottom = 4))
        content.addView(text("المحلي: تبقى اللقطات على الهاتف. السحابي: تُرسل اللقطة إلى خادم التطبيق ثم Google Gemini؛ يتطلب إنترنت وقد تُحتسب رسوم من حسابك.", 14f, 0xFF3E5555.toInt()), marginParams(bottom = 6))
        val localModeId = View.generateViewId()
        val cloudModeId = View.generateViewId()
        val localMode = RadioButton(this).apply { id = localModeId; text = "الذكاء المحلي" }
        val cloudMode = RadioButton(this).apply { id = cloudModeId; text = "الذكاء السحابي (Gemini)" }
        modeGroup = RadioGroup(this).apply {
            orientation = RadioGroup.VERTICAL
            addView(localMode, matchWrap())
            addView(cloudMode, matchWrap())
        }
        modeGroup.check(if (prefs.getString(PREF_ANALYSIS_MODE, MODE_LOCAL) == MODE_CLOUD) cloudModeId else localModeId)
        content.addView(modeGroup, marginParams(bottom = 10))
        modeGroup.setOnCheckedChangeListener { _, checkedId ->
            if (checkedId == cloudModeId && prefs.getString(PREF_ANALYSIS_MODE, MODE_LOCAL) != MODE_CLOUD) {
                AlertDialog.Builder(this)
                    .setTitle("تأكيد التحليل السحابي")
                    .setMessage("عند بدء الجلسة، تُرسل لقطات الشاشة عبر الإنترنت إلى خادم التطبيق ثم Google Gemini لتحليلها. قد تُحتسب رسوم حسب حسابك. لا تعرض محتوى خاصًا أثناء الالتقاط. هل تريد تفعيل الوضع السحابي؟")
                    .setNegativeButton("إبقاء التحليل محليًا") { _, _ -> modeGroup.check(localModeId) }
                    .setPositiveButton("موافق، استخدم السحابي") { _, _ ->
                        prefs.edit().putString(PREF_ANALYSIS_MODE, MODE_CLOUD).apply()
                        updateStartButton()
                    }
                    .setOnCancelListener { modeGroup.check(localModeId) }
                    .show()
            } else if (checkedId == localModeId) {
                prefs.edit().putString(PREF_ANALYSIS_MODE, MODE_LOCAL).apply()
                updateStartButton()
            }
        }

        content.addView(text("إعداد الشارت والصفقة", 18f, 0xFF101820.toInt()), marginParams(bottom = 4))
        content.addView(text("اضبط فريم الشموع في منصة التداول على دقيقة واحدة. اختر مدة الصفقة أدناه؛ هذا اختيار إرشادي فقط ولا ينفّذ التطبيق صفقات.", 14f, 0xFF3E5555.toInt()), marginParams(bottom = 6))
        durationSpinner = Spinner(this).apply {
            adapter = ArrayAdapter(
                this@MainActivity,
                android.R.layout.simple_spinner_item,
                (1..5).map { "$it ${if (it == 1) "دقيقة" else "دقائق"}" },
            ).also { it.setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item) }
            val savedDuration = prefs.getInt(PREF_TRADE_DURATION_MINUTES, 1).coerceIn(1, 5)
            setSelection(savedDuration - 1)
            onItemSelectedListener = object : android.widget.AdapterView.OnItemSelectedListener {
                override fun onItemSelected(parent: android.widget.AdapterView<*>?, view: View?, position: Int, id: Long) {
                    prefs.edit().putInt(PREF_TRADE_DURATION_MINUTES, position + 1).apply()
                }
                override fun onNothingSelected(parent: android.widget.AdapterView<*>?) = Unit
            }
        }
        content.addView(durationSpinner, marginParams(bottom = 12))

        content.addView(text("النموذج المحلي", 18f, 0xFF101820.toInt()), marginParams(bottom = 6))
        content.addView(text("Gemma 4 E2B · حجم التنزيل 2.59 GB. وضع أقل حملًا: دقة 800 بكسل، تحليل كل دقيقة، واستخدام خيطَي CPU مع إيقاف مؤقت عند ارتفاع الحرارة. قد يظل الهاتف بطيئًا أو يسخن؛ أوقف الجلسة فورًا إذا ثقل.", 14f, 0xFF3E5555.toInt()), marginParams(bottom = 8))
        progress = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply { visibility = View.GONE }
        content.addView(progress, marginParams(bottom = 8))
        modelButton = Button(this).apply {
            text = "تنزيل النموذج المحلي (2.59 GB)"
            setOnClickListener { startModelDownload() }
        }
        content.addView(modelButton, matchWrap())

        startButton = Button(this).apply {
            text = "السماح بقراءة الشاشة وبدء التحليل"
            setOnClickListener { requestScreenCapture() }
        }
        content.addView(startButton, marginParams(top = 10))
        val stopButton = Button(this).apply {
            text = "إيقاف جلسة التحليل"
            setOnClickListener { stopService(Intent(this@MainActivity, ScreenCaptureService::class.java)); status.text = "أُوقفت الجلسة." }
        }
        content.addView(stopButton, marginParams(bottom = 14))
        status = text("تحقق من وجود النموذج المحلي.", 14f, 0xFF22635C.toInt())
        content.addView(status, marginParams(bottom = 12))
        content.addView(text("آخر ملاحظة من النموذج", 18f, 0xFF101820.toInt()), marginParams(bottom = 6))
        analysis = text("لم يبدأ التحليل بعد.", 16f, 0xFF102A2A.toInt()).apply {
            setPadding(dp(14), dp(14), dp(14), dp(14))
            setBackgroundColor(0xFFFFFFFF.toInt())
        }
        content.addView(analysis, matchWrap())
        content.addView(text("تنبيه: هذا وصف آلي للصورة وليس توصية استثمارية أو ضمانًا لاتجاه السوق. لا ينفّذ التطبيق صفقات.", 13f, 0xFF7F4F24.toInt()), marginParams(top = 14))
        scroll.addView(content)
        root.addView(scroll, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        setContentView(root)
    }

    private fun requestScreenCapture() {
        if (!isCloudMode() && (!modelFile().exists() || modelFile().length() != modelBytes)) {
            status.text = "نزّل النموذج أولًا، وتأكد من اكتمال ملف 2.59 GB."
            return
        }
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 301)
            status.text = "اسمح بالإشعارات حتى يظهر إشعار الخدمة الأمامية أثناء مشاركة الشاشة. ثم اضغط بدء مرة أخرى."
            return
        }
        val manager = getSystemService(MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
        consentLauncher.launch(manager.createScreenCaptureIntent())
    }

    private fun modelFile(): File = File(getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), modelName)

    companion object {
        const val PREF_TRADE_DURATION_MINUTES = "trade_duration_minutes"
        const val PREF_ANALYSIS_MODE = "analysis_mode"
        const val MODE_LOCAL = "local"
        const val MODE_CLOUD = "cloud"
    }

    private fun refreshModelState() {
        val ready = modelFile().exists() && modelFile().length() == modelBytes
        modelButton.text = if (ready) "ملف النموذج موجود على هذا الهاتف" else "تنزيل النموذج المحلي (2.59 GB)"
        startButton.isEnabled = ready || isCloudMode()
        if (ready) status.text = "اكتمل تنزيل الملف؛ سيُتحقق من تشغيل النموذج عند بدء الجلسة."
        updateStartButton()
    }

    private fun isCloudMode() = prefs.getString(PREF_ANALYSIS_MODE, MODE_LOCAL) == MODE_CLOUD

    private fun updateStartButton() {
        if (!::startButton.isInitialized) return
        startButton.text = if (isCloudMode()) "السماح بمشاركة الشاشة وبدء التحليل السحابي" else "السماح بقراءة الشاشة وبدء التحليل المحلي"
        val file = if (::modelButton.isInitialized) modelFile() else null
        startButton.isEnabled = isCloudMode() || (file != null && file.exists() && file.length() == modelBytes)
    }

    private fun startModelDownload() {
        if (modelFile().exists() && modelFile().length() == modelBytes) { refreshModelState(); return }
        val dm = getSystemService(DOWNLOAD_SERVICE) as DownloadManager
        val req = DownloadManager.Request(Uri.parse(modelUrl))
            .setTitle("Gemma 4 E2B — نموذج محلي")
            .setDescription("تنزيل نموذج الرؤية المحلي (2.59 GB)، عبر Wi‑Fi فقط")
            .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
            .setAllowedOverMetered(false)
            .setAllowedOverRoaming(false)
            .setDestinationInExternalFilesDir(this, Environment.DIRECTORY_DOWNLOADS, modelName)
        val id = dm.enqueue(req)
        prefs.edit().putLong("download_id", id).apply()
        progress.visibility = View.VISIBLE
        status.text = "بدأ تنزيل النموذج من Hugging Face إلى مساحة التطبيق الخاصة. لا تُرسل صور الشاشة أثناء هذا التنزيل."
        monitorDownload(id)
    }

    private fun monitorDownload(id: Long) {
        handler.postDelayed(object : Runnable {
            override fun run() {
                val dm = getSystemService(DOWNLOAD_SERVICE) as DownloadManager
                val cursor: Cursor? = dm.query(DownloadManager.Query().setFilterById(id))
                cursor?.use { c ->
                    if (c.moveToFirst()) {
                        val statusCol = c.getColumnIndex(DownloadManager.COLUMN_STATUS)
                        val soFarCol = c.getColumnIndex(DownloadManager.COLUMN_BYTES_DOWNLOADED_SO_FAR)
                        val totalCol = c.getColumnIndex(DownloadManager.COLUMN_TOTAL_SIZE_BYTES)
                        val state = c.getInt(statusCol)
                        val soFar = c.getLong(soFarCol).coerceAtLeast(0)
                        val total = c.getLong(totalCol).takeIf { it > 0 } ?: modelBytes
                        progress.progress = ((soFar * 100 / total).coerceIn(0, 100)).toInt()
                        status.text = "تنزيل النموذج: ${progress.progress}% — ${soFar / 1_000_000_000.0} / 2.59 GB"
                        if (state == DownloadManager.STATUS_SUCCESSFUL) {
                            progress.visibility = View.GONE
                            refreshModelState()
                            if (!modelFile().exists() || modelFile().length() != modelBytes) status.text = "اكتمل التنزيل لكن الحجم لا يطابق الملف المتوقع؛ احذف التنزيل وحاول مجددًا."
                            return
                        }
                        if (state == DownloadManager.STATUS_FAILED) {
                            progress.visibility = View.GONE
                            status.text = "فشل التنزيل. تحقق من اتصال Wi‑Fi والمساحة ثم أعد المحاولة."
                            return
                        }
                    }
                }
                handler.postDelayed(this, 1000)
            }
        }, 500)
    }

    private fun text(value: String, size: Float, color: Int) = TextView(this).apply {
        text = value; textSize = size; setTextColor(color); gravity = Gravity.RIGHT
    }
    private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()
    private fun matchWrap() = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
    private fun marginParams(top: Int = 0, bottom: Int = 0) = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { setMargins(0, dp(top), 0, dp(bottom)) }

    override fun onDestroy() {
        if (receiverRegistered) unregisterReceiver(analysisReceiver)
        handler.removeCallbacksAndMessages(null)
        super.onDestroy()
    }
}
