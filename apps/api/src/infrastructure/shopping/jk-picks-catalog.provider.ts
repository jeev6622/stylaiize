/**
 * JK Pick shopping provider — the approved MEN'S-only catalogue.
 *
 * Primary mode reads the JK Pick MongoDB directly (read-only, dedicated
 * connection, native driver via mongoose). Fallback mode talks to the JK Pick
 * Express API. Either way, only products whose first image actually resolves
 * are returned: no placeholders, mocks or guessed products.
 */
import mongoose from "mongoose";
import type { Product, ShopAudience, ShoppingProviderState } from "@stylaiize/shared";
import { env } from "@/config/env";
import { inferStyleTags } from "./catalog-attributes";
import { logWarn } from "@/utils/logger";
import { ShoppingNotConfiguredError } from "./errors";
import type {
  ShoppingProviderHealth,
  ShoppingProviderPort,
  ShoppingSearchInput,
  ShoppingSearchResult,
} from "./shopping.interface";
import {
  isJkPicksReady,
  resolveJkPicksConfig,
  type JkPicksConfig,
} from "./jk-picks.config";
import {
  mapJkProduct,
  resolveJkCategoryQuery,
  resolveJkSlot,
  type JkRawProduct,
  type JkSlot,
} from "./jk-picks.mapper";
import {
  resolveJkImageCandidate,
  verifyImageCandidate,
  type JkImageCandidate,
  type JkImageContext,
} from "./jk-picks.image";
import {
  rankJkCandidates,
  tokenizeQuery,
  type JkMatchCandidate,
} from "./jk-picks.matcher";

const SOURCE_LABEL = "JK Pick";
const PROVIDER_ID = "jk_picks";
const ID_PREFIX = "jkp_";
const DEFAULT_PAGE_SIZE = 12;
const MAX_CANDIDATES = 60;
const PRODUCT_PATH = "product";

export interface JkProductQuery {
  categories: string[] | null;
  tokens: string[];
}

export interface JkPicksRepository {
  find(query: JkProductQuery, limit: number): Promise<JkRawProduct[]>;
  findBySlug(slug: string): Promise<JkRawProduct | null>;
}

