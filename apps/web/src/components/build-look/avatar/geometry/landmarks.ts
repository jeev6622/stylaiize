/**
 * Data-driven body landmark detection.
 *
 * Landmarks are derived from the actual mesh by slicing it horizontally and
 * analysing the X cross-section of each slice (cluster/gap detection). No
 * absolute world coordinates from a particular asset are hard-coded: every
 * landmark is expressed relative to the measured mesh bounds, so the same code
 * works for any humanoid GLB regardless of its native units or proportions.
 */
import { computeBounds, type MeshData } from "./mesh-data";

export interface AvatarLandmarks {
  /** Feet (lowest vertex) height in the same units as the mesh. */
  floorY: number;
  /** Top of the head. */
  topY: number;
  height: number;
  /** Horizontal centre of the body. */
  centerX: number;
  centerZ: number;
  /** Front-most (+Z) and back-most (-Z) extents, used to anchor accessories. */
  frontZ: number;
  backZ: number;
  /**
   * Absolute Y heights, ascending:
   * ankle < knee < crotch <= wrist < hip < waist < chest < armpit < shoulder.
   */
  ankle: number;
  knee: number;
  crotch: number;
  wrist: number;
  hip: number;
  waist: number;
  chest: number;
  armpit: number;
  shoulder: number;
  /** Half-widths measured from the central (torso) cluster of each slice. */
  hipHalfWidth: number;
  waistHalfWidth: number;
  chestHalfWidth: number;
  shoulderHalfWidth: number;
  /** Width band used to separate arms from the torso. */
  armBand: number;
}

export interface LandmarkSlice {
  /** Centre Y of the slice. */
  y: number;
  /** Horizontal clusters [minX, maxX] relative to the body centre. */
  clusters: Array<[number, number]>;
}

const SLICE_COUNT = 128;
const GAP_FRACTION = 0.035;
const MIN_WIDTH_FRACTION = 0.01;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function buildSlices(mesh: MeshData, floorY: number, height: number, centerX: number): LandmarkSlice[] {
  const sliceHeight = height / SLICE_COUNT;
  const gapTolerance = height * GAP_FRACTION;
  const buckets: number[][] = Array.from({ length: SLICE_COUNT }, () => []);
  const { positions } = mesh;
  for (let i = 0; i < positions.length; i += 3) {
    const y = positions[i + 1]!;
    let slice = Math.floor((y - floorY) / sliceHeight);
    if (slice < 0) slice = 0;
    if (slice >= SLICE_COUNT) slice = SLICE_COUNT - 1;
    buckets[slice]!.push(positions[i]! - centerX);
  }

  return buckets.map((xs, index) => {
    if (xs.length === 0) return { y: floorY + (index + 0.5) * sliceHeight, clusters: [] };
    xs.sort((a, b) => a - b);
    const clusters: Array<[number, number]> = [[xs[0]!, xs[0]!]];
    for (let i = 1; i < xs.length; i += 1) {
      const current = clusters[clusters.length - 1]!;
      if (xs[i]! - current[1] > gapTolerance) clusters.push([xs[i]!, xs[i]!]);
      else current[1] = xs[i]!;
    }
    return { y: floorY + (index + 0.5) * sliceHeight, clusters };
  });
}

function spansCenter(slice: LandmarkSlice): boolean {
  // Cluster coordinates are relative to the body centre, so "spans the centre"
  // is scale-invariant: the interval must contain x = 0. Using an absolute
  // tolerance here would break once the avatar is normalised to metres.
  return slice.clusters.some(([lo, hi]) => lo <= 0 && hi >= 0);
}

function torsoWidth(slice: LandmarkSlice, armBand: number): number {
  const near = slice.clusters.filter(([lo, hi]) => Math.abs((lo + hi) / 2) < armBand);
  if (near.length === 0) return 0;
  const min = Math.min(...near.map(([lo]) => lo));
  const max = Math.max(...near.map(([, hi]) => hi));
  return max - min;
}

function sliceAt(slices: LandmarkSlice[], fraction: number): LandmarkSlice {
  const index = clamp(Math.round(fraction * SLICE_COUNT), 0, SLICE_COUNT - 1);
  return slices[index]!;
}

