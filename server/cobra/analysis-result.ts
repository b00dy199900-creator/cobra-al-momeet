import type { Direction, EyeResult, MarketVariant } from "./types";

const DIRECTIONS = new Set<Direction>(["BUY", "SELL"]);
const MARKET_VARIANTS = new Set<MarketVariant | "unspecified">(["normal", "otc", "unspecified"]);

export class EyeResultValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EyeResultValidationError";
  }
}

/**
 * Validates and allowlists the compact result permitted to leave the phone.
 * Unrecognized input fields (including images, frames, and chart data) are never copied.
 */
export function sanitizeEyeResult(input: unknown): EyeResult {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    throw new EyeResultValidationError("Eye result must be an object.");
  }

  const value = input as Record<string, unknown>;
  const sessionId = requiredSafeText(value.sessionId, "sessionId", 64);
  if (!/^[a-zA-Z0-9._:-]+$/.test(sessionId)) {
    throw new EyeResultValidationError("Eye result sessionId contains unsupported characters.");
  }
  const assetName = requiredSafeText(value.assetName, "assetName", 128);
  const timeframe = requiredSafeText(value.timeframe, "timeframe", 32);
  const marketVariant = value.marketVariant;
  if (typeof marketVariant !== "string" || !MARKET_VARIANTS.has(marketVariant as MarketVariant | "unspecified")) {
    throw new EyeResultValidationError("Eye result marketVariant must be normal, otc, or unspecified.");
  }
  const direction = value.direction;
  if (typeof direction !== "string" || !DIRECTIONS.has(direction as Direction)) {
    throw new EyeResultValidationError("Eye result direction must be BUY or SELL.");
  }

  const confidence = value.confidence;
  if (typeof confidence !== "number" || !Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
    throw new EyeResultValidationError("Eye result confidence must be a finite number between 0 and 1.");
  }

  const analyzedAt = requiredSafeText(value.analyzedAt, "analyzedAt", 64);
  if (!Number.isFinite(Date.parse(analyzedAt))) {
    throw new EyeResultValidationError("Eye result analyzedAt must be a valid date.");
  }

  const modelVersion = requiredSafeText(value.modelVersion, "modelVersion", 128);
  if (value.chartMatch !== "matched") {
    throw new EyeResultValidationError("Eye result requires a confirmed chart match.");
  }

  return {
    sessionId,
    assetName,
    timeframe,
    marketVariant: marketVariant as MarketVariant | "unspecified",
    direction: direction as Direction,
    confidence,
    analyzedAt,
    modelVersion,
    chartMatch: "matched",
  };
}

function requiredText(value: unknown, field: string, maxLength: number): string {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > maxLength) {
    throw new EyeResultValidationError(`Eye result ${field} is missing or invalid.`);
  }
  return value;
}

function requiredSafeText(value: unknown, field: string, maxLength: number): string {
  const text = requiredText(value, field, maxLength).trim();
  if (/[\u0000-\u001f\u007f]/u.test(text)) {
    throw new EyeResultValidationError(`Eye result ${field} contains unsupported control characters.`);
  }
  return text;
}
