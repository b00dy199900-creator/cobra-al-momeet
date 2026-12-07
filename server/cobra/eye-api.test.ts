import express from "express";
import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { registerEyeApi } from "./eye-api";
import { sdk } from "../_core/sdk";

let server: Server;
let baseUrl: string;

beforeAll(async () => {
  const app = express();
  registerEyeApi(app);
  server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Test server did not bind a TCP port");
  baseUrl = `http://127.0.0.1:${address.port}/api/eye`;
});

afterAll(async () => {
  if (server) await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
});

describe("Eye API authentication boundary", () => {
  it("requires a Manus admin session for website control status, summaries and commands", async () => {
    for (const [url, init] of [
      [`${baseUrl}/control/status`, {}],
      [`${baseUrl}/control/results`, {}],
      [`${baseUrl}/control/command`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "start" }) }],
    ] as const) {
      const response = await fetch(url, init);
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ error: "unauthorized" });
    }
  });

  it("rejects a signed-in non-admin from website control", async () => {
    const auth = vi.spyOn(sdk, "authenticateRequest").mockResolvedValue({ role: "user" } as never);
    try {
      const response = await fetch(`${baseUrl}/control/status`);
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({ error: "forbidden" });
    } finally { auth.mockRestore(); }
  });

  it("requires device authentication before accepting heartbeat payloads", async () => {
    const response = await fetch(`${baseUrl}/control/heartbeat`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ captureState: "capturing", extra: "no" }),
    });
    expect(response.status).toBe(401);
  });

  it("rejects unauthenticated result submission before accessing persistent data", async () => {
    const response = await fetch(`${baseUrl}/result`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ direction: "BUY", screenshot: "must-not-be-accepted" }),
    });
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "unauthorized" });
  });

  it("rejects caller-supplied Telegram identity fields during pairing", async () => {
    const response = await fetch(`${baseUrl}/pair`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: "12345678", telegramUserId: "999999999", chatId: 999999999 }),
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "invalid_pairing_request" });
  });

  it("rejects malformed pairing codes before accessing persistent data", async () => {
    const response = await fetch(`${baseUrl}/pair`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: "1234" }),
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "invalid_pairing_request" });
  });

  it("enforces the 8 KB body cap before routing pairing requests", async () => {
    const response = await fetch(`${baseUrl}/pair`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: "12345678", padding: "x".repeat(9 * 1024) }),
    });
    expect(response.status).toBe(413);
  });

  it("rejects malformed or caller-selected bearer tokens", async () => {
    const response = await fetch(`${baseUrl}/status`, { headers: { Authorization: "Bearer not-a-device-token" } });
    expect(response.status).toBe(401);
  });
});