function detectArmpit(slices: LandmarkSlice[]): number | null {
  const start = Math.floor(SLICE_COUNT * 0.55);
  for (let i = start; i < SLICE_COUNT - 1; i += 1) {
    const a = slices[i]!;
    const b = slices[i + 1]!;
    if (a.clusters.length === 1 && b.clusters.length === 1) return a.y;
  }
  return null;
}

function detectCrotch(slices: LandmarkSlice[]): number | null {
  let run = 0;
  const start = Math.floor(SLICE_COUNT * 0.3);
  const end = Math.floor(SLICE_COUNT * 0.55);
  for (let i = start; i < end; i += 1) {
    if (spansCenter(slices[i]!)) {
      run += 1;
      if (run >= 3) return slices[i - 2]!.y;
    } else {
      run = 0;
    }
  }
  return null;
}

function detectAnkle(slices: LandmarkSlice[]): number | null {
  let best: number | null = null;
  let bestWidth = Infinity;
  const start = Math.floor(SLICE_COUNT * 0.03);
  const end = Math.floor(SLICE_COUNT * 0.15);
  for (let i = start; i < end; i += 1) {
    const slice = slices[i]!;
    if (slice.clusters.length === 0) continue;
    const average =
      slice.clusters.reduce((sum, [lo, hi]) => sum + (hi - lo), 0) / slice.clusters.length;
    if (average < bestWidth) {
      bestWidth = average;
      best = slice.y;
    }
  }
  return best;
}

function detectWrist(
  slices: LandmarkSlice[],
  height: number,
  floorY: number,
  armBand: number,
  armpit: number,
): number | null {
  const start = Math.floor(SLICE_COUNT * 0.3);
  const end = Math.floor(SLICE_COUNT * ((armpit - floorY) / height));
  for (let i = start; i < end; i += 1) {
    const slice = slices[i]!;
    const outer = slice.clusters.some(([lo, hi]) => hi < -1.3 * armBand || lo > 1.3 * armBand);
    if (outer) return slice.y;
  }
  return null;
}

function argTorso(
  slices: LandmarkSlice[],
  fromFraction: number,
  toFraction: number,
  armBand: number,
  mode: "max" | "min",
): { y: number; width: number } | null {
  let bestY: number | null = null;
  let bestWidth = mode === "max" ? -Infinity : Infinity;
  const start = Math.floor(SLICE_COUNT * fromFraction);
  const end = Math.floor(SLICE_COUNT * toFraction);
  for (let i = start; i < end; i += 1) {
    const slice = slices[i]!;
    if (!spansCenter(slice)) continue;
    const width = torsoWidth(slice, armBand);
    if (width <= 0) continue;
    if (mode === "max" ? width > bestWidth : width < bestWidth) {
      bestWidth = width;
      bestY = slice.y;
    }
  }
  return bestY === null ? null : { y: bestY, width: bestWidth };
}

