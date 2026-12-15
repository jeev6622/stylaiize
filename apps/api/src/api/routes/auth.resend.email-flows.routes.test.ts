import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { createApp } from "@/app";
import { env } from "@/config/env";
import { resetEmailProvider } from "@/infrastructure/email/factory";
import { registerDemoUserRepository } from "@/infrastructure/repos/user.repo";
import { InMemoryUserRepository } from "@/infrastructure/repos/memory/user.memory.repo";
import { registerDemoPendingRegistrationRepository } from "@/infrastructure/repos/pending-registration.repo";
import { InMemoryPendingRegistrationRepository } from "@/infrastructure/repos/memory/pending-registration.memory.repo";
import { registerDemoOTPRepository } from "@/infrastructure/repos/otp.repo";
import { InMemoryOTPRepository } from "@/infrastructure/repos/memory/otp.memory.repo";
import { registerDemoRefreshTokenRepository } from "@/infrastructure/repos/refresh-token.repo";
import { InMemoryRefreshTokenRepository } from "@/infrastructure/repos/memory/refresh-token.memory.repo";

const smsMocks = vi.hoisted(() => ({
  send: vi.fn(async () => ({ success: false, error: "SMS delivery is not configured." })),
}));

vi.mock("@/infrastructure/sms/factory", () => ({
  SMS_DELIVERY_UNAVAILABLE: "SMS delivery is not configured.",
  resolveSmsProvider: () => ({
    isConfigured: false,
    demoMode: false,
    send: smsMocks.send,
  }),
  smsProviderStatus: () => ({ active: false, demoMode: false }),
  resetSmsProvider: vi.fn(),
  registerSmsProviderForTests: vi.fn(),
}));

const app = createApp();
const DUMMY_KEY = "re_test_key_1234567890";
const PASSWORD = "Str0ng!Passw0rd";
const NEW_PASSWORD = "N3w!StrongPassw0rd";

interface ResendPayload {
  from: string;
  to: string[];
  subject: string;
  text: string;
  html?: string;
  reply_to?: string;
}

const original = {
  NODE_ENV: env.NODE_ENV,
  EMAIL_PROVIDER: env.EMAIL_PROVIDER,
  ALLOW_DEMO_MODE: env.ALLOW_DEMO_MODE,
  RESEND_API_KEY: env.RESEND_API_KEY,
  EMAIL_FROM: env.EMAIL_FROM,
  EMAIL_API_TIMEOUT_MS: env.EMAIL_API_TIMEOUT_MS,
  SMTP_HOST: env.SMTP_HOST,
};

let fetchMock: ReturnType<typeof vi.fn>;

function payloads(): ResendPayload[] {
  return fetchMock.mock.calls.map((call) => {
    const init = call[1] as { body: string };
    return JSON.parse(init.body) as ResendPayload;
  });
}

function codeFor(email: string, subjectFragment: string): string {
  const payload = [...payloads()]
    .reverse()
    .find(
      (item) =>
        item.to.includes(email) &&
        item.subject.toLowerCase().includes(subjectFragment.toLowerCase()),
    );
  return payload?.text.match(/\b\d{6}\b/)?.[0] ?? "";
}

beforeEach(() => {
  Object.assign(env, original);
  env.NODE_ENV = "test";
  env.EMAIL_PROVIDER = "resend";
  env.RESEND_API_KEY = DUMMY_KEY;
  env.EMAIL_FROM = "StylAIze <no-reply@example.com>";
  env.EMAIL_API_TIMEOUT_MS = 1_000;
  env.SMTP_HOST = "";
  resetEmailProvider();

  fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 });
  vi.stubGlobal("fetch", fetchMock);
  smsMocks.send.mockReset();
  smsMocks.send.mockResolvedValue({ success: false, error: "SMS delivery is not configured." });

  registerDemoUserRepository(new InMemoryUserRepository());
  registerDemoPendingRegistrationRepository(new InMemoryPendingRegistrationRepository());
  registerDemoOTPRepository(new InMemoryOTPRepository());
  registerDemoRefreshTokenRepository(new InMemoryRefreshTokenRepository());
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Object.assign(env, original);
  resetEmailProvider();
});

