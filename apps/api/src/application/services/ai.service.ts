/**
 * AI orchestration service (application layer).
 * Business logic lives here and stays completely provider-agnostic.
 * Swap providers via infrastructure/ai/factory.ts only.
 */
import {
  AI_SYSTEM_CONTEXT,
  type AIChatMessage,
  type AIImagePart,
  type AIProviderPort,
  type AIRequest,
  type AITask,
} from "@/infrastructure/ai/provider.interface";
import { resolveAIProvider, aiProviderStatus, describeProvider } from "@/infrastructure/ai/factory";
import { AIProviderError, aiEmptyResponseError } from "@/infrastructure/ai/errors";
import { extractJson } from "@/infrastructure/ai/http";
import { logError, logWarn } from "@/utils/logger";
import { env } from "@/config/env";
import type { ZodType, ZodTypeDef } from "zod";

export interface ChatInput {
  messages: AIChatMessage[];
  images?: AIImagePart[];
  /** Aborted when the HTTP client disconnects. */
  signal?: AbortSignal;
}

export interface StructuredPrompt {
  task: AITask;
  instruction: string;
  /** Human-readable context the model should reason about. */
  context?: string;
  /** A JSON template/schema the model must follow. */
  outputSchema: Record<string, unknown>;
  images?: AIImagePart[];
}

/**
 * Retry budget for transient provider failures (429/5xx/network/timeout).
 * The provider layer classifies failures; this layer decides whether to retry.
 */
function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Request aborted", "AbortError"));
      return;
    }
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    };
    const onAbort = () => {
      cleanup();
      reject(new DOMException("Request aborted", "AbortError"));
    };
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** True for failures worth retrying: rate limits, upstream 5xx, timeouts, network. */
function isTransient(err: unknown): boolean {
  return err instanceof AIProviderError && err.retryable;
}

/**
 * Exponential backoff with jitter, capped by `AI_RETRY_MAX_DELAY_MS`.
 * `attempt` is zero-based after the initial request: 1s, 2s, 4s, ... with
 * ±25% jitter. A provider-supplied Retry-After always wins when it is longer.
 */
export function computeRetryDelay(attempt: number, retryAfterMs?: number): number {
  const exponential = Math.min(
    env.AI_RETRY_MAX_DELAY_MS,
    env.AI_RETRY_BASE_DELAY_MS * 2 ** attempt,
  );
  const base =
    retryAfterMs !== undefined && retryAfterMs > exponential
      ? retryAfterMs
      : exponential;
  const spread = base * 0.25;
  return Math.max(0, Math.round(base - spread + Math.random() * spread * 2));
}

function retryDiagnostics(err: unknown): {
  reason: string;
  upstreamStatus?: number;
} {
  if (err instanceof AIProviderError) {
    return { reason: err.detail, upstreamStatus: err.upstreamStatus };
  }
  return { reason: err instanceof Error ? err.message : String(err) };
}

/**
 * Runs `attempt` and retries transient provider failures with exponential
 * backoff and jitter. Auth/validation failures surface immediately — retrying
 * them never helps. Total attempts = initial request + `AI_MAX_RETRIES` (3).
 */
async function withRetry<T>(
  attempt: () => Promise<T>,
  label: string,
  signal?: AbortSignal,
): Promise<T> {
  for (let retries = 0; ; retries++) {
    try {
      return await attempt();
    } catch (err) {
      // A disconnected client must not keep retrying upstream work.
      if (signal?.aborted) throw err;
      if (!isTransient(err) || retries >= env.AI_MAX_RETRIES) {
        if (isTransient(err)) {
          logError("AI request failed after exhausting retries", {
            label,
            attempts: retries + 1,
            ...retryDiagnostics(err),
          });
        }
        throw err;
      }
      const delayMs = computeRetryDelay(
        retries,
        err instanceof AIProviderError ? err.retryAfterMs : undefined,
      );
      logWarn("AI request failed; retrying", {
        label,
        attempt: retries + 1,
        maxRetries: env.AI_MAX_RETRIES,
        delayMs,
        ...retryDiagnostics(err),
      });
      await delay(delayMs, signal);
    }
  }
}

export class AIService {
  /**
   * The provider is resolved lazily on first use. If no AI provider has usable
   * credentials the app must still boot (auth, wardrobe, health, ...), and only
   * the AI-backed endpoints fail with a clear AI_NOT_CONFIGURED error.
   */
  private cachedProvider: AIProviderPort | null = null;

  constructor(private readonly override?: AIProviderPort) {}

  private provider(): AIProviderPort {
    if (this.override) return this.override;
    if (!this.cachedProvider) this.cachedProvider = resolveAIProvider();
    return this.cachedProvider;
  }

  get activeProvider(): AIProviderPort {
    return this.provider();
  }

  /** Free-form stylist conversation with optional image context. */
  async chat(input: ChatInput): Promise<{ text: string; imagesAnalyzed: number }> {
    const messages: AIChatMessage[] = [
      { role: "system", content: AI_SYSTEM_CONTEXT },
      ...input.messages,
    ];
    const provider = this.provider();
    const res = await withRetry(
      () =>
        provider.chat({
          task: "chat",
          messages,
          images: input.images,
          temperature: 0.7,
          signal: input.signal,
        }),
      "chat",
      input.signal,
    );
    const text = res.text.trim();
    if (!text) throw aiEmptyResponseError(provider.name);
    return { text, imagesAnalyzed: input.images?.length ?? 0 };
  }

