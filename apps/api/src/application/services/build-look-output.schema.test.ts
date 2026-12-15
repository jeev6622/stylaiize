import { describe, expect, it } from "vitest";
import {
  lookWithoutGroomingSchema,
  truncateAtWord,
} from "./build-look-output.schema";

type MutableLook = Record<string, unknown> & { items: Array<Record<string, unknown>> };

/** Exactly 70 characters, matching the production failure. */
const LONG_SIZE =
  "Regular fit through the body with a clean shoulder line and roomy feel";

function makeLook(): MutableLook {
  return {
    eventName: "A friend's engagement",
    styleName: "Modern festive",
    styleMatch: 88,
    eventMatch: 91,
    colorCombination: "Cream and olive with warm metallic accents",
    footwear: "Leather loafers in tan",
    accessories: ["Leather belt", "Minimal watch"],
    explanation: "The palette stays warm and the silhouette stays clean.",
    weatherNote: null,
    dressCode: "Smart casual",
    dressCodeReason: "Polished but not overdressed for an evening engagement.",
    recommendedColors: ["Cream", "Olive"],
    fitGuidance: "Relaxed through the body, tailored at the shoulders.",
    accessoryGuidance: "Keep accessories minimal and warm-toned.",
    groomingGuidance: "Neat hair and a clean finish.",
    occasionSuitability: "Works for a celebratory evening.",
    seasonSuitability: "No season was provided for this look.",
    shoppingQueries: ["cream linen shirt", "olive trousers"],
    items: [
      {
        id: "item-1",
        name: "Linen shirt",
        subtitle: "Soft layered top",
        description: "A breathable linen shirt for the evening.",
        material: "Linen",
        color: "Cream",
        size: LONG_SIZE,
        category: "upperwear",
      },
      {
        id: "item-2",
        name: "Tailored trousers",
        subtitle: "Clean drape",
        description: "Olive trousers with a straight leg.",
        material: "Cotton blend",
        color: "Olive",
        size: "Tailored fit",
        category: "lowerwear",
      },
      {
        id: "item-3",
        name: "Leather loafers",
        subtitle: "Polished finish",
        description: "Tan loafers that ground the look.",
        material: "Leather",
        color: "Tan",
        size: LONG_SIZE,
        category: "footwear",
      },
      {
        id: "item-4",
        name: "Minimal watch",
        subtitle: "Subtle accent",
        description: "A small watch with a warm strap.",
        material: "Steel",
        color: "Gold",
        category: "accessories",
      },
    ],
  };
}

describe("look output schema", () => {
  it("truncates over-long text at a word boundary within the limit", () => {
    expect(truncateAtWord("short text", 40)).toBe("short text");
    expect(truncateAtWord("abcdefghij", 5)).toBe("abcd…");

    const truncated = truncateAtWord("alpha beta gamma delta", 14);
    expect(truncated.length).toBeLessThanOrEqual(14);
    expect(truncated.endsWith("…")).toBe(true);
    expect(truncated).not.toContain("gamm");

    // Do not drop a whole word when the limit already lands on a boundary.
    expect(truncateAtWord("alpha beta gamma", 11)).toBe("alpha beta…");
  });

  it("parses a fixture where items 0 and 2 have a 70-character size", () => {
    const parsed = lookWithoutGroomingSchema.parse(makeLook());

    for (const index of [0, 2]) {
      const size = parsed.items[index].size;
      expect(size.length).toBeLessThanOrEqual(40);
      expect(size.endsWith("…")).toBe(true);
      expect(size.startsWith("Regular fit")).toBe(true);
    }
    expect(parsed.items[1].size).toBe("Tailored fit");
    expect(parsed.items[3].size).toBe("");
  });

  it("drops invalid optional fields without failing the item", () => {
    const look = makeLook();
    look.items[1].material = { unexpected: "object" };
    look.items[2].subtitle = "x".repeat(300);
    look.items[3].size = null;

    const parsed = lookWithoutGroomingSchema.parse(look);

    expect(parsed.items[1].material).toBe("");
    expect(parsed.items[2].subtitle.length).toBeLessThanOrEqual(200);
    expect(parsed.items[2].subtitle.endsWith("…")).toBe(true);
    expect(parsed.items[3].size).toBe("");
    expect(parsed.items[1].name).toBe("Tailored trousers");
  });

  it("still fails when a required item field is missing", () => {
    const look = makeLook();
    delete look.items[0].name;

    const result = lookWithoutGroomingSchema.safeParse(look);

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.some((issue) => issue.path.join(".") === "items.0.name")).toBe(
        true,
      );
    }
  });

  it("still fails when an item category is invalid", () => {
    const look = makeLook();
    look.items[0].category = "hatwear";

    expect(lookWithoutGroomingSchema.safeParse(look).success).toBe(false);
  });
});
