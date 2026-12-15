import { AppError } from "@/utils/errors";

/**
 * Classification of an AI provider failure. The kind drives both the public
 * (user-facing) message and whether the request is worth retrying.
 */
export type AIErrorKind =
  | "unavailable"
  | "rate_limited"
  | "auth"
  | "timeout"
  | "network"
  | "invalid_model"
  | "invalid_request"
  | "empty_response"
  | "content_blocked"
  | "provider";

/**
 * User-safe messages. These are the only provider-error text ever returned to
 * the client; raw upstream payloads are kept in `detail` for server-side logs.
 */
const PUBLIC_MESSAGE: Record<AIErrorKind, string> = {
  unavailable:
    "Our AI stylist is temporarily busy. Please try again in a few moments.",
  rate_limited:
    "Our AI service has reached its temporary request limit. Please try again later.",
  auth: "AI service configuration needs attention. Please contact support.",
  timeout:
    "Unable to connect to our AI service. Please check your connection and try again.",
  network:
    "Unable to connect to our AI service. Please check your connection and try again.",
  invalid_model:
    "The configured AI model is unavailable. Please try another model or contact support.",
  invalid_request:
     "Our AI stylist could not process that request. Please rephrase and try again.",
  empty_response:
    "Our AI stylist returned an empty response. Please try again in a moment.",
  content_blocked:
    "Our AI stylist could not complete that response. Please rephrase and try again.",
  provider: "Our AI stylist ran into a problem. Please try again.",
};

const CODE_BY_KIND: Record<AIErrorKind, string> = {
  unavailable: "AI_UNAVAILABLE",
  rate_limited: "AI_RATE_LIMITED",
  auth: "AI_AUTH_ERROR",
  timeout: "AI_TIMEOUT",
  network: "AI_NETWORK_ERROR",
  invalid_model: "AI_MODEL_ERROR",
  invalid_request: "AI_PROVIDER_ERROR",
  empty_response: "AI_EMPTY_RESPONSE",
  content_blocked: "AI_CONTENT_BLOCKED",
  provider: "AI_PROVIDER_ERROR",
};

function statusForKind(kind: AIErrorKind): number {
  switch (kind) {
    case "rate_limited":
      return 429;
    case "timeout":
      return 504;
    case "invalid_request":
    case "empty_response":
    case "provider":
      return 502;
    case "content_blocked":
      return 422;
    default:
      // unavailable / network / auth / invalid_model are service-side issues.
      return 503;
  }
}

export interface AIProviderErrorOptions {
  /** Upstream HTTP status, when the failure came from a response. */
  upstreamStatus?: number;
  kind?: AIErrorKind;
  /** Whether a retry could plausibly succeed. */
  retryable?: boolean;
  /** Parsed Retry-After delay from the provider, in milliseconds. */
  retryAfterMs?: number;
  /** Raw upstream detail. Never exposed to clients. */
  detail?: string;
  /** Override the default public message (avoid leaking provider text). */
  publicMessage?: string;
  code?: string;
  statusCode?: number;
}

/**
 * A failed AI provider call.
 *
 * `message` is deliberately a friendly, user-safe string: the error middleware
 * serialises it to the client, so it must never contain provider payloads,
 * credentials or stack traces. The original detail lives in `detail` and is
 * only written to server logs.
 */
export class AIProviderError extends AppError {
  readonly providerName: string;
  readonly upstreamStatus?: number;
  readonly kind: AIErrorKind;
  readonly retryable: boolean;
  readonly retryAfterMs?: number;
  readonly detail: string;

  constructor(
    provider: string,
    detailOrOptions: string | AIProviderErrorOptions = {},
  ) {
    const options: AIProviderErrorOptions =
      typeof detailOrOptions === "string"
        ? { detail: detailOrOptions }
        : detailOrOptions;
    const kind = options.kind ?? "provider";
    super(options.statusCode ?? statusForKind(kind), options.publicMessage ?? PUBLIC_MESSAGE[kind], {
      code: options.code ?? CODE_BY_KIND[kind],
    });
    this.providerName = provider;
    this.upstreamStatus = options.upstreamStatus;
    this.kind = kind;
    this.retryable =
      options.retryable ??
      (kind === "unavailable" ||
        kind === "rate_limited" ||
        kind === "timeout" ||
        kind === "network");
    this.retryAfterMs = options.retryAfterMs;
    this.detail = options.detail ?? "";
  }
}

export class AINotConfiguredError extends AppError {
  constructor(provider: string) {
    super(
      503,
      `AI provider "${provider}" is not configured. Add its API key to the API .env file, or set AI_PROVIDER=mock to deliberately run on demo data.`,
      { code: "AI_NOT_CONFIGURED" },
    );
  }
}

/** Raised when the provider is configured but its model configuration is invalid. */
export class AIConfigurationError extends AppError {
  constructor(
    message = "The AI service is not correctly configured. Please contact support.",
  ) {
    super(503, message, { code: "AI_CONFIGURATION_ERROR" });
  }
}

