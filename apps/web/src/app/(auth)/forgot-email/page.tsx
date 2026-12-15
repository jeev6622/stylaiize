"use client";

import { useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import {
  AlertCircle,
  ArrowLeft,
  Loader2,
  MailCheck,
  RefreshCw,
  ShieldCheck,
  Smartphone,
} from "lucide-react";
import { motion } from "framer-motion";
import { toast } from "sonner";
import { normalizeIndianMobile } from "@stylaiize/shared";
import { API_ENDPOINTS } from "@stylaiize/shared";
import { GlassCard } from "@/components/shared/glass-card";
import { OtpInput } from "@/components/auth/otp-input";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { apiClient, ApiError } from "@/lib/api";
import { useAuthConfig } from "@/lib/auth-config";

type Step = "phone" | "verify" | "result";

interface StartRecoveryResponse {
  success: boolean;
}

interface VerifyRecoveryResponse {
  success: boolean;
  maskedEmail?: string;
}

function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  return "Something went wrong. Please try again.";
}

export default function ForgotEmailPage() {
  const { config } = useAuthConfig();
  const smsUnavailable = config?.mobileOtpAvailable === false;

  const [step, setStep] = useState<Step>("phone");
  const [mobile, setMobile] = useState("");
  const [code, setCode] = useState("");
  const [maskedEmail, setMaskedEmail] = useState<string | null>(null);
  const [countdown, setCountdown] = useState(0);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (countdown <= 0) return;
    const timer = setTimeout(() => setCountdown((value) => value - 1), 1000);
    return () => clearTimeout(timer);
  }, [countdown]);

  async function requestCode(normalized: string) {
    await apiClient.post<StartRecoveryResponse>(
      API_ENDPOINTS.auth.forgotEmail,
      { countryCode: "+91", mobile: normalized },
      { skipAuth: true },
    );
  }

  async function handleStart(e: FormEvent) {
    e.preventDefault();
    if (submitting) return;
    if (smsUnavailable) {
      toast.error("Phone verification is temporarily unavailable on this deployment.");
      return;
    }

    const normalized = normalizeIndianMobile(mobile);
    if (!normalized) {
      toast.error("Enter a valid 10-digit Indian mobile number.");
      return;
    }

    setSubmitting(true);
    try {
      await requestCode(normalized);
      setMobile(normalized);
      setCode("");
      setCountdown(60);
      setStep("verify");
      toast.success("If an account is associated with this number, a verification code is on its way.");
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleVerify(e: FormEvent) {
    e.preventDefault();
    if (submitting) return;
    if (code.length !== 6) {
      toast.error("Enter the 6-digit verification code.");
      return;
    }

    setSubmitting(true);
    try {
      const data = await apiClient.post<VerifyRecoveryResponse>(
        API_ENDPOINTS.auth.forgotEmailVerify,
        { countryCode: "+91", mobile, code },
        { skipAuth: true },
      );
      setMaskedEmail(data.maskedEmail ?? null);
      setStep("result");
    } catch (err) {
      setCode("");
      toast.error(errorMessage(err));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleResend() {
    if (submitting || countdown > 0) return;
    setSubmitting(true);
    try {
      await requestCode(mobile);
      setCode("");
      setCountdown(60);
      toast.success("A new verification code has been requested.");
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSubmitting(false);
    }
  }

  function resetFlow() {
    setStep("phone");
    setMobile("");
    setCode("");
    setMaskedEmail(null);
    setCountdown(0);
  }

  return (
    <motion.div
      initial={{ opacity: 0, y: 24 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.5, ease: [0.22, 1, 0.36, 1] }}
    >
      <GlassCard className="p-6 sm:p-8">
        <h1 className="font-display text-2xl font-semibold tracking-tight">Forgot your email?</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Recover the email address associated with your StylAIze account. For your security,
          we first verify your registered Indian mobile number.
        </p>

        {smsUnavailable && step !== "result" && (
          <div
            role="alert"
            className="mt-4 flex items-start gap-3 rounded-xl border border-amber-400/30 bg-amber-400/10 px-4 py-3 text-sm text-amber-200"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <p>
              Phone verification is temporarily unavailable because SMS delivery is not
              configured on this deployment. Email recovery will become available once an
              approved SMS provider is configured.
            </p>
          </div>
        )}

        {step === "phone" && (
          <form onSubmit={handleStart} className="mt-6 space-y-4" noValidate>
            <div className="space-y-2">
              <Label htmlFor="recovery-mobile">Registered mobile number</Label>
              <div className="flex gap-2">
                <span className="inline-flex h-10 w-[74px] shrink-0 items-center justify-center rounded-md border border-input bg-secondary/40 text-sm">
                  +91
                </span>
                <Input
                  id="recovery-mobile"
                  type="tel"
                  inputMode="numeric"
                  autoComplete="tel-national"
                  placeholder="9876543210"
                  value={mobile}
                  onChange={(e) => setMobile(e.target.value.replace(/\D/g, "").slice(0, 10))}
                  className="flex-1"
                  required
                />
              </div>
              <p className="text-xs text-muted-foreground">
                Enter the 10-digit Indian mobile number linked to your account.
              </p>
            </div>

            <Button
              type="submit"
              className="w-full"
              disabled={submitting || smsUnavailable || mobile.length !== 10}
            >
              {submitting ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Smartphone className="h-4 w-4" />
              )}
              Send verification code
            </Button>
          </form>
        )}

        {step === "verify" && (
          <form onSubmit={handleVerify} className="mt-6 space-y-4" noValidate>
            <div className="flex items-center gap-3 rounded-xl bg-secondary/50 px-4 py-3 text-sm text-muted-foreground">
              <ShieldCheck className="h-4 w-4 shrink-0" />
              <p>
                Enter the 6-digit code sent to{" "}
                <span className="font-medium text-foreground">+91 {mobile}</span>. This proves
                the number belongs to you.
              </p>
            </div>

            <div className="space-y-2">
              <Label>Verification code</Label>
              <OtpInput value={code} onChange={setCode} disabled={submitting} />
            </div>

            <Button type="submit" className="w-full" disabled={submitting || code.length !== 6}>
              {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShieldCheck className="h-4 w-4" />}
              Verify number
            </Button>

            <div className="flex items-center justify-between gap-3 text-sm">
              {countdown > 0 ? (
                <p className="text-muted-foreground">
                  Resend in <span className="font-medium text-foreground">{countdown}s</span>
                </p>
              ) : (
                <button
                  type="button"
                  onClick={() => void handleResend()}
                  disabled={submitting || smsUnavailable}
                  className="inline-flex items-center gap-1 text-primary hover:underline underline-offset-4 disabled:opacity-50"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Resend code
                </button>
              )}
              <button
                type="button"
                onClick={resetFlow}
                className="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                Change number
              </button>
            </div>
          </form>
        )}

        {step === "result" && (
          <div className="mt-6 space-y-4">
            {maskedEmail ? (
              <div className="rounded-xl border border-emerald-400/30 bg-emerald-400/10 px-4 py-4 text-center">
                <MailCheck className="mx-auto h-6 w-6 text-emerald-300" />
                <p className="mt-2 text-sm text-muted-foreground">
                  Email associated with this number
                </p>
                <p className="mt-1 font-display text-lg font-semibold text-foreground">
                  {maskedEmail}
                </p>
                <p className="mt-2 text-xs text-muted-foreground">
                  For your privacy, only a masked address is shown. Use it to sign in or reset
                  your password.
                </p>
              </div>
            ) : (
              <div className="rounded-xl bg-secondary/50 px-4 py-4 text-center">
                <p className="text-sm text-muted-foreground">
                  We could not find an account with this mobile number. Check the number and
                  try again.
                </p>
              </div>
            )}

            <Button type="button" variant="outline" className="w-full" onClick={resetFlow}>
              <RefreshCw className="h-4 w-4" />
              Try another number
            </Button>
          </div>
        )}

        <div className="mt-6 text-center">
          <Link
            href="/login"
            className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground transition-colors"
          >
            <ArrowLeft className="h-4 w-4" />
            Back to sign in
          </Link>
        </div>
      </GlassCard>
    </motion.div>
  );
}
