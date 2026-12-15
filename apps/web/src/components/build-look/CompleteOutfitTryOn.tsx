"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Camera,
  DownloadCloud,
  ImageOff,
  Loader2,
  RefreshCcw,
  Save,
  ShieldCheck,
  Sparkles,
  Trash2,
  UploadCloud,
} from "lucide-react";
import { toast } from "sonner";
import type {
  BuildLookShopResult,
  CompleteOutfitTryOnJob,
  ShopAudience,
  VirtualTryOnJobStatus,
} from "@stylaiize/shared";
import { API_ENDPOINTS } from "@stylaiize/shared";
import { Button } from "@/components/ui/button";
import { apiClient, getAccessToken, resolveApiUrl } from "@/lib/api";
import type { OutfitItem } from "@/components/build-look/types";
import {
  buildCompleteOutfitTryOnPayload,
  buildCompleteOutfitTryOnSavedItems,
  classifyTryOnGarmentSlot,
} from "@/lib/complete-outfit-try-on";
import { isVerifiedOutfitProduct } from "@/lib/outfit-pieces";

interface CompleteOutfitTryOnProps {
  items: OutfitItem[];
  shopResult: BuildLookShopResult | null;
  audience: ShopAudience;
  eventName: string;
  style: string;
  budget?: number | null;
  onSaved?: () => void;
}

type Phase = "idle" | "running" | "success" | "needs_config" | "error";

const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const ALLOWED_TYPES = ["image/jpeg", "image/png", "image/webp"];
const POLL_MS = 1_500;
const PASS_MAX_WAIT_MS = 12 * 60 * 1000;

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

function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

function isTerminal(status: VirtualTryOnJobStatus): boolean {
  return status === "succeeded" || status === "failed" || status === "not_configured";
}

function providerLabel(provider: CompleteOutfitTryOnJob["provider"]): string {
  if (provider === "idm_vton") return "IDM-VTON";
  if (provider === "catvton") return "CatVTON";
  return provider ?? "try-on provider";
}

