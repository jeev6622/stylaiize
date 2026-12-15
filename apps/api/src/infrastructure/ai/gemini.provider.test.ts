import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "@/config/env";
import { GeminiProvider } from "@/infrastructure/ai/gemini.provider";
import {
  AIProviderError,
  AINotConfiguredError,
  AIConfigurationError,
} from "@/infrastructure/ai/errors";

const original = {
  GEMINI_API_KEY: env.GEMINI_API_KEY,
  GEMINI_MODEL: env.GEMINI_MODEL,
  GEMINI_FALLBACK_MODEL: env.GEMINI_FALLBACK_MODEL,
  AI_MAX_RETRIES: env.AI_MAX_RETRIES,
  AI_RETRY_BASE_DELAY_MS: env.AI_RETRY_BASE_DELAY_MS,
  AI_RETRY_MAX_DELAY_MS: env.AI_RETRY_MAX_DELAY_MS,
  AI_REQUEST_TIMEOUT_MS: env.AI_REQUEST_TIMEOUT_MS,
  AI_STREAM_IDLE_TIMEOUT_MS: env.AI_STREAM_IDLE_TIMEOUT_MS,
  AI_STREAM_MAX_DURATION_MS: env.AI_STREAM_MAX_DURATION_MS,
};

const SUCCESS_BODY = {
  candidates: [{ content: { parts: [{ text: "hello" }] } }],
  usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 2 },
};

function jsonResponse(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

function errorResponse(
  status: number,
  message: string,
  headers: Record<string, string> = {},
): Response {
  return jsonResponse({ error: { code: status, message, status } }, status, headers);
}

function geminiSse(text = "", finishReason?: string): string {
  return `data: ${JSON.stringify({
    candidates: [
      {
        content: { parts: text ? [{ text }] : [] },
        ...(finishReason ? { finishReason } : {}),
      },
    ],
  })}\n\n`;
}

function sseResponse(frames: string[]): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const frame of frames) controller.enqueue(encoder.encode(frame));
      controller.close();
    },
  });
  return new Response(body, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

function delayedSseResponse(frames: string[], delayMs: number): Response {
  const encoder = new TextEncoder();
  let index = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (index >= frames.length) {
        controller.close();
        return;
      }
      const frame = frames[index++];
      return new Promise<void>((resolve) => {
        setTimeout(() => {
          controller.enqueue(encoder.encode(frame));
          resolve();
        }, delayMs);
      });
    },
  });
  return new Response(body, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

async function collect(stream: AsyncGenerator<string>): Promise<string> {
  let text = "";
  for await (const chunk of stream) text += chunk;
  return text;
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  env.GEMINI_API_KEY = "test-key";
  env.GEMINI_MODEL = "primary";
  env.GEMINI_FALLBACK_MODEL = "";
  env.AI_MAX_RETRIES = 3;
  env.AI_RETRY_BASE_DELAY_MS = 1;
  env.AI_RETRY_MAX_DELAY_MS = 2;
  env.AI_REQUEST_TIMEOUT_MS = 1_000;
  env.AI_STREAM_IDLE_TIMEOUT_MS = 1_000;
  env.AI_STREAM_MAX_DURATION_MS = 10_000;
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  Object.assign(env, original);
});

const request = { messages: [{ role: "user" as const, content: "hi" }] };

