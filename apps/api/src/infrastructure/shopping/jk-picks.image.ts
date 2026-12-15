/**
 * JK Pick image handling.
 *
 * JK Pick stores product images either as absolute URLs (Cloudinary/Unsplash)
 * or as relative paths such as `/uploads/<uuid>.jpg`. Relative paths point at
 * files on the JK Pick backend's `uploads/` directory, which the stylAIze API
 * serves read-only under `JKPICK_UPLOADS_URL_PREFIX`.
 *
 * A product image is only considered usable ("verified") when:
 *  - it is a local file that actually exists on disk, or
 *  - it is a remote URL that returns 2xx with an `image/*` content type.
 */
import { existsSync } from "node:fs";
import path from "node:path";

export interface JkImageContext {
  /** Absolute path to the JK Pick `uploads` directory. */
  uploadsDir: string;
  /** Public base URL of the stylAIze API (e.g. http://localhost:4000). */
  apiPublicUrl: string;
  /** Public path the API serves the uploads from (e.g. /jkpick-uploads). */
  uploadsUrlPrefix: string;
}

export type JkImageCandidate =
  | { kind: "local"; url: string; filePath: string }
  | { kind: "remote"; url: string };

const REMOTE_VERIFY_TTL_MS = 10 * 60 * 1000;
const remoteVerifyCache = new Map<string, { ok: boolean; expiresAt: number }>();

function isHttpUrl(value: string): boolean {
  return /^https?:\/\//i.test(value);
}

function extractUploadFilename(value: string): string | null {
  const normalized = value.replace(/\\/g, "/");
  const noQuery = normalized.split("?")[0]?.split("#")[0] ?? "";
  const uploadsIdx = noQuery.toLowerCase().indexOf("/uploads/");
  let filename: string;
  if (uploadsIdx >= 0) {
    filename = noQuery.slice(uploadsIdx + "/uploads/".length);
  } else if (noQuery.toLowerCase().startsWith("uploads/")) {
    filename = noQuery.slice("uploads/".length);
  } else {
    filename = noQuery.split("/").pop() ?? "";
  }
  try {
    filename = decodeURIComponent(filename);
  } catch {
    // keep raw filename if it is not valid percent-encoding
  }
  filename = filename.trim();
  if (!filename) return null;
  if (filename.includes("..") || filename.includes("/") || filename.includes("\\")) {
    return null;
  }
  return filename;
}

/**
 * Resolve one raw JK Pick image entry into a local (on-disk) or remote
 * candidate. Returns null for empty or unsafe values.
 */
export function resolveJkImageCandidate(
  rawImage: string | null | undefined,
  ctx: JkImageContext,
): JkImageCandidate | null {
  const value = (rawImage ?? "").trim();
  if (!value) return null;

  if (isHttpUrl(value)) {
    return { kind: "remote", url: value };
  }

  if (!ctx.uploadsDir) return null;
  const filename = extractUploadFilename(value);
  if (!filename) return null;

  const filePath = path.join(ctx.uploadsDir, filename);
  const prefix = ctx.uploadsUrlPrefix.replace(/\/+$/, "");
  const base = ctx.apiPublicUrl.replace(/\/+$/, "");
  const url = `${base}${prefix}/${encodeURIComponent(filename)}`;
  return { kind: "local", url, filePath };
}

/** Whether a resolved local candidate points at an existing file. */
export function localImageExists(filePath: string): boolean {
  try {
    return existsSync(filePath);
  } catch {
    return false;
  }
}

export interface VerifyRemoteImageOptions {
  timeoutMs: number;
  fetchImpl?: typeof fetch;
}

/** Verify a remote image by checking status 2xx + `image/*` content type. */
export async function verifyRemoteImage(
  url: string,
  options: VerifyRemoteImageOptions,
): Promise<boolean> {
  const cached = remoteVerifyCache.get(url);
  if (cached && cached.expiresAt > Date.now()) return cached.ok;

  const fetchImpl = options.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs);
  let ok = false;
  try {
    const response = await fetchImpl(url, {
      method: "GET",
      headers: { Accept: "image/*" },
      signal: controller.signal,
    });
    if (response.ok) {
      const contentType = (response.headers.get("content-type") ?? "")
        .split(";")[0]
        .trim()
        .toLowerCase();
      ok = contentType.startsWith("image/");
    }
    // We only need the headers; never download the whole image.
    try {
      await response.body?.cancel();
    } catch {
      // ignore cancellation errors
    }
  } catch {
    ok = false;
  } finally {
    clearTimeout(timer);
  }

  remoteVerifyCache.set(url, { ok, expiresAt: Date.now() + REMOTE_VERIFY_TTL_MS });
  return ok;
}

export type VerifyCandidateOptions = VerifyRemoteImageOptions;

/** Verify a resolved image candidate (local existence or remote fetch). */
export async function verifyImageCandidate(
  candidate: JkImageCandidate,
  options: VerifyCandidateOptions,
): Promise<boolean> {
  if (candidate.kind === "local") return localImageExists(candidate.filePath);
  return verifyRemoteImage(candidate.url, options);
}

export type PickVerifiedImageOptions = VerifyRemoteImageOptions;

/**
 * Return the first image that resolves and verifies, or null. This is the
 * single gate that guarantees no placeholder/guessed images reach the UI.
 */
export async function pickFirstVerifiedImage(
  rawImages: string[] | undefined,
  ctx: JkImageContext,
  options: PickVerifiedImageOptions,
): Promise<{ url: string; candidate: JkImageCandidate } | null> {
  for (const raw of rawImages ?? []) {
    const candidate = resolveJkImageCandidate(raw, ctx);
    if (!candidate) continue;
    if (await verifyImageCandidate(candidate, options)) {
      return { url: candidate.url, candidate };
    }
  }
  return null;
}

/** Test-only helper to clear the remote verification cache. */
export function clearJkImageCache(): void {
  remoteVerifyCache.clear();
}
