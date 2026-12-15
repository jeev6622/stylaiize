export type FashionModelId = "female-formal" | "male-formal";

export type FashionView = "front" | "side" | "back";
export type FashionModelGroup = "Women" | "Men";

/**
 * `fittable` avatars have a clean, untextured body we can measure and fit
 * generated garment shells to. `reference` avatars are shown for styling
 * context only and cannot be fitted yet.
 */
export type FashionModelKind = "fittable" | "reference";

export interface FashionLicenseRecord {
  /** SPDX identifier, e.g. `CC-BY-4.0`. */
  identifier: string;
  /** Human readable licence name. */
  name: string;
  /** Copyright holder / author. */
  holder: string;
  /** Canonical licence or asset source URL. */
  source: string;
}

export interface FashionModelAsset {
  id: FashionModelId;
  label: string;
  group: FashionModelGroup;
  description: string;
  path: string;
  fileName: string;
  facingYaw: number;
  /** Height the asset is normalised to, in metres. */
  targetHeightMeters: number;
  kind: FashionModelKind;
  /** Licence read from the GLB's own `asset.extras`, not a hard-coded string. */
  license: FashionLicenseRecord;
  /** Original asset title, used for attribution. */
  title: string;
  /** Optional UI note, e.g. why an avatar is reference-only. */
  note?: string;
}

export const FASHION_MODEL_ASSETS: readonly FashionModelAsset[] = [
  {
    id: "male-formal",
    label: "Men's mannequin",
    group: "Men",
    description:
      "A neutral male body mannequin that garments are fitted to using measured body landmarks.",
    path: "/models/male_body.glb",
    fileName: "male_body.glb",
    facingYaw: 0,
    targetHeightMeters: 1.75,
    kind: "fittable",
    title: "Male Body",
    license: {
      identifier: "CC-BY-4.0",
      name: "Creative Commons Attribution 4.0 International",
      holder: "Alexander Antipov (https://sketchfab.com/Dessen)",
      source:
        "https://sketchfab.com/3d-models/male-body-15a422001834483c9750ce6117d59cc1",
    },
  },
  {
    id: "female-formal",
    label: "Women's mannequin",
    group: "Women",
    description:
      "A licensed female character used as a reference silhouette while garment fitting for women's looks is under development.",
    path: "/models/female_reference_mannequin.glb",
    fileName: "female_reference_mannequin.glb",
    facingYaw: 0,
    targetHeightMeters: 1.7,
    kind: "reference",
    title: "Rigged Female Fashion Character in Ruffle Dress",
    license: {
      identifier: "CC-BY-4.0",
      name: "Creative Commons Attribution 4.0 International",
      holder: "florah (https://sketchfab.com/florahhs)",
      source:
        "https://sketchfab.com/3d-models/rigged-female-fashion-character-in-ruffle-dress-8290d9dbb229407592e4a0209d4a3e12",
    },
    note: "This avatar is reference-only: garments cannot be fitted to it yet.",
  },
];

export const VIEW_YAW: Record<FashionView, number> = {
  front: 0,
  side: Math.PI / 2,
  back: Math.PI,
};

export function getFashionModelAsset(id: FashionModelId): FashionModelAsset {
  const asset = FASHION_MODEL_ASSETS.find((item) => item.id === id);
  if (!asset) throw new Error(`Unknown fashion model: ${id}`);
  return asset;
}

export function fileNameFromPath(path: string): string {
  return path.split("/").pop() ?? path;
}

export function formatAttribution(asset: FashionModelAsset): string {
  return `${asset.title} by ${asset.license.holder} - ${asset.license.identifier}`;
}

export function categorizeFashionMesh(
  name: string | undefined,
  hint?: unknown,
): "body" | "upperwear" | "lowerwear" | "footwear" | "accessories" {
  const value = `${name ?? ""} ${typeof hint === "string" ? hint : ""}`.toLowerCase();
  if (/jacket|blazer|coat|suit|shirt|t-shirt|tshirt|top|blouse|hoodie|knit|sweater|dress|gown|vest/.test(value)) {
    return "upperwear";
  }
  if (/trouser|pant|jeans|bottom|skirt|short|denim|legging|chino/.test(value)) return "lowerwear";
  if (/shoe|loafer|boot|sneaker|trainer|sandal|heel|slipper/.test(value)) return "footwear";
  if (/belt|watch|accessory|accessories|bag|jewel|necklace|earring|scarf|glasses|sunglass/.test(value)) {
    return "accessories";
  }
  return "body";
}
