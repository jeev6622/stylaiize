/**
 * Pure mapping helpers that translate a raw JK Pick product document into the
 * stylAIze `Product` shape. Kept free of I/O so it can be unit-tested directly.
 */
import type { Product, ShopStyleTag } from "@stylaiize/shared";
import { inferStyleTags } from "./catalog-attributes";

export type JkSlot = "upperwear" | "lowerwear" | "footwear" | "accessory";

export interface JkRawVariant {
  size?: string;
  color?: string;
  colorHex?: string;
  stock?: number;
  sku?: string;
}

/** Raw shape of a JK Pick `products` document (all fields optional/normalised). */
export interface JkRawProduct {
  _id?: string;
  name?: string;
  slug?: string;
  description?: string;
  fabricDetails?: string;
  brand?: string;
  category?: string;
  subCategory?: string;
  tags?: string[];
  price?: number;
  discountPrice?: number | null;
  images?: string[];
  variants?: JkRawVariant[];
  rating?: number | null;
  numReviews?: number | null;
}

export interface JkMapContext {
  /** Resolved + verified first product image URL. */
  imageUrl: string;
  /** JK Pick storefront base URL (frontend), used to build the product link. */
  storeUrl: string;
  priceVerifiedAt?: string;
  /** Path segment used by the JK Pick storefront product route. */
  productPath?: string;
}

export const JK_CATEGORIES = [
  "shirts",
  "t-shirts",
  "jeans",
  "trousers",
  "cargo-pants",
  "shorts",
  "hoodies",
  "jackets",
  "blazers",
  "ethnic-wear",
  "formal-wear",
  "casual-wear",
  "footwear",
  "watches",
  "wallets",
  "belts",
  "sunglasses",
  "perfumes",
] as const;

export type JkCategory = (typeof JK_CATEGORIES)[number];

const JK_CATEGORY_SET = new Set<string>(JK_CATEGORIES);

/** Definite category -> Build Your Look slot. */
const CATEGORY_SLOT: Record<string, JkSlot> = {
  shirts: "upperwear",
  "t-shirts": "upperwear",
  hoodies: "upperwear",
  jackets: "upperwear",
  blazers: "upperwear",
  jeans: "lowerwear",
  trousers: "lowerwear",
  "cargo-pants": "lowerwear",
  shorts: "lowerwear",
  footwear: "footwear",
  belts: "accessory",
  watches: "accessory",
  wallets: "accessory",
  sunglasses: "accessory",
  perfumes: "accessory",
};

/** Style categories whose slot must be inferred from subCategory/tags/name. */
const AMBIGUOUS_CATEGORIES = new Set(["ethnic-wear", "formal-wear", "casual-wear"]);

/** Definite categories each slot is served by. */
const SLOT_CATEGORIES: Record<JkSlot, string[]> = {
  upperwear: ["shirts", "t-shirts", "hoodies", "jackets", "blazers"],
  lowerwear: ["jeans", "trousers", "cargo-pants", "shorts"],
  footwear: ["footwear"],
  accessory: ["belts", "watches", "wallets", "sunglasses", "perfumes"],
};

const SLOT_ALIASES: Record<string, JkSlot> = {
  upperwear: "upperwear",
  tops: "upperwear",
  top: "upperwear",
  outerwear: "upperwear",
  lowerwear: "lowerwear",
  bottoms: "lowerwear",
  bottom: "lowerwear",
  footwear: "footwear",
  shoes: "footwear",
  accessories: "accessory",
  accessory: "accessory",
};

function textOf(raw: JkRawProduct): string {
  return [raw.name, raw.category, raw.subCategory, (raw.tags ?? []).join(" ")]
    .filter(Boolean)
    .join(" ");
}

function inferSlotFromText(text: string): JkSlot | null {
  const value = text.toLowerCase();
  if (/\b(shoe|shoes|footwear|sneaker|loafer|oxford|derby|brogue|sandal|boot|slipper|heel|moccasin)s?\b/.test(value)) {
    return "footwear";
  }
  if (/\b(belt|watch|wallet|sunglass|sunglasses|perfume|fragrance|tie|cap|bag|scarf|cufflink|bracelet)s?\b/.test(value)) {
    return "accessory";
  }
  if (/\b(trouser|trousers|pant|pants|jean|jeans|chino|chinos|cargo|short|shorts|dhoti|pyjama|pajama|lower)\b/.test(value)) {
    return "lowerwear";
  }
  if (/\b(shirt|shirts|t-shirt|tshirt|tee|kurta|sherwani|blazer|jacket|hoodie|sweater|polo|top|vest|waistcoat|coat)\b/.test(value)) {
    return "upperwear";
  }
  return null;
}

