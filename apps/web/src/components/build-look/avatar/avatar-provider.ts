import {
  getFashionModelAsset,
  type FashionModelAsset,
  type FashionModelId,
} from "../fashion-model-catalog";

export interface AvatarProvider {
  readonly asset: FashionModelAsset;
  /** Whether generated garment shells can be fitted to this avatar. */
  readonly supportsGarmentFitting: boolean;
  /** A human-readable reason when fitting is disabled. */
  readonly referenceReason: string | null;
}

/**
 * Central place that decides how each catalogued avatar can be used.
 *
 * TODO: implement garment fitting for the women's reference avatar. When a
 * clean, untextured female body is procured it can be registered as a
 * `fittable` asset and this provider will automatically enable fitting.
 */
export function getAvatarProvider(id: FashionModelId): AvatarProvider {
  const asset = getFashionModelAsset(id);
  const supportsGarmentFitting = asset.kind === "fittable";
  return {
    asset,
    supportsGarmentFitting,
    referenceReason: supportsGarmentFitting
      ? null
      : asset.note ?? "This avatar is reference-only; garments cannot be fitted to it yet.",
  };
}
