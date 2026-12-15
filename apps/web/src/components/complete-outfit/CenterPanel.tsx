"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Loader2, RefreshCcw, Shirt, DownloadCloud, Save, ImageOff, AlertTriangle, ShieldCheck, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { apiClient, getAccessToken, resolveApiUrl } from "@/lib/api";
import { API_ENDPOINTS } from "@stylaiize/shared";
import type { CompleteOutfitTryOnJob } from "@stylaiize/shared";
import { motion, AnimatePresence } from "framer-motion";
import { toast } from "sonner";
import { buildCompleteOutfitTryOnPayload, buildCompleteOutfitTryOnSavedItems } from "@/lib/complete-outfit-try-on";
import type { OutfitItem } from "@/components/build-look/types";
import type { BuildLookShopResult } from "@stylaiize/shared";
import type { ShopAudience } from "@stylaiize/shared";

interface CenterPanelProps {
  items: OutfitItem[];
  shopResult: BuildLookShopResult | null;
  audience: ShopAudience;
  personImage: string | null;
  eventName: string;
  style: string;
  budget: number | null;
  onStartTryOn: () => void;
  onSaved: () => void;
}

type Phase = "idle" | "running" | "success" | "needs_config" | "error";

const STAGE_LABELS: Record<CompleteOutfitTryOnJob["stage"], string> = {
  queued: "Queued",
  loading_model: "Loading try-on model",
  validating: "Validating images",
  masking: "Building garment mask",
  pose: "Detecting body pose",
  encoding: "Encoding image and text",
  diffusion: "Running diffusion",
  decoding: "Decoding generated image",
  saving: "Saving result",
  running: "Running inference",
  done: "Complete",
};

const POLL_MS = 1_500;
const PASS_MAX_WAIT_MS = 12 * 60 * 1000;

function isTerminal(status: CompleteOutfitTryOnJob["status"]): boolean {
  return status === "succeeded" || status === "failed" || status === "not_configured";
}

