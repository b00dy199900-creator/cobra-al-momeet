import { beforeEach, describe, expect, it, vi } from "vitest";
import { analyzeMarketSignal, SIGNAL_MODEL_ID } from "./signal-ai";
import { SignalAnalysisError, type SignalAnalysisRequest } from "./signal-analysis";
import type { Candle } from "./types";

const { invokeLLMMock, listLLMModelsMock } = vi.hoisted(() => ({
  invokeLLMMock: vi.fn(),
  listLLMModelsMock: vi.fn(),
}));

vi.mock("../_core/llm", () => ({
  invokeLLM: invokeLLMMock,
  listLLMModels: listLLMModelsMock,
}));

const TIMEFRAME_MS = 60_000;

/** Synthetic test data only; not ExpertOption data and not an accuracy benchmark. */
function syntheticRequest(): SignalAnalysisRequest {
  const candles: Candle[] = Array.from({ length: 40 }, (_, index) => {
    const close = 100 + index * 0.2;
    const open = close - 0.1;
    return {
      timestamp: 1_700_000_000_000 + index * TIMEFRAME_MS,
      open,
      high: close + 0.5,
      low: open - 0.5,
      close,
      volume: 100 + index,
    };
  });
  return {
    assetName: "PRIVATE-TEST-ASSET-NAME",
    marketVariant: "normal",
    timeframe: "1m",
    timeframeMs: TIMEFRAME_MS,
    candles,
  };
}

function mockModelResponse(content: unknown, finishReason = "stop") {
  invokeLLMMock.mockResolvedValue({
    choices: [{ message: { role: "assistant", content }, finish_reason: finishReason }],
  });
}

function expectSignalError(operation: Promise<unknown>, code: SignalAnalysisError["code"]) {
  return expect(operation).rejects.toMatchObject({
    name: "SignalAnalysisError",
    code,
  });
}

describe("analyzeMarketSignal (LLM mocked; synthetic candle data only)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    listLLMModelsMock.mockResolvedValue({
      data: [{ id: SIGNAL_MODEL_ID, object: "model", created: 0, owned_by: "openai" }],
    });
  });

  it("accepts a strict BUY result and uses one zero-retry structured call", async () => {
    mockModelResponse(
      JSON.stringify({ decision: "BUY", confidence: 0.81, rationale: "Synthetic trend example." }),
    );

    const result = await analyzeMarketSignal(syntheticRequest());

    expect(result.direction).toBe("BUY");
    expect(result.modelId).toBe(SIGNAL_MODEL_ID);
    expect(result.marketVariant).toBe("normal");
    expect(invokeLLMMock).toHaveBeenCalledTimes(1);
    const args = invokeLLMMock.mock.calls[0][0] as Record<string, unknown>;
    expect(args.max_completion_tokens).toBe(192);
    expect(args.maxRetries).toBe(0);
    expect(args.response_format).toMatchObject({
      type: "json_schema",
      json_schema: { strict: true, schema: { additionalProperties: false } },
    });
    expect(JSON.stringify(args.messages)).not.toContain("PRIVATE-TEST-ASSET-NAME");
    expect(JSON.stringify(args.messages)).not.toContain("1700000000000");
  });

  it("converts NO_SIGNAL into an error and never returns WAIT", async () => {
    mockModelResponse(
      JSON.stringify({ decision: "NO_SIGNAL", confidence: 0.9, rationale: "Evidence conflicts." }),
    );
    await expectSignalError(analyzeMarketSignal(syntheticRequest()), "NO_SIGNAL");
  });

  it("rejects a WAIT response as an invalid schema value", async () => {
    mockModelResponse(
      JSON.stringify({ decision: "WAIT", confidence: 0.9, rationale: "Not an allowed decision." }),
    );
    await expectSignalError(analyzeMarketSignal(syntheticRequest()), "AI_INVALID_RESPONSE");
  });

  it("rejects malformed JSON and truncated content", async () => {
    mockModelResponse("not-json");
    await expectSignalError(analyzeMarketSignal(syntheticRequest()), "AI_INVALID_RESPONSE");

    invokeLLMMock.mockClear();
    mockModelResponse("{\"decision\":\"BUY\"", "length");
    await expectSignalError(analyzeMarketSignal(syntheticRequest()), "AI_INVALID_RESPONSE");
  });

  it("accepts low descriptive confidence but rejects confidence outside the range", async () => {
    mockModelResponse(
      JSON.stringify({ decision: "SELL", confidence: 0.12, rationale: "Weak but reasonable bearish bias." }),
    );
    const result = await analyzeMarketSignal(syntheticRequest());
    expect(result.direction).toBe("SELL");
    expect(result.confidence).toBe(0.12);

    invokeLLMMock.mockClear();
    mockModelResponse(
      JSON.stringify({ decision: "SELL", confidence: 1.4, rationale: "Synthetic test." }),
    );
    await expectSignalError(analyzeMarketSignal(syntheticRequest()), "AI_INVALID_RESPONSE");

    invokeLLMMock.mockClear();
    mockModelResponse(
      JSON.stringify({ decision: "BUY", confidence: -0.01, rationale: "Out of range." }),
    );
    await expectSignalError(analyzeMarketSignal(syntheticRequest()), "AI_INVALID_RESPONSE");
  });

  it("does not call the model when the project model list does not contain it", async () => {
    listLLMModelsMock.mockResolvedValue({ data: [] });
    await expectSignalError(analyzeMarketSignal(syntheticRequest()), "MODEL_NOT_AVAILABLE");
    expect(invokeLLMMock).not.toHaveBeenCalled();
  });

  it("does not call the model for invalid candles", async () => {
    const request = syntheticRequest();
    const invalidCandles: Candle[] = [...request.candles];
    invalidCandles[5] = { ...invalidCandles[5], high: 1 };
    await expectSignalError(
      analyzeMarketSignal({ ...request, candles: invalidCandles }),
      "INVALID_CANDLES",
    );
    expect(invokeLLMMock).not.toHaveBeenCalled();
  });
});
