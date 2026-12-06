import { MarketConnectorError, type Candle, type MarketVariant, type PlatformAsset, type ReadOperation, type Timeframe } from "./types";

export interface MarketReadProvider {
  readonly name: string;
  readonly capabilities: readonly ReadOperation[];
  listAssets(): Promise<PlatformAsset[]>;
  fetchCandles(input: { platformId: string; marketVariant: MarketVariant; timeframe: Timeframe }): Promise<Candle[]>;
}

const ALLOWED_READ_OPERATIONS = new Set<ReadOperation>(["list_assets", "fetch_candles"]);

export function assertReadOperation(operation: string): asserts operation is ReadOperation {
  if (!ALLOWED_READ_OPERATIONS.has(operation as ReadOperation)) {
    throw new MarketConnectorError("READ_FAILED", "Only asset-list and candle-read operations are permitted.");
  }
}

/** Honest placeholder: never invents assets or candles when no authenticated adapter exists. */
export class UnconfiguredMarketProvider implements MarketReadProvider {
  readonly name = "ExpertOption";
  readonly capabilities = ["list_assets", "fetch_candles"] as const;

  async listAssets(): Promise<PlatformAsset[]> {
    throw new MarketConnectorError(
      "CONNECTOR_NOT_CONFIGURED",
      "The read-only platform connector has not been configured.",
    );
  }

  async fetchCandles(_input: { platformId: string; marketVariant: MarketVariant; timeframe: Timeframe }): Promise<Candle[]> {
    throw new MarketConnectorError(
      "CONNECTOR_NOT_CONFIGURED",
      "The read-only platform connector has not been configured.",
    );
  }
}

export const marketReadProvider: MarketReadProvider = new UnconfiguredMarketProvider();