export function CompleteOutfitTryOn({
  items,
  shopResult,
  audience,
  eventName,
  style,
  budget = null,
  onSaved,
}: CompleteOutfitTryOnProps) {
  const [personImage, setPersonImage] = useState<string | null>(null);
  const [uploadedGarments, setUploadedGarments] = useState<Record<string, string>>({});
  const [phase, setPhase] = useState<Phase>("idle");
  const [job, setJob] = useState<CompleteOutfitTryOnJob | null>(null);
  const [resultImageSrc, setResultImageSrc] = useState<string | null>(null);
  const [resultImageError, setResultImageError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);

  const personInputRef = useRef<HTMLInputElement>(null);
  const runTokenRef = useRef(0);

  const payload = useMemo(
    () => buildCompleteOutfitTryOnPayload(items, shopResult, audience, uploadedGarments),
    [audience, items, shopResult, uploadedGarments],
  );

  const uploadableItems = useMemo(() => {
    const matches = new Map((shopResult?.matches ?? []).map((match) => [match.itemId, match]));
    return items.filter((item) => {
      if (!classifyTryOnGarmentSlot(item)) return false;
      const product = matches.get(item.id)?.product ?? null;
      return !isVerifiedOutfitProduct(product, audience);
    });
  }, [audience, items, shopResult]);

  const savedItems = useMemo(
    () => buildCompleteOutfitTryOnSavedItems(items, shopResult, audience),
    [audience, items, shopResult],
  );

  const referenceItems = job?.referenceOnlyItems ?? payload.referenceOnly;

  useEffect(() => {
    runTokenRef.current += 1;
    setUploadedGarments({});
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

  useEffect(() => {
    return () => {
      runTokenRef.current += 1;
    };
  }, []);

  const handlePersonFile = useCallback(async (file?: File) => {
    if (!file) return;
    if (!ALLOWED_TYPES.includes(file.type)) {
      toast.error("Unsupported image type. Use JPEG, PNG, or WebP.");
      return;
    }
    if (file.size > MAX_IMAGE_BYTES) {
      toast.error("Image must be under 8MB.");
      return;
    }
    try {
      const dataUrl = await fileToDataUrl(file);
      setPersonImage(dataUrl);
      runTokenRef.current += 1;
      setPhase("idle");
      setJob(null);
      setResultImageSrc(null);
      setResultImageError(null);
    } catch {
      toast.error("Could not read that image.");
    }
  }, []);

  const handleGarmentFile = useCallback(async (itemId: string, file?: File) => {
    if (!file) return;
    if (!ALLOWED_TYPES.includes(file.type)) {
      toast.error("Unsupported image type. Use JPEG, PNG, or WebP.");
      return;
    }
    if (file.size > MAX_IMAGE_BYTES) {
      toast.error("Image must be under 8MB.");
      return;
    }
    try {
      const dataUrl = await fileToDataUrl(file);
      setUploadedGarments((prev) => ({ ...prev, [itemId]: dataUrl }));
      runTokenRef.current += 1;
      setPhase("idle");
      setJob(null);
      setResultImageSrc(null);
      setResultImageError(null);
    } catch {
      toast.error("Could not read that garment image.");
    }
  }, []);

  const handleRemoveGarment = useCallback((itemId: string) => {
    setUploadedGarments((prev) => {
      const next = { ...prev };
      delete next[itemId];
      return next;
    });
  }, []);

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

      const deadline =
        Date.now() + PASS_MAX_WAIT_MS * Math.max(1, current.totalSteps ?? 1);
      while (!isTerminal(current.status)) {
        if (Date.now() >= deadline) {
          throw new Error(
            "The try-on job is taking too long. Check the GPU service logs.",
          );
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
      toast.error(
        err instanceof Error && err.message
          ? err.message
          : "Failed to reach the try-on service.",
      );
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
    setIsSaving(true);
    try {
      await apiClient.post<{ savedOutfitId: string }>(
        `${API_ENDPOINTS.tryon}/save/outfit`,
        {
          resultId: job.resultId,
          name: `Complete outfit try-on - ${eventName}`,
          category: "smart_casual",
          occasion: eventName,
          style,
          colors: [...new Set(items.map((item) => item.color).filter(Boolean))],
          budget,
          items: savedItems,
          source: "build_your_look",
        },
      );
      toast.success("Try-on saved to your collection.");
      onSaved?.();
    } catch (err) {
      toast.error(err instanceof Error && err.message ? err.message : "Failed to save.");
    } finally {
      setIsSaving(false);
    }
  }, [budget, eventName, items, job?.resultId, onSaved, savedItems, style]);

  const handleDelete = useCallback(async () => {
    if (!job?.resultId) return;
    setIsDeleting(true);
    try {
      await apiClient.delete(
        `${API_ENDPOINTS.tryonResults}/${encodeURIComponent(job.resultId)}`,
      );
      runTokenRef.current += 1;
      setJob(null);
      setPhase("idle");
      setResultImageSrc(null);
      setResultImageError(null);
      toast.success("Try-on result deleted.");
    } catch {
      toast.error("Failed to delete the result.");
    } finally {
      setIsDeleting(false);
    }
  }, [job?.resultId]);

  const isRunning = phase === "running";
  const canStart = payload.items.length > 0 && Boolean(personImage) && !isRunning;

  return (
    <section className="rounded-3xl border border-white/10 bg-slate-950/60 p-6 backdrop-blur-xl">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-[10px] font-semibold uppercase tracking-[0.22em] text-cyan-300">
            Try it on you
          </p>
          <h2 className="mt-2 text-xl font-semibold text-white">Complete outfit try-on</h2>
          <p className="mt-2 max-w-2xl text-sm leading-relaxed text-slate-400">
            Renders the verified garments from this look onto your photo, one
            supported layer at a time. Shoes, accessories and extra layers are
            listed as reference only. This is an AI-generated preview, not a
            photograph.
          </p>
        </div>
        <span className="inline-flex items-center gap-1 rounded-full border border-white/10 bg-white/[0.04] px-3 py-1 text-[10px] text-slate-300">
          <ShieldCheck className="h-3 w-3" />
          Real provider only
        </span>
      </div>

      <div className="mt-5 grid gap-4 lg:grid-cols-[minmax(0,220px)_1fr]">
        <div className="space-y-3">
          <div className="relative overflow-hidden rounded-2xl border border-white/10 bg-black/30">
            {personImage ? (
              <img
                src={personImage}
                alt="Your uploaded photo for try-on"
                className="aspect-[3/4] w-full object-cover"
              />
            ) : (
              <div className="flex aspect-[3/4] flex-col items-center justify-center gap-2 p-4 text-center text-slate-500">
                <Camera className="h-7 w-7" />
                <p className="text-xs leading-relaxed">
                  Add a clear, full-body photo of yourself.
                </p>
              </div>
            )}
          </div>
          <input
            ref={personInputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            className="hidden"
            onChange={(event) => {
              void handlePersonFile(event.target.files?.[0]);
              event.target.value = "";
            }}
          />
          <Button
            type="button"
            variant="secondary"
            className="w-full gap-2"
            onClick={() => personInputRef.current?.click()}
            disabled={isRunning}
          >
            <UploadCloud className="h-4 w-4" />
            {personImage ? "Change photo" : "Upload your photo"}
          </Button>
        </div>

        <div className="space-y-4">
          <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm font-medium text-white">
                {payload.items.length} garment{payload.items.length === 1 ? "" : "s"} ready
              </p>
              <span className="text-[11px] text-slate-500">
                {referenceItems.length} reference-only
              </span>
            </div>
            {payload.items.length > 0 ? (
              <ul className="mt-2 flex flex-wrap gap-1.5">
                {payload.items.map((item) => (
                  <li
                    key={item.itemId}
                    className="rounded-full border border-emerald-400/20 bg-emerald-400/10 px-2.5 py-1 text-[11px] text-emerald-100"
                  >
                    {item.name}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-2 text-xs leading-relaxed text-amber-200">
                No garment image is attached yet. Upload a garment photo saved from
                Amazon, Flipkart, Ajio, Meesho, or your device below to try it on.
              </p>
            )}
            {uploadableItems.length > 0 ? (
              <div className="mt-3 space-y-2 border-t border-white/10 pt-3">
                <p className="text-[11px] font-medium text-slate-300">
                  Upload garment photos for items without a DB listing
                </p>
                <div className="grid gap-2 sm:grid-cols-2">
                  {uploadableItems.map((item) => {
                    const preview = uploadedGarments[item.id];
                    return (
                      <div
                        key={item.id}
                        className="flex items-center justify-between gap-2 rounded-xl border border-white/10 bg-black/20 px-3 py-2"
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          {preview ? (
                            <img
                              src={preview}
                              alt={item.name}
                              className="h-9 w-9 shrink-0 rounded-lg border border-white/10 object-cover"
                            />
                          ) : null}
                          <div className="min-w-0">
                            <p className="truncate text-xs font-medium text-white">{item.name}</p>
                            <p className="text-[10px] text-slate-400">{item.category}</p>
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <label className="cursor-pointer rounded-lg border border-cyan-300/30 bg-cyan-300/10 px-2.5 py-1 text-[11px] font-semibold text-cyan-100 transition-colors hover:bg-cyan-300/20">
                            {preview ? "Change" : "Upload"}
                            <input
                              type="file"
                              accept="image/jpeg,image/png,image/webp"
                              className="hidden"
                              disabled={isRunning}
                              onChange={(event) => {
                                void handleGarmentFile(item.id, event.target.files?.[0]);
                                event.target.value = "";
                              }}
                            />
                          </label>
                          {preview ? (
                            <button
                              type="button"
                              onClick={() => handleRemoveGarment(item.id)}
                              disabled={isRunning}
                              aria-label={`Remove ${item.name} garment photo`}
                              className="rounded-lg border border-white/10 px-2 py-1 text-[11px] text-slate-400 transition-colors hover:text-white"
                            >
                              Remove
                            </button>
                          ) : null}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : null}
            {referenceItems.length > 0 ? (
              <ul className="mt-3 space-y-1.5">
                {referenceItems.map((item) => (
                  <li key={item.itemId} className="text-[11px] leading-relaxed text-slate-400">
                    <span className="font-medium text-slate-300">{item.name}</span>
                    {" — "}
                    {item.reason}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              className="gap-2"
              onClick={() => void handleStart()}
              disabled={!canStart}
            >
              {isRunning ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Sparkles className="h-4 w-4" />
              )}
              {isRunning
                ? "Rendering..."
                : phase === "success"
                  ? "Render again"
                  : "Try on this outfit"}
            </Button>
            {phase === "error" || phase === "needs_config" ? (
              <Button
                type="button"
                variant="outline"
                className="gap-2"
                onClick={() => void handleStart()}
                disabled={!canStart}
              >
                <RefreshCcw className="h-4 w-4" />
                Retry
              </Button>
            ) : null}
          </div>

          {job && (isRunning || phase === "error" || phase === "needs_config") ? (
            <div className="rounded-2xl border border-white/10 bg-black/20 p-4 text-xs text-slate-300">
              <div className="flex items-center justify-between gap-3">
                <span>
                  {STAGE_LABELS[job.stage] ?? job.stage}
                  {job.totalSteps > 0 ? ` · step ${job.step}/${job.totalSteps}` : ""}
                </span>
                {job.progressSupported ? <span>{job.progress}%</span> : null}
              </div>
              {job.progressSupported ? (
                <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/10">
                  <div
                    className="h-full rounded-full bg-cyan-300 transition-all"
                    style={{ width: `${Math.min(100, Math.max(0, job.progress))}%` }}
                  />
                </div>
              ) : null}
              <p className="mt-2 text-slate-400">
                {job.currentItemLabel ? `Current garment: ${job.currentItemLabel}. ` : ""}
                {job.error || job.message}
              </p>
            </div>
          ) : null}

          {phase === "needs_config" ? (
            <div className="rounded-2xl border border-amber-400/25 bg-amber-400/10 p-4 text-xs leading-relaxed text-amber-100">
              <div className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <div className="space-y-1.5">
                  <p>
                    {job?.message ||
                      "Complete outfit try-on is not configured on the API server. No result was simulated."}
                  </p>
                  <p className="text-amber-200/80">
                    Free setup (no paid subscription): run{" "}
                    <code className="rounded bg-black/30 px-1 py-0.5">inference-service/</code> on a
                    free Google Colab T4 GPU and set{" "}
                    <code className="rounded bg-black/30 px-1 py-0.5">VTON_SERVICE_URL</code> in{" "}
                    <code className="rounded bg-black/30 px-1 py-0.5">apps/api/.env</code>.
                  </p>
                </div>
              </div>
            </div>
          ) : null}

          {phase === "running" && job ? (
            <p className="text-xs leading-relaxed text-slate-500">
              Rendering {job.generatedItems.length} supported garment
              {job.generatedItems.length === 1 ? "" : "s"} in sequence. Each pass
              uses the previous pass result, so this can take a few minutes.
            </p>
          ) : null}

          {phase === "success" && job ? (
            <div className="overflow-hidden rounded-2xl border border-white/10 bg-black/20">
              <div className="flex items-center justify-between gap-3 border-b border-white/5 px-4 py-2.5">
                <p className="text-[10px] font-semibold uppercase tracking-[0.22em] text-cyan-300">
                  Try-on result
                </p>
                <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/25 bg-emerald-400/10 px-2.5 py-1 text-[10px] text-emerald-200">
                  <ShieldCheck className="h-3 w-3" />
                  {providerLabel(job.provider)}
                </span>
              </div>
              <div className="flex justify-center bg-[radial-gradient(ellipse_at_center,rgba(255,255,255,0.05),transparent_65%)] p-4">
                {resultImageSrc ? (
                  <img
                    src={resultImageSrc}
                    alt="AI-generated complete outfit try-on on your photo"
                    className="max-h-[70vh] w-full max-w-md rounded-xl object-contain"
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
              <div className="space-y-2 border-t border-white/5 px-4 py-3 text-[11px] text-slate-500">
                <p>{job.message}</p>
                {job.generatedItems.length > 0 ? (
                  <p>
                    Rendered: {job.generatedItems.map((item) => item.productTitle || item.name).join(", ")}
                  </p>
                ) : null}
                {job.referenceOnlyItems.length > 0 ? (
                  <p>
                    Reference only:{" "}
                    {job.referenceOnlyItems.map((item) => item.name).join(", ")}
                  </p>
                ) : null}
              </div>
              <div className="flex flex-wrap gap-2 border-t border-white/5 px-4 py-3">
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  className="gap-2"
                  onClick={() => void handleDownload()}
                >
                  <DownloadCloud className="h-3.5 w-3.5" />
                  Download
                </Button>
                <Button
                  type="button"
                  size="sm"
                  className="gap-2"
                  onClick={() => void handleSave()}
                  disabled={isSaving || !job.resultId}
                >
                  {isSaving ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Save className="h-3.5 w-3.5" />
                  )}
                  {isSaving ? "Saving..." : "Save to outfits"}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="gap-2"
                  onClick={() => void handleDelete()}
                  disabled={isDeleting || !job.resultId}
                >
                  {isDeleting ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Trash2 className="h-3.5 w-3.5" />
                  )}
                  Delete result
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </section>
  );
}
