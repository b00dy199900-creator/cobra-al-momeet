import { describe, expect, it } from "vitest";

import { isAllowedTelegramContext, isAllowedTelegramUser } from "./telegram-bot";

describe("Telegram allowlist", () => {
  it("accepts the user's confirmed personal Telegram ID", () => {
    expect(isAllowedTelegramUser(6460373347)).toBe(true);
    expect(isAllowedTelegramUser("6460373347")).toBe(true);
  });

  it("rejects all other IDs and missing IDs", () => {
    expect(isAllowedTelegramUser(6460373348)).toBe(false);
    expect(isAllowedTelegramUser("" )).toBe(false);
    expect(isAllowedTelegramUser(undefined)).toBe(false);
  });

  it("allows only the confirmed user in private chats", () => {
    expect(isAllowedTelegramContext(6460373347, "private")).toBe(true);
    expect(isAllowedTelegramContext(6460373347, "group")).toBe(false);
    expect(isAllowedTelegramContext(6460373347, "supergroup")).toBe(false);
    expect(isAllowedTelegramContext(6460373348, "private")).toBe(false);
    expect(isAllowedTelegramContext(6460373347, undefined)).toBe(false);
  });
});
