import type {
  CompleteOutfitTryOnItemInput,
  CompleteOutfitTryOnReferenceItem,
  CompleteOutfitTryOnRenderedItem,
  CompleteOutfitTryOnSlot,
  Product,
} from "@stylaiize/shared";
import { getProductById } from "./product.service";
import { env } from "@/config/env";

export interface CompleteOutfitTryOnPlan {
  rendered: CompleteOutfitTryOnRenderedItem[];
  referenceOnly: CompleteOutfitTryOnReferenceItem[];
  garmentImagesByItemId?: Record<string, string>;
}

export type ProductResolver = (productId: string) => Promise<Product | null>;

interface Candidate {
  item: CompleteOutfitTryOnItemInput;
  product: Product | null;
  garmentImage?: string;
  slot: CompleteOutfitTryOnSlot;
}

const LOWER_BODY_RE = /\b(trouser|trousers|pant|pants|jean|jeans|skirt|skirt|short|shorts|chino|chinos|legging|leggings|lowerwear|bottomwear)\b/i;
const DRESS_RE = /\b(gown|gowns|saree|sarees|sari|lehenga|lehengas|jumpsuit|jumpsuits)\b/i;
const UPPER_BODY_RE = /\b(shirt|shirts|t-shirt|tshirt|tee|top|tops|blouse|sweater|sweatshirt|jacket|blazer|coat|kurta|hoodie|cardigan|upperwear|outerwear)\b/i;
const FOOTWEAR_RE = /\b(footwear|shoe|shoes|sneaker|sneakers|sandal|sandals|heel|heels|boot|boots|loafer|loafers)\b/i;
const ACCESSORY_RE = /\b(accessory|accessories|watch|belt|bag|handbag|jewel|jewellery|jewelry|perfume|sunglass|sunglasses|scarf)\b/i;

function isLoopbackHost(hostname: string): boolean {
  return (
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "[::1]" ||
    hostname === "::1"
  );
}

function isHttpsUrl(value: string | null | undefined): value is string {
  if (!value) return false;
  try {
    const url = new URL(value);
    if (!url.hostname) return false;
    if (url.protocol === "https:") return true;
    return (
      env.NODE_ENV !== "production" &&
      url.protocol === "http:" &&
      isLoopbackHost(url.hostname)
    );
  } catch {
    return false;
  }
}

function classifySlot(
  item: CompleteOutfitTryOnItemInput,
  product: Product | null,
): CompleteOutfitTryOnSlot | null {
  const text = `${item.name} ${item.category} ${product?.title ?? ""} ${product?.category ?? ""}`;
  const category = item.category.toLowerCase();

  if (DRESS_RE.test(text)) return "dresses";
  if (
    /\bdress(es)?\b/i.test(text) &&
    !/\bdress\s+shirt(s)?\b/i.test(text)
  ) {
    return "dresses";
  }
  if (LOWER_BODY_RE.test(text) || category === "lowerwear") {
    return "lower_body";
  }
  if (UPPER_BODY_RE.test(text) || category === "upperwear") {
    return "upper_body";
  }
  return null;
}

function unsupportedReason(
  item: CompleteOutfitTryOnItemInput,
  product: Product | null,
): string {
  const text = `${item.name} ${item.category} ${product?.title ?? ""} ${product?.category ?? ""}`;
  if (FOOTWEAR_RE.test(text)) {
    return "Footwear cannot be rendered by the current try-on model. It is kept as a product reference only.";
  }
  if (ACCESSORY_RE.test(text)) {
    return "Accessories cannot be rendered by the current try-on model. It is kept as a product reference only.";
  }
  return "This try-on model supports only an upper-body garment, a lower-body garment, or a dress. This item is kept as a product reference only.";
}

function reference(
  item: CompleteOutfitTryOnItemInput,
  reason: string,
  productId: string | null = item.productId ?? null,
): CompleteOutfitTryOnReferenceItem {
  return {
    itemId: item.itemId,
    name: item.name,
    category: item.category,
    productId,
    reason,
  };
}

