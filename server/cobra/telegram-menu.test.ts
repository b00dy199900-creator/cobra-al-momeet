import { describe, expect, it } from "vitest";

import { buildAssetMenu, parseAssetCallback } from "./telegram-menu";
import type { PlatformAsset } from "./types";

const assets: PlatformAsset[] = [
  {
    platformId: "eur-usd-normal",
    symbol: "eur/USD",
    name: "EUR/USD",
    category: "currencies",
    marketVariant: "normal",
    verifiedAt: "2026-12-06T00:00:00.000Z",
    source: "expertoption",
  },
  {
    platformId: "eur-usd-otc",
    symbol: "eur/usd otc",
    name: "eur/usd (OTC)",
    category: "currencies",
    marketVariant: "otc",
    verifiedAt: "2026-12-06T00:00:00.000Z",
    source: "expertoption",
  },
];

describe("Telegram platform asset menus", () => {
  it("keeps exact source labels for the requested market variant", () => {
    expect(buildAssetMenu(assets, "normal").inline_keyboard).toEqual([
      [{ text: "EUR/USD · eur/USD", callback_data: "asset:eur-usd-normal:normal" }],
    ]);
    expect(buildAssetMenu(assets, "otc").inline_keyboard).toEqual([
      [{ text: "eur/usd (OTC) · eur/usd otc", callback_data: "asset:eur-usd-otc:otc" }],
    ]);
  });

  it("parses the exact platform ID and market variant from an asset callback", () => {
    expect(parseAssetCallback("asset:Fx-USD:normal")).toEqual({
      platformId: "Fx-USD",
      marketVariant: "normal",
    });
    expect(parseAssetCallback("asset:Fx-USD:otc")).toEqual({
      platformId: "Fx-USD",
      marketVariant: "otc",
    });
  });

  it("rejects malformed asset callbacks instead of guessing a variant", () => {
    expect(parseAssetCallback("asset::normal")).toBeNull();
    expect(parseAssetCallback("asset:Fx-USD:demo")).toBeNull();
  });
});
