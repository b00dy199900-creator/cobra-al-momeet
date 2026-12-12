import type { Request, Response } from "express";
import { afterEach, describe, expect, it, vi } from "vitest";
import { screenCloudAnalysisHandler, screenCloudStatusHandler } from "./cloudVision";

function mockExchange(body: unknown, ip = "198.51.100.20") {
  const headers = new Map<string, string>();
  let statusCode = 200;
  let responseBody: unknown;
  const req = { body, ip, socket: { remoteAddress: ip } } as Request;
  const res = {
    status(code: number) { statusCode = code; return this; },
    json(value: unknown) { responseBody = value; return this; },
    setHeader(name: string, value: string) { headers.set(name, value); return this; },
  } as unknown as Response;
  return { req, res, headers, get status() { return statusCode; }, get body() { return responseBody; } };
}

const jpegBase64 = "/9j/";
const validBody = { imageBase64: jpegBase64, durationMinutes: 3 };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("POST /api/screen/analyze handler", () => {
  it("reports cloud readiness without exposing any credential", () => {
    vi.stubEnv("GEMINI_CLOUD_ENABLED", "false");
    vi.stubEnv("GEMINI_API_KEY", "test-only-key");
    const exchange = mockExchange(undefined, "198.51.100.27");

    screenCloudStatusHandler(exchange.req, exchange.res, vi.fn());

    expect(exchange.status).toBe(200);
    expect(exchange.body).toEqual({ ready: false });
    expect(exchange.headers.get("Cache-Control")).toBe("no-store");
  });

  it("stays disabled unless explicitly enabled by the server environment", async () => {
    vi.stubEnv("GEMINI_CLOUD_ENABLED", "false");
    vi.stubEnv("GEMINI_API_KEY", "test-only-key");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const exchange = mockExchange(validBody, "198.51.100.26");

    await screenCloudAnalysisHandler(exchange.req, exchange.res, vi.fn());

    expect(exchange.status).toBe(503);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns analysis from a mocked Gemini response without a real network call", async () => {
    vi.stubEnv("GEMINI_CLOUD_ENABLED", "true");
    vi.stubEnv("GEMINI_API_KEY", "test-only-key");
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ candidates: [{ content: { parts: [{ text: "الاتجاه المرئي غير واضح." }] } }] }),
    });
    vi.stubGlobal("fetch", fetchMock);
    const exchange = mockExchange(validBody, "198.51.100.21");

    await screenCloudAnalysisHandler(exchange.req, exchange.res, vi.fn());

    expect(exchange.status).toBe(200);
    expect(exchange.body).toMatchObject({ analysis: "الاتجاه المرئي غير واضح.", model: "gemini-4-hydrogen" });
    expect(exchange.headers.get("Cache-Control")).toBe("no-store");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toContain("gemini-4-hydrogen:generateContent");
  });

  it("rejects invalid duration before calling Gemini", async () => {
    vi.stubEnv("GEMINI_CLOUD_ENABLED", "true");
    vi.stubEnv("GEMINI_API_KEY", "test-only-key");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const exchange = mockExchange({ ...validBody, durationMinutes: 6 }, "198.51.100.22");

    await screenCloudAnalysisHandler(exchange.req, exchange.res, vi.fn());

    expect(exchange.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects non-JPEG data before calling Gemini", async () => {
    vi.stubEnv("GEMINI_CLOUD_ENABLED", "true");
    vi.stubEnv("GEMINI_API_KEY", "test-only-key");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const exchange = mockExchange({ imageBase64: Buffer.from("not an image").toString("base64"), durationMinutes: 1 }, "198.51.100.23");

    await screenCloudAnalysisHandler(exchange.req, exchange.res, vi.fn());

    expect(exchange.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("enforces the in-process hourly limit", async () => {
    vi.stubEnv("GEMINI_CLOUD_ENABLED", "true");
    vi.stubEnv("GEMINI_API_KEY", "test-only-key");
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: "ok" }] } }] }) });
    vi.stubGlobal("fetch", fetchMock);
    const ip = "198.51.100.24";
    for (let n = 0; n < 60; n++) {
      const exchange = mockExchange(validBody, ip);
      await screenCloudAnalysisHandler(exchange.req, exchange.res, vi.fn());
      expect(exchange.status).toBe(200);
    }
    const blocked = mockExchange(validBody, ip);
    await screenCloudAnalysisHandler(blocked.req, blocked.res, vi.fn());

    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("Retry-After")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(60);
  });

  it("maps a provider failure to 502 without forwarding provider details", async () => {
    vi.stubEnv("GEMINI_CLOUD_ENABLED", "true");
    vi.stubEnv("GEMINI_API_KEY", "test-only-key");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 403, text: async () => "sensitive provider response" }));
    const exchange = mockExchange(validBody, "198.51.100.25");

    await screenCloudAnalysisHandler(exchange.req, exchange.res, vi.fn());

    expect(exchange.status).toBe(502);
    expect(JSON.stringify(exchange.body)).not.toContain("sensitive provider response");
  });
});
