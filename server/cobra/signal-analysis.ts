import type { Candle, Direction, MarketVariant } from "./types";

export const MIN_SIGNAL_CANDLES = 35;
export const MAX_SIGNAL_CANDLES = 500;
export const MODEL_CANDLE_WINDOW = 48;

export type SignalAnalysisErrorCode =
  | "INVALID_CONTEXT"
  | "INVALID_CANDLES"
  | "TOO_FEW_CANDLES"
  | "TOO_MANY_CANDLES"
  | "MODEL_NOT_AVAILABLE"
  | "AI_REQUEST_FAILED"
  | "AI_INVALID_RESPONSE"
  | "NO_SIGNAL"
  | "LOW_CONFIDENCE";

const errorMessages: Record<SignalAnalysisErrorCode, string> = {
  INVALID_CONTEXT: "سياق تحليل السوق غير صالح.",
  INVALID_CANDLES: "بيانات الشموع غير صالحة أو غير مكتملة.",
  TOO_FEW_CANDLES: "عدد الشموع غير كافٍ للتحليل.",
  TOO_MANY_CANDLES: "عدد الشموع يتجاوز الحد المسموح للتحليل.",
  MODEL_NOT_AVAILABLE: "نموذج الذكاء الاصطناعي المطلوب غير متاح للمشروع.",
  AI_REQUEST_FAILED: "تعذر تنفيذ تحليل الذكاء الاصطناعي.",
  AI_INVALID_RESPONSE: "استجابة نموذج الذكاء الاصطناعي غير صالحة.",
  NO_SIGNAL: "لم ينتج التحليل اتجاه شراء أو بيع صالحًا.",
  LOW_CONFIDENCE: "ثقة التحليل أقل من الحد البرمجي المحدد.",
};

export class SignalAnalysisError extends Error {
  constructor(public readonly code: SignalAnalysisErrorCode) {
    super(errorMessages[code]);
    this.name = "SignalAnalysisError";
  }
}

export interface SignalAnalysisRequest {
  /** Exact display name supplied by the caller; never sent to the LLM. */
  assetName: string;
  marketVariant: MarketVariant;
  timeframe: string;
  /** Normalized interval in milliseconds. */
  timeframeMs: number;
  /** Oldest candle first; timestamps are UTC epoch milliseconds. */
  candles: readonly Candle[];
}

export type IndicatorBias = "bullish" | "bearish" | "mixed" | "neutral";

export interface SignalIndicators {
  ema9: number;
  ema21: number;
  emaAlignment: IndicatorBias;
  rsi14: number;
  macdLine: number;
  macdSignal: number;
  macdHistogram: number;
  macdBias: IndicatorBias;
  atr14: number;
  atrPercent: number;
}

