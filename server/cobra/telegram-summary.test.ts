import { describe, expect, it } from "vitest";

import { buildEyeSummaryText } from "./telegram-bot";
import type { EyeResult } from "./types";

const baseResult: EyeResult = {
  sessionId: "eye-test-123",
  assetName: "EUR/USD",
  timeframe: "1m",
  marketVariant: "otc",
  direction: "BUY",
  confidence: 0.81,
  analyzedAt: "2026-12-06T20:00:00.000Z",
  modelVersion: "gemma-local-test",
  chartMatch: "matched",
};

describe("Telegram Eye summary", () => {
  it("sends only readable text and labels a manually selected market variant as unverified", () => {
    const text = buildEyeSummaryText(baseResult);
    expect(text).toContain("الأصل المدخل: EUR/USD");
    expect(text).toContain("الفريم المدخل: 1m");
    expect(text).toContain("OTC — اختيار يدوي غير مثبت من بيانات المنصة");
    expect(text).toContain("النتيجة المبلّغ عنها من الجهاز: شراء (BUY) — غير متحقق منها خادميًا");
    expect(text).toContain("ثقة النموذج المعلنة من الجهاز: 81٪");
    expect(text).toContain("لا يثبت أن النموذج نفّذ التحليل أو أن النتيجة غير معدّلة");
    expect(text).toContain("لا صور أو شموع خام");
    expect(text).not.toContain("eye-test-123");
  });

  it("states that an unspecified market variant is not known", () => {
    expect(buildEyeSummaryText({ ...baseResult, marketVariant: "unspecified" })).toContain("نسخة السوق: غير محددة");
  });
});
