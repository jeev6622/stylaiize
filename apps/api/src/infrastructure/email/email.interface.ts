export interface EmailInput {
  to: string;
  subject: string;
  text: string;
  html?: string;
  /** Optional SMTP envelope customization. */
  replyTo?: string;
}

export interface EmailSendResult {
  success: boolean;
  error?: string;
}

export interface EmailProviderPort {
  readonly isConfigured: boolean;
  readonly demoMode: boolean;
  readonly name?: "smtp" | "resend" | "dev" | "none";
  send(input: EmailInput): Promise<EmailSendResult>;
}
