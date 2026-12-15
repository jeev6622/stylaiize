import { describe, expect, it } from "vitest";
import type { BuildLookShopResult, Product, ShopAudience } from "@stylaiize/shared";
import type { OutfitItem } from "@/components/build-look/types";
import {
  builderIsOverBudget,
  builderRemainingBudget,
  builderRenderableCount,
  builderReferenceOnlyCount,
  builderSavings,
  builderTotalCost,
  buildBuilderItems,
  EMPTY_BUILDER_STATE,
  replaceProductForItem,
  selectProductForItem,
  setBuilderPreferences,
  setPersonImage,
  buildTryOnItemInputs,
  isVtonRenderableCategory,
} from "./complete-outfit-builder";

function product(overrides: Partial<Product> = {}): Product {
  return {
    id: "prod-1",
    title: "Navy blazer",
    brand: "Example Brand",
    imageUrl: "https://images.example/blazer.webp",
    price: 2499,
    originalPrice: 2999,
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
    category: "outerwear",
    ...overrides,
  };
}

function match(
  itemId: string,
  productValue: Product | null,
  reason: string | null = null,
  alternatives: Product[] = [],
): BuildLookShopResult["matches"][number] {
  return {
    itemId,
    itemName: itemId,
    searchQuery: itemId,
    status: productValue ? "found" : "no_product",
    product: productValue,
    alternatives,
    comparison: null,
    availability: null,
    reason,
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

describe("complete outfit builder", () => {
  it("calculates total cost from selected products", () => {
    const state = {
      ...EMPTY_BUILDER_STATE,
      items: [
        {
          id: "i1",
          name: "Shirt",
          category: "upperwear",
          color: "white",
          selectedProduct: { product: product({ price: 1499 }), alternatives: [] },
          isRenderable: true,
        },
        {
          id: "i2",
          name: "Trousers",
          category: "lowerwear",
          color: "navy",
          selectedProduct: { product: product({ id: "prod-2", price: 1999 }), alternatives: [] },
          isRenderable: true,
        },
      ],
    };
    expect(builderTotalCost(state)).toBe(3498);
  });

  it("calculates remaining budget", () => {
    const state = {
      ...EMPTY_BUILDER_STATE,
      budgetInr: 5000,
      items: [
        {
          id: "i1",
          name: "Shirt",
          category: "upperwear",
          color: "white",
          selectedProduct: { product: product({ price: 1499 }), alternatives: [] },
          isRenderable: true,
        },
      ],
    };
    expect(builderRemainingBudget(state)).toBe(3501);
  });

  it("returns null remaining budget when no budget is set", () => {
    const state = {
      ...EMPTY_BUILDER_STATE,
      budgetInr: null,
      items: [
        {
          id: "i1",
          name: "Shirt",
          category: "upperwear",
          color: "white",
          selectedProduct: { product: product({ price: 1499 }), alternatives: [] },
          isRenderable: true,
        },
      ],
    };
    expect(builderRemainingBudget(state)).toBeNull();
  });

  it("detects over-budget state", () => {
    const overBudget = {
      ...EMPTY_BUILDER_STATE,
      budgetInr: 1000,
      items: [
        {
          id: "i1",
          name: "Shirt",
          category: "upperwear",
          color: "white",
          selectedProduct: { product: product({ price: 1499 }), alternatives: [] },
          isRenderable: true,
        },
      ],
    };
    expect(builderIsOverBudget(overBudget)).toBe(true);

    const underBudget = {
      ...EMPTY_BUILDER_STATE,
      budgetInr: 5000,
      items: [
        {
          id: "i1",
          name: "Shirt",
          category: "upperwear",
          color: "white",
          selectedProduct: { product: product({ price: 1499 }), alternatives: [] },
          isRenderable: true,
        },
      ],
    };
    expect(builderIsOverBudget(underBudget)).toBe(false);
  });

  it("calculates savings from discounted products", () => {
    const state = {
      ...EMPTY_BUILDER_STATE,
      items: [
        {
          id: "i1",
          name: "Blazer",
          category: "outerwear",
          color: "navy",
          selectedProduct: { product: product({ price: 2499, originalPrice: 2999 }), alternatives: [] },
          isRenderable: true,
        },
        {
          id: "i2",
          name: "Shirt",
          category: "upperwear",
          color: "white",
          selectedProduct: { product: product({ id: "prod-2", price: 1499, originalPrice: null }), alternatives: [] },
          isRenderable: true,
        },
      ],
    };
    expect(builderSavings(state)).toBe(500);
  });

  it("counts renderable and reference-only items", () => {
    const state = {
      ...EMPTY_BUILDER_STATE,
      items: [
        {
          id: "i1",
          name: "Shirt",
          category: "upperwear",
          color: "white",
          selectedProduct: { product: product({ price: 1499 }), alternatives: [] },
          isRenderable: true,
        },
        {
          id: "i2",
          name: "Shoes",
          category: "footwear",
          color: "black",
          selectedProduct: { product: null, alternatives: [] },
          isRenderable: false,
        },
      ],
    };
    expect(builderRenderableCount(state)).toBe(1);
    expect(builderReferenceOnlyCount(state)).toBe(1);
  });

  it("selects a product for an item", () => {
    const state = {
      ...EMPTY_BUILDER_STATE,
      items: [
        {
          id: "i1",
          name: "Shirt",
          category: "upperwear",
          color: "white",
          selectedProduct: { product: null, alternatives: [] },
          isRenderable: true,
        },
      ],
    };
    const next = selectProductForItem(state, "i1", product({ price: 1499 }), [product({ id: "prod-2", price: 999 })]);
    expect(next.items[0].selectedProduct.product?.price).toBe(1499);
    expect(next.items[0].selectedProduct.alternatives).toHaveLength(1);
  });

  it("replaces a product for an item", () => {
    const state = {
      ...EMPTY_BUILDER_STATE,
      items: [
        {
          id: "i1",
          name: "Shirt",
          category: "upperwear",
          color: "white",
          selectedProduct: { product: product({ price: 1499 }), alternatives: [] },
          isRenderable: true,
        },
      ],
    };
    const next = replaceProductForItem(state, "i1", product({ id: "prod-2", price: 999 }), []);
    expect(next.items[0].selectedProduct.product?.id).toBe("prod-2");
    expect(next.items[0].selectedProduct.product?.price).toBe(999);
  });

  it("sets person image", () => {
    const state = { ...EMPTY_BUILDER_STATE };
    const next = setPersonImage(state, "data:image/png;base64,abc");
    expect(next.personImage).toBe("data:image/png;base64,abc");
  });

  it("sets builder preferences", () => {
    const state = { ...EMPTY_BUILDER_STATE };
    const next = setBuilderPreferences(state, {
      occasion: "wedding",
      style: "formal",
      budgetInr: 10000,
      colors: ["navy", "white"],
      audience: "men",
      eventName: "Friends Wedding",
    });
    expect(next.occasion).toBe("wedding");
    expect(next.style).toBe("formal");
    expect(next.budgetInr).toBe(10000);
    expect(next.colors).toEqual(["navy", "white"]);
    expect(next.audience).toBe("men");
    expect(next.eventName).toBe("Friends Wedding");
  });

  it("builds try-on item inputs only for items with products", () => {
    const state = {
      ...EMPTY_BUILDER_STATE,
      items: [
        {
          id: "i1",
          name: "Shirt",
          category: "upperwear",
          color: "white",
          selectedProduct: { product: product({ price: 1499 }), alternatives: [] },
          isRenderable: true,
        },
        {
          id: "i2",
          name: "Shoes",
          category: "footwear",
          color: "black",
          selectedProduct: { product: null, alternatives: [] },
          isRenderable: false,
        },
      ],
    };
    const inputs = buildTryOnItemInputs(state);
    expect(inputs).toHaveLength(1);
    expect(inputs[0]).toMatchObject({
      itemId: "i1",
      name: "Shirt",
      category: "upperwear",
      productId: "prod-1",
      color: "white",
    });
  });

  it("builds builder items from look items and shop result", () => {
    const items = [
      item({ id: "i1", name: "Tailored blazer", category: "outerwear", color: "navy" }),
      item({ id: "i2", name: "Loafer", category: "footwear", color: "brown" }),
    ];
    const result = shop([
      match("i1", product()),
      match("i2", null, "No verified listing found."),
    ]);
    const builderItems = buildBuilderItems(items, result, "men");

    expect(builderItems).toHaveLength(2);
    expect(builderItems[0].isRenderable).toBe(true);
    expect(builderItems[0].selectedProduct.product?.id).toBe("prod-1");
    expect(builderItems[1].isRenderable).toBe(false);
    expect(builderItems[1].renderReason).toBe("No verified listing found.");
  });

  it("identifies VTON renderable categories", () => {
    expect(isVtonRenderableCategory("upperwear")).toBe(true);
    expect(isVtonRenderableCategory("lowerwear")).toBe(true);
    expect(isVtonRenderableCategory("outerwear")).toBe(true);
    expect(isVtonRenderableCategory("footwear")).toBe(false);
    expect(isVtonRenderableCategory("accessories")).toBe(false);
  });

  it("returns empty state defaults", () => {
    expect(EMPTY_BUILDER_STATE.occasion).toBeNull();
    expect(EMPTY_BUILDER_STATE.style).toBeNull();
    expect(EMPTY_BUILDER_STATE.budgetInr).toBeNull();
    expect(EMPTY_BUILDER_STATE.colors).toEqual([]);
    expect(EMPTY_BUILDER_STATE.audience).toBe("men");
    expect(EMPTY_BUILDER_STATE.personImage).toBeNull();
    expect(EMPTY_BUILDER_STATE.items).toEqual([]);
    expect(EMPTY_BUILDER_STATE.eventName).toBe("");
  });
});
