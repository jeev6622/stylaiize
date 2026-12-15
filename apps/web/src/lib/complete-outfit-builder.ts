import type {
  BuildLookShopMatch,
  BuildLookShopResult,
  CompleteOutfitTryOnItemInput,
  Product,
  ShopAudience,
} from "@stylaiize/shared";
import type { OutfitItem } from "@/components/build-look/types";
import {
  buildCompleteOutfitTryOnPayload,
  buildCompleteOutfitTryOnSavedItems,
} from "./complete-outfit-try-on";
import { formatCurrency } from "./utils";

export type BuilderOccasion =
  | "wedding"
  | "office"
  | "college"
  | "party"
  | "casual"
  | "date"
  | "travel"
  | "custom";

export const OCCASION_LABELS: Record<BuilderOccasion, string> = {
  wedding: "Wedding",
  office: "Office",
  college: "College",
  party: "Party",
  casual: "Casual",
  date: "Date Night",
  travel: "Travel",
  custom: "Custom",
};

export type BuilderStyle =
  | "formal"
  | "casual"
  | "smart_casual"
  | "streetwear"
  | "minimal"
  | "premium"
  | "traditional";

export const STYLE_LABELS: Record<BuilderStyle, string> = {
  formal: "Formal",
  casual: "Casual",
  smart_casual: "Smart Casual",
  streetwear: "Streetwear",
  minimal: "Minimal",
  premium: "Premium",
  traditional: "Traditional",
};

export interface BuilderProductSelection {
  product: Product | null;
  alternatives: Product[];
}

export interface BuilderItem {
  id: string;
  name: string;
  category: string;
  color: string;
  selectedProduct: BuilderProductSelection;
  isRenderable: boolean;
  renderReason?: string;
}

export interface BuilderState {
  occasion: BuilderOccasion | null;
  style: BuilderStyle | null;
  budgetInr: number | null;
  colors: string[];
  audience: ShopAudience;
  personImage: string | null;
  items: BuilderItem[];
  eventName: string;
}

export const EMPTY_BUILDER_STATE: BuilderState = {
  occasion: null,
  style: null,
  budgetInr: null,
  colors: [],
  audience: "men",
  personImage: null,
  items: [],
  eventName: "",
};

export function builderTotalCost(state: BuilderState): number {
  return state.items.reduce(
    (sum, item) => sum + (item.selectedProduct.product?.price ?? 0),
    0,
  );
}

export function builderRemainingBudget(state: BuilderState): number | null {
  if (state.budgetInr === null) return null;
  return Math.max(0, state.budgetInr - builderTotalCost(state));
}

export function builderIsOverBudget(state: BuilderState): boolean {
  if (state.budgetInr === null) return false;
  return builderTotalCost(state) > state.budgetInr;
}

export function builderSavings(state: BuilderState): number {
  return state.items.reduce(
    (sum, item) => {
      const product = item.selectedProduct.product;
      if (!product) return sum;
      const original = product.originalPrice ?? product.price;
      return sum + Math.max(0, original - product.price);
    },
    0,
  );
}

export function builderRenderableCount(state: BuilderState): number {
  return state.items.filter((item) => item.isRenderable).length;
}

export function builderReferenceOnlyCount(state: BuilderState): number {
  return state.items.length - builderRenderableCount(state);
}

export function buildBuilderItems(
  lookItems: OutfitItem[],
  shopResult: BuildLookShopResult | null,
  audience: ShopAudience,
): BuilderItem[] {
  const matches = new Map(
    (shopResult?.matches ?? []).map((match) => [match.itemId, match]),
  );

  return lookItems.map((item) => {
    const match = matches.get(item.id);
    const product = match?.product ?? null;
    const alternatives = match?.alternatives ?? [];

    const payload = buildCompleteOutfitTryOnPayload(
      [{
        id: item.id,
        name: item.name,
        category: item.category,
        color: item.color,
        size: item.size,
        imageUrl: item.imageUrl,
        price: item.price,
        rating: item.rating,
        store: item.store,
        brand: item.brand,
        material: item.material,
        subtitle: item.subtitle,
        description: item.description,
        hotspotPosition: item.hotspotPosition,
        index: item.index,
      }],
      shopResult,
      audience,
    );

    const isRenderable = payload.items.some((p) => p.itemId === item.id);

    return {
      id: item.id,
      name: item.name,
      category: item.category,
      color: item.color,
      selectedProduct: {
        product,
        alternatives,
      },
      isRenderable,
      renderReason: isRenderable
        ? undefined
        : match?.reason ??
          "No verified product image available for virtual try-on.",
    };
  });
}

export function selectProductForItem(
  state: BuilderState,
  itemId: string,
  product: Product | null,
  alternatives: Product[] = [],
): BuilderState {
  return {
    ...state,
    items: state.items.map((item) =>
      item.id === itemId
        ? { ...item, selectedProduct: { product, alternatives } }
        : item,
    ),
  };
}

export function replaceProductForItem(
  state: BuilderState,
  itemId: string,
  product: Product | null,
  alternatives: Product[] = [],
): BuilderState {
  return selectProductForItem(state, itemId, product, alternatives);
}

export function setPersonImage(
  state: BuilderState,
  personImage: string | null,
): BuilderState {
  return { ...state, personImage };
}

export function setBuilderPreferences(
  state: BuilderState,
  updates: Partial<{
    occasion: BuilderOccasion | null;
    style: BuilderStyle | null;
    budgetInr: number | null;
    colors: string[];
    audience: ShopAudience;
    eventName: string;
  }>,
): BuilderState {
  return { ...state, ...updates };
}

export function buildTryOnItemInputs(state: BuilderState): CompleteOutfitTryOnItemInput[] {
  return state.items
    .filter((item) => item.selectedProduct.product)
    .map((item) => ({
      itemId: item.id,
      name: item.name,
      category: item.category,
      productId: item.selectedProduct.product!.id,
      ...(item.color ? { color: item.color } : {}),
    }));
}

export function currencyLabel(currency = "INR"): string {
  return formatCurrency(0, currency).replace(/0/g, "").trim();
}

export function formatMoney(amount: number | null, currency = "INR"): string {
  if (amount === null) return "Price on request";
  return formatCurrency(amount, currency);
}

export function tryOnCategoryLabel(category: string): string {
  const labels: Record<string, string> = {
    upperwear: "Top / Shirt",
    lowerwear: "Trousers / Jeans",
    outerwear: "Jacket / Blazer",
    footwear: "Shoes",
    accessories: "Accessories",
    top: "Top",
    bottom: "Bottom",
    dress: "Dress",
  };
  return labels[category] ?? category;
}

export function isVtonRenderableCategory(category: string): boolean {
  const supported = ["upperwear", "lowerwear", "dresses", "top", "bottom", "dress", "outerwear", "shirt", "trousers", "jeans", "skirt"];
  return supported.includes(category.toLowerCase());
}

export function emptyBuilderItem(
  id: string,
  name: string,
  category: string,
  color: string,
): BuilderItem {
  return {
    id,
    name,
    category,
    color,
    selectedProduct: { product: null, alternatives: [] },
    isRenderable: false,
    renderReason: "No product selected yet.",
  };
}
