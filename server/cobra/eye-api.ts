import { createHash } from "node:crypto";
import express, { type Express, type Request } from "express";
import { z } from "zod";

import * as db from "../db";
import { sanitizeEyeResult } from "./analysis-result";
import { authenticateTelegramDevice, redeemTelegramPairingCode, revokeTelegramDevice } from "./telegram-pairing";
import { sendEyeSummaryToTelegram } from "./telegram-bot";

const pairBody = z.object({ code: z.string().regex(/^\d{8}$/) }).strict();
const resultBody = z.object({
  sessionId: z.string().max(64),
  assetName: z.string().max(128),
  timeframe: z.string().max(32),
  marketVariant: z.enum(["normal", "otc", "unspecified"]),
  direction: z.enum(["BUY", "SELL"]),
  confidence: z.number().finite().min(0).max(1),
  analyzedAt: z.string().max(64),
  modelVersion: z.string().max(128),
  chartMatch: z.literal("matched"),
}).strict();

const PAIR_RATE_WINDOW_MS = 15 * 60 * 1000;
const PAIR_RATE_MAX = 20;
const pairAttempts = new Map<string, { startedAt: number; count: number }>();

function allowPairAttempt(ip: string): boolean {
  const now = Date.now();
  for (const [key, entry] of pairAttempts) {
    if (now - entry.startedAt > PAIR_RATE_WINDOW_MS) pairAttempts.delete(key);
  }
  const current = pairAttempts.get(ip);
  if (!current || now - current.startedAt > PAIR_RATE_WINDOW_MS) {
    pairAttempts.set(ip, { startedAt: now, count: 1 });
    return true;
  }
  if (current.count >= PAIR_RATE_MAX) return false;
  current.count += 1;
  return true;
}

function remoteKey(req: Request): string {
  return req.ip || req.socket.remoteAddress || "unknown";
}

function tokenHashFromAuthorization(value: string | undefined): string | null {
  const match = typeof value === "string" ? /^Bearer ([A-Za-z0-9_-]{43})$/.exec(value) : null;
  return match ? createHash("sha256").update(match[1], "utf8").digest("hex") : null;
}

function safeUnavailable(res: express.Response) {
  return res.status(503).json({ error: "service_unavailable" });
}

export function registerEyeApi(app: Express): void {
  const router = express.Router();
  // This router is mounted before the global 50 MB parser so its public pairing
  // endpoint cannot make the general-purpose parser allocate large request bodies.
  router.use(express.json({ limit: "8kb", strict: true }));

  router.post("/pair", async (req, res) => {
    if (!allowPairAttempt(remoteKey(req))) return res.status(429).json({ error: "pairing_rate_limited" });
    const parsed = pairBody.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "invalid_pairing_request" });

    try {
      const paired = await redeemTelegramPairingCode(parsed.data.code);
      if (paired.status !== "paired" || !paired.token) {
        return res.status(400).json({ error: "pairing_code_invalid_or_expired" });
      }
      return res.status(200).json({ token: paired.token });
    } catch {
      return safeUnavailable(res);
    }
  });

  router.get("/status", async (req, res) => {
    try {
      const session = await authenticateTelegramDevice(req.header("authorization"));
      if (!session) return res.status(401).json({ error: "unauthorized" });
      return res.json({ linked: true });
    } catch {
      return safeUnavailable(res);
    }
  });

  router.post("/result", async (req, res) => {
    let session;
    try {
      session = await authenticateTelegramDevice(req.header("authorization"));
    } catch {
      return safeUnavailable(res);
    }
    if (!session) return res.status(401).json({ error: "unauthorized" });

    const parsed = resultBody.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "invalid_eye_summary" });

    let result;
    try {
      result = sanitizeEyeResult(parsed.data);
    } catch {
      return res.status(400).json({ error: "invalid_eye_summary" });
    }

    let inserted: boolean;
    try {
      inserted = await db.storeEyeAnalysisResult({
        ...result,
        telegramUserId: session.telegramUserId,
        analyzedAt: new Date(result.analyzedAt),
      });
    } catch {
      return safeUnavailable(res);
    }
    if (!inserted) return res.status(409).json({ error: "summary_already_processed" });

    try {
      await sendEyeSummaryToTelegram(session.telegramUserId, result);
      await db.markEyeAnalysisDelivered(result.sessionId, "sent");
      return res.json({ delivered: true });
    } catch {
      try {
        await db.markEyeAnalysisDelivered(result.sessionId, "failed");
      } catch {
        // Preserve the original delivery failure; never log the summary or bearer token.
      }
      return res.status(502).json({ error: "telegram_delivery_failed" });
    }
  });

  router.post("/unlink", async (req, res) => {
    let session;
    try {
      session = await authenticateTelegramDevice(req.header("authorization"));
    } catch {
      return safeUnavailable(res);
    }
    if (!session) return res.status(401).json({ error: "unauthorized" });
    const tokenHash = tokenHashFromAuthorization(req.header("authorization"));
    if (!tokenHash) return res.status(401).json({ error: "unauthorized" });
    try {
      await revokeTelegramDevice(tokenHash);
      return res.json({ unlinked: true });
    } catch {
      return safeUnavailable(res);
    }
  });

  app.use("/api/eye", router);
}
