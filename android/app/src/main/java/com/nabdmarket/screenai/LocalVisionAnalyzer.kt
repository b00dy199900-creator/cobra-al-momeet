package com.nabdmarket.screenai

import android.content.Context
import com.google.ai.edge.litertlm.Backend
import com.google.ai.edge.litertlm.Content
import com.google.ai.edge.litertlm.Contents
import com.google.ai.edge.litertlm.ConversationConfig
import com.google.ai.edge.litertlm.Engine
import com.google.ai.edge.litertlm.EngineConfig
import com.google.ai.edge.litertlm.SamplerConfig
import kotlinx.coroutines.flow.collect

/** On-device only. Frame bytes are neither transmitted nor written to disk. */
class LocalVisionAnalyzer(context: Context, private val modelPath: String) : AutoCloseable {
    private val cachePath = context.cacheDir.absolutePath
    private var engine: Engine? = null

    fun initialize() {
        // Try the constrained CPU path first; retain GPU as a compatibility fallback.
        var lastError: Throwable? = null
        val failures = mutableListOf<String>()
        val candidates = listOf(
            "CPU (2 threads)" to Backend.CPU(threadCount = 2),
            "GPU fallback" to Backend.GPU(),
        )
        for ((label, backend) in candidates) {
            var candidate: Engine? = null
            try {
                candidate = Engine(
                    EngineConfig(
                        modelPath = modelPath,
                        backend = backend,
                        visionBackend = backend,
                        cacheDir = cachePath,
                    )
                )
                candidate.initialize()
                engine = candidate
                return
            } catch (t: Throwable) {
                lastError = t
                failures += "$label: ${describe(t)}"
                try { candidate?.close() } catch (_: Throwable) { }
            }
        }
        throw IllegalStateException("تعذر تهيئة Gemma. ${failures.joinToString(" | ")}", lastError)
    }

    private fun describe(error: Throwable): String {
        var current: Throwable? = error
        val seen = mutableSetOf<Throwable>()
        val chain = mutableListOf<String>()
        while (current != null && seen.add(current) && chain.size < 5) {
            val kind = current.javaClass.simpleName.ifBlank { "Error" }
            val detail = current.message?.replace(Regex("\\s+"), " ")?.take(150)
                ?: "لا توجد تفاصيل من المكتبة"
            chain += "$kind: $detail"
            val next = current.cause
            if (next === current) break
            current = next
        }
        return chain.joinToString(" ← ").take(650)
    }

    suspend fun analyze(jpegBytes: ByteArray, durationMinutes: Int): String {
        val activeEngine = engine ?: error("المحرك المحلي غير جاهز")
        val oneFrameConversation = activeEngine.createConversation(
            ConversationConfig(
                systemInstruction = Contents.of(
                    "أنت مساعد يصف ما يظهر بصريًا على مخطط تداول فقط. لا تخترع أسعارًا أو مؤشرات غير مقروءة. " +
                        "اذكر الاتجاه المرئي ومستوى الثقة وأبرز عدم اليقين. لا تصدر أمر تنفيذ ولا تعد بالربح. " +
                        "إذا لم يظهر مخطط واضح، قل ذلك بوضوح. أجب بالعربية وباختصار شديد."
                ),
                samplerConfig = SamplerConfig(topK = 10, topP = 0.9, temperature = 0.2),
            )
        )
        return try {
            val output = StringBuilder()
            oneFrameConversation.sendMessageAsync(
                Contents.of(
                    Content.ImageBytes(jpegBytes),
                    Content.Text(
                    "حلّل هذه اللقطة الحالية فقط. فريم الشموع المطلوب دقيقة واحدة ومدة الصفقة التي اختارها المستخدم ${durationMinutes.coerceIn(1, 5)} دقيقة؛ لا تفترض إمكانية التحقق منهما بصريًا. " +
                            "هل الاتجاه المرئي صاعد أم هابط أم غير واضح؟ " +
                            "اذكر ملاحظة واحدة عن بنية السعر، ثم مستوى الثقة (منخفض/متوسط). " +
                            "لا تعطِ إشارة شراء/بيع قطعية إذا كان الرسم أو الإطار الزمني غير واضح."
                    ),
                )
            ).collect { message ->
                message.contents.contents.filterIsInstance<Content.Text>().forEach { output.append(it.text) }
            }
            output.toString().trim().ifBlank { "لم يُرجع النموذج تحليلًا نصيًا." }
        } finally {
            oneFrameConversation.close()
        }
    }

    override fun close() {
        try { engine?.close() } catch (_: Throwable) { }
        engine = null
    }
}