export interface ModelCandle {
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

export interface SignalFeatures {
  assetName: string;
  marketVariant: MarketVariant;
  timeframe: string;
  timeframeMs: number;
  candleCount: number;
  gapCount: number;
  maxGapIntervals: number;
  latestCandleAt: number;
  latestClose: number;
  indicators: SignalIndicators;
  /** Last MODEL_CANDLE_WINDOW normalized bars, oldest first. */
  candles: ModelCandle[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isMarketVariant = (value: unknown): value is MarketVariant =>
  value === "normal" || value === "otc";

const KNOWN_TIMEFRAME_MS: Record<string, number> = {
  "1m": 60_000,
  "5m": 300_000,
  "15m": 900_000,
  "30m": 1_800_000,
  "1h": 3_600_000,
  "4h": 14_400_000,
  "1d": 86_400_000,
};

const average = (values: readonly number[]): number => {
  if (values.length === 0) return Number.NaN;
  return values.reduce((sum, value) => sum + value / values.length, 0);
};

const modelNumber = (value: number): number => Number(value.toPrecision(10));

function validateRequest(input: SignalAnalysisRequest): void {
  if (!isRecord(input)) throw new SignalAnalysisError("INVALID_CONTEXT");

  if (
    typeof input.assetName !== "string" ||
    input.assetName.trim().length === 0 ||
    input.assetName.length > 128 ||
    /[\u0000-\u001f\u007f]/.test(input.assetName) ||
    !isMarketVariant(input.marketVariant) ||
    typeof input.timeframe !== "string" ||
    input.timeframe.trim().length === 0 ||
    input.timeframe.length > 32 ||
    /[\u0000-\u001f\u007f]/.test(input.timeframe) ||
    !Number.isSafeInteger(input.timeframeMs) ||
    input.timeframeMs <= 0 ||
    (KNOWN_TIMEFRAME_MS[input.timeframe] !== undefined &&
      KNOWN_TIMEFRAME_MS[input.timeframe] !== input.timeframeMs)
  ) {
    throw new SignalAnalysisError("INVALID_CONTEXT");
  }

  if (!Array.isArray(input.candles)) throw new SignalAnalysisError("INVALID_CANDLES");
  if (input.candles.length < MIN_SIGNAL_CANDLES) {
    throw new SignalAnalysisError("TOO_FEW_CANDLES");
  }
  if (input.candles.length > MAX_SIGNAL_CANDLES) {
    throw new SignalAnalysisError("TOO_MANY_CANDLES");
  }

  let previousTimestamp = 0;
  for (const candle of input.candles as readonly unknown[]) {
    if (!isRecord(candle)) throw new SignalAnalysisError("INVALID_CANDLES");

    const allowedKeys = new Set(["timestamp", "open", "high", "low", "close", "volume"]);
    if (Object.keys(candle).some((key) => !allowedKeys.has(key))) {
      throw new SignalAnalysisError("INVALID_CANDLES");
    }

    const { timestamp, open, high, low, close, volume } = candle;
    if (
      !Number.isSafeInteger(timestamp) ||
      typeof timestamp !== "number" ||
      timestamp <= 0 ||
      ![open, high, low, close].every((value) =>
        typeof value === "number" && Number.isFinite(value) && value > 0,
      ) ||
      (volume !== undefined &&
        (typeof volume !== "number" || !Number.isFinite(volume) || volume < 0))
    ) {
      throw new SignalAnalysisError("INVALID_CANDLES");
    }

    const numericOpen = open as number;
    const numericHigh = high as number;
    const numericLow = low as number;
    const numericClose = close as number;
    if (
      numericHigh < numericLow ||
      numericHigh < numericOpen ||
      numericHigh < numericClose ||
      numericLow > numericOpen ||
      numericLow > numericClose
    ) {
      throw new SignalAnalysisError("INVALID_CANDLES");
    }

    if (timestamp <= previousTimestamp) {
      throw new SignalAnalysisError("INVALID_CANDLES");
    }
    if (previousTimestamp > 0) {
      const delta = timestamp - previousTimestamp;
      const intervalCount = Math.round(delta / input.timeframeMs);
      const expectedDelta = intervalCount * input.timeframeMs;
      const alignmentTolerance = Math.max(1, input.timeframeMs * 0.05);
      if (
        intervalCount < 1 ||
        Math.abs(delta - expectedDelta) > alignmentTolerance
      ) {
        throw new SignalAnalysisError("INVALID_CANDLES");
      }
    }
    previousTimestamp = timestamp;
  }
}

function emaSeries(values: readonly number[], period: number): Array<number | undefined> {
  const result: Array<number | undefined> = new Array(values.length);
  if (values.length < period) return result;

  const alpha = 2 / (period + 1);
  let current = average(values.slice(0, period));
  result[period - 1] = current;
  for (let index = period; index < values.length; index += 1) {
    current = values[index] * alpha + current * (1 - alpha);
    result[index] = current;
  }
  return result;
}

function latestRsi(values: readonly number[], period: number): number {
  if (values.length <= period) throw new SignalAnalysisError("TOO_FEW_CANDLES");

  let averageGain = 0;
  let averageLoss = 0;
  for (let index = 1; index <= period; index += 1) {
    const delta = values[index] - values[index - 1];
    if (delta > 0) averageGain += delta / period;
    else if (delta < 0) averageLoss += -delta / period;
  }
  for (let index = period + 1; index < values.length; index += 1) {
    const delta = values[index] - values[index - 1];
    const gain = delta > 0 ? delta : 0;
    const loss = delta < 0 ? -delta : 0;
    averageGain = averageGain * ((period - 1) / period) + gain / period;
    averageLoss = averageLoss * ((period - 1) / period) + loss / period;
  }

  if (averageLoss === 0) return averageGain === 0 ? 50 : 100;
  if (averageGain === 0) return 0;
  const relativeStrength = averageGain / averageLoss;
  return 100 - 100 / (1 + relativeStrength);
}

function latestMacd(values: readonly number[]): { line: number; signal: number } {
  const fast = emaSeries(values, 12);
  const slow = emaSeries(values, 26);
  const macdValues: number[] = [];

  for (let index = 0; index < values.length; index += 1) {
    if (fast[index] !== undefined && slow[index] !== undefined) {
      macdValues.push(fast[index]! - slow[index]!);
    }
  }

  const line = macdValues.at(-1);
  const signal = emaSeries(macdValues, 9).at(-1);
  if (line === undefined || signal === undefined) {
    throw new SignalAnalysisError("TOO_FEW_CANDLES");
  }
  return { line, signal };
}

function latestAtr(candles: readonly Candle[], period: number): number {
  const trueRanges = candles.map((candle, index) => {
    if (index === 0) return candle.high - candle.low;
    const previousClose = candles[index - 1].close;
    return Math.max(
      candle.high - candle.low,
      Math.abs(candle.high - previousClose),
      Math.abs(candle.low - previousClose),
    );
  });
  if (trueRanges.length <= period) throw new SignalAnalysisError("TOO_FEW_CANDLES");
  let current = average(trueRanges.slice(1, period + 1));
  for (let index = period + 1; index < trueRanges.length; index += 1) {
    current = current * ((period - 1) / period) + trueRanges[index] / period;
  }
  return current;
}

function getGapSummary(
  candles: readonly Candle[],
  timeframeMs: number,
): { gapCount: number; maxGapIntervals: number } {
  let gapCount = 0;
  let maxGapIntervals = 1;
  for (let index = 1; index < candles.length; index += 1) {
    const intervals = Math.round(
      (candles[index].timestamp - candles[index - 1].timestamp) / timeframeMs,
    );
    if (intervals > 1) gapCount += 1;
    maxGapIntervals = Math.max(maxGapIntervals, intervals);
  }
  return { gapCount, maxGapIntervals };
}

function requireFiniteIndicators(values: readonly number[]): void {
  if (!values.every(Number.isFinite)) throw new SignalAnalysisError("INVALID_CANDLES");
}

/**
 * Validates one normalized series and derives descriptive features. It deliberately
 * does not infer BUY/SELL; direction is produced only by the separate AI adapter.
 */
export function calculateSignalFeatures(input: SignalAnalysisRequest): SignalFeatures {
  validateRequest(input);
  const candles = input.candles;
  const closes = candles.map((candle) => candle.close);
  const ema9 = emaSeries(closes, 9).at(-1);
  const ema21 = emaSeries(closes, 21).at(-1);
  if (ema9 === undefined || ema21 === undefined) {
    throw new SignalAnalysisError("TOO_FEW_CANDLES");
  }

  const rsi14 = latestRsi(closes, 14);
  const { line: macdLine, signal: macdSignal } = latestMacd(closes);
  const rawMacdHistogram = macdLine - macdSignal;
  const macdNoiseFloor =
    Number.EPSILON * Math.max(1, Math.abs(macdLine), Math.abs(macdSignal)) * 8;
  const macdHistogram = Math.abs(rawMacdHistogram) <= macdNoiseFloor ? 0 : rawMacdHistogram;
  const atr14 = latestAtr(candles, 14);
  const latestClose = closes.at(-1)!;
  const atrPercent = (atr14 / latestClose) * 100;
  const rawIndicators = [ema9, ema21, rsi14, macdLine, macdSignal, macdHistogram, atr14, atrPercent];
  requireFiniteIndicators(rawIndicators);

  const candleWindow = candles.slice(-MODEL_CANDLE_WINDOW).map((candle) => ({
    open: modelNumber(candle.open),
    high: modelNumber(candle.high),
    low: modelNumber(candle.low),
    close: modelNumber(candle.close),
    ...(candle.volume === undefined ? {} : { volume: modelNumber(candle.volume) }),
  }));
  const gapSummary = getGapSummary(candles.slice(-MODEL_CANDLE_WINDOW), input.timeframeMs);
  const indicators: SignalIndicators = {
    ema9: modelNumber(ema9),
    ema21: modelNumber(ema21),
    emaAlignment: ema9 > ema21 ? "bullish" : ema9 < ema21 ? "bearish" : "mixed",
    rsi14: modelNumber(rsi14),
    macdLine: modelNumber(macdLine),
    macdSignal: modelNumber(macdSignal),
    macdHistogram: modelNumber(macdHistogram),
    macdBias:
      macdHistogram > 0 ? "bullish" : macdHistogram < 0 ? "bearish" : "neutral",
    atr14: modelNumber(atr14),
    atrPercent: modelNumber(atrPercent),
  };
  requireFiniteIndicators([
    indicators.ema9,
    indicators.ema21,
    indicators.rsi14,
    indicators.macdLine,
    indicators.macdSignal,
    indicators.macdHistogram,
    indicators.atr14,
    indicators.atrPercent,
    latestClose,
  ]);

  return {
    assetName: input.assetName,
    marketVariant: input.marketVariant,
    timeframe: input.timeframe,
    timeframeMs: input.timeframeMs,
    candleCount: candles.length,
    ...gapSummary,
    latestCandleAt: candles.at(-1)!.timestamp,
    latestClose: modelNumber(latestClose),
    indicators,
    candles: candleWindow,
  };
}
