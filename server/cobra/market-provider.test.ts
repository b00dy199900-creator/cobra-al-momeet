import { describe, expect, it } from "vitest";

import { assertReadOperation, UnconfiguredMarketProvider } from "./market-provider";

describe("read-only market provider boundary", () => {
  it("does not invent an asset list before an approved connector is configured", async () => {
    const provider = new UnconfiguredMarketProvider();
    await expect(provider.listAssets()).rejects.toMatchObject({
      code: "CONNECTOR_NOT_CONFIGURED",
    });
  });

  it("does not invent candles before an approved connector is configured", async () => {
    const provider = new UnconfiguredMarketProvider();
    await expect(
      provider.fetchCandles({ platformId: "unknown", marketVariant: "normal", timeframe: "1m" }),
    ).rejects.toMatchObject({ code: "CONNECTOR_NOT_CONFIGURED" });
  });

  it("allows only asset-list and candle-read operations", () => {
    expect(() => assertReadOperation("list_assets")).not.toThrow();
    expect(() => assertReadOperation("fetch_candles")).not.toThrow();
    expect(() => assertReadOperation("place_order")).toThrow();
    expect(() => assertReadOperation("close_position")).toThrow();
  });
});
