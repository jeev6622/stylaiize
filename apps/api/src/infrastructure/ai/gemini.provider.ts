import { env } from "@/config/env";
import { logWarn } from "@/utils/logger";
import {
  extractJson,
  parseSseData,
  aiRequestTimeoutMs,
  aiStreamIdleTimeoutMs,
  aiStreamMaxDurationMs,
  linkAbortSignal,
} from "./http";
import {
  AIProviderError,
  AINotConfiguredError,
  AIConfigurationError,
  providerErrorFromResponse,
  providerNetworkError,
  isFallbackEligibleError,
  aiEmptyResponseError,
  aiContentBlockedError,
} from "./errors";
import type { AIProviderPort, AIRequest, AIResponse } from "./provider.interface";

interface GeminiContentPart {
  text?: string;
  inlineData?: { mimeType: string; data: string };
}

interface GeminiContents {
  role: "user" | "model";
  parts: GeminiContentPart[];
}

const BASE_URL = "https://generativelanguage.googleapis.com/v1beta/models";

/**
 * Finish reasons that mean the model refused or was stopped for policy
 * reasons. These must not be reported as a normal completion.
 */
const BLOCKING_FINISH_REASONS = new Set([
  "SAFETY",
  "RECITATION",
  "BLOCKLIST",
  "PROHIBITED_CONTENT",
  "SPII",
  "IMAGE_SAFETY",
  "LANGUAGE",
]);

function isBlockingFinishReason(reason?: string): boolean {
  return Boolean(reason && BLOCKING_FINISH_REASONS.has(reason.toUpperCase()));
}

/**
 * Google Gemini provider (default primary AI).
 * Implements the REST generateContent API so no SDK is required.
 *
 * Retries are handled by the AI service. This provider is responsible for two
 * things: turning HTTP responses into classified `AIProviderError`s, and
 * trying the optional fallback model when the primary model is unavailable.
 */
export class GeminiProvider implements AIProviderPort {
  readonly name = "gemini" as const;
  readonly description = "Google Gemini (multimodal)";

  get isConfigured(): boolean {
    // Read the parsed env at call time so key rotation and tests work without
    // a module reload.
    return this.apiKey().length > 0;
  }

  /** The API key, trimmed at use time (tests and rotations bypass the schema). */
  private apiKey(): string {
    return env.GEMINI_API_KEY.trim();
  }

  /**
   * Gemini's native REST API authenticates with an API key in `x-goog-api-key`.
   * OAuth access tokens, refresh tokens and JWTs are an unsupported credential
   * type there and come back as a cryptic 401 ACCESS_TOKEN_TYPE_UNSUPPORTED.
   * Reject those shapes up front as a clear configuration error. The value is
   * never logged.
   */
  private assertApiKeyCredential(): void {
    const key = this.apiKey();
    const isOAuthOrJwt =
      key.startsWith("ya29.") || key.startsWith("1//") || key.startsWith("eyJ");
    if (!isOAuthOrJwt) return;
    logWarn(
      "GEMINI_API_KEY looks like an OAuth/JWT credential, not a Gemini API key; " +
        "refusing to send it. Use an AI Studio API key (AIza... or AQ....).",
    );
    throw new AIConfigurationError();
  }

  /**
   * Ordered, de-duplicated list of models to try: primary first, then the
   * optional fallback. Throws a clear configuration error when both are blank.
   */
  private modelCandidates(): string[] {
    const models = [env.GEMINI_MODEL, env.GEMINI_FALLBACK_MODEL]
      .map((m) => m.trim())
      .filter((m) => m.length > 0);
    const unique = [...new Set(models)];
    if (unique.length === 0) {
      throw new AIConfigurationError();
    }
    return unique;
  }

