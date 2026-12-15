import { describe, expect, it } from "vitest";
import {
  jkCategoriesForSlot,
  mapJkProduct,
  resolveJkCategoryQuery,
  resolveJkPrice,
  resolveJkSlot,
  type JkRawProduct,
} from "./jk-picks.mapper";

const ctx = {
  imageUrl: "https://cdn.example.com/shirt.jpg",
  storeUrl: "http://localhost:3000",
  productPath: "product",
};

describe("resolveJkSlot", () => {
  it("maps definite categories to slots", () => {
    expect(resolveJkSlot({ category: "shirts" })).toBe("upperwear");
    expect(resolveJkSlot({ category: "blazers" })).toBe("upperwear");
    expect(resolveJkSlot({ category: "trousers" })).toBe("lowerwear");
    expect(resolveJkSlot({ category: "footwear" })).toBe("footwear");
    expect(resolveJkSlot({ category: "belts" })).toBe("accessory");
  });

  it("infers the slot for ambiguous style categories", () => {
    expect(resolveJkSlot({ category: "formal-wear", subCategory: "Formal Trousers" })).toBe(
      "lowerwear",
    );
    expect(resolveJkSlot({ category: "casual-wear", name: "Cotton T-Shirt" })).toBe("upperwear");
    expect(resolveJkSlot({ category: "formal-wear", name: "Leather Oxford Shoes" })).toBe(
      "footwear",
    );
  });

  it("returns null when nothing is recognisable", () => {
    expect(resolveJkSlot({ category: "misc", name: "Mystery Item" })).toBeNull();
  });
});

describe("category helpers", () => {
  it("includes ambiguous categories for every slot", () => {
    expect(jkCategoriesForSlot("upperwear")).toEqual(
      expect.arrayContaining(["shirts", "blazers", "formal-wear", "casual-wear", "ethnic-wear"]),
    );
    expect(jkCategoriesForSlot("footwear")).toEqual(expect.arrayContaining(["footwear"]));
  });

  it("resolves slot aliases and raw categories", () => {
    expect(resolveJkCategoryQuery("upperwear")).toEqual({
      categories: jkCategoriesForSlot("upperwear"),
      slot: "upperwear",
    });
    expect(resolveJkCategoryQuery("trousers")).toEqual({
      categories: ["trousers"],
      slot: "lowerwear",
    });
    expect(resolveJkCategoryQuery("")).toEqual({ categories: null, slot: null });
  });
});

describe("resolveJkPrice", () => {
  it("uses the discount price when present and lower", () => {
    expect(resolveJkPrice({ price: 1999, discountPrice: 1297 })).toEqual({
      price: 1297,
      original: 1999,
      percent: 35,
    });
  });

  it("falls back to the list price", () => {
    expect(resolveJkPrice({ price: 1999, discountPrice: null })).toEqual({
      price: 1999,
      original: null,
      percent: null,
    });
  });

  it("rejects non-positive prices", () => {
    expect(resolveJkPrice({ price: 0 })).toBeNull();
    expect(resolveJkPrice({})).toBeNull();
  });
});

describe("mapJkProduct", () => {
  const raw: JkRawProduct = {
    name: "Slim Fit Oxford Shirt",
    slug: "slim-fit-oxford-shirt",
    brand: "JK Basics",
    category: "shirts",
    subCategory: "Formal Shirts",
    tags: ["formal", "office"],
    price: 1999,
    discountPrice: 1297,
    images: ["/uploads/oxford.jpg"],
    variants: [
      { size: "M", color: "Blue", stock: 9, sku: "OX-M-BL" },
      { size: "L", color: "Blue", stock: 0, sku: "OX-L-BL" },
      { size: "M", color: "White", stock: 4, sku: "OX-M-WH" },
    ],
    rating: 4.6,
    numReviews: 18,
  };

  it("maps a raw product into the stylAIze Product shape", () => {
    const product = mapJkProduct(raw, ctx);
    expect(product).toMatchObject({
      id: "jkp_slim-fit-oxford-shirt",
      title: "Slim Fit Oxford Shirt",
      brand: "JK Basics",
      imageUrl: "https://cdn.example.com/shirt.jpg",
      price: 1297,
      originalPrice: 1999,
      currency: "INR",
      discountPercent: 35,
      store: "JK Pick",
      sourceLabel: "JK Pick",
      audience: "men",
      inStock: true,
      category: "Formal Shirts",
      buyUrl: "http://localhost:3000/product/slim-fit-oxford-shirt",
      productIdentifier: "OX-M-BL",
      matchType: "exact",
    });
    expect(product?.sizes).toEqual(["M"]);
    expect(product?.colors).toEqual(["Blue", "White"]);
    expect(product?.styleTags).toEqual(expect.arrayContaining(["western", "formal"]));
  });

  it("returns null when required fields are missing", () => {
    expect(mapJkProduct({ ...raw, name: "" }, ctx)).toBeNull();
    expect(mapJkProduct({ ...raw, slug: "" }, ctx)).toBeNull();
    expect(mapJkProduct({ ...raw, price: 0 }, ctx)).toBeNull();
    expect(mapJkProduct(raw, { ...ctx, imageUrl: "" })).toBeNull();
  });

  it("marks out-of-stock products", () => {
    const product = mapJkProduct(
      { ...raw, variants: [{ size: "M", color: "Blue", stock: 0 }] },
      ctx,
    );
    expect(product?.inStock).toBe(false);
    expect(product?.sizes).toEqual([]);
    expect(product?.colors).toEqual([]);
  });
});
