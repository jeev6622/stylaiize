import { BUILD_LOOK_CATEGORIES, GROOMING_CATEGORIES } from "@stylaiize/shared";
import { z } from "zod";

/**
 * Zod schemas for the AI's Build-Your-Look output.
 *
 * The model is never trusted to respect character limits. Every free-text field
 * is trimmed and truncated to its maximum length at a word boundary *before*
 * validation, so a single over-long optional field can never fail a whole look.
 */

const CATEGORIES = [...BUILD_LOOK_CATEGORIES] as [
  (typeof BUILD_LOOK_CATEGORIES)[number],
  ...(typeof BUILD_LOOK_CATEGORIES)[number][],
];
const GROOMING_CATEGORY_ENUM = [...GROOMING_CATEGORIES] as [
  (typeof GROOMING_CATEGORIES)[number],
  ...(typeof GROOMING_CATEGORIES)[number][],
];

const ELLIPSIS = "…";

/**
 * Trim whitespace and shorten to `maxLength` characters at the nearest word
 * boundary. An ellipsis (which counts towards the limit) is appended only when
 * the text was actually truncated.
 */
export function truncateAtWord(value: string, maxLength: number): string {
  const trimmed = value.trim();
  if (trimmed.length <= maxLength) return trimmed;

  const budget = Math.max(0, maxLength - ELLIPSIS.length);
  const slice = trimmed.slice(0, budget);
  // If the slice already ends at a word boundary, keep it; only back up to the
  // previous space when the cut would otherwise split a word.
  const endsAtBoundary = !/\S/.test(trimmed.charAt(budget));
  const lastSpace = slice.search(/\s+\S*$/);
  const cut = endsAtBoundary ? slice : lastSpace > 0 ? slice.slice(0, lastSpace) : slice;
  return `${cut.trimEnd()}${ELLIPSIS}`;
}

function shorten(value: unknown, maxLength: number): unknown {
  return typeof value === "string" ? truncateAtWord(value, maxLength) : value;
}

/** Required free-text field: truncated before validating, still must be non-empty. */
function requiredText(maxLength: number) {
  return z.preprocess(
    (value) => shorten(value, maxLength),
    z.string().trim().min(1).max(maxLength),
  );
}

/**
 * Optional free-text field. Invalid values are dropped (fall back to the
 * default) instead of failing the whole item — this is the per-item resilience
 * required for AI output.
 */
function optionalText(maxLength: number, fallback = "") {
  return z
    .preprocess(
      (value) => shorten(value, maxLength),
      z.string().trim().max(maxLength).optional().default(fallback),
    )
    .catch(fallback);
}

/** Optional nullable free-text field (e.g. weatherNote). */
function optionalNullableText(maxLength: number) {
  return z
    .preprocess(
      (value) => (value === null ? null : shorten(value, maxLength)),
      z.string().trim().max(maxLength).nullable().optional().default(null),
    )
    .catch(null);
}

/** Array of free-text entries, each truncated; invalid entries are dropped. */
function textArray(maxItemLength: number, maxItems: number) {
  return z
    .preprocess(
      (value) => {
        if (!Array.isArray(value)) return value;
        return value
          .map((entry) => shorten(entry, maxItemLength))
          .filter(
            (entry): entry is string =>
              typeof entry === "string" && entry.trim().length > 0,
          );
      },
      z.array(z.string().trim().min(1).max(maxItemLength)).max(maxItems).default([]),
    )
    .catch([]);
}

export const lookItemSchema = z.object({
  id: optionalText(120),
  name: requiredText(160),
  subtitle: optionalText(200),
  description: optionalText(500),
  material: optionalText(120),
  color: requiredText(80),
  // Short fit note such as "Regular fit, relaxed" — never a real product size.
  size: optionalText(40),
  category: z.enum(CATEGORIES),
});

const groomingItemSchema = z.object({
  category: z.enum(GROOMING_CATEGORY_ENUM),
  title: requiredText(160),
  why: requiredText(500),
  tip: requiredText(500),
  estimatedPriceInr: z
    .number()
    .finite()
    .min(0)
    .max(1_000_000)
    .optional()
    .catch(undefined),
});

export const groomingSchema = z.object({
  summary: requiredText(400),
  items: z.array(groomingItemSchema).min(4).max(6),
});

export const lookBaseSchema = z.object({
  eventName: requiredText(160),
  styleName: requiredText(160),
  // Normalisation clamps these to 0-100 later, so tolerate any finite number.
  styleMatch: z.coerce.number().finite().catch(0),
  eventMatch: z.coerce.number().finite().catch(0),
  colorCombination: requiredText(300),
  footwear: requiredText(300),
  accessories: textArray(160, 8),
  explanation: requiredText(1200),
  weatherNote: optionalNullableText(300),
  dressCode: optionalNullableText(120),
  dressCodeReason: optionalNullableText(500),
  recommendedColors: textArray(40, 12),
  fitGuidance: optionalNullableText(400),
  accessoryGuidance: optionalNullableText(400),
  groomingGuidance: optionalNullableText(400),
  occasionSuitability: optionalNullableText(400),
  seasonSuitability: optionalNullableText(400),
  shoppingQueries: textArray(160, 10),
  items: z.array(lookItemSchema).min(4).max(7),
});

export const lookSchema = lookBaseSchema.extend({ grooming: groomingSchema });
export const lookWithoutGroomingSchema = lookBaseSchema;

export type ParsedLookItem = z.infer<typeof lookItemSchema>;
export type ParsedLookBase = z.infer<typeof lookBaseSchema>;
export type ParsedGrooming = z.infer<typeof groomingSchema>;
