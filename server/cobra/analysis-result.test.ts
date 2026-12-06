import { describe, expect, it } from "vitest";

import { EyeResultValidationError, sanitizeEyeResult } from "./analysis-result";

const validResult = {
  sessionId: "session-01",
  assetName: "EUR/USD",
  timeframe: "1m",
  marketVariant: "unspecified",
  direction: "BUY",
  confidence: 0.82,
  analyzedAt: "2026-12-06T11:30:00.000Z",
  modelVersion: "local-model-test",
  chartMatch: "matched",
};

describe("summary-only Eye result boundary", () => {
  it("accepts BUY/SELL results and emits only allowlisted summary fields", () => {
    const result = sanitizeEyeResult({ ...validResult, screenshot: "base64-image", candles: [{ close: 1 }] });
    expect(result).toEqual(validResult);
    expect(result).not.toHaveProperty("screenshot");
    expect(result).not.toHaveProperty("candles");
  });

  it("rejects WAIT and any unknown direction instead of converting it to a signal", () => {
    expect(() => sanitizeEyeResult({ ...validResult, direction: "WAIT" })).toThrow(EyeResultValidationError);
    expect(() => sanitizeEyeResult({ ...validResult, direction: "HOLD" })).toThrow(EyeResultValidationError);
  });

  it("rejects invalid confidence, dates, or unmatched charts", () => {
    expect(() => sanitizeEyeResult({ ...validResult, confidence: 1.1 })).toThrow(EyeResultValidationError);
    expect(() => sanitizeEyeResult({ ...validResult, confidence: Number.NaN })).toThrow(EyeResultValidationError);
    expect(() => sanitizeEyeResult({ ...validResult, analyzedAt: "not-a-date" })).toThrow(EyeResultValidationError);
    expect(() => sanitizeEyeResult({ ...validResult, chartMatch: "unmatched" })).toThrow(EyeResultValidationError);
  });

  it("rejects unsafe context labels and unknown market variants", () => {
    expect(() => sanitizeEyeResult({ ...validResult, assetName: "EUR/USD\nBUY NOW" })).toThrow(EyeResultValidationError);
    expect(() => sanitizeEyeResult({ ...validResult, timeframe: "1m\u0000" })).toThrow(EyeResultValidationError);
    expect(() => sanitizeEyeResult({ ...validResult, marketVariant: "demo" })).toThrow(EyeResultValidationError);
  });

  it("rejects non-object and incomplete results", () => {
    expect(() => sanitizeEyeResult(null)).toThrow(EyeResultValidationError);
    expect(() => sanitizeEyeResult({ direction: "BUY" })).toThrow(EyeResultValidationError);
  });
});
