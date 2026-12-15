/**
 * Ranking for JK Pick candidates.
 *
 * The Build Your Look shop flow asks for a piece such as "Black Poplin Dress
 * Shirt". We fetch a broad candidate set (by slot + any keyword) and then rank
 * in memory by keyword, colour, fabric and stock so the best verified product
 * is chosen for that piece.
 */
import type { Product, ShopStyleTag } from "@stylaiize/shared";
import type { JkRawProduct, JkSlot } from "./jk-picks.mapper";

export interface JkMatchCandidate {
  product: Product;
  raw: JkRawProduct;
  slot: JkSlot | null;
}

export interface JkMatchOptions {
  tokens: string[];
  styleTags?: ShopStyleTag[];
  requestedSlot?: JkSlot | null;
}

const STOP_WORDS = new Set([
  "the",
  "a",
  "an",
  "and",
  "with",
  "for",
  "in",
  "of",
  "pair",
  "light",
  "set",
  "new",
  "men",
  "mens",
  "man",
]);

/** Split a free-text query into meaningful lowercase tokens. */
export function tokenizeQuery(query: string): string[] {
  return (query ?? "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 2 && !STOP_WORDS.has(token));
}

function haystacks(candidate: JkMatchCandidate): {
  primary: string;
  full: string;
  colors: string;
  fabric: string;
} {
  const { product, raw } = candidate;
  const primary = [product.title, product.brand ?? "", product.category]
    .join(" ")
    .toLowerCase();
  const full = [
    primary,
    raw.description ?? "",
    raw.subCategory ?? "",
    (raw.tags ?? []).join(" "),
  ]
    .join(" ")
    .toLowerCase();
  return {
    primary,
    full,
    colors: product.colors.join(" ").toLowerCase(),
    fabric: (raw.fabricDetails ?? "").toLowerCase(),
  };
}

/** Score a single candidate against the query tokens/style/slot. Higher = better. */
export function scoreJkCandidate(candidate: JkMatchCandidate, options: JkMatchOptions): number {
  const { primary, full, colors, fabric } = haystacks(candidate);
  const { tokens, styleTags = [], requestedSlot } = options;

  let score = 0;
  for (const token of tokens) {
    if (primary.includes(token)) score += 30;
    else if (full.includes(token)) score += 12;
    if (colors.includes(token)) score += 18;
    if (fabric.includes(token)) score += 15;
  }

  if (styleTags.length > 0) {
    const overlap = styleTags.filter((tag) => candidate.product.styleTags.includes(tag)).length;
    score += overlap * 10;
  }

  if (requestedSlot) {
    if (candidate.slot === requestedSlot) score += 25;
    else if (candidate.slot) score -= 40;
  }

  if (candidate.product.inStock) score += 8;
  if (candidate.product.imageUrl) score += 4;

  return score;
}

/** Rank candidates best-first (score desc, then price asc, then title). */
export function rankJkCandidates(
  candidates: JkMatchCandidate[],
  options: JkMatchOptions,
): JkMatchCandidate[] {
  return [...candidates].sort((a, b) => {
    const diff = scoreJkCandidate(b, options) - scoreJkCandidate(a, options);
    if (diff !== 0) return diff;
    if (a.product.price !== b.product.price) return a.product.price - b.product.price;
    return a.product.title.localeCompare(b.product.title);
  });
}
