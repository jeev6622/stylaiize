/**
 * Maps AI-backed API failures to friendly, user-facing copy.
 *
 * The API already sends safe messages, but this keeps wording consistent and
 * covers low-level network failures that never reach the API. It returns
 * `null` for non-AI errors and for configuration errors whose server message
 * is intentionally more specific (e.g. AI_NOT_CONFIGURED).
 */

const CONFIG_MESSAGE =
  "AI service configuration needs attention. Please contact support.";
const APP_RATE_LIMIT_MESSAGE =
  "Too many requests. Please wait a moment and try again.";
const RATE_LIMIT_MESSAGE =
  "Our AI service has reached its temporary request limit. Please try again later.";
const EMPTY_MESSAGE =
  "Our AI stylist returned an empty response. Please try again in a moment.";
const BLOCKED_MESSAGE =
  "Our AI stylist could not complete that response. Please rephrase and try again.";
const BUSY_MESSAGE =
  "Our AI stylist is temporarily busy. Please try again in a few moments.";
const NETWORK_MESSAGE =
  "Unable to connect to our AI service. Please check your connection.";
const GENERIC_MESSAGE = "Our AI stylist ran into a problem. Please try again.";

export interface AIErrorContext {
  status?: number;
  code?: string;
}

export function friendlyAIErrorMessage(
  input: AIErrorContext,
): string | null {
  const { status, code } = input;

  // A missing provider is a deliberate local-setup message from the API; keep
  // the more helpful server copy instead of masking it.
  if (code === "AI_NOT_CONFIGURED") return null;

  if (code === "AI_AUTH_ERROR" || code === "AI_MODEL_ERROR" || code === "AI_CONFIGURATION_ERROR") {
    return CONFIG_MESSAGE;
  }
  // App-level throttling is not an AI/provider failure.
  if (code === "RATE_LIMITED") return APP_RATE_LIMIT_MESSAGE;
  if (code === "AI_EMPTY_RESPONSE") return EMPTY_MESSAGE;
  if (code === "AI_CONTENT_BLOCKED") return BLOCKED_MESSAGE;
  if (code === "AI_RATE_LIMITED" || status === 429) return RATE_LIMIT_MESSAGE;
  if (
    code === "AI_TIMEOUT" ||
    code === "AI_NETWORK_ERROR" ||
    code === "NETWORK_ERROR" ||
    status === 0
  ) {
    return NETWORK_MESSAGE;
  }
  if (code === "AI_UNAVAILABLE" || status === 503) return BUSY_MESSAGE;
  if (code === "AI_PROVIDER_ERROR" || status === 502) return GENERIC_MESSAGE;
  if (code && code.startsWith("AI_")) return GENERIC_MESSAGE;
  if (status === 401) return CONFIG_MESSAGE;

  return null;
}