describe("GeminiProvider.chat", () => {
  it("returns the model text on a successful response", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(SUCCESS_BODY));

    const res = await new GeminiProvider().chat(request);

    expect(res.text).toBe("hello");
    expect(res.usage).toEqual({ inputTokens: 3, outputTokens: 2 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain("/primary:generateContent");
  });

  it("classifies HTTP 503 as a retryable availability error", async () => {
    fetchMock.mockResolvedValueOnce(
      errorResponse(
        503,
        "This model is currently experiencing high demand. Spikes in demand are usually temporary.",
      ),
    );

    const err = await new GeminiProvider().chat(request).catch((e) => e);

    expect(err).toBeInstanceOf(AIProviderError);
    expect(err).toMatchObject({
      kind: "unavailable",
      retryable: true,
      upstreamStatus: 503,
      code: "AI_UNAVAILABLE",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("classifies 429, parses Retry-After, and marks it retryable", async () => {
    fetchMock.mockResolvedValueOnce(
      errorResponse(429, "Resource exhausted", { "retry-after": "2" }),
    );

    const err = await new GeminiProvider().chat(request).catch((e) => e);

    expect(err).toMatchObject({
      kind: "rate_limited",
      retryable: true,
      upstreamStatus: 429,
      retryAfterMs: 2000,
      code: "AI_RATE_LIMITED",
    });
  });

  it("does not retry a 401 invalid API key", async () => {
    fetchMock.mockResolvedValueOnce(
      errorResponse(401, "API key not valid. Please pass a valid API key."),
    );

    const err = await new GeminiProvider().chat(request).catch((e) => e);

    expect(err).toMatchObject({
      kind: "auth",
      retryable: false,
      code: "AI_AUTH_ERROR",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not retry a 400 bad request", async () => {
    fetchMock.mockResolvedValueOnce(errorResponse(400, "Invalid argument"));

    const err = await new GeminiProvider().chat(request).catch((e) => e);

    expect(err).toMatchObject({
      kind: "invalid_request",
      retryable: false,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("reports an unknown model as a non-retryable model error", async () => {
    fetchMock.mockResolvedValueOnce(
      errorResponse(404, "models/unknown is not found for API version v1beta"),
    );

    const err = await new GeminiProvider().chat(request).catch((e) => e);

    expect(err).toMatchObject({
      kind: "invalid_model",
      retryable: false,
      code: "AI_MODEL_ERROR",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("falls back to the secondary model when the primary is unavailable", async () => {
    env.GEMINI_FALLBACK_MODEL = "secondary";
    fetchMock.mockImplementation((url: string) =>
      String(url).includes("/primary:")
        ? Promise.resolve(errorResponse(503, "high demand"))
        : Promise.resolve(jsonResponse(SUCCESS_BODY)),
    );

    const res = await new GeminiProvider().chat(request);

    expect(res.text).toBe("hello");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[1][0])).toContain("/secondary:generateContent");
  });

  it("throws when both primary and fallback models fail", async () => {
    env.GEMINI_FALLBACK_MODEL = "secondary";
    fetchMock.mockResolvedValue(errorResponse(503, "high demand"));

    const err = await new GeminiProvider().chat(request).catch((e) => e);

    expect(err).toMatchObject({ kind: "unavailable", retryable: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("maps an aborted request to a retryable timeout", async () => {
    fetchMock.mockRejectedValue(new DOMException("aborted", "AbortError"));

    const err = await new GeminiProvider().chat(request).catch((e) => e);

    expect(err).toMatchObject({
      kind: "timeout",
      retryable: true,
      code: "AI_TIMEOUT",
    });
  });

  it("maps a network failure to a retryable network error", async () => {
    fetchMock.mockRejectedValue(new TypeError("fetch failed"));

    const err = await new GeminiProvider().chat(request).catch((e) => e);

    expect(err).toMatchObject({
      kind: "network",
      retryable: true,
      code: "AI_NETWORK_ERROR",
    });
  });

  it("throws AINotConfiguredError without calling the API when the key is missing", async () => {
    env.GEMINI_API_KEY = "";

    await expect(new GeminiProvider().chat(request)).rejects.toBeInstanceOf(
      AINotConfiguredError,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("throws a clear configuration error for an invalid (empty) model", async () => {
    env.GEMINI_MODEL = "  ";
    env.GEMINI_FALLBACK_MODEL = "";

    await expect(new GeminiProvider().chat(request)).rejects.toBeInstanceOf(
      AIConfigurationError,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("authenticates with x-goog-api-key, trims the key, and never sends Authorization", async () => {
    env.GEMINI_API_KEY = "  test-key\n";
    fetchMock.mockResolvedValueOnce(jsonResponse(SUCCESS_BODY));

    await new GeminiProvider().chat(request);

    const init = fetchMock.mock.calls[0][1] as RequestInit;
    const headers = new Headers(init.headers);
    expect(headers.get("x-goog-api-key")).toBe("test-key");
    expect(headers.has("authorization")).toBe(false);
  });

  it.each([
    ["OAuth access token", "ya29.some-access-token"],
    ["OAuth refresh token", "1//some-refresh-token"],
    ["JWT", "eyJhbGciOiJub25lIn0.payload.signature"],
  ])("rejects a %s in GEMINI_API_KEY before calling the API", async (_label, key) => {
    env.GEMINI_API_KEY = key;

    await expect(new GeminiProvider().chat(request)).rejects.toBeInstanceOf(
      AIConfigurationError,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects OAuth credentials for streaming too", async () => {
    env.GEMINI_API_KEY = "ya29.some-access-token";

    await expect(new GeminiProvider().stream(request).next()).rejects.toBeInstanceOf(
      AIConfigurationError,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("treats an empty completion as a failure and tries the fallback", async () => {
    env.GEMINI_FALLBACK_MODEL = "secondary";
    fetchMock.mockImplementation((url: string) =>
      String(url).includes("/primary:")
        ? Promise.resolve(jsonResponse({ candidates: [] }))
        : Promise.resolve(jsonResponse(SUCCESS_BODY)),
    );

    const res = await new GeminiProvider().chat(request);

    expect(res.text).toBe("hello");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[1][0])).toContain("/secondary:generateContent");
  });

  it("returns a safe empty-response error when no fallback succeeds", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ candidates: [] }));

    const err = await new GeminiProvider().chat(request).catch((e) => e);

    expect(err).toMatchObject({
      kind: "empty_response",
      retryable: false,
      code: "AI_EMPTY_RESPONSE",
    });
  });

  it("does not fall back around a safety refusal", async () => {
    env.GEMINI_FALLBACK_MODEL = "secondary";
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ candidates: [{ finishReason: "SAFETY" }] }),
    );

    const err = await new GeminiProvider().chat(request).catch((e) => e);

    expect(err).toMatchObject({
      kind: "content_blocked",
      retryable: false,
      code: "AI_CONTENT_BLOCKED",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("GeminiProvider.stream", () => {
  it("keeps a healthy stream alive past the non-stream request timeout", async () => {
    env.AI_REQUEST_TIMEOUT_MS = 5;
    env.AI_STREAM_IDLE_TIMEOUT_MS = 500;
    env.AI_STREAM_MAX_DURATION_MS = 5_000;
    fetchMock.mockResolvedValueOnce(
      delayedSseResponse([geminiSse("A"), geminiSse("B")], 20),
    );

    const text = await collect(new GeminiProvider().stream(request));

    expect(text).toBe("AB");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("fails a stream that stays silent past the idle timeout", async () => {
    env.AI_STREAM_IDLE_TIMEOUT_MS = 10;
    const body = new ReadableStream<Uint8Array>({ start() {} });
    fetchMock.mockResolvedValueOnce(
      new Response(body, {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      }),
    );

    const err = await collect(new GeminiProvider().stream(request)).catch((e) => e);

    expect(err).toMatchObject({ kind: "timeout", code: "AI_TIMEOUT" });
  });

  it("falls back when the primary stream produces no text", async () => {
    env.GEMINI_FALLBACK_MODEL = "secondary";
    fetchMock.mockImplementation((url: string) =>
      String(url).includes("/primary:")
        ? Promise.resolve(sseResponse([geminiSse("")]))
        : Promise.resolve(sseResponse([geminiSse("Hello")])),
    );

    const text = await collect(new GeminiProvider().stream(request));

    expect(text).toBe("Hello");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("keeps partial text and fails when the stream is safety-blocked", async () => {
    env.GEMINI_FALLBACK_MODEL = "secondary";
    fetchMock.mockResolvedValueOnce(
      sseResponse([geminiSse("partial "), geminiSse("", "SAFETY")]),
    );

    let text = "";
    let caught: unknown = null;
    try {
      for await (const chunk of new GeminiProvider().stream(request)) text += chunk;
    } catch (err) {
      caught = err;
    }

    expect(text).toBe("partial ");
    expect(caught).toMatchObject({
      kind: "content_blocked",
      code: "AI_CONTENT_BLOCKED",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("aborts the upstream request when the caller's signal aborts", async () => {
    let upstreamSignal: AbortSignal | undefined;
    fetchMock.mockImplementation((_url: string, init: RequestInit) => {
      upstreamSignal = init.signal ?? undefined;
      return new Promise<Response>((_resolve, reject) => {
        upstreamSignal?.addEventListener(
          "abort",
          () => reject(new DOMException("aborted", "AbortError")),
          { once: true },
        );
      });
    });

    const controller = new AbortController();
    const pending = new GeminiProvider()
      .stream({ ...request, signal: controller.signal })
      .next();
    controller.abort();

    const err = await pending.catch((e) => e);

    expect(upstreamSignal?.aborted).toBe(true);
    expect(err).toMatchObject({ kind: "timeout", code: "AI_TIMEOUT" });
  });
});
