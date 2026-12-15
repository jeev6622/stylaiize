import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { env } from "@/config/env";
import { AIService, computeRetryDelay } from "@/application/services/ai.service";
import { GeminiProvider } from "@/infrastructure/ai/gemini.provider";
import { AIProviderError } from "@/infrastructure/ai/errors";

const original = {
  GEMINI_API_KEY: env.GEMINI_API_KEY,
  GEMINI_MODEL: env.GEMINI_MODEL,
  GEMINI_FALLBACK_MODEL: env.GEMINI_FALLBACK_MODEL,
  AI_MAX_RETRIES: env.AI_MAX_RETRIES,
  AI_RETRY_BASE_DELAY_MS: env.AI_RETRY_BASE_DELAY_MS,
  AI_RETRY_MAX_DELAY_MS: env.AI_RETRY_MAX_DELAY_MS,
};

const SUCCESS_BODY = {
  candidates: [{ content: { parts: [{ text: "styled" }] } }],
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function errorResponse(status: number, message: string): Response {
  return jsonResponse({ error: { code: status, message, status } }, status);
}

function sseFrame(text: string): string {
  return `data: ${JSON.stringify({
    candidates: [{ content: { parts: [{ text }] } }],
  })}\n\n`;
}

function sseResponse(text: string): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(sseFrame(text)));
      controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      controller.close();
    },
  });
  return new Response(body, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

function sseThenAbort(text: string): Response {
  const encoder = new TextEncoder();
  let step = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (step === 0) {
        step += 1;
        controller.enqueue(encoder.encode(sseFrame(text)));
        return;
      }
      controller.error(new DOMException("aborted", "AbortError"));
    },
  });
  return new Response(body, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

let fetchMock: ReturnType<typeof vi.fn>;
let service: AIService;

beforeEach(() => {
  env.GEMINI_API_KEY = "test-key";
  env.GEMINI_MODEL = "primary";
  env.GEMINI_FALLBACK_MODEL = "";
  env.AI_MAX_RETRIES = 3;
  env.AI_RETRY_BASE_DELAY_MS = 1;
  env.AI_RETRY_MAX_DELAY_MS = 2;
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  service = new AIService(new GeminiProvider());
});

afterEach(() => {
  vi.unstubAllGlobals();
  Object.assign(env, original);
});

const chatInput = { messages: [{ role: "user" as const, content: "hi" }] };

describe("AIService retry", () => {
  it("retries a transient 503 and succeeds", async () => {
    fetchMock
      .mockResolvedValueOnce(errorResponse(503, "high demand"))
      .mockResolvedValueOnce(jsonResponse(SUCCESS_BODY));

    const res = await service.chat(chatInput);

    expect(res.text).toBe("styled");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("stops after the initial request plus AI_MAX_RETRIES on persistent 503", async () => {
    fetchMock.mockResolvedValue(errorResponse(503, "still overloaded"));

    const err = await service.chat(chatInput).catch((e) => e);

    expect(err).toBeInstanceOf(AIProviderError);
    expect(err.kind).toBe("unavailable");
    // 1 initial request + 3 retries
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("retries 429 rate limiting", async () => {
    fetchMock.mockResolvedValue(errorResponse(429, "Resource exhausted"));

    const err = await service.chat(chatInput).catch((e) => e);

    expect(err).toMatchObject({ kind: "rate_limited", retryable: true });
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("does not retry a 401 auth failure", async () => {
    fetchMock.mockResolvedValue(errorResponse(401, "API key not valid"));

    const err = await service.chat(chatInput).catch((e) => e);

    expect(err).toMatchObject({ kind: "auth", retryable: false });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("honours AI_MAX_RETRIES=0 (no retries)", async () => {
    env.AI_MAX_RETRIES = 0;
    fetchMock.mockResolvedValue(errorResponse(503, "overloaded"));

    await service.chat(chatInput).catch(() => undefined);

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("uses the fallback model before giving up", async () => {
    env.GEMINI_FALLBACK_MODEL = "secondary";
    fetchMock.mockImplementation((url: string) =>
      String(url).includes("/primary:")
        ? Promise.resolve(errorResponse(503, "high demand"))
        : Promise.resolve(jsonResponse(SUCCESS_BODY)),
    );

    const res = await service.chat(chatInput);

    expect(res.text).toBe("styled");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not retry after the client has aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    fetchMock.mockResolvedValue(errorResponse(503, "overloaded"));

    await service.chat({ ...chatInput, signal: controller.signal }).catch(() => undefined);

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("AIService chatStream retry", () => {
  it("retries before the first token when the stream fails transiently", async () => {
    fetchMock
      .mockResolvedValueOnce(errorResponse(503, "busy"))
      .mockResolvedValueOnce(sseResponse("Hello"));

    const chunks: string[] = [];
    for await (const chunk of service.chatStream(chatInput)) {
      chunks.push(chunk.delta);
    }

    expect(chunks.join("")).toBe("Hello");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not retry after a token was already emitted", async () => {
    fetchMock.mockResolvedValue(sseThenAbort("Hi"));

    const chunks: string[] = [];
    let caught: unknown = null;
    try {
      for await (const chunk of service.chatStream(chatInput)) {
        chunks.push(chunk.delta);
      }
    } catch (err) {
      caught = err;
    }

    expect(chunks).toEqual(["Hi"]);
    expect(caught).toBeInstanceOf(AIProviderError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("fails instead of reporting success when a stream yields no text", async () => {
    fetchMock.mockResolvedValue(sseResponse(""));

    const caught = await (async () => {
      try {
        for await (const chunk of service.chatStream(chatInput)) {
          expect(chunk.delta).toBe("");
        }
      } catch (err) {
        return err;
      }
    })();

    expect(caught).toMatchObject({
      kind: "empty_response",
      code: "AI_EMPTY_RESPONSE",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("AIService structured output repair", () => {
  const prompt = {
    task: "build_your_look" as const,
    instruction: "x",
    outputSchema: { count: "number" },
  };
  const schema = z.object({ count: z.number() });

  function serviceWithChat(chat: ReturnType<typeof vi.fn>) {
    return new AIService({
      name: "mock",
      isConfigured: true,
      description: "test",
      chat,
      async *stream() {
        yield "";
      },
    });
  }

  it("repairs a schema failure with exactly one extra call", async () => {
    const chat = vi
      .fn()
      .mockResolvedValueOnce({ text: '{"count":"not-a-number"}' })
      .mockResolvedValueOnce({ text: '{"count":42}' });

    const result = await serviceWithChat(chat).generateJson(prompt, schema);

    expect(result).toEqual({ count: 42 });
    expect(chat).toHaveBeenCalledTimes(2);

    const repairRequest = chat.mock.calls[1][0];
    expect(repairRequest.messages.at(-2)).toMatchObject({
      role: "assistant",
      content: '{"count":"not-a-number"}',
    });
    expect(repairRequest.messages.at(-1)?.role).toBe("user");
    expect(repairRequest.messages.at(-1)?.content).toContain("count");
  });

  it("fails after one repair attempt without leaking raw Zod text", async () => {
    const chat = vi.fn().mockResolvedValue({ text: '{"count":"not-a-number"}' });

    const err = await serviceWithChat(chat)
      .generateJson(prompt, schema)
      .catch((e) => e);

    expect(chat).toHaveBeenCalledTimes(2);
    expect(err).toBeInstanceOf(AIProviderError);
    expect(err.message).toBe(
      "Our AI stylist returned a response we could not process. Please try again.",
    );
    expect(err.message).not.toContain("count");
    expect(err.detail).toContain("count");
  });
});

describe("computeRetryDelay", () => {
  it("grows exponentially and stays within the jitter window", () => {
    env.AI_RETRY_BASE_DELAY_MS = 1000;
    env.AI_RETRY_MAX_DELAY_MS = 8000;

    const first = computeRetryDelay(0);
    const second = computeRetryDelay(1);
    const third = computeRetryDelay(2);

    // ~1s, 2s, 4s with ±25% jitter.
    expect(first).toBeGreaterThanOrEqual(750);
    expect(first).toBeLessThanOrEqual(1250);
    expect(second).toBeGreaterThanOrEqual(1500);
    expect(second).toBeLessThanOrEqual(2500);
    expect(third).toBeGreaterThanOrEqual(3000);
    expect(third).toBeLessThanOrEqual(5000);
  });

  it("respects a longer provider Retry-After value", () => {
    env.AI_RETRY_BASE_DELAY_MS = 1000;
    env.AI_RETRY_MAX_DELAY_MS = 8000;

    const delay = computeRetryDelay(0, 5000);

    expect(delay).toBeGreaterThanOrEqual(3750);
    expect(delay).toBeLessThanOrEqual(6250);
  });
});
