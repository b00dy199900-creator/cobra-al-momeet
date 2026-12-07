import { and, desc, eq, gt, isNull, lt } from "drizzle-orm";
import { drizzle } from "drizzle-orm/mysql2";
import { createPool, type PoolOptions } from "mysql2";
import {
  eyeAnalysisResults,
  eyeControlCommands,
  InsertUser,
  telegramDeviceSessions,
  telegramLinkCodes,
  users,
} from "../drizzle/schema";
import { ENV } from "./_core/env";

let _db: ReturnType<typeof drizzle> | null = null;
let _pool: ReturnType<typeof createPool> | null = null;

// Lazily create the drizzle instance so local tooling can run without a DB.
export async function getDb() {
  if (!_db && process.env.DATABASE_URL) {
    try {
      // mysql2 parses the URI first and then applies these pool settings; the URI's
      // credentials and TLS query options are preserved. maxIdle must be below
      // connectionLimit for idleTimeout eviction to work.
      _pool = createPool({
        uri: process.env.DATABASE_URL,
        waitForConnections: true,
        connectionLimit: 10,
        maxIdle: 5,
        idleTimeout: 240_000,
        enableKeepAlive: true,
        keepAliveInitialDelay: 10_000,
      } as PoolOptions & { uri: string });
      _db = drizzle(_pool);
    } catch {
      void _pool?.end();
      _pool = null;
      console.warn("[Database] Failed to connect");
      _db = null;
    }
  }
  return _db;
}

export async function upsertUser(user: InsertUser): Promise<void> {
  if (!user.openId) {
    throw new Error("User openId is required for upsert");
  }

  const db = await getDb();
  if (!db) {
    console.warn("[Database] Cannot upsert user: database not available");
    return;
  }

  try {
    const values: InsertUser = {
      openId: user.openId,
    };
    const updateSet: Record<string, unknown> = {};

    const textFields = ["name", "email", "loginMethod"] as const;
    type TextField = (typeof textFields)[number];

    const assignNullable = (field: TextField) => {
      const value = user[field];
      if (value === undefined) return;
      const normalized = value ?? null;
      values[field] = normalized;
      updateSet[field] = normalized;
    };

    textFields.forEach(assignNullable);

    if (user.lastSignedIn !== undefined) {
      values.lastSignedIn = user.lastSignedIn;
      updateSet.lastSignedIn = user.lastSignedIn;
    }
    if (user.role !== undefined) {
      values.role = user.role;
      updateSet.role = user.role;
    } else if (user.openId === ENV.ownerOpenId) {
      values.role = "admin";
      updateSet.role = "admin";
    }

    if (!values.lastSignedIn) {
      values.lastSignedIn = new Date();
    }

    if (Object.keys(updateSet).length === 0) {
      updateSet.lastSignedIn = new Date();
    }

    await db.insert(users).values(values).onDuplicateKeyUpdate({
      set: updateSet,
    });
  } catch (error) {
    console.error("[Database] Failed to upsert user");
    throw error;
  }
}

async function retryReadOnce<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    const code = (error as { code?: string })?.code;
    if (!new Set(["PROTOCOL_CONNECTION_LOST", "ECONNRESET", "ETIMEDOUT", "EPIPE"]).has(code ?? "")) {
      throw error;
    }
    console.warn("[Database] Lost connection during read; retrying once");
    return read();
  }
}

export async function getUserByOpenId(openId: string) {
  const db = await getDb();
  if (!db) {
    console.warn("[Database] Cannot get user: database not available");
    return undefined;
  }

  const result = await retryReadOnce(() => db.select().from(users).where(eq(users.openId, openId)).limit(1));

  return result.length > 0 ? result[0] : undefined;
}

export async function createTelegramPairCode(input: {
  telegramUserId: string;
  codeHash: string;
  expiresAt: Date;
}): Promise<void> {
  const db = await getDb();
  if (!db) throw new Error("DATABASE_UNAVAILABLE");
  await db.transaction(async (tx) => {
    await tx.delete(telegramLinkCodes).where(eq(telegramLinkCodes.telegramUserId, input.telegramUserId));
    await tx.insert(telegramLinkCodes).values({
      telegramUserId: input.telegramUserId,
      codeHash: input.codeHash,
      attempts: 0,
      expiresAt: input.expiresAt,
    });
  });
}