export interface JkPicksDependencies {
  repository?: JkPicksRepository;
  fetchImpl?: typeof fetch;
  verifyImage?: (candidate: JkImageCandidate) => Promise<boolean>;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function toNumber(value: unknown): number | undefined {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function normalizeRaw(doc: Record<string, unknown>): JkRawProduct {
  const raw = doc as Record<string, unknown>;
  return {
    _id: raw._id ? String(raw._id) : undefined,
    name: typeof raw.name === "string" ? raw.name : undefined,
    slug: typeof raw.slug === "string" ? raw.slug : undefined,
    description: typeof raw.description === "string" ? raw.description : undefined,
    fabricDetails: typeof raw.fabricDetails === "string" ? raw.fabricDetails : undefined,
    brand: typeof raw.brand === "string" ? raw.brand : undefined,
    category: typeof raw.category === "string" ? raw.category : undefined,
    subCategory: typeof raw.subCategory === "string" ? raw.subCategory : undefined,
    tags: Array.isArray(raw.tags) ? raw.tags.filter((t): t is string => typeof t === "string") : [],
    price: toNumber(raw.price),
    discountPrice:
      raw.discountPrice === null
        ? null
        : typeof raw.discountPrice === "number"
          ? raw.discountPrice
          : toNumber(raw.discountPrice) ?? null,
    images: Array.isArray(raw.images)
      ? raw.images.filter((i): i is string => typeof i === "string")
      : [],
    variants: Array.isArray(raw.variants)
      ? (raw.variants as JkRawProduct["variants"])
      : [],
    rating: typeof raw.rating === "number" ? raw.rating : null,
    numReviews: toNumber(raw.numReviews) ?? 0,
  };
}

function buildMongoFilter(query: JkProductQuery): Record<string, unknown> {
  const clauses: Record<string, unknown>[] = [];
  if (query.categories && query.categories.length > 0) {
    clauses.push({ category: { $in: query.categories } });
  }
  const tokens = query.tokens.filter(Boolean).slice(0, 8);
  if (tokens.length > 0) {
    const or: Record<string, unknown>[] = [];
    for (const token of tokens) {
      const pattern = { $regex: escapeRegex(token), $options: "i" };
      or.push(
        { name: pattern },
        { tags: pattern },
        { subCategory: pattern },
        { brand: pattern },
        { description: pattern },
      );
    }
    clauses.push({ $or: or });
  }
  return clauses.length > 0 ? { $and: clauses } : {};
}

let sharedConnection: mongoose.Connection | null = null;
let sharedConnectionKey = "";

function getJkConnection(config: JkPicksConfig): mongoose.Connection {
  const key = `${config.mongoUri}|${config.dbName}`;
  if (sharedConnection && sharedConnectionKey === key) return sharedConnection;
  if (sharedConnection) {
    void sharedConnection.close().catch(() => {});
  }
  const connection = mongoose.createConnection(config.mongoUri, {
    dbName: config.dbName,
    serverSelectionTimeoutMS: config.timeoutMs,
    readPreference: "secondaryPreferred",
  });
  connection.on("error", (error) => {
    logWarn(`[Shopping] JK Pick Mongo connection error: ${error.message}`);
  });
  sharedConnection = connection;
  sharedConnectionKey = key;
  return connection;
}

function createMongoRepository(config: JkPicksConfig): JkPicksRepository {
  return {
    async find(query, limit) {
      const connection = getJkConnection(config);
      await connection.asPromise();
      const db = connection.db;
      if (!db) throw new Error("JK Pick Mongo connection is not ready");
      const docs = await db
        .collection("products")
        .find(buildMongoFilter(query))
        .limit(limit)
        .toArray();
      return docs.map((doc) => normalizeRaw(doc as Record<string, unknown>));
    },
    async findBySlug(slug) {
      const connection = getJkConnection(config);
      await connection.asPromise();
      const db = connection.db;
      if (!db) throw new Error("JK Pick Mongo connection is not ready");
      const doc = await db.collection("products").findOne({ slug });
      return doc ? normalizeRaw(doc as Record<string, unknown>) : null;
    },
  };
}

type SearchBody = { products: unknown[]; total?: number; page?: number; pages?: number };

function parseSearchBody(body: unknown): SearchBody | null {
  if (!body || typeof body !== "object") return null;
  const record = body as Record<string, unknown>;
  if (!Array.isArray(record.products)) return null;
  return {
    products: record.products,
    total: toNumber(record.total),
    page: toNumber(record.page),
    pages: toNumber(record.pages),
  };
}

export class JkPicksCatalogProvider implements ShoppingProviderPort {
  readonly demoMode = false;
  readonly id = PROVIDER_ID;
  readonly label = SOURCE_LABEL;
  readonly requiresCredentials = false;
  readonly approvalRequired = false;
  readonly supportsPinCode = false;
  readonly supportedAudiences = ["men"] as const;

  private readonly config: JkPicksConfig;
  private readonly repository: JkPicksRepository;
  private readonly fetchImpl: typeof fetch | undefined;
  private readonly verifyImageFn: ((candidate: JkImageCandidate) => Promise<boolean>) | undefined;

  private lastSuccessAt: string | null = null;
  private lastErrorAt: string | null = null;
  private lastError: string | null = null;

  constructor(config: JkPicksConfig = resolveJkPicksConfig(env), deps: JkPicksDependencies = {}) {
    this.config = config;
    this.fetchImpl = deps.fetchImpl;
    this.verifyImageFn = deps.verifyImage;
    this.repository = deps.repository ?? createMongoRepository(config);
  }

  get isConfigured(): boolean {
    return isJkPicksReady(this.config);
  }

  get connectionState(): ShoppingProviderState {
    if (!this.isConfigured) return "not_configured";
    if (this.lastSuccessAt && (!this.lastErrorAt || this.lastSuccessAt > this.lastErrorAt)) {
      return "connected";
    }
    if (this.lastErrorAt) return "temporarily_unavailable";
    return "verification_pending";
  }

  health(): ShoppingProviderHealth {
    return {
      status:
        this.lastErrorAt && (!this.lastSuccessAt || this.lastErrorAt > this.lastSuccessAt)
          ? "unhealthy"
          : this.lastSuccessAt
            ? "healthy"
            : "unknown",
      lastSuccessAt: this.lastSuccessAt,
      lastErrorAt: this.lastErrorAt,
      message: this.lastError,
    };
  }

  private get imageContext(): JkImageContext {
    return {
      uploadsDir: this.config.uploadsDir,
      apiPublicUrl: this.config.apiPublicUrl,
      uploadsUrlPrefix: this.config.uploadsUrlPrefix,
    };
  }

  private async verifyImage(candidate: JkImageCandidate): Promise<boolean> {
    if (this.verifyImageFn) return this.verifyImageFn(candidate);
    return verifyImageCandidate(candidate, {
      timeoutMs: this.config.imageTimeoutMs,
      fetchImpl: this.fetchImpl,
    });
  }

  private async resolveFirstImage(raw: JkRawProduct): Promise<string | null> {
    for (const image of raw.images ?? []) {
      const candidate = resolveJkImageCandidate(image, this.imageContext);
      if (!candidate) continue;
      if (await this.verifyImage(candidate)) return candidate.url;
    }
    return null;
  }

  /** Map + image-verify a raw product into a ranked candidate (or null). */
  private async toCandidate(
    raw: JkRawProduct,
    requestedSlot: JkSlot | null,
  ): Promise<JkMatchCandidate | null> {
    const slot = resolveJkSlot(raw);
    if (requestedSlot && slot && slot !== requestedSlot) return null;

    const imageUrl = await this.resolveFirstImage(raw);
    if (!imageUrl) return null;

    const product = mapJkProduct(raw, {
      imageUrl,
      storeUrl: this.config.storeUrl,
      productPath: PRODUCT_PATH,
    });
    if (!product) return null;
    return { product, raw, slot };
  }

  private async buildCandidates(
    rows: JkRawProduct[],
    requestedSlot: JkSlot | null,
  ): Promise<JkMatchCandidate[]> {
    const candidates: JkMatchCandidate[] = [];
    for (const raw of rows) {
      const candidate = await this.toCandidate(raw, requestedSlot);
      if (candidate) candidates.push(candidate);
    }
    return candidates;
  }

  private rank(
    candidates: JkMatchCandidate[],
    input: ShoppingSearchInput,
    requestedSlot: JkSlot | null,
  ): JkMatchCandidate[] {
    const tokens = tokenizeQuery(input.query);
    const styleTags = input.style ? inferStyleTags(input.style) : [];
    const ranked = rankJkCandidates(candidates, {
      tokens,
      styleTags,
      requestedSlot,
    });
    switch (input.sortBy) {
      case "price_asc":
        return [...ranked].sort((a, b) => a.product.price - b.product.price);
      case "price_desc":
        return [...ranked].sort((a, b) => b.product.price - a.product.price);
      case "rating":
        return [...ranked].sort(
          (a, b) => (b.product.rating ?? -1) - (a.product.rating ?? -1),
        );
      case "discount":
        return [...ranked].sort(
          (a, b) => (b.product.discountPercent ?? 0) - (a.product.discountPercent ?? 0),
        );
      default:
        return ranked;
    }
  }

  private paginate<T>(items: T[], input: ShoppingSearchInput): T[] {
    const page = input.page ?? 1;
    const limit = input.limit ?? DEFAULT_PAGE_SIZE;
    const start = (page - 1) * limit;
    return items.slice(start, start + limit);
  }

  private result(
    candidates: JkMatchCandidate[],
    input: ShoppingSearchInput,
    totalCandidateCount: number,
  ): ShoppingSearchResult {
    const page = input.page ?? 1;
    const limit = input.limit ?? DEFAULT_PAGE_SIZE;
    return {
      products: this.paginate(candidates.map((c) => c.product), input),
      total: totalCandidateCount,
      page,
      totalPages: limit > 0 ? Math.ceil(totalCandidateCount / limit) : 0,
      source: "api",
      providerId: this.id,
      providerLabel: this.label,
      checkedAt: new Date().toISOString(),
      pinCodeSupported: false,
      pinCode: input.pinCode ?? null,
    };
  }

  async search(input: ShoppingSearchInput): Promise<ShoppingSearchResult> {
    if (!this.isConfigured) throw new ShoppingNotConfiguredError();

    const audience = input.audience;
    if (audience && audience !== "men" && audience !== "all") {
      return this.emptyResult(input, null, "JK Pick only stocks men's clothing.");
    }

    try {
      const result =
        this.config.mode === "http"
          ? await this.searchHttp(input)
          : await this.searchMongo(input);
      this.lastSuccessAt = new Date().toISOString();
      this.lastErrorAt = null;
      this.lastError = null;
      return result;
    } catch (error) {
      this.lastErrorAt = new Date().toISOString();
      this.lastError =
        error instanceof Error ? error.message : "JK Pick catalogue request failed";
      logWarn(`[Shopping] JK Pick unavailable: ${this.lastError}`);
      return this.emptyResult(
        input,
        this.lastErrorAt,
        this.config.mode === "mongo"
          ? "JK Pick is currently unreachable. Check JKPICK_MONGO_URI and that the local MongoDB is running."
          : "JK Pick is currently unreachable. Start the JK Pick API or switch to JKPICK_MODE=mongo.",
      );
    }
  }

  private async searchMongo(input: ShoppingSearchInput): Promise<ShoppingSearchResult> {
    const { categories, slot } = resolveJkCategoryQuery(input.category);
    const tokens = tokenizeQuery(input.query);

    let rows = await this.repository.find({ categories, tokens }, MAX_CANDIDATES);
    if (rows.length === 0 && tokens.length > 0 && categories) {
      rows = await this.repository.find({ categories, tokens: [] }, MAX_CANDIDATES);
    }

    let candidates = await this.buildCandidates(rows, slot);
    if (input.maxPrice !== undefined) {
      candidates = candidates.filter((candidate) => candidate.product.price <= input.maxPrice!);
    }
    const ranked = this.rank(candidates, input, slot);
    return this.result(ranked, input, ranked.length);
  }

  private async searchHttp(input: ShoppingSearchInput): Promise<ShoppingSearchResult> {
    if (!this.fetchImpl && typeof fetch !== "function") {
      throw new Error("fetch is not available");
    }
    const fetchFn = this.fetchImpl ?? fetch;
    const { categories, slot } = resolveJkCategoryQuery(input.category);

    const params = new URLSearchParams();
    const keyword = input.query.trim();
    if (keyword) params.set("keyword", keyword);
    if (categories && categories.length === 1) params.set("category", categories[0]!);
    if (input.minPrice !== undefined) params.set("minPrice", String(input.minPrice));
    if (input.maxPrice !== undefined) params.set("maxPrice", String(input.maxPrice));
    params.set("page", "1");
    params.set("limit", String(MAX_CANDIDATES));

    const url = `${this.config.apiUrl.replace(/\/+$/, "")}/products?${params.toString()}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.config.timeoutMs);
    let body: unknown;
    try {
      const response = await fetchFn(url, {
        headers: { Accept: "application/json" },
        signal: controller.signal,
      });
      if (!response.ok) throw new Error(`JK Pick API returned ${response.status}`);
      body = await response.json();
    } finally {
      clearTimeout(timer);
    }

    const parsed = parseSearchBody(body);
    if (!parsed) throw new Error("JK Pick API returned an invalid product response");

    const rows = parsed.products.map((entry) => normalizeRaw(entry as Record<string, unknown>));
    let candidates = await this.buildCandidates(rows, slot);
    if (input.maxPrice !== undefined) {
      candidates = candidates.filter((candidate) => candidate.product.price <= input.maxPrice!);
    }
    const ranked = this.rank(candidates, input, slot);
    const result = this.result(ranked, input, ranked.length);
    result.total = parsed.total ?? ranked.length;
    result.totalPages = parsed.pages ?? result.totalPages;
    return result;
  }

  async getById(id: string): Promise<Product | null> {
    if (!this.isConfigured || !id.startsWith(ID_PREFIX)) return null;
    const slug = id.slice(ID_PREFIX.length).trim();
    if (!slug) return null;

    try {
      const raw =
        this.config.mode === "http"
          ? await this.fetchProductBySlugHttp(slug)
          : await this.repository.findBySlug(slug);
      if (!raw) return null;

      const imageUrl = await this.resolveFirstImage(raw);
      if (!imageUrl) return null;
      return mapJkProduct(raw, {
        imageUrl,
        storeUrl: this.config.storeUrl,
        productPath: PRODUCT_PATH,
      });
    } catch {
      return null;
    }
  }

  private async fetchProductBySlugHttp(slug: string): Promise<JkRawProduct | null> {
    const fetchFn = this.fetchImpl ?? fetch;
    const url = `${this.config.apiUrl.replace(/\/+$/, "")}/products/${encodeURIComponent(slug)}`;
    const response = await fetchFn(url, { headers: { Accept: "application/json" } });
    if (!response.ok) return null;
    const body = (await response.json()) as { product?: unknown };
    if (!body || typeof body !== "object" || !body.product) return null;
    return normalizeRaw(body.product as Record<string, unknown>);
  }

  private emptyResult(
    input: ShoppingSearchInput,
    checkedAt: string | null,
    notice: string,
  ): ShoppingSearchResult {
    return {
      products: [],
      total: 0,
      page: input.page ?? 1,
      totalPages: 0,
      source: "api",
      providerId: this.id,
      providerLabel: this.label,
      checkedAt: checkedAt ?? new Date().toISOString(),
      pinCodeSupported: false,
      pinCode: input.pinCode ?? null,
      notice,
    };
  }
}

export const JK_PICKS_PROVIDER_ID = PROVIDER_ID;
export const JK_PICKS_SOURCE_LABEL = SOURCE_LABEL;
export const JK_PICKS_SUPPORTED_AUDIENCES: readonly ShopAudience[] = ["men"];
