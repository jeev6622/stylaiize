/**
 * Body region classification and garment triangle selection.
 *
 * Regions are decided from triangle centroids so that the resulting triangle
 * subsets share the original `positions` array with the body mesh. That keeps
 * vertices, and therefore seams, perfectly shared between region shells.
 */
import {
  concatSharedPositions,
  effectiveIndices,
  filterTriangles,
  type MeshData,
} from "./mesh-data";
import type { AvatarLandmarks } from "./landmarks";

export type GarmentRegion = "torso" | "arms" | "legs" | "feet" | "head";

const EPSILON = 1e-4;

export function classifyPoint(
  x: number,
  y: number,
  landmarks: AvatarLandmarks,
): GarmentRegion {
  const localX = x - landmarks.centerX;

  if (y >= landmarks.shoulder - EPSILON) return "head";
  if (y <= landmarks.ankle + EPSILON) return "feet";

  const absX = Math.abs(localX);

  if (y < landmarks.crotch - EPSILON) {
    // Outer clusters well beyond the hips below the crotch are hands/forearms.
    return absX > landmarks.hipHalfWidth * 1.5 ? "arms" : "legs";
  }

  if (y < landmarks.armpit - EPSILON) {
    // Arm band separates the shoulder/arm clusters from the torso cluster.
    return absX > landmarks.armBand ? "arms" : "torso";
  }

  return "torso";
}

export function splitRegions(
  mesh: MeshData,
  landmarks: AvatarLandmarks,
): Record<GarmentRegion, MeshData> {
  const indices = effectiveIndices(mesh);
  const buckets: Record<GarmentRegion, number[]> = {
    torso: [],
    arms: [],
    legs: [],
    feet: [],
    head: [],
  };
  const { positions } = mesh;
  const triangles = Math.floor(indices.length / 3);

  for (let t = 0; t < triangles; t += 1) {
    const a = indices[t * 3]! * 3;
    const b = indices[t * 3 + 1]! * 3;
    const c = indices[t * 3 + 2]! * 3;
    const cx = (positions[a]! + positions[b]! + positions[c]!) / 3;
    const cy = (positions[a + 1]! + positions[b + 1]! + positions[c + 1]!) / 3;
    const region = classifyPoint(cx, cy, landmarks);
    buckets[region].push(indices[t * 3]!, indices[t * 3 + 1]!, indices[t * 3 + 2]!);
  }

  return {
    torso: { positions, indices: Uint32Array.from(buckets.torso) },
    arms: { positions, indices: Uint32Array.from(buckets.arms) },
    legs: { positions, indices: Uint32Array.from(buckets.legs) },
    feet: { positions, indices: Uint32Array.from(buckets.feet) },
    head: { positions, indices: Uint32Array.from(buckets.head) },
  };
}

export type GarmentKind = "shirt" | "blazer" | "trousers" | "shoes" | "belt" | "pocket-square";

/**
 * Sleeves end at the wrist joint. `landmarks.wrist` is the lowest point of the
 * hand, so we add an approximate hand length to avoid covering the fingers.
 */
function sleeveEnd(landmarks: AvatarLandmarks): number {
  return landmarks.wrist + landmarks.height * 0.05;
}

/** Triangles that belong under a shirt/blouse (torso + arms down to the wrist). */
export function selectShirtTriangles(mesh: MeshData, landmarks: AvatarLandmarks): MeshData {
  const cuff = sleeveEnd(landmarks);
  return filterTriangles(mesh, (x, y) => {
    const region = classifyPoint(x, y, landmarks);
    if (region === "arms") return y >= cuff;
    return region === "torso";
  });
}

/** Blazer = shirt coverage plus a hem that extends slightly below the crotch. */
export function selectBlazerTriangles(mesh: MeshData, landmarks: AvatarLandmarks): MeshData {
  const hem = landmarks.crotch - landmarks.height * 0.04;
  const cuff = sleeveEnd(landmarks);
  return filterTriangles(mesh, (x, y) => {
    const region = classifyPoint(x, y, landmarks);
    if (region === "arms") return y >= cuff;
    if (region === "torso") return true;
    if (region === "legs" && y >= hem && Math.abs(x - landmarks.centerX) < landmarks.hipHalfWidth * 1.4) {
      return true;
    }
    return false;
  });
}

/** Trousers = lower body from just below the ankle up to the waist. */
export function selectTrouserTriangles(mesh: MeshData, landmarks: AvatarLandmarks): MeshData {
  const bottom = landmarks.ankle - landmarks.height * 0.01;
  const top = landmarks.waist + landmarks.height * 0.005;
  return filterTriangles(mesh, (x, y) => {
    if (y < bottom || y > top) return false;
    if (y >= landmarks.crotch && y < landmarks.armpit) {
      return Math.abs(x - landmarks.centerX) <= landmarks.armBand;
    }
    return true;
  });
}

/** Shoes cover the feet region up to the ankle. */
export function selectShoeTriangles(mesh: MeshData, landmarks: AvatarLandmarks): MeshData {
  return filterTriangles(mesh, (x, y) => classifyPoint(x, y, landmarks) === "feet");
}

/** Merge torso + arms triangle subsets into a single shirt shell source. */
export function mergeTorsoAndArms(
  mesh: MeshData,
  landmarks: AvatarLandmarks,
): MeshData {
  const regions = splitRegions(mesh, landmarks);
  return concatSharedPositions([regions.torso, regions.arms]);
}