/** One-time redemption is serialized by a row lock; only a hash of the code is stored. */
export async function redeemTelegramPairCode(input: {
  telegramUserId: string;
  codeHash: string;
  tokenHash: string;
  now: Date;
  tokenExpiresAt: Date;
  maxAttempts: number;
}): Promise<"paired" | "invalid" | "locked"> {
  const db = await getDb();
  if (!db) throw new Error("DATABASE_UNAVAILABLE");

  return db.transaction(async (tx) => {
    const [challenge] = await tx
      .select()
      .from(telegramLinkCodes)
      .where(
        and(
          eq(telegramLinkCodes.telegramUserId, input.telegramUserId),
          gt(telegramLinkCodes.expiresAt, input.now),
        ),
      )
      .orderBy(desc(telegramLinkCodes.createdAt))
      .limit(1)
      .for("update");

    if (!challenge) return "invalid";
    if (challenge.attempts >= input.maxAttempts) return "locked";
    if (challenge.codeHash !== input.codeHash) {
      await tx
        .update(telegramLinkCodes)
        .set({ attempts: challenge.attempts + 1 })
        .where(eq(telegramLinkCodes.id, challenge.id));
      return challenge.attempts + 1 >= input.maxAttempts ? "locked" : "invalid";
    }

    await tx.delete(telegramLinkCodes).where(eq(telegramLinkCodes.id, challenge.id));
    await tx.delete(telegramDeviceSessions).where(eq(telegramDeviceSessions.telegramUserId, input.telegramUserId));
    await tx.insert(telegramDeviceSessions).values({
      telegramUserId: input.telegramUserId,
      tokenHash: input.tokenHash,
      expiresAt: input.tokenExpiresAt,
      revokedAt: null,
    });
    return "paired";
  });
}

export async function getTelegramDeviceSession(tokenHash: string, now = new Date()) {
  const db = await getDb();
  if (!db) throw new Error("DATABASE_UNAVAILABLE");
  const [session] = await retryReadOnce(() =>
    db
      .select({ id: telegramDeviceSessions.id, telegramUserId: telegramDeviceSessions.telegramUserId })
      .from(telegramDeviceSessions)
      .where(
        and(
          eq(telegramDeviceSessions.tokenHash, tokenHash),
          gt(telegramDeviceSessions.expiresAt, now),
          isNull(telegramDeviceSessions.revokedAt),
        ),
      )
      .limit(1),
  );
  return session;
}

export async function revokeTelegramDeviceSession(tokenHash: string, now = new Date()): Promise<void> {
  const db = await getDb();
  if (!db) throw new Error("DATABASE_UNAVAILABLE");
  await db
    .update(telegramDeviceSessions)
    .set({ revokedAt: now })
    .where(and(eq(telegramDeviceSessions.tokenHash, tokenHash), isNull(telegramDeviceSessions.revokedAt)));
}

const EYE_TELEGRAM_USER_ID = "6460373347";

export async function updateEyeHeartbeat(telegramUserId: string, captureState: "idle" | "capturing", now = new Date()) {
  const db = await getDb();
  if (!db) throw new Error("DATABASE_UNAVAILABLE");
  await db.update(telegramDeviceSessions).set({ lastSeenAt: now, captureState }).where(and(eq(telegramDeviceSessions.telegramUserId, telegramUserId), isNull(telegramDeviceSessions.revokedAt), gt(telegramDeviceSessions.expiresAt, now)));
}

export async function createEyeControlCommand(id: string, action: "start" | "stop", now = new Date(), ttlMs = 60_000) {
  const db = await getDb();
  if (!db) throw new Error("DATABASE_UNAVAILABLE");
  const expiresAt = new Date(now.getTime() + ttlMs);
  return db.transaction(async (tx) => {
    await tx.select({ id: telegramDeviceSessions.id }).from(telegramDeviceSessions).where(eq(telegramDeviceSessions.telegramUserId, EYE_TELEGRAM_USER_ID)).limit(1).for("update");
    await tx.update(eyeControlCommands).set({ status: "expired" }).where(and(eq(eyeControlCommands.telegramUserId, EYE_TELEGRAM_USER_ID), lt(eyeControlCommands.expiresAt, now)));
    const [pending] = await tx.select().from(eyeControlCommands).where(and(eq(eyeControlCommands.telegramUserId, EYE_TELEGRAM_USER_ID), gt(eyeControlCommands.expiresAt, now), eq(eyeControlCommands.status, "pending"))).limit(1).for("update");
    const [delivered] = pending ? [] : await tx.select().from(eyeControlCommands).where(and(eq(eyeControlCommands.telegramUserId, EYE_TELEGRAM_USER_ID), gt(eyeControlCommands.expiresAt, now), eq(eyeControlCommands.status, "delivered"))).limit(1).for("update");
    if (pending || delivered) return null;
    await tx.insert(eyeControlCommands).values({ id, telegramUserId: EYE_TELEGRAM_USER_ID, action, status: "pending", expiresAt });
    return { id, action, status: "pending" as const, createdAt: now, expiresAt };
  });
}

