import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "@/config/env";
import { ResendEmailProvider } from "./resend.email";

const DUMMY_KEY = "re_test_key_1234567890";
const OTP_CODE = "123456";

const original = {
  NODE_ENV: env.NODE_ENV,
  RESEND_API_KEY: env.RESEND_API_KEY,
  EMAIL_FROM: env.EMAIL_FROM,
  EMAIL_API_TIMEOUT_MS: env.EMAIL_API_TIMEOUT_MS,
};

describe("ResendEmailProvider", () => {
  beforeEach(() => {
    Object.assign(env, original);
    env.NODE_ENV = "test";
    env.RESEND_API_KEY = DUMMY_KEY;
    env.EMAIL_FROM = "StylAIze <no-reply@example.com>";
    env.EMAIL_API_TIMEOUT_MS = 1_000;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    Object.assign(env, original);
  });

  it("is configured only with both an API key and a sender", () => {
    expect(new ResendEmailProvider().isConfigured).toBe(true);
    env.EMAIL_FROM = "";
    expect(new ResendEmailProvider().isConfigured).toBe(false);
    env.EMAIL_FROM = "StylAIze <no-reply@example.com>";
    env.RESEND_API_KEY = "";
    expect(new ResendEmailProvider().isConfigured).toBe(false);
  });

  it("sends the existing email input through the HTTPS API without changing the template", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 });
    vi.stubGlobal("fetch", fetchMock);

    const result = await new ResendEmailProvider().send({
      to: "student@example.com",
      subject: "Your StylAIze verification Code",
      text: `Your verification code is: ${OTP_CODE}`,
      html: `<p>${OTP_CODE}</p>`,
      replyTo: "support@example.com",
    });

    expect(result).toEqual({ success: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      { headers: Record<string, string>; body: string; signal: AbortSignal },
    ];
    expect(url).toBe("https://api.resend.com/emails");
    expect(init.headers.Authorization).toBe(`Bearer ${DUMMY_KEY}`);
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(JSON.parse(init.body)).toEqual({
      from: "StylAIze <no-reply@example.com>",
      to: ["student@example.com"],
      subject: "Your StylAIze verification Code",
      text: `Your verification code is: ${OTP_CODE}`,
      html: `<p>${OTP_CODE}</p>`,
      reply_to: "support@example.com",
    });
  });

  it("does not call the API when it is unconfigured", async () => {
    env.RESEND_API_KEY = "";
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const result = await new ResendEmailProvider().send({
      to: "student@example.com",
      subject: "Code",
      text: "Code",
    });

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/not configured/i);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns a safe authentication error without reading the response body", async () => {
    const response = {
      ok: false,
      status: 401,
      text: () => {
        throw new Error("body must not be read");
      },
      json: () => {
        throw new Error("body must not be read");
      },
    };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));

    const result = await new ResendEmailProvider().send({
      to: "student@example.com",
      subject: "Code",
      text: `Your code is ${OTP_CODE}`,
    });

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/authentication failed/i);
  });

  it("reports quota and rate-limit responses as retryable provider failures", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 429 }));

    const result = await new ResendEmailProvider().send({
      to: "student@example.com",
      subject: "Code",
      text: "Code",
    });

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/quota or rate limit/i);
  });

  it("treats 5xx responses as temporary provider failures", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 503 }));

    const result = await new ResendEmailProvider().send({
      to: "student@example.com",
      subject: "Code",
      text: "Code",
    });

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/temporarily unavailable/i);
  });

  it("reports aborted requests as timeouts", async () => {
    const abortError = new Error("aborted");
    abortError.name = "AbortError";
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(abortError));

    const result = await new ResendEmailProvider().send({
      to: "student@example.com",
      subject: "Code",
      text: "Code",
    });

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/timed out/i);
  });

  it("never logs the API key or OTP body in failure logs", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 401 }));

    await new ResendEmailProvider().send({
      to: "student@example.com",
      subject: "Your StylAIze verification Code",
      text: `Your verification code is: ${OTP_CODE}`,
      html: `<p>${OTP_CODE}</p>`,
    });

    const logged = warnSpy.mock.calls.flat().join(" ");
    expect(logged).not.toContain(DUMMY_KEY);
    expect(logged).not.toContain(OTP_CODE);
    expect(logged).not.toContain("student@example.com");
  });
});
