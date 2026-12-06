import { describe, expect, it } from "vitest";
import {
  calculateSignalFeatures,
  SignalAnalysisError,
  type SignalAnalysisRequest,
} from "./signal-analysis";
import type { Candle } from "./types";

const TIMEFRAME_MS = 60_000;

/** Synthetic test data only; not ExpertOption data and not an accuracy benchmark. */
function syntheticCandles(count = 40, slope = 0.25, acceleration = 0): Candle[] {
  const result: Candle[] = [];
  for (let index = 0; index < count; index += 1) {
    const close = 100 + index * slope + acceleration * index * index;
    const currentStep = slope + acceleration * (2 * index - 1);
    const open = close - currentStep / 2;
    result.push({
      timestamp: 1_700_000_000_000 + index * TIMEFRAME_MS,
      open,
      high: Math.max(open, close) + 0.5,
      low: Math.min(open, close) - 0.5,
      close,
      volume: 1_000 + index,
    });
  }
  return result;
}

function syntheticRequest(candles = syntheticCandles()): SignalAnalysisRequest {
  return {
    assetName: "SYNTHETIC TEST ONLY",
    marketVariant: "normal",
    timeframe: "1m",
    timeframeMs: TIMEFRAME_MS,
    candles,
  };
}

function expectAnalysisError(operation: () => unknown, code: SignalAnalysisError["code"]): void {
  try {
    operation();
    throw new Error("Expected SignalAnalysisError was not thrown.");
  } catch (error) {
    expect(error).toBeInstanceOf(SignalAnalysisError);
    expect((error as SignalAnalysisError).code).toBe(code);
  }
}

describe("calculateSignalFeatures (synthetic test data only)", () => {
  it("validates and derives finite EMA, RSI, MACD, and ATR features", () => {
    const features = calculateSignalFeatures(syntheticRequest());

    expect(features.candleCount).toBe(40);
    expect(features.candles).toHaveLength(40);
    expect(features.indicators.ema9).toBeGreaterThan(features.indicators.ema21);
    expect(features.indicators.rsi14).toBe(100);
    expect(features.indicators.macdHistogram).toBe(0);
    expect(features.indicators.macdBias).toBe("neutral");
    expect(features.indicators.atr14).toBeGreaterThan(0);
    expect(features.indicators.atr14).toBeCloseTo(1.125, 8);
    expect(features.indicators.atrPercent).toBeGreaterThan(0);
    expect(
      Object.values(features.indicators).filter((value): value is number => typeof value === "number").every(Number.isFinite),
    ).toBe(true);
  });

  it("detects positive MACD momentum on an accelerating synthetic series", () => {
    const features = calculateSignalFeatures(syntheticRequest(syntheticCandles(40, 0.25, 0.01)));
    expect(features.indicators.macdHistogram).toBeGreaterThan(0);
    expect(features.indicators.macdBias).toBe("bullish");
  });

  it("rejects fewer than the minimum 35 candles", () => {
    expectAnalysisError(() => calculateSignalFeatures(syntheticRequest(syntheticCandles(34))), "TOO_FEW_CANDLES");
  });

  it("rejects more than the maximum 500 candles", () => {
    expectAnalysisError(() => calculateSignalFeatures(syntheticRequest(syntheticCandles(501))), "TOO_MANY_CANDLES");
  });

  it("rejects unsorted or repeated timestamps", () => {
    const candles = syntheticCandles();
    candles[20] = { ...candles[20], timestamp: candles[19].timestamp };
    expectAnalysisError(() => calculateSignalFeatures(syntheticRequest(candles)), "INVALID_CANDLES");
  });

  it("rejects timestamps that do not match a normalized millisecond interval", () => {
    const candles = syntheticCandles();
    candles[10] = { ...candles[10], timestamp: candles[9].timestamp + TIMEFRAME_MS / 2 };
    expectAnalysisError(() => calculateSignalFeatures(syntheticRequest(candles)), "INVALID_CANDLES");
  });

  it("rejects a timeframe label whose known interval disagrees with timeframeMs", () => {
    expectAnalysisError(
      () => calculateSignalFeatures({ ...syntheticRequest(), timeframeMs: 5 * TIMEFRAME_MS }),
      "INVALID_CONTEXT",
    );
  });

  it("accepts a dynamic timeframe when the explicit interval and candle cadence agree", () => {
    const candles = syntheticCandles().map((candle, index) => ({
      ...candle,
      timestamp: 1_700_000_000_000 + index * 2 * TIMEFRAME_MS,
    }));
    const features = calculateSignalFeatures({
      ...syntheticRequest(candles),
      timeframe: "2m",
      timeframeMs: 2 * TIMEFRAME_MS,
    });
    expect(features.timeframe).toBe("2m");
    expect(features.timeframeMs).toBe(2 * TIMEFRAME_MS);
  });

  it("reports missing intervals for the model instead of hiding a session gap", () => {
    const candles = syntheticCandles();
    for (let index = 20; index < candles.length; index += 1) {
      candles[index] = {
        ...candles[index],
        timestamp: candles[index].timestamp + 5 * TIMEFRAME_MS,
      };
    }
    const features = calculateSignalFeatures(syntheticRequest(candles));
    expect(features.gapCount).toBe(1);
    expect(features.maxGapIntervals).toBe(6);
  });

  it("uses Wilder RSI 14 on a balanced seed followed by a flat synthetic series", () => {
    const candles: Candle[] = [];
    for (let index = 0; index < 39; index += 1) {
      const close = 100 + (index <= 14 && index % 2 === 1 ? 1 : 0);
      const previousClose = index === 0 ? close : candles[index - 1].close;
      const open = index === 0 ? close : previousClose;
      candles.push({
        timestamp: 1_700_000_000_000 + index * TIMEFRAME_MS,
        open,
        high: Math.max(open, close) + 0.5,
        low: Math.min(open, close) - 0.5,
        close,
      });
    }
    expect(calculateSignalFeatures(syntheticRequest(candles)).indicators.rsi14).toBe(50);
  });

  it("rejects inconsistent OHLC boundaries", () => {
    const candles = syntheticCandles();
    candles[12] = { ...candles[12], high: candles[12].low - 1 };
    expectAnalysisError(() => calculateSignalFeatures(syntheticRequest(candles)), "INVALID_CANDLES");
  });

  it("rejects non-finite or negative volume", () => {
    const candles = syntheticCandles();
    candles[14] = { ...candles[14], volume: Number.NaN };
    expectAnalysisError(() => calculateSignalFeatures(syntheticRequest(candles)), "INVALID_CANDLES");
  });

  it("rejects extra unnormalized candle fields instead of passing them through", () => {
    const candles = syntheticCandles();
    (candles[8] as Candle & { platformId: string }).platformId = "not-normalized";
    expectAnalysisError(() => calculateSignalFeatures(syntheticRequest(candles)), "INVALID_CANDLES");
  });

  it("accepts an explicit OTC context without deriving it from candle data", () => {
    const features = calculateSignalFeatures({
      ...syntheticRequest(),
      marketVariant: "otc",
    });
    expect(features.marketVariant).toBe("otc");
  });
});
