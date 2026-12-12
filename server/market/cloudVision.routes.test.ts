import express from "express";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { registerScreenCloudApi } from "./cloudVision";

describe("screen cloud HTTP routes", () => {
  let server: Server;
  let baseUrl = "";

  beforeAll(async () => {
    const app = express();
    registerScreenCloudApi(app);
    server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("reports not ready without enabling Gemini", async () => {
    vi.stubEnv("GEMINI_CLOUD_ENABLED", "false");
    vi.stubEnv("GEMINI_API_KEY", "test-only-key");
    const response = await fetch(`${baseUrl}/api/screen/status`);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ready: false });
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("rejects analysis while the server-side feature flag is disabled", async () => {
    vi.stubEnv("GEMINI_CLOUD_ENABLED", "false");
    vi.stubEnv("GEMINI_API_KEY", "test-only-key");
    const response = await fetch(`${baseUrl}/api/screen/analyze`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ imageBase64: "/9j/", durationMinutes: 1 }),
    });

    expect(response.status).toBe(503);
    expect((await response.json()).error).toContain("غير مفعّلة");
  });

  it("limits the route body before the shared server parser", async () => {
    const response = await fetch(`${baseUrl}/api/screen/analyze`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ imageBase64: "A".repeat(720 * 1024), durationMinutes: 1 }),
    });

    expect(response.status).toBe(413);
  });
});
