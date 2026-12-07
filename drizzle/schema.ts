import { double, index, int, mysqlEnum, mysqlTable, text, timestamp, varchar } from "drizzle-orm/mysql-core";

/**
 * Core user table backing auth flow.
 * Extend this file with additional tables as your product grows.
 * Columns use camelCase to match both database fields and generated types.
 */
export const users = mysqlTable("users", {
  /**
   * Surrogate primary key. Auto-incremented numeric value managed by the database.
   * Use this for relations between tables.
   */
  id: int("id").autoincrement().primaryKey(),
  /** Manus OAuth identifier (openId) returned from the OAuth callback. Unique per user. */
  openId: varchar("openId", { length: 64 }).notNull().unique(),
  name: text("name"),
  email: varchar("email", { length: 320 }),
  loginMethod: varchar("loginMethod", { length: 64 }),
  role: mysqlEnum("role", ["user", "admin"]).default("user").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  lastSignedIn: timestamp("lastSignedIn").defaultNow().notNull(),
});

/** Short-lived, hashed challenge generated only in the authorized Telegram private chat. */
export const telegramLinkCodes = mysqlTable("telegram_link_codes", {
  id: int("id").autoincrement().primaryKey(),
  codeHash: varchar("codeHash", { length: 64 }).notNull().unique(),
  telegramUserId: varchar("telegramUserId", { length: 32 }).notNull(),
  attempts: int("attempts").default(0).notNull(),
  expiresAt: timestamp("expiresAt").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});

/** Opaque, revocable bearer credentials issued only after one-time Telegram pairing. */
export const telegramDeviceSessions = mysqlTable("telegram_device_sessions", {
  id: int("id").autoincrement().primaryKey(),
  tokenHash: varchar("tokenHash", { length: 64 }).notNull().unique(),
  telegramUserId: varchar("telegramUserId", { length: 32 }).notNull().unique(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  expiresAt: timestamp("expiresAt").notNull(),
  revokedAt: timestamp("revokedAt"),
  lastSeenAt: timestamp("lastSeenAt"),
  captureState: mysqlEnum("captureState", ["idle", "capturing"]).default("idle").notNull(),
});

/** Short-lived START/STOP requests; no screenshot, image, or market feed is persisted. */
export const eyeControlCommands = mysqlTable("eye_control_commands", {
  id: varchar("id", { length: 36 }).primaryKey(),
  telegramUserId: varchar("telegramUserId", { length: 32 }).notNull(),
  action: mysqlEnum("action", ["start", "stop"]).notNull(),
  status: mysqlEnum("status", ["pending", "delivered", "started", "stopped", "cancelled", "failed", "expired"]).default("pending").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  expiresAt: timestamp("expiresAt").notNull(),
  deliveredAt: timestamp("deliveredAt"),
  acknowledgedAt: timestamp("acknowledgedAt"),
}, (table) => ({ userCreatedIdx: index("eye_control_commands_user_created_idx").on(table.telegramUserId, table.createdAt) }));

/** Stores only validated analysis summaries and delivery state; never images or candle data. */
export const eyeAnalysisResults = mysqlTable("eye_analysis_results", {
  sessionId: varchar("sessionId", { length: 64 }).primaryKey(),
  telegramUserId: varchar("telegramUserId", { length: 32 }).notNull(),
  assetName: varchar("assetName", { length: 128 }).notNull(),
  timeframe: varchar("timeframe", { length: 32 }).notNull(),
  marketVariant: mysqlEnum("marketVariant", ["normal", "otc", "unspecified"]).default("unspecified").notNull(),
  direction: mysqlEnum("direction", ["BUY", "SELL"]).notNull(),
  confidence: double("confidence").notNull(),
  analyzedAt: timestamp("analyzedAt").notNull(),
  modelVersion: varchar("modelVersion", { length: 128 }).notNull(),
  chartMatch: mysqlEnum("chartMatch", ["matched"]).notNull(),
  deliveryStatus: mysqlEnum("deliveryStatus", ["pending", "sent", "failed"]).default("pending").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});

export type User = typeof users.$inferSelect;
export type InsertUser = typeof users.$inferInsert;

// TODO: Add your tables here
