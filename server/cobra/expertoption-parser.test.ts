import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { normalizeExpertOptionHistoryResponse } from "./expertoption-parser";
import { MarketConnectorError, type Candle } from "./types";

interface SampleCase {
  case: string;
  platformId: string;
  timeframeSeconds: number;
  response: unknown;
}

const fixture = JSON.parse(
  readFileSync(
    new URL(
      "./fixtures/expertoption-history-response-samples.json",
      import.meta.url,
    ),
    "utf8",
  ),
) as { samples: SampleCase[] };

const oneMinuteSample = fixture.samples.find(
  (sample) => sample.case === "single-group-1m",
)!;
const weeklySample = fixture.samples.find(
  (sample) => sample.case === "duplicate-weekly-groups",
)!;

function normalize(
  sample: SampleCase,
  response: unknown = sample.response,
): Candle[] {
  return normalizeExpertOptionHistoryResponse(response, {
    platformId: sample.platformId,
    timeframeSeconds: sample.timeframeSeconds,
  });
}

function expectReadFailure(operation: () => unknown) {
  expect(operation).toThrowError(MarketConnectorError);
}

describe("normalizeExpertOptionHistoryResponse (user-supplied sample fixtures)", () => {
  it("normalizes the observed [start-seconds, OHLC rows] block into ascending millisecond candles", () => {
    const response = oneMinuteSample.response as {
      message: { candles: Array<{ periods: Array<[number, number[][]]> }> };
    };
    const block = response.message.candles[0].periods[0];
    const candles = normalize(oneMinuteSample);
    const firstRawRow = block[1][0];

    expect(candles).toHaveLength(201);
    expect(candles[0]).toEqual({
      timestamp: block[0] * 1_000,
      open: firstRawRow[0],
      high: firstRawRow[1],
      low: firstRawRow[2],
      close: firstRawRow[3],
    });
    expect(candles.at(-1)?.timestamp).toBe(
      block[0] * 1_000 +
        (candles.length - 1) * oneMinuteSample.timeframeSeconds * 1_000,
    );
    expect(
      candles.every(
        (candle, index) =>
          index === 0 || candle.timestamp > candles[index - 1].timestamp,
      ),
    ).toBe(true);
  });

  it("merges duplicate weekly groups and drops only exact overlapping bars", () => {
    const response = weeklySample.response as {
      message: { candles: Array<{ periods: Array<[number, number[][]]> }> };
    };
    const rawRows = response.message.candles.reduce(
      (sum, group) =>
        sum +
        group.periods.reduce(
          (groupSum, block) => groupSum + block[1].length,
          0,
        ),
      0,
    );
    const candles = normalize(weeklySample);

    expect(rawRows).toBe(201);
    expect(candles).toHaveLength(200);
    expect(new Set(candles.map((candle) => candle.timestamp)).size).toBe(
      candles.length,
    );
    expect(
      candles.every(
        (candle, index) =>
          index === 0 || candle.timestamp > candles[index - 1].timestamp,
      ),
    ).toBe(true);
  });

  it("rejects the wrong response action, asset ID, or timeframe", () => {
    const response = oneMinuteSample.response as {
      action: string;
      message: { assetId: number };
    };
    expectReadFailure(() =>
      normalize(oneMinuteSample, { ...response, action: "getCandles" }),
    );
    expectReadFailure(() =>
      normalize(oneMinuteSample, {
        ...response,
        message: { ...response.message, assetId: response.message.assetId + 1 },
      }),
    );
    expectReadFailure(() =>
      normalize(oneMinuteSample, {
        ...response,
        message: {
          ...response.message,
          candles: [{ tf: oneMinuteSample.timeframeSeconds + 1, periods: [] }],
        },
      }),
    );
  });

  it("rejects malformed OHLC rows and conflicting duplicate timestamps", () => {
    const single = structuredClone(oneMinuteSample.response) as {
      message: { candles: Array<{ periods: Array<[number, number[][]]> }> };
    };
    single.message.candles[0].periods[0][1][0][1] = 0;
    expectReadFailure(() => normalize(oneMinuteSample, single));

    const zeroLow = structuredClone(oneMinuteSample.response) as {
      message: { candles: Array<{ periods: Array<[number, number[][]]> }> };
    };
    zeroLow.message.candles[0].periods[0][1][0][2] = 0;
    expectReadFailure(() => normalize(oneMinuteSample, zeroLow));

    const weekly = structuredClone(weeklySample.response) as {
      message: { candles: Array<{ periods: Array<[number, number[][]]> }> };
    };
    const [left, right] = weekly.message.candles;
    const leftRows = new Map<number, number[]>();
    for (const [start, rows] of left.periods) {
      rows.forEach((row, index) =>
        leftRows.set(start + index * weeklySample.timeframeSeconds, row),
      );
    }
    let changedOverlap = false;
    for (const [start, rows] of right.periods) {
      rows.forEach((row, index) => {
        const timestamp = start + index * weeklySample.timeframeSeconds;
        if (!changedOverlap && leftRows.has(timestamp)) {
          const scale = 1.001;
          row.forEach((value, column) => {
            row[column] = value * scale;
          });
          changedOverlap = true;
        }
      });
    }
    expect(changedOverlap).toBe(true);
    expectReadFailure(() => normalize(weeklySample, weekly));
  });
});
