import { MAX_SIGNAL_CANDLES } from "./signal-analysis";
import { MarketConnectorError, type Candle } from "./types";

const MAX_RESPONSE_GROUPS = 16;
const MAX_PERIOD_BLOCKS = 512;
const MAX_RAW_CANDLE_ROWS = 2_000;

export interface ExpertOptionHistoryExpectation {
  /** Exact platform asset ID represented as a decimal string. */
  platformId: string;
  /** Observed platform interval in seconds. */
  timeframeSeconds: number;
}

const invalidResponse = (): never => {
  throw new MarketConnectorError(
    "READ_FAILED",
    "ExpertOption historical-candle response failed validation.",
  );
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function isFinitePositiveNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function sameCandle(left: Candle, right: Candle): boolean {
  return (
    left.open === right.open &&
    left.high === right.high &&
    left.low === right.low &&
    left.close === right.close
  );
}

/**
 * Normalizes the response shape observed in the supplied sample corpus.
 * It does not infer marketVariant, connect to ExpertOption, or place trades.
 * Conflicting duplicate timestamps and unknown OHLC layouts fail closed.
 */
export function normalizeExpertOptionHistoryResponse(
  response: unknown,
  expected: ExpertOptionHistoryExpectation,
): Candle[] {
  if (
    !expected ||
    typeof expected.platformId !== "string" ||
    !/^[1-9]\d*$/.test(expected.platformId) ||
    !Number.isSafeInteger(Number(expected.platformId)) ||
    Number(expected.platformId).toString() !== expected.platformId ||
    !Number.isSafeInteger(expected.timeframeSeconds) ||
    expected.timeframeSeconds <= 0
  ) {
    return invalidResponse();
  }

  const timeframeMs = expected.timeframeSeconds * 1_000;
  if (!Number.isSafeInteger(timeframeMs) || !isRecord(response)) {
    return invalidResponse();
  }
  if (
    response.action !== "assetHistoryCandles" ||
    !isRecord(response.message)
  ) {
    return invalidResponse();
  }

  const message = response.message;
  const assetId = message.assetId;
  if (
    !Number.isSafeInteger(assetId) ||
    typeof assetId !== "number" ||
    assetId <= 0 ||
    assetId.toString() !== expected.platformId ||
    !Number.isSafeInteger(message.startTime) ||
    typeof message.startTime !== "number" ||
    message.startTime <= 0 ||
    !Array.isArray(message.candles) ||
    message.candles.length === 0 ||
    message.candles.length > MAX_RESPONSE_GROUPS
  ) {
    return invalidResponse();
  }

  const normalizedByTimestamp = new Map<number, Candle>();
  let rawRowCount = 0;

  for (const groupValue of message.candles) {
    if (!isRecord(groupValue)) return invalidResponse();
    if (
      !Number.isSafeInteger(groupValue.tf) ||
      typeof groupValue.tf !== "number" ||
      groupValue.tf !== expected.timeframeSeconds ||
      !Array.isArray(groupValue.periods) ||
      groupValue.periods.length > MAX_PERIOD_BLOCKS
    ) {
      return invalidResponse();
    }

    for (const blockValue of groupValue.periods) {
      if (
        !Array.isArray(blockValue) ||
        blockValue.length !== 2 ||
        !Number.isSafeInteger(blockValue[0]) ||
        typeof blockValue[0] !== "number" ||
        blockValue[0] <= 0 ||
        !Array.isArray(blockValue[1]) ||
        blockValue[1].length > MAX_RAW_CANDLE_ROWS
      ) {
        return invalidResponse();
      }

      const blockStartMs = blockValue[0] * 1_000;
      if (!Number.isSafeInteger(blockStartMs)) return invalidResponse();
      const rows = blockValue[1];

      for (let index = 0; index < rows.length; index += 1) {
        rawRowCount += 1;
        if (
          rawRowCount > MAX_RAW_CANDLE_ROWS ||
          normalizedByTimestamp.size > MAX_SIGNAL_CANDLES
        ) {
          return invalidResponse();
        }

        const row = rows[index];
        if (
          !Array.isArray(row) ||
          row.length !== 4 ||
          !row.every(isFinitePositiveNumber)
        ) {
          return invalidResponse();
        }

        // Corpus-wide invariants support [open, high, low, close].
        const [open, high, low, close] = row;
        if (
          high < open ||
          high < close ||
          low > open ||
          low > close ||
          high < low
        ) {
          return invalidResponse();
        }

        const timestamp = blockStartMs + index * timeframeMs;
        if (!Number.isSafeInteger(timestamp)) return invalidResponse();

        const candle: Candle = { timestamp, open, high, low, close };
        const previous = normalizedByTimestamp.get(timestamp);
        if (previous) {
          if (!sameCandle(previous, candle)) return invalidResponse();
        } else {
          if (normalizedByTimestamp.size >= MAX_SIGNAL_CANDLES)
            return invalidResponse();
          normalizedByTimestamp.set(timestamp, candle);
        }
      }
    }
  }

  if (normalizedByTimestamp.size === 0) return invalidResponse();
  return [...normalizedByTimestamp.values()].sort(
    (left, right) => left.timestamp - right.timestamp,
  );
}