export function detectLandmarks(mesh: MeshData): AvatarLandmarks {
  const bounds = computeBounds(mesh);
  const floorY = bounds.min[1];
  const topY = bounds.max[1];
  const height = Math.max(topY - floorY, 0.001);
  const centerX = (bounds.min[0] + bounds.max[0]) / 2;
  const centerZ = (bounds.min[2] + bounds.max[2]) / 2;

  const slices = buildSlices(mesh, floorY, height, centerX);
  const fraction = (y: number) => (y - floorY) / height;

  const armpitDetected = detectArmpit(slices) ?? floorY + height * 0.7;
  const armpitFraction = clamp(fraction(armpitDetected), 0.4, 0.95);
  const crotchDetected = detectCrotch(slices) ?? floorY + height * 0.47;
  const crotchFraction = clamp(fraction(crotchDetected), 0.2, 0.6);

  const crotchSlice = sliceAt(slices, crotchFraction);
  const allClusters = crotchSlice.clusters;
  const bodyWidth =
    allClusters.length === 0
      ? Math.max(bounds.max[0] - bounds.min[0], height * MIN_WIDTH_FRACTION)
      : Math.max(...allClusters.map(([, hi]) => hi)) - Math.min(...allClusters.map(([lo]) => lo));
  const armBand = Math.max(bodyWidth * 0.7, height * MIN_WIDTH_FRACTION);

  const ankleDetected = detectAnkle(slices) ?? floorY + height * 0.06;
  const ankleFraction = clamp(fraction(ankleDetected), 0.01, crotchFraction - 0.1);
  const wristDetected =
    detectWrist(slices, height, floorY, armBand, armpitDetected) ?? crotchDetected;
  const wristFraction = clamp(fraction(wristDetected), ankleFraction + 0.1, armpitFraction);
  const kneeFraction = clamp(
    ankleFraction + 0.45 * (crotchFraction - ankleFraction),
    0.02,
    crotchFraction - 0.05,
  );

  const hip = argTorso(slices, crotchFraction + 0.02, crotchFraction + 0.12, armBand, "max");
  const hipFraction = clamp(
    hip ? fraction(hip.y) : crotchFraction + 0.04,
    crotchFraction + 0.01,
    armpitFraction - 0.05,
  );
  const waist = argTorso(slices, hipFraction + 0.04, armpitFraction - 0.05, armBand, "min");
  const waistFraction = clamp(
    waist ? fraction(waist.y) : 0.62,
    hipFraction + 0.02,
    armpitFraction - 0.03,
  );
  const chest = argTorso(slices, waistFraction + 0.02, armpitFraction - 0.005, armBand, "max");
  const chestFraction = clamp(
    chest ? fraction(chest.y) : armpitFraction - 0.03,
    waistFraction + 0.01,
    armpitFraction - 0.005,
  );

  let maxUpperWidth = 0;
  for (let i = Math.floor(SLICE_COUNT * armpitFraction); i < SLICE_COUNT; i += 1) {
    const slice = slices[i]!;
    if (spansCenter(slice)) maxUpperWidth = Math.max(maxUpperWidth, torsoWidth(slice, armBand));
  }
  let shoulderDetected: number | null = null;
  for (let i = Math.floor(SLICE_COUNT * armpitFraction); i < SLICE_COUNT; i += 1) {
    const slice = slices[i]!;
    if (spansCenter(slice) && torsoWidth(slice, armBand) < 0.5 * maxUpperWidth) {
      shoulderDetected = slice.y;
      break;
    }
  }
  const shoulderFraction = clamp(
    shoulderDetected === null ? 0.84 : fraction(shoulderDetected),
    armpitFraction + 0.02,
    0.98,
  );

  const hipHalf = (hip ? hip.width : bodyWidth) / 2;
  const waistHalf = waist ? waist.width / 2 : hipHalf * 0.8;
  const chestHalf = chest ? chest.width / 2 : maxUpperWidth / 2;
  const midShoulder = sliceAt(slices, (armpitFraction + shoulderFraction) / 2);
  const shoulderHalf = Math.max(chestHalf, torsoWidth(midShoulder, armBand) / 2);

  const at = (f: number) => floorY + f * height;

  return {
    floorY,
    topY,
    height,
    centerX,
    centerZ,
    frontZ: bounds.max[2],
    backZ: bounds.min[2],
    ankle: at(ankleFraction),
    knee: at(kneeFraction),
    crotch: at(crotchFraction),
    wrist: at(wristFraction),
    hip: at(hipFraction),
    waist: at(waistFraction),
    chest: at(chestFraction),
    armpit: at(armpitFraction),
    shoulder: at(shoulderFraction),
    hipHalfWidth: hipHalf,
    waistHalfWidth: waistHalf,
    chestHalfWidth: chestHalf,
    shoulderHalfWidth: shoulderHalf,
    armBand,
  };
}

/** Convenience for tests/tools: landmarks as fractions of total height. */
export function landmarkFractions(landmarks: AvatarLandmarks): Record<
  "ankle" | "knee" | "crotch" | "wrist" | "hip" | "waist" | "chest" | "armpit" | "shoulder",
  number
> {
  const toFraction = (y: number) => (y - landmarks.floorY) / landmarks.height;
  return {
    ankle: toFraction(landmarks.ankle),
    knee: toFraction(landmarks.knee),
    crotch: toFraction(landmarks.crotch),
    wrist: toFraction(landmarks.wrist),
    hip: toFraction(landmarks.hip),
    waist: toFraction(landmarks.waist),
    chest: toFraction(landmarks.chest),
    armpit: toFraction(landmarks.armpit),
    shoulder: toFraction(landmarks.shoulder),
  };
}
