import { createHash, createHmac, randomBytes, randomInt } from "node:crypto";

import { ENV } from "../_core/env";
import * as db from "../db";

export const AUTHORIZED_TELEGRAM_USER_ID = "6460373347";
export const PAIRING_CODE_TTL_MS = 10 * 60 * 1000;
export const DEVICE_TOKEN_TTL_MS = 90 * 24 * 60 * 60 * 1000;
export const MAX_PAIRING_ATTEMPTS = 5;

function hashPairingCode(code: string): string {
  if (!ENV.cookieSecret) throw new Error("PAIRING_SECRET_UNAVAILABLE");
  return createHmac("sha256", ENV.cookieSecret).update(code, "utf8").digest("hex");
}

function hashDeviceToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export async function issueTelegramPairingCode(telegramUserId: string): Promise<string> {
  if (telegramUserId !== AUTHORIZED_TELEGRAM_USER_ID) throw new Error("TELEGRAM_USER_NOT_ALLOWED");
  const code = randomInt(10_000_000, 100_000_000).toString();
  const now = Date.now();
  await db.createTelegramPairCode({
    telegramUserId,
    codeHash: hashPairingCode(code),
    expiresAt: new Date(now + PAIRING_CODE_TTL_MS),
  });
  return code;
}

export async function redeemTelegramPairingCode(code: string): Promise<{
  status: "paired" | "invalid" | "locked";
  token?: string;
}> {
  if (!/^\d{8}$/.test(code)) return { status: "invalid" };
  const token = randomBytes(32).toString("base64url");
  const now = new Date();
  const status = await db.redeemTelegramPairCode({
    telegramUserId: AUTHORIZED_TELEGRAM_USER_ID,
    codeHash: hashPairingCode(code),
    tokenHash: hashDeviceToken(token),
    now,
    tokenExpiresAt: new Date(now.getTime() + DEVICE_TOKEN_TTL_MS),
    maxAttempts: MAX_PAIRING_ATTEMPTS,
  });
  return status === "paired" ? { status, token } : { status };
}

export async function authenticateTelegramDevice(authorization: string | undefined) {
  if (typeof authorization !== "string") return undefined;
  const match = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(authorization);
  if (!match) return undefined;
  const session = await db.getTelegramDeviceSession(hashDeviceToken(match[1]));
  if (!session || session.telegramUserId !== AUTHORIZED_TELEGRAM_USER_ID) return undefined;
  return { ...session, tokenHash: hashDeviceToken(match[1]) };
}

export async function revokeTelegramDevice(tokenHash: string): Promise<void> {
  await db.revokeTelegramDeviceSession(tokenHash);
}
