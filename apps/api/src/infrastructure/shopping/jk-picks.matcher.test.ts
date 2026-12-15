import { describe, expect, it } from "vitest";
import type { Product } from "@stylaiize/shared";
import { rankJkCandidates, scoreJkCandidate, tokenizeQuery, type JkMatchCandidate } from "./jk-picks.matcher";
import type { JkRawProduct } from "./jk-picks.mapper";

function product(overrides: Partial<Product>): Product {
  return {
    id: "jkp_x",
    title: "Product",
    brand: null,
    imageUrl: "https://cdn.example.com/x.jpg",
    price: 1000,
    originalPrice: null,
    currency: "INR",
    discountPercent: null,
    rating: null,
    reviewCount: null,
    store: "JK Pick",
    deliveryEstimateDays: null,
    buyUrl: "http://localhost:3000/product/x",
    category: "Fashion",
    audience: "men",
    styleTags: [],
    colors: [],
    sizes: [],
    inStock: true,
    ...overrides,
  };
}

function candidate(
  overrides: { product?: Partial<Product>; raw?: JkRawProduct; slot?: JkMatchCandidate["slot"] },
): JkMatchCandidate {
  return {
    product: product(overrides.product ?? {}),
    raw: overrides.raw ?? {},
    slot: overrides.slot ?? null,
  };
}

describe("tokenizeQuery", () => {
  it("lowercases, splits and removes stop words and short tokens", () => {
    expect(tokenizeQuery("The Black Poplin Shirt and a Pair of Shoes")).toEqual([
      "black",
      "poplin",
      "shirt",
      "shoes",
    ]);
  });
});

describe("scoreJkCandidate", () => {
  it("rewards title keyword matches more than description-only matches", () => {
    const inTitle = candidate({ product: { title: "Black Poplin Shirt" } });
    const inDescription = candidate({
      product: { title: "Plain Top" },
      raw: { description: "black cotton" },
    });
    const options = { tokens: ["black"] };
    expect(scoreJkCandidate(inTitle, options)).toBeGreaterThan(
      scoreJkCandidate(inDescription, options),
    );
  });

  it("rewards colour, fabric, style and stock signals", () => {
    const rich = candidate({
      product: {
        title: "Shirt",
        colors: ["Black"],
        styleTags: ["formal"],
        inStock: true,
      },
      raw: { fabricDetails: "Poplin cotton" },
      slot: "upperwear",
    });
    const plain = candidate({ product: { title: "Shirt", inStock: false } });
    const options = { tokens: ["black", "poplin"], styleTags: ["formal" as const], requestedSlot: "upperwear" as const };
    expect(scoreJkCandidate(rich, options)).toBeGreaterThan(scoreJkCandidate(plain, options));
  });

  it("penalises a slot mismatch", () => {
    const matching = candidate({ slot: "upperwear" });
    const mismatching = candidate({ slot: "footwear" });
    const options = { tokens: [], requestedSlot: "upperwear" as const };
    expect(scoreJkCandidate(matching, options)).toBeGreaterThan(
      scoreJkCandidate(mismatching, options),
    );
  });
});

describe("rankJkCandidates", () => {
  it("orders by score, then price, then title", () => {
    const exact = candidate({ product: { id: "jkp_exact", title: "Formal Shirt", price: 1200 } });
    const cheapTie = candidate({ product: { id: "jkp_cheap", title: "Shirt", price: 800 } });
    const ranked = rankJkCandidates([cheapTie, exact], { tokens: ["formal"] });
    expect(ranked[0]?.product.id).toBe("jkp_exact");
  });

  it("breaks ties by lower price", () => {
    const expensive = candidate({ product: { id: "jkp_exp", title: "Blue Shirt", price: 2000 } });
    const cheap = candidate({ product: { id: "jkp_cheap", title: "Blue Shirt", price: 900 } });
    const ranked = rankJkCandidates([expensive, cheap], { tokens: ["shirt"] });
    expect(ranked.map((item) => item.product.id)).toEqual(["jkp_cheap", "jkp_exp"]);
  });
});
