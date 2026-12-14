import { z } from "zod";
import { invokeLLM, type MessageContent } from "./_core/llm";
import { storageGetSignedUrl, storagePut } from "./storage";

export const chartAnalysisInput = z.object({
  imageUrl: z.string().url().max(4096),
  interval: z.enum(["1m", "2m", "3m", "4m", "5m", "6m", "7m", "8m"]),
  strategy: z.enum(["متوسط", "هجومي"]),
});

export const chartFrameAnalysisInput = z.object({
  imageBase64: z.string().min(128).max(3_000_000),
  interval: z.enum(["1m", "2m", "3m", "4m", "5m", "6m", "7m", "8m"]),
  strategy: z.enum(["متوسط", "هجومي"]),
});

const chartAnalysisSchema = z.object({
  signal: z.enum(["شراء", "بيع", "انتظار"]),
  marketState: z.enum(["صاعد", "هابط", "متذبذب"]),
  confidence: z.number().int().min(0).max(100),
  trend: z.string().min(1).max(160),
  momentum: z.enum(["إيجابي", "سلبي", "متوازن"]),
  note: z.string().min(1).max(320),
});

export type ChartAnalysis = z.infer<typeof chartAnalysisSchema>;

const systemPrompt = `أنت محلل شارت مساعد داخل تطبيق كوبرا. حلل صورة الشارت فقط، ولا تخترع سعرًا أو أصلًا غير ظاهر. أرجع JSON صالحًا فقط بهذه المفاتيح: signal (شراء أو بيع أو انتظار)، marketState (صاعد أو هابط أو متذبذب)، confidence (عدد صحيح من 0 إلى 100)، trend (وصف عربي قصير)، momentum (إيجابي أو سلبي أو متوازن)، note (ملاحظة عربية قصيرة). لا تعتبر النتيجة توصية مالية ولا تَعِد بالربح. عند غياب دليل واضح استخدم انتظار وثقة منخفضة.`;

const userPrompt = (interval: string, strategy: string) =>
  `الفاصل الزمني المطلوب: ${interval}. أسلوب التحليل: ${strategy}. قيّم الاتجاه والزخم ومستويات الحركة المرئية، ثم أرجع JSON فقط.`;

function contentToText(content: string | MessageContent[]): string {
  if (typeof content === "string") return content;
  return content
    .filter((part): part is { type: "text"; text: string } => typeof part !== "string" && part.type === "text")
    .map((part) => part.text)
    .join("\n");
}

function parseJsonObject(text: string): unknown {
  const withoutFence = text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  try {
    return JSON.parse(withoutFence);
  } catch {
    const start = withoutFence.indexOf("{");
    const end = withoutFence.lastIndexOf("}");
    if (start < 0 || end <= start) throw new Error("لم يُرجع نموذج التحليل نتيجة JSON صالحة");
    return JSON.parse(withoutFence.slice(start, end + 1));
  }
}

export async function analyzeChart(input: z.infer<typeof chartAnalysisInput>): Promise<ChartAnalysis> {
  const parsedInput = chartAnalysisInput.parse(input);
  const result = await invokeLLM({
    messages: [
      { role: "system", content: systemPrompt },
      {
        role: "user",
        content: [
          { type: "text", text: userPrompt(parsedInput.interval, parsedInput.strategy) },
          { type: "image_url", image_url: { url: parsedInput.imageUrl, detail: "low" } },
        ],
      },
    ],
    maxTokens: 280,
  });

  const content = result.choices?.[0]?.message?.content;
  if (!content) throw new Error("لم يُرجع نموذج التحليل محتوى");
  return chartAnalysisSchema.parse(parseJsonObject(contentToText(content)));
}

export async function uploadAndAnalyzeChartFrame(
  input: z.infer<typeof chartFrameAnalysisInput>,
): Promise<ChartAnalysis> {
  const parsedInput = chartFrameAnalysisInput.parse(input);
  const encoded = parsedInput.imageBase64.replace(/^data:image\/jpeg;base64,/, "");
  const bytes = Buffer.from(encoded, "base64");
  if (bytes.length < 96 || bytes.length > 2_250_000) {
    throw new Error("حجم لقطة الشارت غير صالح للتحليل.");
  }

  const uploaded = await storagePut(`cobra/frames/${Date.now()}.jpg`, bytes, "image/jpeg");
  const signedUrl = await storageGetSignedUrl(uploaded.key);
  return analyzeChart({
    imageUrl: signedUrl,
    interval: parsedInput.interval,
    strategy: parsedInput.strategy,
  });
}
