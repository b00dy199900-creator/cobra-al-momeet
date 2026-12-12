import express, { type Express, type RequestHandler } from "express";

const MODEL = "gemini-4-hydrogen";
const MAX_IMAGE_BYTES = 512 * 1024;
const MAX_REQUESTS_PER_HOUR = 60;
const WINDOW_MS = 60 * 60 * 1000;
const requestWindows = new Map<string, { count: number; resetAt: number }>();

export const screenCloudStatusHandler: RequestHandler = (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json({ ready: process.env.GEMINI_CLOUD_ENABLED === "true" && Boolean(process.env.GEMINI_API_KEY) });
};

function validDuration(value: unknown): value is number {
  return Number.isInteger(value) && typeof value === "number" && value >= 1 && value <= 5;
}

function takeRateLimit(ip: string, now = Date.now()): { allowed: boolean; retryAfterSeconds: number } {
  let window = requestWindows.get(ip);
  if (!window || window.resetAt <= now) {
    if (requestWindows.size >= 10_000) {
      for (const [key, value] of requestWindows) {
        if (value.resetAt <= now) requestWindows.delete(key);
      }
      if (requestWindows.size >= 10_000) requestWindows.delete(requestWindows.keys().next().value!);
    }
    window = { count: 0, resetAt: now + WINDOW_MS };
    requestWindows.set(ip, window);
  }
  if (window.count >= MAX_REQUESTS_PER_HOUR) {
    return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((window.resetAt - now) / 1000)) };
  }
  window.count += 1;
  return { allowed: true, retryAfterSeconds: 0 };
}

export const screenCloudAnalysisHandler: RequestHandler = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (process.env.GEMINI_CLOUD_ENABLED !== "true") {
    res.status(503).json({ error: "خدمة التحليل السحابي غير مفعّلة حاليًا." });
    return;
  }
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    res.status(503).json({ error: "خدمة التحليل السحابي غير مهيأة." });
    return;
  }

  const body = req.body as { imageBase64?: unknown; durationMinutes?: unknown } | undefined;
  if (typeof body?.imageBase64 !== "string" || !validDuration(body.durationMinutes)) {
    res.status(400).json({ error: "طلب التحليل غير صالح." });
    return;
  }
  const imageBase64 = body.imageBase64;
  if (imageBase64.length > Math.ceil(MAX_IMAGE_BYTES * 4 / 3) + 8 || !/^[A-Za-z0-9+/]+={0,2}$/.test(imageBase64)) {
    res.status(413).json({ error: "حجم الصورة أكبر من الحد المسموح أو صيغة الملف غير صالحة." });
    return;
  }
  const image = Buffer.from(imageBase64, "base64");
  if (image.length === 0 || image.length > MAX_IMAGE_BYTES || image[0] !== 0xff || image[1] !== 0xd8) {
    res.status(400).json({ error: "يقبل هذا المسار صور JPEG فقط وبحجم محدود." });
    return;
  }

  const clientIp = req.ip || req.socket.remoteAddress || "unknown";
  const limit = takeRateLimit(clientIp);
  if (!limit.allowed) {
    res.setHeader("Retry-After", String(limit.retryAfterSeconds));
    res.status(429).json({ error: "اكتمل الحد الساعي للتحليل السحابي لهذا الاتصال. جرّب لاحقًا أو بدّل إلى الوضع المحلي." });
    return;
  }

  try {
    const upstream = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-goog-api-key": apiKey,
        },
        signal: AbortSignal.timeout(25_000),
        body: JSON.stringify({
          systemInstruction: {
            parts: [{ text: "أنت مساعد يصف ما يظهر بصريًا على مخطط تداول فقط. أجب بالعربية باختصار. لا تخترع أسعارًا أو مؤشرات غير مقروءة، ولا تعد بالربح أو تعطِ أمر تنفيذ صفقة. اذكر بوضوح إذا كان المخطط أو الإطار الزمني غير واضح." }],
          },
          contents: [{
            role: "user",
            parts: [
              { text: `حلّل لقطة الشارت فقط. فريم الشموع المطلوب من المستخدم دقيقة واحدة، ومدة الصفقة التي اختارها ${body.durationMinutes} دقيقة. لا تفترض أن الاختيار قابل للتحقق بصريًا ولا تصدر توصية قطعية. اذكر الاتجاه المرئي (صاعد/هابط/غير واضح)، ملاحظة واحدة عن بنية السعر، ومستوى الثقة منخفض/متوسط، مع التنبيه لأي شيء غير مقروء.` },
              { inlineData: { mimeType: "image/jpeg", data: imageBase64 } },
            ],
          }],
          generationConfig: { temperature: 0.2, maxOutputTokens: 220 },
        }),
      },
    );
    if (!upstream.ok) {
      // Do not log or return upstream bodies: they may contain sensitive request metadata.
      res.status(upstream.status === 429 ? 429 : 502).json({
        error: upstream.status === 429
          ? "تجاوزت خدمة Gemini حد الطلبات؛ انتظر قبل المحاولة التالية."
          : "تعذر على خدمة Gemini تحليل الصورة الآن. تحقّق من المفتاح أو إعدادات الحساب ثم أعد المحاولة.",
      });
      return;
    }
    const result = await upstream.json() as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      promptFeedback?: { blockReason?: string };
    };
    const analysis = result.candidates?.[0]?.content?.parts?.map(part => part.text ?? "").join("").trim();
    if (!analysis) {
      res.status(502).json({ error: result.promptFeedback?.blockReason ? "رفضت خدمة Gemini هذا الطلب." : "لم تُرجع خدمة Gemini تحليلًا نصيًا." });
      return;
    }
    res.setHeader("Cache-Control", "no-store");
    res.json({ analysis: analysis.slice(0, 1200), model: MODEL });
  } catch {
    res.status(504).json({ error: "انتهت مهلة التحليل السحابي أو تعذر الاتصال." });
  }
};

export function registerScreenCloudApi(app: Express): void {
  app.get("/api/screen/status", screenCloudStatusHandler);
  app.post("/api/screen/analyze", express.json({ limit: "700kb", strict: true }), screenCloudAnalysisHandler);
}
