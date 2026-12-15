/**
 * Garment shell generation.
 *
 * A garment is produced by taking the triangles of the body that a real
 * garment would cover, smoothing their vertex normals and pushing the surface
 * outwards along those normals. This yields clothing that follows the body's
 * actual silhouette instead of approximate boxes.
 */
import { effectiveIndices, type MeshData } from "./mesh-data";
import type { AvatarLandmarks } from "./landmarks";
import {
  selectBlazerTriangles,
  selectShirtTriangles,
  selectShoeTriangles,
  selectTrouserTriangles,
  type GarmentKind,
} from "./regions";

export function computeSmoothNormals(mesh: MeshData): Float32Array {
  const indices = effectiveIndices(mesh);
  const { positions } = mesh;
  const normals = new Float32Array(positions.length);
  const triangles = Math.floor(indices.length / 3);

  for (let t = 0; t < triangles; t += 1) {
    const ia = indices[t * 3]!;
    const ib = indices[t * 3 + 1]!;
    const ic = indices[t * 3 + 2]!;
    const ax = positions[ia * 3]!;
    const ay = positions[ia * 3 + 1]!;
    const az = positions[ia * 3 + 2]!;
    const bx = positions[ib * 3]!;
    const by = positions[ib * 3 + 1]!;
    const bz = positions[ib * 3 + 2]!;
    const cx = positions[ic * 3]!;
    const cy = positions[ic * 3 + 1]!;
    const cz = positions[ic * 3 + 2]!;
    const e1x = bx - ax;
    const e1y = by - ay;
    const e1z = bz - az;
    const e2x = cx - ax;
    const e2y = cy - ay;
    const e2z = cz - az;
    // Unnormalised cross product = area-weighted normal.
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    for (const index of [ia, ib, ic]) {
      normals[index * 3] += nx;
      normals[index * 3 + 1] += ny;
      normals[index * 3 + 2] += nz;
    }
  }

  for (let i = 0; i < normals.length; i += 3) {
    const x = normals[i]!;
    const y = normals[i + 1]!;
    const z = normals[i + 2]!;
    const length = Math.hypot(x, y, z);
    if (length > 1e-8) {
      normals[i] = x / length;
      normals[i + 1] = y / length;
      normals[i + 2] = z / length;
    } else {
      normals[i] = 0;
      normals[i + 1] = 1;
      normals[i + 2] = 0;
    }
  }
  return normals;
}

/** Push a triangle subset outwards along smoothed normals. */
export function offsetShell(source: MeshData, distance: number): MeshData {
  if (source.positions.length === 0) return source;
  const normals = computeSmoothNormals(source);
  const positions = new Float32Array(source.positions.length);
  for (let i = 0; i < positions.length; i += 3) {
    positions[i] = source.positions[i]! + normals[i]! * distance;
    positions[i + 1] = source.positions[i + 1]! + normals[i + 1]! * distance;
    positions[i + 2] = source.positions[i + 2]! + normals[i + 2]! * distance;
  }
  return { positions, indices: effectiveIndices(source).slice() };
}

/**
 * Carve a V-shaped lapel opening out of the front of a blazer shell so the
 * shirt underneath is visible at the chest.
 */
export function cutLapelV(
  shell: MeshData,
  landmarks: AvatarLandmarks,
  lapelHalfWidth = 0.055,
): MeshData {
  const indices = effectiveIndices(shell);
  const { positions } = shell;
  const out: number[] = [];
  const top = landmarks.shoulder;
  const bottom = landmarks.chest;
  const span = Math.max(top - bottom, 1e-4);
  const triangles = Math.floor(indices.length / 3);
  for (let t = 0; t < triangles; t += 1) {
    const a = indices[t * 3]! * 3;
    const b = indices[t * 3 + 1]! * 3;
    const c = indices[t * 3 + 2]! * 3;
    const cx = (positions[a]! + positions[b]! + positions[c]!) / 3 - landmarks.centerX;
    const cy = (positions[a + 1]! + positions[b + 1]! + positions[c + 1]!) / 3;
    const cz = (positions[a + 2]! + positions[b + 2]! + positions[c + 2]!) / 3;
    const inBand = cy >= bottom && cy <= top && cz >= landmarks.centerZ;
    if (inBand) {
      const halfWidth = lapelHalfWidth * ((cy - bottom) / span);
      if (Math.abs(cx) < halfWidth) continue;
    }
    out.push(indices[t * 3]!, indices[t * 3 + 1]!, indices[t * 3 + 2]!);
  }
  return { positions, indices: Uint32Array.from(out) };
}

interface BandMeasure {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

function measureBand(
  mesh: MeshData,
  centerX: number,
  y: number,
  tolerance: number,
  xLimit: number,
): BandMeasure {
  const { positions } = mesh;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i]!;
    const vy = positions[i + 1]!;
    const z = positions[i + 2]!;
    if (Math.abs(vy - y) > tolerance) continue;
    if (Math.abs(x - centerX) > xLimit) continue;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  if (!Number.isFinite(minX)) {
    return { minX: centerX - xLimit, maxX: centerX + xLimit, minZ: -xLimit, maxZ: xLimit };
  }
  return { minX, maxX, minZ, maxZ };
}

