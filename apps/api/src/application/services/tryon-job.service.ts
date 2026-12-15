import { randomUUID } from "node:crypto";
import type {
  CompleteOutfitTryOnItemInput,
  CompleteOutfitTryOnJob,
  CompleteOutfitTryOnReferenceItem,
  CompleteOutfitTryOnRenderedItem,
  ShopAudience,
  VirtualTryOnJob,
  VirtualTryOnJobStage,
  VirtualTryOnJobStatus,
} from "@stylaiize/shared";
import { env } from "@/config/env";
import { tryOnResultRepository } from "@/infrastructure/repos/try-on-result.repo";
import { resolveVtonProvider } from "@/infrastructure/vton/factory";
import {
  isVtonJobProvider,
  type VtonJobProviderPort,
  type VtonJobResult,
  type VtonProviderPort,
  type VtonRemoteJob,
  type VtonRequest,
} from "@/infrastructure/vton/vton.interface";
import { fetchRemoteImage } from "@/infrastructure/vton/utils";
import { NotFoundError } from "@/utils/errors";
import { logError } from "@/utils/logger";
import {
  planCompleteOutfitTryOn,
  type CompleteOutfitTryOnPlan,
} from "./complete-outfit-try-on.service";
import { vtonConfigGuidance } from "./tryon.service";

export interface TryOnJobInput {
  personImage: string;
  garmentImage: string;
  category?: string;
  garmentLabel?: string;
  userId: string;
}

export interface CompleteOutfitTryOnJobInput {
  personImage: string;
  eventName: string;
  style?: string;
  audience?: ShopAudience;
  items: CompleteOutfitTryOnItemInput[];
  userId: string;
}

interface CompleteOutfitInternalInput {
  personImage: string;
  eventName: string;
  style?: string;
  audience?: ShopAudience;
  plan: CompleteOutfitTryOnPlan;
}

type JobState = VirtualTryOnJob & {
  resultKind?: "complete_outfit";
  generatedItems?: CompleteOutfitTryOnRenderedItem[];
  referenceOnlyItems?: CompleteOutfitTryOnReferenceItem[];
  totalSteps?: number;
  step?: number;
  currentItemLabel?: string | null;
};

interface InternalJob {
  state: JobState;
  input: VtonRequest | null;
  outfit: CompleteOutfitInternalInput | null;
  provider: VtonProviderPort | null;
  remoteJobId: string | null;
  /** The provider is finished; the result is still being persisted. */
  remoteSucceeded: boolean;
  startedAt: number;
}

const jobs = new Map<string, InternalJob>();
const JOB_TTL_MS = 60 * 60 * 1000;
const MAX_JOBS = 200;
const MAX_CONSECUTIVE_POLL_ERRORS = 5;

const STAGES = new Set<VirtualTryOnJobStage>([
  "queued",
  "loading_model",
  "validating",
  "masking",
  "pose",
  "encoding",
  "diffusion",
  "decoding",
  "saving",
  "running",
  "done",
]);

function nowIso(): string {
  return new Date().toISOString();
}