/** Parses a Retry-After header (seconds or HTTP-date) into milliseconds. */
export function parseRetryAfterMs(value?: string | null): number | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.round(seconds * 1000);
  }
  const date = Date.parse(trimmed);
  if (!Number.isNaN(date)) return Math.max(0, date - Date.now());
  return undefined;
}

/**
 * Builds a classified provider error from an HTTP response. Callers pass the
 * (truncated) response body and the Retry-After header.
 */
export function providerErrorFromResponse(
  provider: string,
  status: number,
  detail: string,
  retryAfterHeader?: string | null,
): AIProviderError {
  const lower = detail.toLowerCase();
  const retryAfterMs = parseRetryAfterMs(retryAfterHeader);

  const looksLikeAuth =
    /api[\s_-]?key[^a-z]*(not valid|invalid)|api_key_invalid|unauthenticated|permission denied/.test(
      lower,
    );
  const looksLikeMissingModel =
    /model[^.]*(not found|not supported|does not exist|is not available|not available)/.test(
      lower,
    );

  if (status === 429) {
    return new AIProviderError(provider, {
      upstreamStatus: status,
      kind: "rate_limited",
      retryable: true,
      retryAfterMs,
      detail: `HTTP 429: ${detail}`,
    });
  }

  if (status === 401 || status === 403 || looksLikeAuth) {
    return new AIProviderError(provider, {
      upstreamStatus: status,
      kind: "auth",
      retryable: false,
      detail: `HTTP ${status}: ${detail}`,
    });
  }

  if (status === 404 || looksLikeMissingModel) {
    return new AIProviderError(provider, {
      upstreamStatus: status,
      kind: "invalid_model",
      retryable: false,
      detail: `HTTP ${status}: ${detail}`,
    });
  }

  if (status === 400) {
    return new AIProviderError(provider, {
      upstreamStatus: status,
      kind: "invalid_request",
      retryable: false,
      detail: `HTTP 400: ${detail}`,
    });
  }

  if (status === 408 || status === 504) {
    return new AIProviderError(provider, {
      upstreamStatus: status,
      kind: "timeout",
      retryable: true,
      retryAfterMs,
      detail: `HTTP ${status}: ${detail}`,
    });
  }

  if (status >= 500) {
    return new AIProviderError(provider, {
      upstreamStatus: status,
      kind: "unavailable",
      retryable: true,
      retryAfterMs,
      detail: `HTTP ${status}: ${detail}`,
    });
  }

  return new AIProviderError(provider, {
    upstreamStatus: status,
    kind: "provider",
    retryable: false,
    detail: `HTTP ${status}: ${detail}`,
  });
}

/** Builds a retryable provider error from a network failure or timeout. */
export function providerNetworkError(
  provider: string,
  err: unknown,
  phase: string,
): AIProviderError {
  const isAbort =
    err instanceof Error &&
    (err.name === "AbortError" || err.name === "TimeoutError");
  const kind: AIErrorKind = isAbort ? "timeout" : "network";
  const detail = err instanceof Error ? err.message : String(err);
  return new AIProviderError(provider, {
    kind,
    retryable: true,
    detail: `${isAbort ? "Request timed out" : "Network failure"} during ${phase}: ${detail}`,
  });
}

/** True when a failure is a genuine, recoverable availability problem. */
export function isRecoverableAvailabilityError(err: unknown): boolean {
  return (
    err instanceof AIProviderError &&
    err.retryable &&
    (err.kind === "unavailable" ||
      err.kind === "rate_limited" ||
      err.kind === "timeout" ||
      err.kind === "network")
  );
}

/** Provider returned HTTP success but no usable text. */
export function aiEmptyResponseError(provider: string): AIProviderError {
  return new AIProviderError(provider, {
    kind: "empty_response",
    retryable: false,
    detail: "Provider returned an empty completion.",
  });
}

/**
 * Provider stopped because of a safety/recitation policy. This is deliberately
 * distinct from an empty completion so the client can show a safe, accurate
 * message and the service does not silently fall back around a safety refusal.
 */
export function aiContentBlockedError(
  provider: string,
  finishReason?: string,
): AIProviderError {
  return new AIProviderError(provider, {
    kind: "content_blocked",
    retryable: false,
    detail: `Provider blocked the completion${finishReason ? ` (finishReason=${finishReason})` : ""}.`,
  });
}

/**
 * Which failures justify trying the configured fallback model. Only
 * availability problems and an empty completion qualify; safety refusals,
 * auth errors and invalid requests are surfaced instead of being retried
 * against another model.
 */
export function isFallbackEligibleError(err: unknown): boolean {
  return (
    isRecoverableAvailabilityError(err) ||
    (err instanceof AIProviderError && err.kind === "empty_response")
  );
}