  /**
   * Shared request construction. Images are attached only to the newest user
   * turn — sending them with every history entry would resend the same pixels
   * once per message.
   */
  private buildRequest(
    req: AIRequest,
    method: "generateContent" | "streamGenerateContent",
    model: string,
  ): { url: string; body: Record<string, unknown>; contents: GeminiContents[] } {
    const url = `${BASE_URL}/${model}:${method}`;

    const nonSystem = req.messages.filter((m) => m.role !== "system");
    const imageTargetIndex = nonSystem.reduce(
      (acc, m, i) => (m.role === "user" ? i : acc),
      nonSystem.length - 1,
    );

    const contents: GeminiContents[] = nonSystem.map((m, i) => {
      const parts: GeminiContentPart[] = [{ text: m.content }];
      if (i === imageTargetIndex) {
        for (const img of req.images ?? []) {
          parts.push({ inlineData: { mimeType: img.mimeType, data: img.data } });
        }
      }
      return { role: m.role === "assistant" ? "model" : "user", parts };
    });

    const systemInstruction = req.messages
      .filter((m) => m.role === "system")
      .map((m) => m.content)
      .join("\n");

    const generationConfig: Record<string, unknown> = {
      temperature: req.temperature ?? 0.7,
      maxOutputTokens: req.maxOutputTokens ?? 2048,
    };
    if (req.json) generationConfig.responseMimeType = "application/json";

    const body: Record<string, unknown> = { contents, generationConfig };
    if (systemInstruction) body.systemInstruction = { parts: [{ text: systemInstruction }] };

    return { url, body, contents };
  }

  async chat(req: AIRequest): Promise<AIResponse> {
    // Guard before building the request: without a key Gemini answers 400/403,
    // which would surface as a misleading provider error.
    if (!this.isConfigured) throw new AINotConfiguredError(this.name);
    this.assertApiKeyCredential();

    const models = this.modelCandidates();
    let lastError: unknown;

    for (let i = 0; i < models.length; i++) {
      try {
        return await this.requestChat(models[i], req);
      } catch (err) {
        lastError = err;
        const hasFallback = i < models.length - 1;
        if (!hasFallback || !isFallbackEligibleError(err)) throw err;
        logWarn("Gemini model unavailable; trying fallback model", {
          primaryModel: models[i],
          fallbackModel: models[i + 1],
          upstreamStatus: err instanceof AIProviderError ? err.upstreamStatus : undefined,
          reason: err instanceof AIProviderError ? err.detail : String(err),
        });
      }
    }

    throw lastError;
  }

