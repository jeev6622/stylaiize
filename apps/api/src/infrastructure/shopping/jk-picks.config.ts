/**
 * Resolved configuration for the JK Pick local catalog integration.
 *
 * JK Pick is a local, men's-only store. The integration is read-only: it either
 * reads the JK Pick MongoDB directly (primary) or calls the JK Pick Express API
 * (fallback). Nothing here writes to the JK Pick database.
 */

export type JkPicksMode = "mongo" | "http";

export interface JkPicksConfig {
  mode: JkPicksMode;
  enabled: boolean;
  mongoUri: string;
  dbName: string;
  uploadsDir: string;
  uploadsUrlPrefix: string;
  apiUrl: string;
  storeUrl: string;
  timeoutMs: number;
  imageTimeoutMs: number;
  apiPublicUrl: string;
}

/** Subset of the parsed env that the resolver reads (kept loose for tests). */
export interface JkPicksEnvLike {
  API_PUBLIC_URL?: string;
  JKPICK_ENABLED?: boolean;
  JKPICK_MODE?: string;
  JKPICK_MONGO_URI?: string;
  JKPICK_DB_NAME?: string;
  JKPICK_UPLOADS_DIR?: string;
  JKPICK_UPLOADS_URL_PREFIX?: string;
  JKPICK_API_URL?: string;
  JKPICK_STORE_URL?: string;
  JKPICK_TIMEOUT_MS?: number;
  JKPICK_IMAGE_TIMEOUT_MS?: number;
  JK_PICKS_ENABLED?: boolean;
  JK_PICKS_API_URL?: string;
  JK_PICKS_STORE_URL?: string;
  JK_PICKS_TIMEOUT_MS?: number;
}

const DEFAULT_DB_NAME = "asquare-mens-wear";
const DEFAULT_UPLOADS_PREFIX = "/jkpick-uploads";

function normalizePrefix(value: string | undefined): string {
  const trimmed = (value ?? "").trim();
  if (!trimmed) return DEFAULT_UPLOADS_PREFIX;
  const withSlash = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  const withoutTrailing = withSlash.replace(/\/+$/, "");
  return withoutTrailing || DEFAULT_UPLOADS_PREFIX;
}

function trim(value: string | undefined): string {
  return (value ?? "").trim();
}

function trimBaseUrl(value: string | undefined): string {
  return trim(value).replace(/\/+$/, "");
}

export function resolveJkPicksConfig(source: JkPicksEnvLike): JkPicksConfig {
  const mongoUri = trim(source.JKPICK_MONGO_URI);
  const apiUrl = trim(source.JKPICK_API_URL) || trim(source.JK_PICKS_API_URL);
  const storeUrl = trim(source.JKPICK_STORE_URL) || trim(source.JK_PICKS_STORE_URL);

  const requestedMode = trim(source.JKPICK_MODE).toLowerCase();
  const mode: JkPicksMode =
    requestedMode === "http"
      ? "http"
      : requestedMode === "mongo"
        ? "mongo"
        : mongoUri
          ? "mongo"
          : apiUrl
            ? "http"
            : "mongo";

  const enabledFlag = Boolean(source.JKPICK_ENABLED || source.JK_PICKS_ENABLED);
  // Presence of the read-only Mongo URI is enough to enable the provider, so a
  // developer only has to point JKPICK_MONGO_URI at the local JK Pick database.
  const enabled = enabledFlag || Boolean(mongoUri);

  const timeoutMs =
    source.JKPICK_TIMEOUT_MS ?? source.JK_PICKS_TIMEOUT_MS ?? 8_000;

  return {
    mode,
    enabled,
    mongoUri,
    dbName: trim(source.JKPICK_DB_NAME) || DEFAULT_DB_NAME,
    uploadsDir: trim(source.JKPICK_UPLOADS_DIR),
    uploadsUrlPrefix: normalizePrefix(source.JKPICK_UPLOADS_URL_PREFIX),
    apiUrl,
    storeUrl,
    timeoutMs,
    imageTimeoutMs:
      source.JKPICK_IMAGE_TIMEOUT_MS ?? source.JKPICK_TIMEOUT_MS ?? timeoutMs,
    apiPublicUrl: trimBaseUrl(source.API_PUBLIC_URL),
  };
}

/** True when the provider has everything it needs to serve men's products. */
export function isJkPicksReady(config: JkPicksConfig): boolean {
  if (!config.enabled) return false;
  if (!config.storeUrl) return false;
  if (config.mode === "mongo") return Boolean(config.mongoUri);
  return Boolean(config.apiUrl);
}