  /**
   * Streams a stylist reply token-by-token. Retries only happen before the
   * first token is emitted: once the client has seen output, replaying a failed
   * request would duplicate text in the UI.
   */
  async *chatStream(
    input: ChatInput,
  ): AsyncGenerator<{ delta: string; fullText: string }, void, unknown> {
    const messages: AIChatMessage[] = [
      { role: "system", content: AI_SYSTEM_CONTEXT },
      ...input.messages,
    ];
    const provider = this.provider();
    const request: AIRequest = {
      task: "chat",
      messages,
      images: input.images,
      temperature: 0.7,
      signal: input.signal,
    };

    let emitted = false;
    let fullText = "";

    for (let retries = 0; ; retries++) {
      try {
        for await (const delta of provider.stream(request)) {
          emitted = true;
          fullText += delta;
          yield { delta, fullText };
        }
        if (!emitted) throw aiEmptyResponseError(provider.name);
        return;
      } catch (err) {
        // A disconnected client must not keep retrying upstream work.
        if (input.signal?.aborted) throw err;
        // Once the client has seen output, replaying a failed request would
        // duplicate text in the UI, so only retry before the first token.
        if (emitted || !isTransient(err) || retries >= env.AI_MAX_RETRIES) {
          if (!emitted && isTransient(err)) {
            logError("AI chat stream failed after exhausting retries", {
              attempts: retries + 1,
              ...retryDiagnostics(err),
            });
          }
          throw err;
        }
        const delayMs = computeRetryDelay(
          retries,
          err instanceof AIProviderError ? err.retryAfterMs : undefined,
        );
        logWarn("AI chat stream failed before any output, retrying", {
          attempt: retries + 1,
          maxRetries: env.AI_MAX_RETRIES,
          delayMs,
          ...retryDiagnostics(err),
        });
        await delay(delayMs, input.signal);
      }
    }
  }

  /**
   * Ask the model to produce strict JSON following `outputSchema`.
   * Used by every structured feature (event detection, outfit plans, ...).
   * When a Zod schema is provided, the parsed JSON is validated against it.
   */
  async generateJson<T>(
    prompt: StructuredPrompt,
    schema?: ZodType<T, ZodTypeDef, unknown>,
  ): Promise<T> {
    const schemaText = JSON.stringify(prompt.outputSchema, null, 2);
    const instruction = [
      prompt.instruction,
      prompt.context ? `\n\nContext:\n${prompt.context}` : "",
      `\n\nOutput ONLY a single valid JSON object matching this schema:\n${schemaText}`,
      "\nDo not include markdown fences, comments, or extra text.",
    ].join("");

    const baseMessages: AIChatMessage[] = [
      { role: "system", content: AI_SYSTEM_CONTEXT },
      { role: "user", content: instruction },
    ];

    const request: AIRequest = {
      task: prompt.task,
      messages: baseMessages,
      images: prompt.images,
      temperature: 0.4,
      maxOutputTokens: 4096,
      json: true,
    };

    const provider = this.provider();

    if (!schema) {
      const res = await withRetry(() => provider.chat(request), `task:${prompt.task}`);
      const parsed = extractJson(res.text) as T;
      if (Object.keys(parsed ?? {}).length === 0) {
        logError("AI returned non-JSON output for structured task", { task: prompt.task });
        throw new AIProviderError(provider.name, {
          kind: "provider",
          retryable: false,
          statusCode: 502,
          code: "AI_INVALID_OUTPUT",
          publicMessage:
            "Our AI stylist returned a response we could not process. Please try again.",
          detail: `AI provider returned invalid JSON for task "${prompt.task}".`,
        });
      }
      return parsed;
    }

    // Try once more with the exact validation errors fed back to the model.
    const MAX_SCHEMA_ATTEMPTS = 2;
    let messages = baseMessages;
    let lastIssues = "";

    for (let attempt = 1; attempt <= MAX_SCHEMA_ATTEMPTS; attempt += 1) {
      const res = await withRetry(
        () => provider.chat({ ...request, messages }),
        `task:${prompt.task}`,
      );
      const parsed = extractJson(res.text) as T;
      const result = schema.safeParse(parsed);
      if (result.success) return result.data;

      lastIssues = result.error.issues
        .map((issue) => {
          const path = issue.path.length > 0 ? issue.path.join(".") : "<root>";
          return `${path}: ${issue.message}`;
        })
        .join("; ");

      logError("AI returned invalid structured output", {
        task: prompt.task,
        attempt,
        issues: lastIssues,
      });

      if (attempt < MAX_SCHEMA_ATTEMPTS) {
        messages = [
          ...baseMessages,
          { role: "assistant", content: res.text },
          {
            role: "user",
            content: [
              "The previous JSON did not match the required schema.",
              "Return the complete corrected JSON object only.",
              "Fix every one of these validation errors:",
              lastIssues,
            ].join("\n"),
          },
        ];
      }
    }

    throw new AIProviderError(provider.name, {
      kind: "provider",
      retryable: false,
      statusCode: 502,
      code: "AI_INVALID_OUTPUT",
      publicMessage:
        "Our AI stylist returned a response we could not process. Please try again.",
      detail: `Structured output validation failed for task "${prompt.task}" after ${MAX_SCHEMA_ATTEMPTS} attempts: ${lastIssues}`,
    });
  }

  async health(): Promise<{ name: string; isConfigured: boolean; description: string }> {
    const status = aiProviderStatus();
    return {
      name: status.active,
      isConfigured: status.configured,
      description: describeProvider(status.active),
    };
  }
}

export const aiService = new AIService();