/** Resolve the Build Your Look slot for a raw JK Pick product. */
export function resolveJkSlot(raw: JkRawProduct): JkSlot | null {
  const category = (raw.category ?? "").trim().toLowerCase();
  const definite = CATEGORY_SLOT[category];
  if (definite) return definite;
  if (AMBIGUOUS_CATEGORIES.has(category)) {
    return inferSlotFromText(`${raw.subCategory ?? ""} ${(raw.tags ?? []).join(" ")} ${raw.name ?? ""}`);
  }
  return inferSlotFromText(textOf(raw));
}

/**
 * Concrete JK Pick categories used to pre-filter the catalogue for a requested
 * slot. Ambiguous style categories are included so they can be classified
 * per-product afterwards (see `resolveJkSlot`).
 */
export function jkCategoriesForSlot(slot: JkSlot): string[] {
  return [...SLOT_CATEGORIES[slot], ...AMBIGUOUS_CATEGORIES];
}

export interface JkCategoryQuery {
  /** If set, restrict the query to these raw JK Pick categories. */
  categories: string[] | null;
  /** If set, the requested Build Your Look slot (used to post-filter). */
  slot: JkSlot | null;
}

/** Interpret a stylAIze `category`/slot input for the JK Pick catalogue. */
export function resolveJkCategoryQuery(category: string | undefined): JkCategoryQuery {
  const value = (category ?? "").trim().toLowerCase();
  if (!value) return { categories: null, slot: null };

  const alias = SLOT_ALIASES[value];
  if (alias) return { categories: jkCategoriesForSlot(alias), slot: alias };

  if (JK_CATEGORY_SET.has(value)) {
    return { categories: [value], slot: CATEGORY_SLOT[value] ?? resolveJkSlot({ category: value }) };
  }

  return { categories: null, slot: inferSlotFromText(value) };
}

function uniqueStrings(values: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    const trimmed = value.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
  }
  return result;
}

function effectivePrice(raw: JkRawProduct): { price: number; original: number | null; percent: number | null } | null {
  const price = Number(raw.price);
  if (!Number.isFinite(price) || price <= 0) return null;
  const discount = Number(raw.discountPrice);
  const hasDiscount =
    Number.isFinite(discount) && discount > 0 && discount < price;
  if (!hasDiscount) return { price, original: null, percent: null };
  const percent = Math.round(((price - discount) / price) * 100);
  return { price: discount, original: price, percent };
}

/** Price = discountPrice ?? price (INR). Exposed for tests. */
export function resolveJkPrice(raw: JkRawProduct): {
  price: number;
  original: number | null;
  percent: number | null;
} | null {
  return effectivePrice(raw);
}

/**
 * Map a raw JK Pick product to a stylAIze `Product`, or null when required
 * fields (name, slug, a positive price, a verified image) are missing.
 */
export function mapJkProduct(raw: JkRawProduct, ctx: JkMapContext): Product | null {
  const name = (raw.name ?? "").trim();
  const slug = (raw.slug ?? "").trim();
  const imageUrl = ctx.imageUrl?.trim();
  if (!name || !slug || !imageUrl) return null;

  const pricing = effectivePrice(raw);
  if (!pricing) return null;

  const variants = raw.variants ?? [];
  const available = variants.filter((variant) => Number(variant.stock) > 0);
  const sizes = uniqueStrings(available.map((variant) => variant.size ?? ""));
  const colors = uniqueStrings(available.map((variant) => variant.color ?? ""));
  const inStock = variants.length === 0 ? true : available.length > 0;

  const styleTags: ShopStyleTag[] = inferStyleTags(textOf(raw));
  const productPath = ctx.productPath ?? "product";
  const buyUrl = `${ctx.storeUrl.replace(/\/+$/, "")}/${productPath}/${encodeURIComponent(slug)}`;
  const firstSku = variants.find((variant) => variant.sku)?.sku ?? slug;

  return {
    id: `jkp_${slug}`,
    title: name,
    brand: (raw.brand ?? "").trim() || null,
    imageUrl,
    price: pricing.price,
    originalPrice: pricing.original,
    currency: "INR",
    discountPercent: pricing.percent,
    rating: typeof raw.rating === "number" ? raw.rating : null,
    reviewCount: typeof raw.numReviews === "number" ? raw.numReviews : null,
    store: "JK Pick",
    deliveryEstimateDays: null,
    buyUrl,
    category: (raw.subCategory ?? "").trim() || (raw.category ?? "").trim() || "Fashion",
    audience: "men",
    styleTags,
    colors,
    sizes,
    inStock,
    sourceLabel: "JK Pick",
    productIdentifier: firstSku,
    priceVerifiedAt: ctx.priceVerifiedAt ?? new Date().toISOString(),
    matchType: "exact",
  };
}
