import { describe, expect, it } from "vitest";
import { friendlyAIErrorMessage } from "./ai-errors";

describe("friendlyAIErrorMessage", () => {
  it("maps a 503 to the 'temporarily busy' message", () => {
    expect(friendlyAIErrorMessage({ status: 503, code: "AI_UNAVAILABLE" })).toBe(
      "Our AI stylist is temporarily busy. Please try again in a few moments.",
    );
  });

  it("maps a 429 / rate limit to the temporary request limit message", () => {
    const expected =
      "Our AI service has reached its temporary request limit. Please try again later.";
    expect(friendlyAIErrorMessage({ status: 429 })).toBe(expected);
    expect(friendlyAIErrorMessage({ code: "AI_RATE_LIMITED" })).toBe(expected);
  });

  it("does not describe app-level throttling as an AI provider problem", () => {
    expect(friendlyAIErrorMessage({ status: 429, code: "RATE_LIMITED" })).toBe(
      "Too many requests. Please wait a moment and try again.",
    );
  });

  it("keeps empty and safety-blocked responses distinct", () => {
    expect(friendlyAIErrorMessage({ code: "AI_EMPTY_RESPONSE" })).toBe(
      "Our AI stylist returned an empty response. Please try again in a moment.",
    );
    expect(friendlyAIErrorMessage({ code: "AI_CONTENT_BLOCKED" })).toBe(
      "Our AI stylist could not complete that response. Please rephrase and try again.",
    );
  });

  it("maps auth/model/configuration failures to the support message", () => {
    const expected =
      "AI service configuration needs attention. Please contact support.";
    expect(friendlyAIErrorMessage({ code: "AI_AUTH_ERROR" })).toBe(expected);
    expect(friendlyAIErrorMessage({ code: "AI_MODEL_ERROR" })).toBe(expected);
    expect(friendlyAIErrorMessage({ code: "AI_CONFIGURATION_ERROR" })).toBe(
      expected,
    );
    expect(friendlyAIErrorMessage({ status: 401 })).toBe(expected);
  });

  it("maps network and timeout failures to the connection message", () => {
    const expected =
      "Unable to connect to our AI service. Please check your connection.";
    expect(friendlyAIErrorMessage({ status: 0 })).toBe(expected);
    expect(friendlyAIErrorMessage({ code: "AI_TIMEOUT" })).toBe(expected);
    expect(friendlyAIErrorMessage({ code: "AI_NETWORK_ERROR" })).toBe(expected);
  });

  it("maps other AI provider errors to a generic retry message", () => {
    const expected = "Our AI stylist ran into a problem. Please try again.";
    expect(friendlyAIErrorMessage({ status: 502 })).toBe(expected);
    expect(friendlyAIErrorMessage({ code: "AI_PROVIDER_ERROR" })).toBe(expected);
    expect(friendlyAIErrorMessage({ code: "AI_SOMETHING_ELSE" })).toBe(expected);
  });

  it("keeps the server's AI_NOT_CONFIGURED message by returning null", () => {
    expect(friendlyAIErrorMessage({ status: 503, code: "AI_NOT_CONFIGURED" })).toBeNull();
  });

  it("returns null for unrelated errors", () => {
    expect(friendlyAIErrorMessage({ status: 400, code: "VALIDATION_ERROR" })).toBeNull();
    expect(friendlyAIErrorMessage({})).toBeNull();
  });
});
