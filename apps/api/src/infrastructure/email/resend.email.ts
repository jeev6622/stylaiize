import { env } from "@/config/env";
import { logWarn } from "@/utils/logger";
import type {
  EmailInput,
  EmailProviderPort,
  EmailSendResult,
} from "./email.interface";

const RESEND_API_URL = "https://api.resend.com/emails";

function statusError(status: number): string {
  if (status === 401 || status === 403) {
    return "Email provider authentication failed.";
  }
  if (status === 429) {
    return "Email provider quota or rate limit reached. Please try again later.";
  }
  if (status >= 500) {
    return "Email provider is temporarily unavailable.";
  }
  if (status === 400 || status === 422) {
    return "Email provider rejected the message.";
  }
  return "Email delivery is currently unavailable.";
}

export class ResendEmailProvider implements EmailProviderPort {
  readonly demoMode = false;
  readonly name = "resend" as const;

  get isConfigured(): boolean {
    return env.RESEND_API_KEY.trim().length > 0 && env.EMAIL_FROM.trim().length > 0;
  }

  async send(input: EmailInput): Promise<EmailSendResult> {
    if (!this.isConfigured) {
      return { success: false, error: "Resend email is not configured. Set RESEND_API_KEY and EMAIL_FROM." };
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), env.EMAIL_API_TIMEOUT_MS);

    try {
      const response = await fetch(RESEND_API_URL, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${env.RESEND_API_KEY.trim()}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          from: env.EMAIL_FROM.trim(),
          to: [input.to],
          subject: input.subject,
          text: input.text,
          ...(input.html ? { html: input.html } : {}),
          ...(input.replyTo ? { reply_to: input.replyTo } : {}),
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        logWarn("[EMAIL] Resend request failed", { status: response.status });
        return { success: false, error: statusError(response.status) };
      }

      return { success: true };
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") {
        logWarn("[EMAIL] Resend request timed out");
        return { success: false, error: "Email provider request timed out." };
      }
      logWarn("[EMAIL] Resend request could not be completed", {
        reason: error instanceof Error ? error.name : "UNKNOWN_ERROR",
      });
      return { success: false, error: "Could not reach the email provider." };
    } finally {
      clearTimeout(timeout);
    }
  }
}