/** Elliptical tube ring used for belts and collars. */
function ringMesh(
  centerX: number,
  centerZ: number,
  y: number,
  radiusX: number,
  radiusZ: number,
  tube: number,
  segments = 48,
  tubeSegments = 8,
): MeshData {
  const positions = new Float32Array(segments * tubeSegments * 3);
  const indices: number[] = [];
  let cursor = 0;
  for (let s = 0; s < segments; s += 1) {
    const theta = (s / segments) * Math.PI * 2;
    const unitX = Math.cos(theta);
    const unitZ = Math.sin(theta);
    for (let t = 0; t < tubeSegments; t += 1) {
      const phi = (t / tubeSegments) * Math.PI * 2;
      const radial = Math.cos(phi) * tube;
      const vertical = Math.sin(phi) * tube;
      positions[cursor] = centerX + radiusX * unitX + unitX * radial;
      positions[cursor + 1] = y + vertical;
      positions[cursor + 2] = centerZ + radiusZ * unitZ + unitZ * radial;
      cursor += 3;
    }
  }
  for (let s = 0; s < segments; s += 1) {
    const nextS = (s + 1) % segments;
    for (let t = 0; t < tubeSegments; t += 1) {
      const nextT = (t + 1) % tubeSegments;
      const a = s * tubeSegments + t;
      const b = nextS * tubeSegments + t;
      const c = nextS * tubeSegments + nextT;
      const d = s * tubeSegments + nextT;
      indices.push(a, b, c, a, c, d);
    }
  }
  return { positions, indices: Uint32Array.from(indices) };
}

export function buildBeltMesh(mesh: MeshData, landmarks: AvatarLandmarks): MeshData {
  const band = measureBand(
    mesh,
    landmarks.centerX,
    landmarks.waist,
    landmarks.height * 0.02,
    landmarks.hipHalfWidth * 1.3,
  );
  const radiusX = Math.max((band.maxX - band.minX) / 2, landmarks.waistHalfWidth) + 0.008;
  const radiusZ = Math.max((band.maxZ - band.minZ) / 2, landmarks.waistHalfWidth * 0.5) + 0.008;
  const zCenter = (band.maxZ + band.minZ) / 2;
  return ringMesh(landmarks.centerX, zCenter, landmarks.waist, radiusX, radiusZ, 0.012);
}

export function buildCollarMesh(mesh: MeshData, landmarks: AvatarLandmarks): MeshData {
  const band = measureBand(
    mesh,
    landmarks.centerX,
    landmarks.shoulder,
    landmarks.height * 0.03,
    landmarks.chestHalfWidth * 1.1,
  );
  const radiusX = Math.max((band.maxX - band.minX) / 2, landmarks.chestHalfWidth * 0.42);
  const radiusZ = Math.max((band.maxZ - band.minZ) / 2, landmarks.chestHalfWidth * 0.4);
  const zCenter = (band.maxZ + band.minZ) / 2;
  return ringMesh(landmarks.centerX, zCenter, landmarks.shoulder, radiusX, radiusZ, 0.02, 40, 8);
}

export function buildPocketSquareMesh(mesh: MeshData, landmarks: AvatarLandmarks): MeshData {
  const band = measureBand(
    mesh,
    landmarks.centerX,
    landmarks.chest,
    landmarks.height * 0.02,
    landmarks.chestHalfWidth * 1.2,
  );
  const x = landmarks.centerX - landmarks.chestHalfWidth * 0.45;
  const y = landmarks.chest;
  const z = band.maxZ + 0.004;
  const size = Math.max(landmarks.chestHalfWidth * 0.18, 0.04);
  const half = size / 2;
  const positions = new Float32Array([
    x - half, y + half, z,
    x + half, y + half, z,
    x + half, y - half, z + 0.012,
    x - half, y - half, z + 0.012,
  ]);
  const indices = new Uint32Array([0, 1, 2, 0, 2, 3]);
  return { positions, indices };
}

const SHELL_DISTANCE: Record<GarmentKind, number> = {
  shirt: 0.01,
  blazer: 0.02,
  trousers: 0.015,
  shoes: 0.01,
  belt: 0,
  "pocket-square": 0,
};

export interface GarmentShellOptions {
  lapelHalfWidth?: number;
}

export function buildGarmentShell(
  mesh: MeshData,
  landmarks: AvatarLandmarks,
  kind: GarmentKind,
  options: GarmentShellOptions = {},
): MeshData {
  switch (kind) {
    case "shirt":
      return offsetShell(selectShirtTriangles(mesh, landmarks), SHELL_DISTANCE.shirt);
    case "blazer": {
      const shell = offsetShell(selectBlazerTriangles(mesh, landmarks), SHELL_DISTANCE.blazer);
      return cutLapelV(shell, landmarks, options.lapelHalfWidth);
    }
    case "trousers":
      return offsetShell(selectTrouserTriangles(mesh, landmarks), SHELL_DISTANCE.trousers);
    case "shoes":
      return offsetShell(selectShoeTriangles(mesh, landmarks), SHELL_DISTANCE.shoes);
    case "belt":
      return buildBeltMesh(mesh, landmarks);
    case "pocket-square":
      return buildPocketSquareMesh(mesh, landmarks);
    default:
      return { positions: new Float32Array(0), indices: new Uint32Array(0) };
  }
}