export async function planCompleteOutfitTryOn(
  items: CompleteOutfitTryOnItemInput[],
  resolveProduct: ProductResolver = getProductById,
): Promise<CompleteOutfitTryOnPlan> {
  const candidates: Candidate[] = [];
  const referenceOnly: CompleteOutfitTryOnReferenceItem[] = [];
  const seenProductIds = new Set<string>();
  const seenItemIds = new Set<string>();

  for (const item of items) {
    if (item.productId) {
      if (seenProductIds.has(item.productId)) {
        referenceOnly.push(
          reference(item, "The same product was selected more than once, so it was not rendered twice."),
        );
        continue;
      }
      seenProductIds.add(item.productId);

      let product: Product | null = null;
      try {
        product = await resolveProduct(item.productId);
      } catch {
        product = null;
      }

      if (!product) {
        if (item.garmentImage) {
          const slot = classifySlot(item, null);
          if (!slot) {
            referenceOnly.push(reference(item, unsupportedReason(item, null), null));
            continue;
          }
          candidates.push({ item, product: null, garmentImage: item.garmentImage, slot });
          continue;
        }
        referenceOnly.push(
          reference(
            item,
            "This listing could not be re-verified with the shopping provider, so it was kept as a reference only.",
            null,
          ),
        );
        continue;
      }

      if (!isHttpsUrl(product.imageUrl)) {
        if (item.garmentImage) {
          const slot = classifySlot(item, product);
          if (!slot) {
            referenceOnly.push(reference(item, unsupportedReason(item, product)));
            continue;
          }
          candidates.push({ item, product, garmentImage: item.garmentImage, slot });
          continue;
        }
        referenceOnly.push(
          reference(
            item,
            "This listing has no verified HTTPS product image, so it was kept as a reference only.",
          ),
        );
        continue;
      }

      const slot = classifySlot(item, product);
      if (!slot) {
        referenceOnly.push(reference(item, unsupportedReason(item, product)));
        continue;
      }

      candidates.push({ item, product, slot });
      continue;
    }

    if (seenItemIds.has(item.itemId)) {
      referenceOnly.push(
        reference(item, "The same item was selected more than once, so it was not rendered twice.", null),
      );
      continue;
    }
    seenItemIds.add(item.itemId);

    if (!item.garmentImage) {
      referenceOnly.push(
        reference(
          item,
          "No verified product or uploaded garment photo was provided for this item.",
          null,
        ),
      );
      continue;
    }

    const slot = classifySlot(item, null);
    if (!slot) {
      referenceOnly.push(reference(item, unsupportedReason(item, null), null));
      continue;
    }

    candidates.push({ item, product: null, garmentImage: item.garmentImage, slot });
  }

  const dress = candidates.find((candidate) => candidate.slot === "dresses");
  let selected: Candidate[] = [];

  if (dress) {
    selected = [dress];
    for (const candidate of candidates) {
      if (candidate === dress) continue;
      referenceOnly.push(
        reference(
          candidate.item,
          "Only one garment layer can be rendered in this outfit. The dress is the primary try-on piece; this item is kept as a reference only.",
        ),
      );
    }
  } else {
    const upper = candidates.find((candidate) => candidate.slot === "upper_body");
    const lower = candidates.find((candidate) => candidate.slot === "lower_body");
    selected = [upper, lower].filter((candidate): candidate is Candidate => Boolean(candidate));

    for (const candidate of candidates) {
      if (selected.includes(candidate)) continue;
      referenceOnly.push(
        reference(
          candidate.item,
          "Only one upper-body and one lower-body layer can be rendered per outfit. This extra item is kept as a reference only.",
        ),
      );
    }
  }

  const rendered: CompleteOutfitTryOnRenderedItem[] = selected.map((candidate) => ({
    itemId: candidate.item.itemId,
    name: candidate.item.name,
    category: candidate.item.category,
    slot: candidate.slot,
    productId: candidate.product?.id ?? null,
    productTitle: candidate.product?.title ?? candidate.item.name,
    productImageUrl: candidate.product?.imageUrl ?? null,
  }));

  const garmentImagesByItemId: Record<string, string> = {};
  for (const candidate of selected) {
    if (candidate.garmentImage) {
      garmentImagesByItemId[candidate.item.itemId] = candidate.garmentImage;
    }
  }

  return { rendered, referenceOnly, garmentImagesByItemId };
}
