import type {
  BuildLookShopResult,
  CompleteOutfitTryOnItemInput,
  CompleteOutfitTryOnSlot,
  OutfitItem as SavedOutfitItem,
  ShopAudience,
} from "@stylaiize/shared";
import { BUILD_LOOK_CATEGORIES, BUILD_LOOK_CATEGORY_TO_ITEM_TYPE } from "@stylaiize/shared";
import type { OutfitItem } from "@/components/build-look/types";
import { isVerifiedOutfitProduct } from "@/lib/outfit-pieces";

const LOWER_BODY_RE =
  /\b(trouser|trousers|pant|pants|jean|jeans|skirt|short|shorts|chino|chinos|legging|leggings|lowerwear|bottomwear)\b/i;
const DRESS_RE = /\b(gown|gowns|saree|sarees|sari|lehenga|lehengas|jumpsuit|jumpsuits)\b/i;
const UPPER_BODY_RE =
  /\b(shirt|shirts|t-shirt|tshirt|tee|top|tops|blouse|sweater|sweatshirt|jacket|blazer|coat|kurta|hoodie|cardigan|upperwear|outerwear)\b/i;

export function classifyTryOnGarmentSlot(item: {
  name: string;
  category: string;
}): CompleteOutfitTryOnSlot | null {
  const text = `${item.name} ${item.category}`;
  const category = item.category.toLowerCase();

  if (DRESS_RE.test(text)) return "dresses";
  if (/\bdress(es)?\b/i.test(text) && !/\bdress\s+shirt(s)?\b/i.test(text)) {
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

function toSavedItemType(category: string): SavedOutfitItem["type"] {
  return (
    BUILD_LOOK_CATEGORY_TO_ITEM_TYPE[
      category as (typeof BUILD_LOOK_CATEGORIES)[number]
    ] ?? "accessory"
  );
}

export interface CompleteOutfitTryOnPreflightItem {
  itemId: string;
  name: string;
  category: string;
  reason: string;
}

export interface CompleteOutfitTryOnPayload {
  items: CompleteOutfitTryOnItemInput[];
  referenceOnly: CompleteOutfitTryOnPreflightItem[];
}

export function buildCompleteOutfitTryOnPayload(
  items: OutfitItem[],
  shopResult: BuildLookShopResult | null,
  audience: ShopAudience,
  uploadedGarments: Record<string, string> = {},
): CompleteOutfitTryOnPayload {
  const matches = new Map(
    (shopResult?.matches ?? []).map((match) => [match.itemId, match]),
  );
  const payload: CompleteOutfitTryOnItemInput[] = [];
  const referenceOnly: CompleteOutfitTryOnPreflightItem[] = [];

  for (const item of items) {
    const match = matches.get(item.id);
    const product = match?.product ?? null;
    const verifiedProduct = product && isVerifiedOutfitProduct(product, audience) ? product : null;

    if (verifiedProduct) {
      payload.push({
        itemId: item.id,
        name: item.name,
        category: item.category,
        productId: verifiedProduct.id,
        ...(item.color ? { color: item.color } : {}),
        ...(verifiedProduct.sizes?.[0] ? { size: verifiedProduct.sizes[0] } : {}),
      });
      continue;
    }

    const uploadedImage = uploadedGarments[item.id];
    const slot = classifyTryOnGarmentSlot(item);
    if (uploadedImage && slot) {
      payload.push({
        itemId: item.id,
        name: item.name,
        category: item.category,
        garmentImage: uploadedImage,
        ...(item.color ? { color: item.color } : {}),
      });
      continue;
    }

    if (!product) {
      referenceOnly.push({
        itemId: item.id,
        name: item.name,
        category: item.category,
        reason: slot
          ? match?.reason?.trim() ||
            "No verified product in DB. Upload a garment photo from your shopping links below to try it on."
          : match?.reason?.trim() ||
            "No verified product is attached to this piece yet. Run product search to try it on.",
      });
      continue;
    }

    referenceOnly.push({
      itemId: item.id,
      name: item.name,
      category: item.category,
      reason: slot
        ? "This listing could not be verified. Upload a garment photo below to try it on."
        : "This product could not be verified for price, stock, image and audience, so try-on was not requested for it.",
    });
  }

  return { items: payload, referenceOnly };
}

export function buildCompleteOutfitTryOnSavedItems(
  items: OutfitItem[],
  shopResult: BuildLookShopResult | null,
  audience: ShopAudience,
): SavedOutfitItem[] {
  const matches = new Map(
    (shopResult?.matches ?? []).map((match) => [match.itemId, match]),
  );

  return items.map((item) => {
    const candidate = matches.get(item.id)?.product ?? null;
    const product = isVerifiedOutfitProduct(candidate, audience) ? candidate : null;
    return {
      type: toSavedItemType(item.category),
      name: item.name,
      brand: product?.brand ?? null,
      color: item.color,
      price: product?.price ?? null,
      currency: product?.currency ?? "INR",
      buyUrl: product?.buyUrl ?? null,
      imageUrl: product?.imageUrl ?? null,
      reason: item.description || item.subtitle,
    };
  });
}