export async function getLatestEyeControlCommand(now = new Date()) {
  const db = await getDb();
  if (!db) throw new Error("DATABASE_UNAVAILABLE");
  await db.update(eyeControlCommands).set({ status: "expired" }).where(and(eq(eyeControlCommands.telegramUserId, EYE_TELEGRAM_USER_ID), lt(eyeControlCommands.expiresAt, now)));
  const [row] = await db.select({ id: eyeControlCommands.id, action: eyeControlCommands.action, status: eyeControlCommands.status, createdAt: eyeControlCommands.createdAt, expiresAt: eyeControlCommands.expiresAt, deliveredAt: eyeControlCommands.deliveredAt, acknowledgedAt: eyeControlCommands.acknowledgedAt }).from(eyeControlCommands).where(eq(eyeControlCommands.telegramUserId, EYE_TELEGRAM_USER_ID)).orderBy(desc(eyeControlCommands.createdAt)).limit(1);
  return row ?? null;
}

export async function consumeEyeControlCommand(now = new Date()) {
  const db = await getDb();
  if (!db) throw new Error("DATABASE_UNAVAILABLE");
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(eyeControlCommands).where(and(eq(eyeControlCommands.telegramUserId, EYE_TELEGRAM_USER_ID), eq(eyeControlCommands.status, "pending"), gt(eyeControlCommands.expiresAt, now))).orderBy(desc(eyeControlCommands.createdAt)).limit(1).for("update");
    if (!row) return null;
    await tx.update(eyeControlCommands).set({ status: "delivered", deliveredAt: now }).where(eq(eyeControlCommands.id, row.id));
    return { id: row.id, action: row.action, expiresAt: row.expiresAt };
  });
}

export async function acknowledgeEyeControlCommand(id: string, status: "started" | "stopped" | "cancelled" | "failed", now = new Date()) {
  const db = await getDb();
  if (!db) throw new Error("DATABASE_UNAVAILABLE");
  const [result] = await db.update(eyeControlCommands).set({ status, acknowledgedAt: now }).where(and(eq(eyeControlCommands.id, id), eq(eyeControlCommands.telegramUserId, EYE_TELEGRAM_USER_ID), eq(eyeControlCommands.status, "delivered"), gt(eyeControlCommands.expiresAt, now)));
  return result.affectedRows > 0;
}

export async function getEyeControlStatus(now = new Date()) {
  const db = await getDb();
  if (!db) throw new Error("DATABASE_UNAVAILABLE");
  const [session] = await db.select({ lastSeenAt: telegramDeviceSessions.lastSeenAt, captureState: telegramDeviceSessions.captureState, expiresAt: telegramDeviceSessions.expiresAt, revokedAt: telegramDeviceSessions.revokedAt }).from(telegramDeviceSessions).where(eq(telegramDeviceSessions.telegramUserId, EYE_TELEGRAM_USER_ID)).limit(1);
  return { linked: !!session && !session.revokedAt && session.expiresAt > now, lastSeenAt: session?.lastSeenAt ?? null, captureState: session?.captureState ?? "idle", latestCommand: await getLatestEyeControlCommand(now) };
}

export async function getRecentEyeAnalysisResults(limit = 20) {
  const db = await getDb();
  if (!db) throw new Error("DATABASE_UNAVAILABLE");
  return db.select({ sessionId: eyeAnalysisResults.sessionId, assetName: eyeAnalysisResults.assetName, timeframe: eyeAnalysisResults.timeframe, marketVariant: eyeAnalysisResults.marketVariant, direction: eyeAnalysisResults.direction, confidence: eyeAnalysisResults.confidence, analyzedAt: eyeAnalysisResults.analyzedAt, modelVersion: eyeAnalysisResults.modelVersion, createdAt: eyeAnalysisResults.createdAt }).from(eyeAnalysisResults).where(eq(eyeAnalysisResults.telegramUserId, EYE_TELEGRAM_USER_ID)).orderBy(desc(eyeAnalysisResults.createdAt)).limit(Math.min(20, limit));
}

export async function storeEyeAnalysisResult(input: {
  sessionId: string;
  telegramUserId: string;
  assetName: string;
  timeframe: string;
  marketVariant: "normal" | "otc" | "unspecified";
  direction: "BUY" | "SELL";
  confidence: number;
  analyzedAt: Date;
  modelVersion: string;
}): Promise<boolean> {
  const db = await getDb();
  if (!db) throw new Error("DATABASE_UNAVAILABLE");
  try {
    await db.insert(eyeAnalysisResults).values({
      ...input,
      chartMatch: "matched",
      deliveryStatus: "pending",
    });
    return true;
  } catch (error) {
    if ((error as { code?: string })?.code === "ER_DUP_ENTRY") return false;
    throw error;
  }
}

export async function markEyeAnalysisDelivered(sessionId: string, status: "sent" | "failed"): Promise<void> {
  const db = await getDb();
  if (!db) throw new Error("DATABASE_UNAVAILABLE");
  await db
    .update(eyeAnalysisResults)
    .set({ deliveryStatus: status })
    .where(eq(eyeAnalysisResults.sessionId, sessionId));
}
