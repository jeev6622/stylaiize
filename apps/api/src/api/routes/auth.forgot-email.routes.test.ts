import { beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { createApp } from "@/app";
import { registerDemoUserRepository } from "@/infrastructure/repos/user.repo";
import { InMemoryUserRepository } from "@/infrastructure/repos/memory/user.memory.repo";
import { registerDemoPendingRegistrationRepository } from "@/infrastructure/repos/pending-registration.repo";
import { InMemoryPendingRegistrationRepository } from "@/infrastructure/repos/memory/pending-registration.memory.repo";
import { registerDemoOTPRepository } from "@/infrastructure/repos/otp.repo";
import { InMemoryOTPRepository } from "@/infrastructure/repos/memory/otp.memory.repo";
import { registerDemoRefreshTokenRepository } from "@/infrastructure/repos/refresh-token.repo";
import { InMemoryRefreshTokenRepository } from "@/infrastructure/repos/memory/refresh-token.memory.repo";

const emailMocks = vi.hoisted(() => ({
  active: true,
  send: vi.fn(
    async (_input: { to: string; subject: string; text: string; html?: string }) => ({
      success: true as boolean,
      error: undefined as string | undefined,
    }),
  ),
}));

const smsMocks = vi.hoisted(() => ({
  active: true,
  send: vi.fn(
    async (_input: { to: string; body: string }) => ({
      success: true as boolean,
      error: undefined as string | undefined,
    }),
  ),
}));

vi.mock("@/infrastructure/email/factory", () => ({
  resolveEmailProvider: () => ({
    isConfigured: emailMocks.active,
    demoMode: false,
    send: emailMocks.send,
  }),
  emailProviderStatus: () => ({ active: emailMocks.active, demoMode: false }),
  resetEmailProvider: vi.fn(),
  registerEmailProviderForTests: vi.fn(),
}));

vi.mock("@/infrastructure/sms/factory", () => ({
  SMS_DELIVERY_UNAVAILABLE: "SMS delivery is not configured.",
  resolveSmsProvider: () => ({
    isConfigured: smsMocks.active,
    demoMode: false,
    send: smsMocks.send,
  }),
  smsProviderStatus: () => ({ active: smsMocks.active, demoMode: false }),
  resetSmsProvider: vi.fn(),
  registerSmsProviderForTests: vi.fn(),
}));

const app = createApp();
const COUNTRY_CODE = "+91";

let userRepository: InMemoryUserRepository;

function codeForMobile(mobile: string): string {
  const call = [...smsMocks.send.mock.calls]
    .reverse()
    .find(([input]) => input.to === mobile);
  return call?.[0].body.match(/\b\d{6}\b/)?.[0] ?? "";
}

function start(mobile: string) {
  return request(app)
    .post("/api/v1/auth/forgot-email")
    .send({ countryCode: COUNTRY_CODE, mobile });
}

function verify(mobile: string, code: string) {
  return request(app)
    .post("/api/v1/auth/forgot-email/verify")
    .send({ countryCode: COUNTRY_CODE, mobile, code });
}

beforeEach(async () => {
  userRepository = new InMemoryUserRepository();
  registerDemoUserRepository(userRepository);
  registerDemoPendingRegistrationRepository(new InMemoryPendingRegistrationRepository());
  registerDemoOTPRepository(new InMemoryOTPRepository());
  registerDemoRefreshTokenRepository(new InMemoryRefreshTokenRepository());
  emailMocks.active = true;
  emailMocks.send.mockReset();
  emailMocks.send.mockResolvedValue({ success: true });
  smsMocks.active = true;
  smsMocks.send.mockReset();
  smsMocks.send.mockResolvedValue({ success: true });

  await userRepository.create({
    name: "Recovery User",
    email: "jane.doe@gmail.com",
    mobile: "9876543210",
    countryCode: COUNTRY_CODE,
    emailVerified: true,
    mobileVerified: true,
  });
});

describe("forgot email recovery", () => {
  it("reports unavailable phone verification without sending or revealing anything", async () => {
    smsMocks.active = false;

    const response = await start("9876543210");

    expect(response.status).toBe(503);
    expect(response.body.error.code).toBe("SMS_DELIVERY_UNAVAILABLE");
    expect(smsMocks.send).not.toHaveBeenCalled();
    expect(JSON.stringify(response.body)).not.toContain("jane.doe@gmail.com");
  });

  it("sends an SMS code but never reveals the email before verification", async () => {
    const response = await start("9876543210");

    expect(response.status).toBe(200);
    expect(response.body.data).toEqual({ success: true });
    expect(smsMocks.send).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(response.body)).not.toContain("jane.doe@gmail.com");
    expect(JSON.stringify(response.body)).not.toContain("jane");
  });

  it("gives the same response for a mobile number that is not registered", async () => {
    const known = await start("9876543210");
    const unknown = await start("9123456789");

    expect(known.status).toBe(200);
    expect(unknown.status).toBe(200);
    expect(known.body.data).toEqual(unknown.body.data);
    expect(smsMocks.send).toHaveBeenCalledTimes(2);
  });

  it("rejects an incorrect code and does not reveal the email", async () => {
    await start("9876543210");
    const code = codeForMobile("9876543210");
    const wrong = code === "000000" ? "111111" : "000000";

    const response = await verify("9876543210", wrong);

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe("INVALID_OTP");
    expect(response.body.data).toBeUndefined();
    expect(JSON.stringify(response.body)).not.toContain("jane.doe@gmail.com");
  });

  it("returns only a masked email after phone ownership is verified", async () => {
    await start("9876543210");
    const code = codeForMobile("9876543210");
    expect(code).toMatch(/^\d{6}$/);

    const response = await verify("9876543210", code);

    expect(response.status).toBe(200);
    expect(response.body.data).toEqual({
      success: true,
      maskedEmail: "j***@gmail.com",
    });
    expect(JSON.stringify(response.body)).not.toContain("jane.doe@gmail.com");
    expect(await userRepository.count()).toBe(1);
  });

  it("does not expose an email for an unregistered number after verification", async () => {
    await start("9123456789");
    const code = codeForMobile("9123456789");

    const response = await verify("9123456789", code);

    expect(response.status).toBe(200);
    expect(response.body.data).toEqual({ success: true });
    expect(response.body.data.maskedEmail).toBeUndefined();
    expect(await userRepository.count()).toBe(1);
  });

  it("consumes the code so it cannot be replayed", async () => {
    await start("9876543210");
    const code = codeForMobile("9876543210");

    expect((await verify("9876543210", code)).status).toBe(200);

    const replay = await verify("9876543210", code);
    expect(replay.status).toBe(400);
    expect(replay.body.error.code).toBe("INVALID_OTP");
  });

  it("requires a valid Indian mobile number", async () => {
    const response = await start("12345");

    expect(response.status).toBe(422);
    expect(response.body.error.code).toBe("VALIDATION_ERROR");
    expect(smsMocks.send).not.toHaveBeenCalled();
  });
});
