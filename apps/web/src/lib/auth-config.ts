"use client";

import { useEffect, useState } from "react";
import { API_ENDPOINTS } from "@stylaiize/shared";
import { apiClient } from "@/lib/api";

export interface AuthConfig {
  emailLogin: boolean;
  mobileLogin: boolean;
  emailOtpAvailable: boolean;
  mobileOtpAvailable: boolean;
  registrationAvailable: boolean;
  passwordLoginAvailable: boolean;
  googleLogin: boolean;
  demoMode: boolean;
}

/**
 * Reads the API's real provider availability. A failed request leaves
 * `config` null so callers can fall back to attempting the action and
 * surfacing the backend's error instead of assuming a provider is missing.
 */
export function useAuthConfig(): { config: AuthConfig | null; loading: boolean } {
  const [config, setConfig] = useState<AuthConfig | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    apiClient
      .get<AuthConfig>(API_ENDPOINTS.auth.config, { skipAuth: true })
      .then((data) => {
        if (!cancelled) setConfig(data);
      })
      .catch(() => {
        if (!cancelled) setConfig(null);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return { config, loading };
}
