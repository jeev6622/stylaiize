import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { env } from "@/config/env";
import { DevEmailProvider } from "./dev.email";
import {
  emailProviderStatus,
  resetEmailProvider,
  resolveEmailProvider,
} from "./factory";
import { ResendEmailProvider } from "./resend.email";
import { SmtpEmailProvider } from "./smtp.email";

const original = {
  NODE_ENV: env.NODE_ENV,
  EMAIL_PROVIDER: env.EMAIL_PROVIDER,
  ALLOW_DEMO_MODE: env.ALLOW_DEMO_MODE,
  RESEND_API_KEY: env.RESEND_API_KEY,
  EMAIL_FROM: env.EMAIL_FROM,
  SMTP_HOST: env.SMTP_HOST,
};

function clearProviders(): void {
  env.RESEND_API_KEY = "";
  env.EMAIL_FROM = "";
  env.SMTP_HOST = "";
}

describe("email provider factory", () => {
  beforeEach(() => {
    resetEmailProvider();
    env.NODE_ENV = "test";
    env.EMAIL_PROVIDER = "auto";
    env.ALLOW_DEMO_MODE = false;
    clearProviders();
  });

  afterEach(() => {
    Object.assign(env, original);
    resetEmailProvider();
  });

  it("prefers a configured Resend provider in auto mode", () => {
    env.NODE_ENV = "production";
    env.RESEND_API_KEY = "re_test_key";
    env.EMAIL_FROM = "StylAIze <no-reply@example.com>";
    env.SMTP_HOST = "smtp.gmail.com";

    expect(resolveEmailProvider()).toBeInstanceOf(ResendEmailProvider);
    expect(emailProviderStatus()).toEqual({
      active: true,
      demoMode: false,
      provider: "resend",
    });
  });

  it("uses explicit Resend in production with demo mode disabled", () => {
    env.NODE_ENV = "production";
    env.EMAIL_PROVIDER = "resend";
    env.ALLOW_DEMO_MODE = false;
    env.RESEND_API_KEY = "re_test_key";
    env.EMAIL_FROM = "StylAIze <no-reply@example.com>";

    expect(resolveEmailProvider()).toBeInstanceOf(ResendEmailProvider);
    expect(emailProviderStatus()).toEqual({
      active: true,
      demoMode: false,
      provider: "resend",
    });
  });

  it("preserves Gmail SMTP for localhost auto mode", () => {
    env.SMTP_HOST = "smtp.gmail.com";

    expect(resolveEmailProvider()).toBeInstanceOf(SmtpEmailProvider);
    expect(emailProviderStatus()).toEqual({
      active: true,
      demoMode: false,
      provider: "smtp",
    });
  });

  it("uses the dev provider only outside production when demo mode allows it", () => {
    env.ALLOW_DEMO_MODE = true;

    expect(resolveEmailProvider()).toBeInstanceOf(DevEmailProvider);
    expect(emailProviderStatus()).toEqual({
      active: false,
      demoMode: true,
      provider: "dev",
    });
  });

  it("never silently uses the dev provider in production", async () => {
    env.NODE_ENV = "production";
    env.ALLOW_DEMO_MODE = true;

    const provider = resolveEmailProvider();
    expect(provider.isConfigured).toBe(false);
    expect(provider.demoMode).toBe(false);
    expect(provider.name).toBe("none");
    expect((await provider.send({ to: "test@example.com", subject: "x", text: "x" })).success).toBe(false);
    expect(emailProviderStatus()).toEqual({
      active: false,
      demoMode: false,
      provider: "none",
    });
  });

  it("does not fall back from an explicit resend pin to SMTP", async () => {
    env.EMAIL_PROVIDER = "resend";
    env.SMTP_HOST = "smtp.gmail.com";

    const provider = resolveEmailProvider();
    expect(provider).not.toBeInstanceOf(SmtpEmailProvider);
    expect(provider.isConfigured).toBe(false);
    expect((await provider.send({ to: "test@example.com", subject: "x", text: "x" })).success).toBe(false);
  });

  it("does not fall back from an explicit smtp pin to dev delivery", () => {
    env.EMAIL_PROVIDER = "smtp";
    env.ALLOW_DEMO_MODE = true;

    expect(resolveEmailProvider()).not.toBeInstanceOf(DevEmailProvider);
    expect(emailProviderStatus().provider).toBe("none");
  });
});
