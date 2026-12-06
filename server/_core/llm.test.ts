import { afterEach, describe, expect, it, vi } from "vitest";
import { invokeLLM } from "./llm";

vi.mock("./env", () => ({
  ENV: {
    forgeApiUrl: "https://llm.test.invalid",
    forgeApiKey: "mock",
  },
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const request = {
  model: "mock-model",
  messages: [{ role: "user" as const, content: "synthetic helper test" }],
};

describe("invokeLLM request controls", () => {
  it("sends max_completion_tokens without max_tokens", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          id: "mock-response",
          created: 0,
          model: "mock-model",
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: "{}" },
              finish_reason: "stop",
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    await invokeLLM({ ...request, max_completion_tokens: 64, maxRetries: 0 });

    const init = fetchMock.mock.calls[0][1] as RequestInit;
    const payload = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(payload.max_completion_tokens).toBe(64);
    expect(payload).not.toHaveProperty("max_tokens");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not retry a failed completion when maxRetries is zero", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response("upstream failure", { status: 503, statusText: "Unavailable" }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(invokeLLM({ ...request, maxRetries: 0 })).rejects.toThrow(/503/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("rejects conflicting token-cap fields before making a request", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      invokeLLM({ ...request, maxTokens: 64, maxCompletionTokens: 64 }),
    ).rejects.toThrow(/either max_tokens or max_completion_tokens/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