  private async requestChat(model: string, req: AIRequest): Promise<AIResponse> {
    const { url, body, contents } = this.buildRequest(req, "generateContent", model);

    // Gemini rejects a request with an empty `contents` array.
    if (contents.length === 0) {
      throw new AIProviderError("gemini", {
        kind: "invalid_request",
        retryable: false,
        detail: "Request contained no user or model messages.",
      });
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), aiRequestTimeoutMs());
    const detachSignal = linkAbortSignal(controller, req.signal);
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": this.apiKey(),
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      if (!res.ok) {
        const detail = await res.text().catch(() => "");
        throw providerErrorFromResponse(
          "gemini",
          res.status,
          detail.slice(0, 500),
          res.headers.get("retry-after"),
        );
      }
      const json = (await res.json()) as {
        candidates?: Array<{
          content?: { parts?: Array<{ text?: string }> };
          finishReason?: string;
        }>;
        usageMetadata?: {
          promptTokenCount?: number;
          candidatesTokenCount?: number;
        };
      };
      const candidate = json.candidates?.[0];
      // A policy stop is a failure even if the provider also returned text.
      if (isBlockingFinishReason(candidate?.finishReason)) {
        throw aiContentBlockedError("gemini", candidate?.finishReason);
      }
      const text = candidate?.content?.parts?.map((p) => p.text ?? "").join("") ?? "";
      if (!text.trim()) throw aiEmptyResponseError("gemini");
      return {
        text,
        usage: {
          inputTokens: json.usageMetadata?.promptTokenCount ?? 0,
          outputTokens: json.usageMetadata?.candidatesTokenCount ?? 0,
        },
        raw: json,
      };
    } catch (err) {
      if (err instanceof AIProviderError) throw err;
      throw providerNetworkError("gemini", err, `chat (${model})`);
    } finally {
      clearTimeout(timeout);
      detachSignal();
    }
  }

  /** True streaming via `:streamGenerateContent?alt=sse` with model fallback. */
  async *stream(req: AIRequest): AsyncGenerator<string, void, unknown> {
    if (!this.isConfigured) throw new AINotConfiguredError(this.name);
    this.assertApiKeyCredential();

    const models = this.modelCandidates();
    let lastError: unknown;

    for (let i = 0; i < models.length; i++) {
      let emitted = false;
      try {
        for await (const delta of this.requestStream(models[i], req)) {
          emitted = true;
          yield delta;
        }
        return;
      } catch (err) {
        lastError = err;
        const hasFallback = i < models.length - 1;
        // Once output has reached the client we cannot replay the request
        // without duplicating text, so never fall back after emitting.
        if (emitted || !hasFallback || !isFallbackEligibleError(err)) {
          throw err;
        }
        logWarn("Gemini stream unavailable before output; trying fallback model", {
          primaryModel: models[i],
          fallbackModel: models[i + 1],
          upstreamStatus: err instanceof AIProviderError ? err.upstreamStatus : undefined,
          reason: err instanceof AIProviderError ? err.detail : String(err),
        });
      }
    }

    throw lastError;
  }

  private async *requestStream(
    model: string,
    req: AIRequest,
  ): AsyncGenerator<string, void, unknown> {
    const { url, body, contents } = this.buildRequest(req, "streamGenerateContent", model);
    if (contents.length === 0) {
      throw new AIProviderError("gemini", {
        kind: "invalid_request",
        retryable: false,
        detail: "Request contained no user or model messages.",
      });
    }

    const controller = new AbortController();
    // Idle timeouts are enforced per chunk by parseSseData; this timer is only
    // the absolute maximum duration for the whole stream.
    const timeout = setTimeout(() => controller.abort(), aiStreamMaxDurationMs());
    const detachSignal = linkAbortSignal(controller, req.signal);
    const streamUrl = `${url}?alt=sse`;
    let completed = false;
    let produced = false;

    try {
      let res: Response;
      try {
        res = await fetch(streamUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "text/event-stream",
            "x-goog-api-key": this.apiKey(),
          },
          body: JSON.stringify(body),
          signal: controller.signal,
        });
      } catch (err) {
        if (err instanceof AIProviderError) throw err;
        throw providerNetworkError("gemini", err, `stream connect (${model})`);
      }

      if (!res.ok) {
        const detail = await res.text().catch(() => "");
        throw providerErrorFromResponse(
          "gemini",
          res.status,
          detail.slice(0, 500),
          res.headers.get("retry-after"),
        );
      }
      if (!res.body) {
        throw new AIProviderError("gemini", {
          kind: "provider",
          retryable: true,
          detail: "Streaming response had no body.",
        });
      }

      try {
        for await (const payload of parseSseData(res.body, aiStreamIdleTimeoutMs())) {
          let frame: {
            candidates?: Array<{
              content?: { parts?: Array<{ text?: string }> };
              finishReason?: string;
            }>;
            error?: { message?: string; status?: string };
          };
          try {
            frame = JSON.parse(payload) as typeof frame;
          } catch {
            continue;
          }
          if (frame.error?.message) {
            throw new AIProviderError("gemini", {
              kind: "provider",
              retryable: false,
              detail: frame.error.message,
            });
          }
          const candidate = frame.candidates?.[0];
          const text = candidate?.content?.parts?.map((p) => p.text ?? "").join("");
          if (text) {
            produced = true;
            yield text;
          }
          // Emit any text above first, then fail the stream so the controller
          // can persist the partial reply and tell the client it was stopped.
          if (isBlockingFinishReason(candidate?.finishReason)) {
            throw aiContentBlockedError("gemini", candidate?.finishReason);
          }
        }
        if (!produced) throw aiEmptyResponseError("gemini");
        completed = true;
      } catch (err) {
        if (err instanceof AIProviderError) throw err;
        throw providerNetworkError("gemini", err, `stream (${model})`);
      }
    } finally {
      clearTimeout(timeout);
      detachSignal();
      if (!completed) controller.abort();
    }
  }
}

export { extractJson };
