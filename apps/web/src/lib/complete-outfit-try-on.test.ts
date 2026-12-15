import { describe, expect, it } from "vitest";
import type { BuildLookShopResult, Product } from "@stylaiize/shared";
import type { OutfitItem } from "@/components/build-look/types";
import {
  buildCompleteOutfitTryOnPayload,
  buildCompleteOutfitTryOnSavedItems,
  classifyTryOnGarmentSlot,
} from "./complete-outfit-try-on";

function product(overrides: Partial<Product> = {}): Product {
  return {
    id: "prod-1",
    title: "Navy blazer",
    brand: "Example Brand",
    imageUrl: "https://images.example/blazer.webp",
    price: 2499,
    originalPrice: null,
    currency: "INR",
    discountPercent: null,
    rating: null,
    reviewCount: null,
    store: "Example Store",
    deliveryEstimateDays: null,
    buyUrl: "https://shop.example/products/navy-blazer",
    category: "blazer",
    audience: "men",
    styleTags: [],
    colors: ["navy"],
    sizes: ["M"],
    inStock: true,
    priceVerifiedAt: "2026-11-19T05:00:00.000Z",
    matchType: "exact",
    ...overrides,
  };
}

function item(overrides: Partial<OutfitItem> = {}): OutfitItem {
  return {
    id: "item-1",
    index: 0,
    name: "Tailored blazer",
    subtitle: "Structured layer",
    description: "A tailored layer.",
    price: 0,
    brand: null,
    material: "Wool blend",
    color: "navy",
    size: "M",
    rating: 0,
    store: "",
    imageUrl: null,
    hotspotPosition: [0, 1.3, 0.25],
    category: "upperwear",
    ...overrides,
  };
}

function shop(matches: BuildLookShopResult["matches"]): BuildLookShopResult {
  return {
    matches,
    source: "api",
    sourceLabel: "Verified products",
    fx: null,
    budget: null,
    pinCode: null,
    providers: {
      active: "real",
      activeProviderId: "verified-fixture",
      demoMode: false,
      configured: true,
      providers: [],
    },
    checkedAt: "2026-11-19T05:00:00.000Z",
  };
}

function match(
  itemId: string,
  productValue: Product | null,
  reason: string | null = null,
): BuildLookShopResult["matches"][number] {
  return {
    itemId,
    itemName: itemId,
    searchQuery: itemId,
    status: productValue ? "found" : "no_product",
    product: productValue,
    alternatives: [],
    comparison: null,
    availability: null,
    reason,
  };
}

describe("complete outfit try-on payload", () => {
  it("only sends verified products and reports the rest as reference-only", () => {
    const items = [
      item({ id: "verified", name: "Tailored blazer" }),
      item({ id: "unverified", name: "Synthetic shirt", category: "top" }),
      item({ id: "missing", name: "Loafer", category: "footwear" }),
    ];
    const result = shop([
      match("verified", product()),
      match("unverified", product({ id: "prod-2", priceVerifiedAt: null })),
      match("missing", null, "No verified listing found."),
    ]);

    const payload = buildCompleteOutfitTryOnPayload(items, result, "men");

    expect(payload.items.map((entry) => entry.itemId)).toEqual(["verified"]);
    expect(payload.items[0]).toMatchObject({
      productId: "prod-1",
      name: "Tailored blazer",
      category: "upperwear",
      color: "navy",
      size: "M",
    });
    expect(payload.referenceOnly.map((entry) => entry.itemId)).toEqual([
      "unverified",
      "missing",
    ]);
    expect(payload.referenceOnly[1]!.reason).toBe("No verified listing found.");
  });

  it("builds saved outfit items with verified product data only", () => {
    const items = [
      item({ id: "verified", name: "Tailored blazer" }),
      item({ id: "unverified", name: "Synthetic shirt", category: "upperwear" }),
    ];
    const result = shop([
      match("verified", product()),
      match("unverified", product({ id: "prod-2", price: 999, currency: "INR", imageUrl: "https://images.example/shirt.webp", priceVerifiedAt: null })),
    ]);

    const saved = buildCompleteOutfitTryOnSavedItems(items, result, "men");

    expect(saved[0]).toMatchObject({
      type: "top",
      name: "Tailored blazer",
      brand: "Example Brand",
      price: 2499,
      buyUrl: "https://shop.example/products/navy-blazer",
      imageUrl: "https://images.example/blazer.webp",
    });
    expect(saved[1]).toMatchObject({
      type: "top",
      name: "Synthetic shirt",
      brand: null,
      price: null,
      buyUrl: null,
      imageUrl: null,
    });
  });

  it("uses manually uploaded garment images when no verified product exists", () => {
    const items = [
      item({ id: "shirt-1", name: "Cream linen shirt", category: "upperwear" }),
      item({ id: "trousers-1", name: "Tailored trousers", category: "lowerwear" }),
      item({ id: "shoes-1", name: "Leather loafers", category: "footwear" }),
    ];
    const result = shop([
      match("shirt-1", null, "No verified listing found."),
      match("trousers-1", null, "No verified listing found."),
      match("shoes-1", null, "No verified listing found."),
    ]);

    expect(classifyTryOnGarmentSlot(items[0]!)).toBe("upper_body");
    expect(classifyTryOnGarmentSlot(items[1]!)).toBe("lower_body");
    expect(classifyTryOnGarmentSlot(items[2]!)).toBeNull();

    const payload = buildCompleteOutfitTryOnPayload(items, result, "men", {
      "shirt-1": "data:image/png;base64,c2hpcnQ=",
      "shoes-1": "data:image/png;base64,c2hvZXM=",
    });

    expect(payload.items).toEqual([
      {
        itemId: "shirt-1",
        name: "Cream linen shirt",
        category: "upperwear",
        garmentImage: "data:image/png;base64,c2hpcnQ=",
        color: "navy",
      },
    ]);
    expect(payload.referenceOnly.map((entry) => entry.itemId)).toEqual([
      "trousers-1",
      "shoes-1",
    ]);
  });
});
