import { and, desc, eq, gt, isNull, lt } from "drizzle-orm";
import { drizzle } from "drizzle-orm/mysql2";
import { createPool, type PoolOptions } from "mysql2";
import {
  eyeAnalysisResults,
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