function normalizeStage(stage: string): VirtualTryOnJobStage {
  return STAGES.has(stage as VirtualTryOnJobStage)
    ? (stage as VirtualTryOnJobStage)
    : "running";
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function pruneJobs(): void {
  const cutoff = Date.now() - JOB_TTL_MS;
  for (const [id, job] of jobs) {
    const finished =
      job.state.status === "succeeded" ||
      job.state.status === "failed" ||
      job.state.status === "not_configured";
    if (finished && new Date(job.state.updatedAt).getTime() < cutoff) {
      jobs.delete(id);
    }
  }

  if (jobs.size <= MAX_JOBS) return;
  const removable = [...jobs.entries()]
    .filter(
      ([, job]) =>
        job.state.status === "succeeded" ||
        job.state.status === "failed" ||
        job.state.status === "not_configured",
    )
    .sort(
      ([, a], [, b]) =>
        new Date(a.state.updatedAt).getTime() -
        new Date(b.state.updatedAt).getTime(),
    );
  for (const [id] of removable) {
    if (jobs.size <= MAX_JOBS) break;
    jobs.delete(id);
  }
}

function updateJob(
  job: InternalJob,
  patch: Partial<JobState>,
): void {
  job.state = { ...job.state, ...patch, updatedAt: nowIso() };
}

function applyRemote(job: InternalJob, remote: VtonRemoteJob): void {
  if (remote.status === "succeeded") {
    // Do not expose "succeeded" until the image is stored: polling clients would
    // otherwise receive a succeeded job with resultImageUrl still null.
    job.remoteSucceeded = true;
    updateJob(job, {
      status: "running",
      stage: "saving",
      progress: remote.progress,
      ...(remote.message ? { message: remote.message } : {}),
      ...(typeof remote.processingTimeMs === "number"
        ? { processingTimeMs: remote.processingTimeMs }
        : {}),
    });
    return;
  }

  const status: VirtualTryOnJobStatus =
    remote.status === "failed"
      ? "failed"
      : remote.status === "queued"
        ? "queued"
        : "running";
  updateJob(job, {
    status,
    stage: normalizeStage(remote.stage),
    progress: remote.progress,
    ...(remote.message ? { message: remote.message } : {}),
    ...(remote.error ? { error: remote.error } : {}),
    ...(typeof remote.processingTimeMs === "number"
      ? { processingTimeMs: remote.processingTimeMs }
      : {}),
  });
}

async function persistResult(
  job: InternalJob,
  input: VtonRequest,
  provider: VtonProviderPort,
  image: { data: Buffer; mimeType: string },
  processingTimeMs: number,
) {
  const stored = await tryOnResultRepository().create({
    userId: job.state.userId,
    provider: provider.provider,
    category: input.category ?? null,
    personImage: input.personImage,
    garmentImage: input.garmentImage,
    garmentLabel: input.garmentLabel ?? null,
    resultImage: image.data.toString("base64"),
    mimeType: image.mimeType,
    sourceUrl: null,
    processingTimeMs,
  });

  updateJob(job, {
    status: "succeeded",
    stage: "done",
    progress: 100,
    message: "Try-on completed.",
    error: null,
    resultId: stored.id,
    resultImageUrl: `/api/v1/tryon/results/${stored.id}/image`,
    processingTimeMs,
  });
}

async function runAsyncJob(
  job: InternalJob,
  provider: VtonJobProviderPort,
  input: VtonRequest,
): Promise<void> {
  const deadline = job.startedAt + env.VTON_JOB_MAX_MS;
  let consecutiveErrors = 0;

  try {
    const created = await provider.createJob(input);
    job.remoteJobId = created.id;
    applyRemote(job, created);

    while (Date.now() < deadline) {
      if (job.remoteSucceeded) {
        const image = await provider.getJobResult(created.id);
        const processingTimeMs =
          job.state.processingTimeMs ?? Date.now() - job.startedAt;
        await persistResult(job, input, provider, image, processingTimeMs);
        return;
      }
      if (job.state.status === "failed") {
        throw new Error(job.state.error ?? "IDM-VTON inference failed.");
      }

      await sleep(env.VTON_JOB_POLL_MS);
      if (Date.now() >= deadline) break;

      try {
        const remote = await provider.getJob(created.id);
        consecutiveErrors = 0;
        applyRemote(job, remote);
      } catch (err) {
        consecutiveErrors += 1;
        if (consecutiveErrors >= MAX_CONSECUTIVE_POLL_ERRORS) throw err;
      }
    }

    throw new Error(
      `IDM-VTON did not finish within ${Math.round(env.VTON_JOB_MAX_MS / 1000)}s.`,
    );
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Virtual try-on inference failed.";
    logError("Async try-on job failed", err);
    updateJob(job, {
      status: "failed",
      stage: "running",
      message: "Try-on inference failed.",
      error: message,
    });
  } finally {
    job.input = null;
  }
}

async function runLegacyJob(
  job: InternalJob,
  provider: VtonProviderPort,
  input: VtonRequest,
): Promise<void> {
  try {
    const started = Date.now();
    const result = await provider.tryOn(input);
    if (!result.imageData) {
      throw new Error(
        "The provider returned no image bytes; detailed progress is unavailable for legacy endpoints.",
      );
    }
    await persistResult(
      job,
      input,
      provider,
      {
        data: Buffer.from(result.imageData, "base64"),
        mimeType: result.mimeType ?? "image/png",
      },
      result.processingTimeMs ?? Date.now() - started,
    );
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Virtual try-on inference failed.";
    logError("Legacy try-on job failed", err);
    updateJob(job, {
      status: "failed",
      stage: "running",
      message: "Try-on inference failed.",
      error: message,
    });
  } finally {
    job.input = null;
  }
}

function startJob(
  job: InternalJob,
  provider: VtonProviderPort,
  input: VtonRequest,
): void {
  if (isVtonJobProvider(provider)) {
    void runAsyncJob(job, provider, input);
  } else {
    void runLegacyJob(job, provider, input);
  }
}

export function createTryOnJob(input: TryOnJobInput): VirtualTryOnJob {
  pruneJobs();

  const provider = resolveVtonProvider();
  const now = nowIso();
  const id = randomUUID();

  if (!provider) {
    const job: InternalJob = {
      state: {
        id,
        userId: input.userId,
        provider: null,
        status: "not_configured",
        stage: "queued",
        progress: 0,
        progressSupported: false,
        message: vtonConfigGuidance(),
        error: null,
        resultId: null,
        resultImageUrl: null,
        processingTimeMs: null,
        createdAt: now,
        updatedAt: now,
      },
      input: null,
      outfit: null,
      provider: null,
      remoteJobId: null,
      remoteSucceeded: false,
      startedAt: Date.now(),
    };
    jobs.set(id, job);
    return job.state;
  }

  const progressSupported = isVtonJobProvider(provider);
  const job: InternalJob = {
    state: {
      id,
      userId: input.userId,
      provider: provider.provider,
      status: "queued",
      stage: "queued",
      progress: 0,
      progressSupported,
      message: progressSupported
        ? "Queued for IDM-VTON inference."
        : "Queued for inference. This provider does not expose detailed progress.",
      error: null,
      resultId: null,
      resultImageUrl: null,
      processingTimeMs: null,
      createdAt: now,
      updatedAt: now,
    },
    input: {
      personImage: input.personImage,
      garmentImage: input.garmentImage,
      category: input.category,
      garmentLabel: input.garmentLabel,
    },
    outfit: null,
    provider,
    remoteJobId: null,
    remoteSucceeded: false,
    startedAt: Date.now(),
  };

  jobs.set(id, job);
  startJob(job, provider, job.input!);
  return job.state;
}

export function getTryOnJob(userId: string, jobId: string): VirtualTryOnJob {
  const job = jobs.get(jobId);
  if (!job || job.state.userId !== userId) {
    throw new NotFoundError("Try-on job not found.");
  }
  return job.state;
}
function completeOutfitProgress(
  passIndex: number,
  totalSteps: number,
  passProgress: number,
): number {
  const safeTotal = Math.max(1, totalSteps);
  const clamped = Math.max(0, Math.min(100, passProgress));
  return Math.min(99, Math.round(((passIndex + clamped / 100) / safeTotal) * 100));
}

async function runCompleteOutfitPass(
  job: InternalJob,
  provider: VtonJobProviderPort,
  request: VtonRequest,
  deadline: number,
  passIndex: number,
  totalSteps: number,
  label: string,
): Promise<VtonJobResult> {
  let consecutiveErrors = 0;
  const created = await provider.createJob(request);
  job.remoteJobId = created.id;
  let current = created;

  while (Date.now() < deadline) {
    if (current.status === "succeeded") {
      return provider.getJobResult(created.id);
    }
    if (current.status === "failed") {
      throw new Error(current.error ?? "IDM-VTON inference failed.");
    }

    updateJob(job, {
      status: "running",
      stage: normalizeStage(current.stage),
      progress: completeOutfitProgress(passIndex, totalSteps, current.progress),
      message: `Rendering ${label} (${passIndex + 1}/${totalSteps})${current.message ? ` · ${current.message}` : ""}`,
      step: passIndex + 1,
      currentItemLabel: label,
    });

    await sleep(env.VTON_JOB_POLL_MS);
    if (Date.now() >= deadline) break;

    try {
      current = await provider.getJob(created.id);
      consecutiveErrors = 0;
    } catch (err) {
      consecutiveErrors += 1;
      if (consecutiveErrors >= MAX_CONSECUTIVE_POLL_ERRORS) throw err;
    }
  }

  throw new Error(
    `Complete outfit try-on did not finish within ${Math.round((env.VTON_JOB_MAX_MS * totalSteps) / 1000)}s.`,
  );
}

async function runCompleteOutfitJob(
  job: InternalJob,
  provider: VtonProviderPort,
  outfit: CompleteOutfitInternalInput,
): Promise<void> {
  const totalSteps = outfit.plan.rendered.length;
  const deadline = job.startedAt + env.VTON_JOB_MAX_MS * Math.max(1, totalSteps);
  let personImage = outfit.personImage;
  let finalImage: VtonJobResult | null = null;
  let processingTimeMs = 0;

  try {
    for (let index = 0; index < totalSteps; index += 1) {
      const item = outfit.plan.rendered[index];
      const label = item.productTitle.trim() || item.name;
      const passStarted = Date.now();

      updateJob(job, {
        status: "running",
        stage: "loading_model",
        progress: completeOutfitProgress(index, totalSteps, 0),
        message: `Preparing ${label} (${index + 1}/${totalSteps})...`,
        step: index + 1,
        currentItemLabel: label,
      });

      const inlineGarment = outfit.plan.garmentImagesByItemId?.[item.itemId];
      let garmentImage: string;
      if (inlineGarment) {
        garmentImage = inlineGarment;
      } else if (item.productImageUrl) {
        const garment = await fetchRemoteImage(item.productImageUrl, {
          timeoutMs: Math.min(env.VTON_TIMEOUT_MS, 30_000),
        });
        garmentImage = `data:${garment.mimeType};base64,${garment.base64}`;
      } else {
        throw new Error(`No garment image was available for ${label}.`);
      }
      const request: VtonRequest = {
        personImage,
        garmentImage,
        category: item.slot,
        garmentLabel: label,
      };

      let image: VtonJobResult;
      if (isVtonJobProvider(provider)) {
        image = await runCompleteOutfitPass(
          job,
          provider,
          request,
          deadline,
          index,
          totalSteps,
          label,
        );
        processingTimeMs += Date.now() - passStarted;
      } else {
        const result = await provider.tryOn(request);
        if (result.imageData) {
          image = {
            data: Buffer.from(result.imageData, "base64"),
            mimeType: result.mimeType ?? "image/png",
          };
        } else if (result.resultImageUrl) {
          const remote = await fetchRemoteImage(result.resultImageUrl);
          image = {
            data: Buffer.from(remote.base64, "base64"),
            mimeType: remote.mimeType,
          };
        } else {
          throw new Error("The provider returned no image for a complete outfit pass.");
        }
        processingTimeMs += result.processingTimeMs ?? Date.now() - passStarted;
      }

      finalImage = image;
      personImage = `data:${image.mimeType};base64,${image.data.toString("base64")}`;
      updateJob(job, {
        progress: completeOutfitProgress(index + 1, totalSteps, 0),
        message: `Rendered ${label} (${index + 1}/${totalSteps}).`,
      });
    }

    if (!finalImage) {
      throw new Error("No garment could be rendered for this outfit.");
    }

    const labels = outfit.plan.rendered.map((item) => item.name).join(" + ");
    const stored = await tryOnResultRepository().create({
      userId: job.state.userId,
      provider: provider.provider,
      category: "complete_outfit",
      personImage: null,
      garmentImage: null,
      garmentLabel: `Complete outfit: ${labels}`.slice(0, 160),
      resultImage: finalImage.data.toString("base64"),
      mimeType: finalImage.mimeType,
      sourceUrl: null,
      processingTimeMs,
    });

    const referenceNote =
      outfit.plan.referenceOnly.length > 0
        ? ` ${outfit.plan.referenceOnly.length} item(s) remain reference-only.`
        : "";
    updateJob(job, {
      status: "succeeded",
      stage: "done",
      progress: 100,
      message: `Complete outfit rendered with ${outfit.plan.rendered.length} garment(s).${referenceNote}`,
      error: null,
      resultId: stored.id,
      resultImageUrl: `/api/v1/tryon/results/${stored.id}/image`,
      processingTimeMs,
      step: totalSteps,
      currentItemLabel: null,
    });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Complete outfit try-on failed.";
    logError("Complete outfit try-on job failed", err);
    updateJob(job, {
      status: "failed",
      stage: "running",
      message: "Complete outfit try-on failed.",
      error: message,
      currentItemLabel: null,
    });
  } finally {
    job.input = null;
    job.outfit = null;
  }
}

export async function createCompleteOutfitTryOnJob(
  input: CompleteOutfitTryOnJobInput,
): Promise<CompleteOutfitTryOnJob> {
  pruneJobs();

  const plan = await planCompleteOutfitTryOn(input.items);
  const provider = resolveVtonProvider();
  const totalSteps = plan.rendered.length;
  const now = nowIso();
  const id = randomUUID();
  const hasWork = Boolean(provider) && totalSteps > 0;

  const state: JobState = {
    id,
    userId: input.userId,
    provider: provider?.provider ?? null,
    status: !provider ? "not_configured" : totalSteps > 0 ? "queued" : "failed",
    stage: "queued",
    progress: 0,
    progressSupported: Boolean(provider && isVtonJobProvider(provider)),
    message: !provider
      ? vtonConfigGuidance()
      : totalSteps === 0
        ? "No selected product has a verified image that can be rendered by virtual try-on."
        : totalSteps === 1
          ? "Queued to render 1 garment."
          : `Queued to render ${totalSteps} garments in sequence.`,
    error:
      provider && totalSteps === 0
        ? "None of the selected products can be rendered by the current try-on model."
        : null,
    resultId: null,
    resultImageUrl: null,
    processingTimeMs: null,
    createdAt: now,
    updatedAt: now,
    resultKind: "complete_outfit",
    generatedItems: plan.rendered,
    referenceOnlyItems: plan.referenceOnly,
    totalSteps,
    step: 0,
    currentItemLabel: null,
  };

  const job: InternalJob = {
    state,
    input: null,
    outfit: hasWork
      ? {
          personImage: input.personImage,
          eventName: input.eventName,
          style: input.style,
          audience: input.audience,
          plan,
        }
      : null,
    provider,
    remoteJobId: null,
    remoteSucceeded: false,
    startedAt: Date.now(),
  };

  jobs.set(id, job);
  if (provider && hasWork) {
    void runCompleteOutfitJob(job, provider, job.outfit!);
  }
  return state as CompleteOutfitTryOnJob;
}
