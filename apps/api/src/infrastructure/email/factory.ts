import { isDemoModeAllowed } from "@/config/features";
import { env } from "@/config/env";
import { logInfo } from "@/utils/logger";
import { DevEmailProvider } from "./dev.email";
import type { EmailProviderPort, EmailSendResult } from "./email.interface";
import { ResendEmailProvider } from "./resend.email";
import { SmtpEmailProvider } from "./smtp.email";

const NOT_CONFIGURED =
  "Email delivery is not configured. Configure EMAIL_PROVIDER, RESEND_API_KEY and EMAIL_FROM, or SMTP_HOST and SMTP_PASS.";

function disabledProvider(error = NOT_CONFIGURED): EmailProviderPort {
  return {
    isConfigured: false,
    demoMode: false,
    name: "none",
    async send(): Promise<EmailSendResult> {
      return { success: false, error };
    },
  };
}

function resendConfigured(): boolean {
  return env.RESEND_API_KEY.trim().length > 0 && env.EMAIL_FROM.trim().length > 0;
}

function smtpConfigured(): boolean {
  return env.SMTP_HOST.trim().length > 0;
}

function demoOrDisabled(): EmailProviderPort {
  if (env.NODE_ENV !== "production" && isDemoModeAllowed()) {
    return new DevEmailProvider();
  }
  return disabledProvider();
}

function selectProvider(): EmailProviderPort {
  if (env.EMAIL_PROVIDER === "resend") {
    return resendConfigured()
      ? new ResendEmailProvider()
      : disabledProvider("Resend email is not configured. Set RESEND_API_KEY and EMAIL_FROM.");
  }

  if (env.EMAIL_PROVIDER === "smtp") {
    return smtpConfigured() ? new SmtpEmailProvider() : disabledProvider();
  }

  if (resendConfigured()) return new ResendEmailProvider();
  if (smtpConfigured()) return new SmtpEmailProvider();
  return demoOrDisabled();
}

let cached: EmailProviderPort | null = null;

export function resolveEmailProvider(): EmailProviderPort {
  if (cached) return cached;
  const provider = selectProvider();
  cached = provider;
  logInfo(`Email provider resolved: ${provider.name ?? (provider.demoMode ? "dev" : "disabled")}`);
  return provider;
}

export function emailProviderStatus(): {
  active: boolean;
  demoMode: boolean;
  provider: "smtp" | "resend" | "dev" | "none";
} {
  const provider = resolveEmailProvider();
  return {
    active: provider.isConfigured && !provider.demoMode,
    demoMode: provider.demoMode,
    provider: provider.name ?? (provider.demoMode ? "dev" : "none"),
  };
}

export function resetEmailProvider(): void {
  cached = null;
}

export function registerEmailProviderForTests(provider: EmailProviderPort | null): void {
  cached = provider;
}
