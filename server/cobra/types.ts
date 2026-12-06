export type AssetCategory =
  | "currencies"
  | "stocks"
  | "commodities"
  | "platform_indices"
  | "funds_etfs";

export type MarketVariant = "normal" | "otc";
export type Timeframe = "1m" | "5m" | "15m" | "30m" | "1h" | "4h" | "1d";
export type Direction = "BUY" | "SELL";

/** Platform-native identifiers and labels are preserved byte-for-byte from the source response. */
export interface PlatformAsset {
  platformId: string;
  symbol: string;
  name: string;
  category: AssetCategory;
  marketVariant: MarketVariant;
  verifiedAt: string;
  source: "expertoption";
}

export interface Candle {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

export interface AnalysisRequest {
  assetPlatformId: string;
  marketVariant: MarketVariant;
  timeframe: Timeframe;
}

/** This payload is the only visual-analysis data permitted to leave the Android device. */
export interface EyeResult {
  sessionId: string;
  assetName: string;
  timeframe: string;
  /** User-selected only; platform validation is pending the three redacted response samples. */
  marketVariant: MarketVariant | "unspecified";
  direction: Direction;
  confidence: number;
  analyzedAt: string;
  modelVersion: string;
  chartMatch: "matched";
}

export type ReadOperation = "list_assets" | "fetch_candles";

export class MarketConnectorError extends Error {
  constructor(
    public readonly code: "CONNECTOR_NOT_CONFIGURED" | "READ_FAILED" | "ASSET_NOT_FOUND",
    message: string,
  ) {
    super(message);
    this.name = "MarketConnectorError";
  }
}