async function register(email: string): Promise<void> {
  const started = await request(app)
    .post("/api/v1/auth/register/start")
    .send({
      name: "Resend User",
      email,
      password: PASSWORD,
      confirmPassword: PASSWORD,
      mobile: "9876543210",
      countryCode: "+91",
    });
  expect(started.status).toBe(201);
  expect(started.body.data.emailOtpSent).toBe(true);
  expect(started.body.data.mobileOtpSent).toBe(false);

  const registrationId = started.body.data.registrationId as string;
  const verificationCode = codeFor(email, "email verification");
  expect(verificationCode).toMatch(/^\d{6}$/);

  const verified = await request(app)
    .post("/api/v1/auth/register/verify")
    .send({ registrationId, channel: "email", code: verificationCode });
  expect(verified.status).toBe(200);

  const completed = await request(app).post("/api/v1/auth/register").send({ registrationId });
  expect(completed.status).toBe(201);
}

describe("email authentication flows through Resend", () => {
  it("uses Resend for registration verification without requiring SMS", async () => {
    const email = "register-resend@example.com";
    await register(email);

    expect(payloads()).toHaveLength(1);
    expect(payloads()[0]).toMatchObject({
      from: "StylAIze <no-reply@example.com>",
      to: [email],
      subject: "Your StylAIze email verification Code",
    });
    expect(fetchMock.mock.calls[0][0]).toBe("https://api.resend.com/emails");
  });

  it("uses Resend for email OTP sign-in and does not leak the code in responses", async () => {
    const email = "login-resend@example.com";
    await register(email);

    const requested = await request(app)
      .post("/api/v1/auth/otp/login/request")
      .send({ email });
    expect(requested.status).toBe(200);
    expect(JSON.stringify(requested.body)).not.toContain(codeFor(email, "sign-in"));

    const code = codeFor(email, "sign-in");
    expect(code).toMatch(/^\d{6}$/);

    const verified = await request(app)
      .post("/api/v1/auth/otp/login/verify")
      .send({ email, code, rememberMe: true });
    expect(verified.status).toBe(200);
    expect(verified.body.data.accessToken).toBeTruthy();
    expect(verified.body.data.refreshToken).toBeTruthy();
  });

  it("uses Resend for password reset delivery", async () => {
    const email = "reset-resend@example.com";
    await register(email);

    const requested = await request(app)
      .post("/api/v1/auth/forgot-password")
      .send({ identifier: email });
    expect(requested.status).toBe(200);

    const code = codeFor(email, "password reset");
    expect(code).toMatch(/^\d{6}$/);

    const reset = await request(app)
      .post("/api/v1/auth/reset-password")
      .send({ target: email, code, password: NEW_PASSWORD, confirmPassword: NEW_PASSWORD });
    expect(reset.status).toBe(200);

    const login = await request(app)
      .post("/api/v1/auth/login")
      .send({ email, password: NEW_PASSWORD, rememberMe: false });
    expect(login.status).toBe(200);
    expect(login.body.data.accessToken).toBeTruthy();
  });

  it("never fakes or sends email in production without a configured provider", async () => {
    env.NODE_ENV = "production";
    env.RESEND_API_KEY = "";
    env.EMAIL_FROM = "";
    env.SMTP_HOST = "";
    env.ALLOW_DEMO_MODE = true;
    resetEmailProvider();

    const response = await request(app)
      .post("/api/v1/auth/otp/login/request")
      .send({ email: "no-provider@example.com" });

    expect(response.status).toBe(503);
    expect(response.body.error.code).toBe("EMAIL_DELIVERY_UNAVAILABLE");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