export function CenterPanel({
  items,
  shopResult,
  audience,
  personImage,
  eventName,
  style,
  budget,
  onStartTryOn,
  onSaved,
}: CenterPanelProps) {
  const [phase, setPhase] = useState<Phase>("idle");
  const [job, setJob] = useState<CompleteOutfitTryOnJob | null>(null);
  const [resultImageSrc, setResultImageSrc] = useState<string | null>(null);
  const [resultImageError, setResultImageError] = useState<string | null>(null);
  const runTokenRef = useRef(0);

  const payload = useMemo(
    () => buildCompleteOutfitTryOnPayload(items, shopResult, audience),
    [audience, items, shopResult],
  );

  const savedItems = useMemo(
    () => buildCompleteOutfitTryOnSavedItems(items, shopResult, audience),
    [items, shopResult, audience],
  );

  useEffect(() => {
    runTokenRef.current += 1;
    setPhase("idle");
    setJob(null);
    setResultImageSrc(null);
    setResultImageError(null);
  }, [items]);

  useEffect(() => {
    const path = job?.resultImageUrl;
    if (!path) {
      setResultImageSrc(null);
      setResultImageError(null);
      return;
    }
    const src = resolveApiUrl(path);
    if (!src) {
      setResultImageError("The result image URL could not be resolved.");
      return;
    }
    let cancelled = false;
    let objectUrl: string | null = null;
    setResultImageError(null);
    void (async () => {
      try {
        const token = getAccessToken();
        const res = await fetch(src, {
          headers: token ? { Authorization: `Bearer ${token}` } : undefined,
          cache: "no-store",
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const blob = await res.blob();
        const nextUrl = URL.createObjectURL(blob);
        if (cancelled) {
          URL.revokeObjectURL(nextUrl);
          return;
        }
        objectUrl = nextUrl;
        setResultImageSrc(nextUrl);
      } catch {
        if (!cancelled) {
          setResultImageError("The generated image could not be loaded from the API.");
        }
      }
    })();
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [job?.resultImageUrl]);

  const handleStart = useCallback(async () => {
    if (!personImage) {
      toast.error("Add a clear photo of yourself first.");
      return;
    }
    if (payload.items.length === 0) {
      toast.error("No selected product can be rendered by virtual try-on yet.");
      return;
    }
    const runToken = ++runTokenRef.current;
    setPhase("running");
    setJob(null);
    setResultImageSrc(null);
    setResultImageError(null);
    try {
      let current = await apiClient.post<CompleteOutfitTryOnJob>(
        API_ENDPOINTS.tryonOutfitJobs,
        {
          personImage,
          eventName,
          style,
          audience,
          items: payload.items,
        },
        { timeoutMs: 30_000 },
      );
      if (runTokenRef.current !== runToken) return;
      setJob(current);
      if (current.status === "not_configured") {
        setPhase("needs_config");
        return;
      }
      if (current.status === "failed") {
        setPhase("error");
        return;
      }
      const deadline = Date.now() + PASS_MAX_WAIT_MS * Math.max(1, current.totalSteps ?? 1);
      while (!isTerminal(current.status)) {
        if (Date.now() >= deadline) {
          throw new Error("The try-on job is taking too long. Check the GPU service logs.");
        }
        await new Promise((resolve) => setTimeout(resolve, POLL_MS));
        if (runTokenRef.current !== runToken) return;
        current = await apiClient.get<CompleteOutfitTryOnJob>(
          `${API_ENDPOINTS.tryonJobs}/${encodeURIComponent(current.id)}`,
        );
        if (runTokenRef.current !== runToken) return;
        setJob(current);
      }
      if (current.status === "succeeded") {
        setPhase("success");
      } else if (current.status === "not_configured") {
        setPhase("needs_config");
      } else {
        setPhase("error");
        toast.error(current.error || "Complete outfit try-on failed.");
      }
    } catch (err) {
      if (runTokenRef.current !== runToken) return;
      setPhase("error");
      toast.error(err instanceof Error && err.message ? err.message : "Failed to reach the try-on service.");
    }
  }, [audience, eventName, payload.items, personImage, style]);

  const handleDownload = useCallback(async () => {
    const path = job?.resultImageUrl;
    const src = resolveApiUrl(path);
    if (!src) return;
    try {
      const token = getAccessToken();
      const res = await fetch(src, {
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
        cache: "no-store",
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      const ext = (blob.type.split("/")[1] ?? "png").replace("jpeg", "jpg");
      a.download = `stylaiize-complete-outfit.${ext}`;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      toast.error("Failed to download the result.");
    }
  }, [job?.resultImageUrl]);

  const handleSave = useCallback(async () => {
    if (!job?.resultId) {
      toast.error("Generate a try-on result first.");
      return;
    }
    try {
      await apiClient.post<{ savedOutfitId: string }>(
        `${API_ENDPOINTS.tryon}/save/outfit`,
        {
          resultId: job.resultId,
          name: `Complete outfit try-on - ${eventName}`,
          category: "smart_casual",
          occasion: eventName,
          style,
          colors: [...new Set(items.map((i) => i.color).filter(Boolean))],
          budget,
          items: savedItems,
          source: "build_your_look",
        },
      );
      toast.success("Try-on saved to your collection.");
      onSaved?.();
    } catch (err) {
      toast.error(err instanceof Error && err.message ? err.message : "Failed to save.");
    }
  }, [budget, eventName, items, job?.resultId, onSaved, savedItems, style]);

  const isRunning = phase === "running";
  const canStart = payload.items.length > 0 && Boolean(personImage) && !isRunning;

  const referenceItems = job?.referenceOnlyItems ?? payload.referenceOnly;

  return (
    <section className="flex flex-col gap-5 h-full">
      <div className="flex items-center justify-between gap-3">
        <div>
          <p className="text-[10px] font-semibold uppercase tracking-[0.22em] text-cyan-300">
            AI try-on preview
          </p>
          <h2 className="mt-1 text-xl font-semibold text-white">See your outfit on you</h2>
          <p className="mt-1 max-w-2xl text-sm leading-relaxed text-slate-400">
            Renders verified garments onto your photo, one supported layer at a
            time. Shoes, accessories and extra layers are shown as product
            references. This is an AI-generated preview, not a photograph.
          </p>
        </div>
        <span className="inline-flex items-center gap-1 rounded-full border border-white/10 bg-white/[0.04] px-3 py-1 text-[10px] text-slate-300">
          <ShieldCheck className="h-3 w-3" />
          Real provider only
        </span>
      </div>

      <div className="flex-1 flex flex-col gap-4 min-h-[400px]">
        <AnimatePresence mode="wait">
          {phase === "idle" && (
            <div
              key="idle"
              className="flex-1 flex flex-col items-center justify-center rounded-2xl border border-dashed border-white/10 bg-black/20 p-8 text-center"
            >
              {personImage ? (
                <div className="flex flex-col items-center gap-3">
                  <ImageOff className="h-8 w-8 text-slate-500" />
                  <p className="text-sm text-slate-400">Ready to render your outfit.</p>
                  <Button type="button" variant="outline" size="sm" onClick={handleStart} disabled={!canStart}>
                    <Sparkles className="h-3.5 w-3.5" />
                    {canStart ? "Try on this outfit" : "Add products first"}
                  </Button>
                </div>
              ) : (
                <div className="flex flex-col items-center gap-2 p-6">
                  <div className="relative flex h-16 w-16 items-center justify-center rounded-full bg-white/5">
                    <Shirt className="h-8 w-8 text-slate-500" />
                  </div>
                  <p className="text-sm text-slate-400">Upload your photo to get started.</p>
                </div>
              )}
            </div>
          )}
          {phase === "running" && job && (
            <motion.div
              key="running"
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-white/10 bg-black/20 p-8 text-center"
            >
              <Loader2 className="h-10 w-10 animate-spin text-primary" />
              <p className="text-sm font-medium text-white">
                {job.message ?? "Running inference..."}
              </p>
              {job.progressSupported && (
                <div className="w-full max-w-sm space-y-2">
                  <Progress value={job.progress ?? 0} />
                  <div className="flex items-center justify-between text-xs text-slate-400">
                    <span>{job.stage ? STAGE_LABELS[job.stage] : "Starting"}</span>
                    <span>{Math.round(job.progress ?? 0)}%</span>
                  </div>
                </div>
              )}
              <p className="text-xs text-slate-500">
                Rendering {job.generatedItems.length} supported garment
                {job.generatedItems.length === 1 ? "" : "s"} in sequence. Each
                pass uses the previous result, so this can take a few minutes.
              </p>
            </motion.div>
          )}
          {phase === "needs_config" && (
            <motion.div
              key="needs_config"
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              className="rounded-2xl border border-amber-400/25 bg-amber-400/10 p-4 text-xs leading-relaxed text-amber-100"
            >
              <div className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <p>
                  {job?.message || "Complete outfit try-on is not configured on the API server. No result was simulated."}
                </p>
              </div>
            </motion.div>
          )}
          {phase === "error" && (
            <motion.div
              key="error"
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              className="space-y-3 rounded-2xl border border-destructive/30 bg-destructive/5 p-6"
            >
              <div className="flex items-start gap-3">
                <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-destructive" />
                <div>
                  <h3 className="mb-1 text-sm font-semibold text-destructive">
                    Try-on generation failed
                  </h3>
                  <p className="text-sm text-muted-foreground">
                    {job?.error ?? job?.message ?? "The provider returned an error."}
                  </p>
                </div>
                <Button variant="outline" size="sm" className="ml-auto" onClick={handleStart}>
                  <RefreshCcw className="h-4 w-4 mr-1" /> Retry
                </Button>
              </div>
            </motion.div>
          )}
          {phase === "success" && job && (
            <motion.div
              key="success"
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              className="flex flex-col gap-4 rounded-2xl border border-white/10 bg-black/20 p-4"
            >
              <div className="flex items-center justify-between gap-3 border-b border-white/5 px-3 py-2.5">
                <p className="text-[10px] font-semibold uppercase tracking-[0.22em] text-cyan-300">
                  Try-on result
                </p>
                <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/25 bg-emerald-400/10 px-2.5 py-1 text-[10px] text-emerald-200">
                  <ShieldCheck className="h-3 w-3" />
                  {job.provider === "idm_vton" ? "IDM-VTON" : job.provider ?? "try-on provider"}
                </span>
              </div>
              <div className="flex justify-center bg-[radial-gradient(ellipse_at_center,rgba(255,255,255,0.05),transparent_65%)] p-4 min-h-[320px]">
                {resultImageSrc ? (
                  <img
                    src={resultImageSrc}
                    alt="AI-generated complete outfit try-on on your photo"
                    className="max-h-[70vh] w-full max-w-md rounded-xl object-contain shadow-[0_0_40px_rgba(0,0,0,0.5)]"
                  />
                ) : resultImageError ? (
                  <div className="flex flex-col items-center gap-2 py-10 text-center text-xs text-rose-300">
                    <ImageOff className="h-6 w-6" />
                    {resultImageError}
                  </div>
                ) : (
                  <div className="flex items-center gap-2 py-10 text-xs text-slate-400">
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Loading authenticated result image...
                  </div>
                )}
              </div>
              <div className="space-y-2 border-t border-white/5 px-3 py-3 text-[11px] text-slate-500">
                <p>{job.message}</p>
                {job.generatedItems.length > 0 && (
                  <p>
                    Rendered:{" "}
                    {job.generatedItems.map((i) => i.productTitle || i.name).join(", ")}
                  </p>
                )}
                {job.referenceOnlyItems.length > 0 && (
                  <p>
                    Reference only: {job.referenceOnlyItems.map((i) => i.name).join(", ")}
                  </p>
                )}
              </div>
              <div className="flex flex-wrap gap-2 border-t border-white/5 px-3 py-3">
                <Button type="button" size="sm" variant="secondary" className="gap-2" onClick={handleDownload}>
                  <DownloadCloud className="h-3.5 w-3.5" />
                  Download
                </Button>
                <Button type="button" size="sm" className="gap-2" onClick={handleSave} disabled={!job.resultId}>
                  <Save className="h-3.5 w-3.5" />
                  {job.resultId ? "Save to outfits" : "Saving..."}
                </Button>
                <Button type="button" size="sm" variant="outline" className="gap-2" onClick={handleStart}>
                  <RefreshCcw className="h-3.5 w-3.5" />
                  Render again
                </Button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {job && (isRunning || phase === "error" || phase === "needs_config") && (
          <div className="rounded-2xl border border-white/10 bg-black/20 p-4 text-xs text-slate-300">
            <div className="flex items-center justify-between gap-3">
              <span>
                {STAGE_LABELS[job.stage] ?? job.stage}
                {job.totalSteps > 0 ? ` · step ${job.step}/${job.totalSteps}` : ""}
              </span>
              {job.progressSupported ? <span>{job.progress}%</span> : null}
            </div>
            {job.progressSupported && (
              <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/10">
                <div
                  className="h-full rounded-full bg-cyan-300 transition-all"
                  style={{ width: `${Math.min(100, Math.max(0, job.progress))}%` }}
                />
              </div>
            )}
            <p className="mt-2 text-slate-400">
              {job.currentItemLabel ? `Current garment: ${job.currentItemLabel}. ` : ""}
              {job.error || job.message}
            </p>
          </div>
        )}

        {phase === "running" && job && (
          <p className="text-xs leading-relaxed text-slate-500">
            Rendering {job.generatedItems.length} supported garment
            {job.generatedItems.length === 1 ? "" : "s"} in sequence. Each pass
            uses the previous pass result, so this can take a few minutes.
          </p>
        )}
      </div>
    </section>
  );
}
