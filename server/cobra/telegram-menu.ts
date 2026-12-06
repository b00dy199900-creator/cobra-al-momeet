import type { AssetCategory, MarketVariant, PlatformAsset } from "./types";

export const ASSET_CATEGORIES: ReadonlyArray<{ id: AssetCategory | "composites"; label: string }> = [
  { id: "currencies", label: "العملات" },
  { id: "stocks", label: "الأسهم" },
  { id: "commodities", label: "السلع" },
  { id: "platform_indices", label: "مؤشرات المنصة" },
  { id: "funds_etfs", label: "الصناديق / ETFs" },
  { id: "composites", label: "المؤشرات المركبة" },
];

export const MARKET_VARIANTS: ReadonlyArray<{ id: MarketVariant; label: string }> = [
  { id: "normal", label: "Normal / السوق العادي" },
  { id: "otc", label: "OTC" },
];

export const buildMainMenu = () => ({
  inline_keyboard: [
    ...ASSET_CATEGORIES.map((category) => [{ text: category.label, callback_data: `category:${category.id}` }]),
    [{ text: "تحديث الأصول", callback_data: "assets:refresh" }],
  ],
});

export function parseAssetCallback(data: string): { platformId: string; marketVariant: MarketVariant } | null {
  const match = /^asset:(.+):(normal|otc)$/.exec(data);
  if (!match) return null;
  return { platformId: match[1], marketVariant: match[2] as MarketVariant };
}

/** Keep platform-provided asset labels exactly as received; never synthesize or relabel assets. */
export function buildAssetMenu(assets: PlatformAsset[], variant: MarketVariant) {
  return {
    inline_keyboard: assets
      .filter((asset) => asset.marketVariant === variant)
      .map((asset) => [{ text: `${asset.name} · ${asset.symbol}`, callback_data: `asset:${asset.platformId}:${variant}` }]),
  };
}
