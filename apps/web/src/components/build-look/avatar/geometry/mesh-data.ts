/**
 * Framework-free mesh data helpers.
 *
 * The garment-fitting maths operate on plain typed arrays so they can be unit
 * tested in Node against the real GLB assets without a WebGL context. The
 * three.js adapter (`three-adapter.ts`) converts between these arrays and
 * `THREE.BufferGeometry`.
 */

export interface MeshData {
  /** Flat XYZ positions, length = vertexCount * 3. */
  positions: Float32Array;
  /**
   * Triangle indices into `positions`. `null` means the positions are already
   * an unindexed triangle soup (three vertices per triangle).
   */
  indices: Uint32Array | null;
}

export type Vec3 = readonly [number, number, number];

export interface Bounds3 {
  min: Vec3;
  max: Vec3;
}

export function vertexCount(mesh: MeshData): number {
  return Math.floor(mesh.positions.length / 3);
}

export function triangleCount(mesh: MeshData): number {
  if (mesh.indices) return Math.floor(mesh.indices.length / 3);
  return Math.floor(vertexCount(mesh) / 3);
}

export function sequentialIndices(count: number): Uint32Array {
  const indices = new Uint32Array(count);
  for (let i = 0; i < count; i += 1) indices[i] = i;
  return indices;
}

/** Returns a usable index buffer, expanding triangle-soup meshes as needed. */
export function effectiveIndices(mesh: MeshData): Uint32Array {
  return mesh.indices ?? sequentialIndices(vertexCount(mesh));
}

export function computeBounds(mesh: MeshData): Bounds3 {
  const { positions } = mesh;
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i]!;
    const y = positions[i + 1]!;
    const z = positions[i + 2]!;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  if (!Number.isFinite(minX)) {
    minX = minY = minZ = 0;
    maxX = maxY = maxZ = 0;
  }
  return { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] };
}

export function triangleCentroid(
  mesh: MeshData,
  triangleIndex: number,
  indices: Uint32Array = effectiveIndices(mesh),
): Vec3 {
  const base = triangleIndex * 3;
  const a = indices[base]! * 3;
  const b = indices[base + 1]! * 3;
  const c = indices[base + 2]! * 3;
  const { positions } = mesh;
  return [
    (positions[a]! + positions[b]! + positions[c]!) / 3,
    (positions[a + 1]! + positions[b + 1]! + positions[c + 1]!) / 3,
    (positions[a + 2]! + positions[b + 2]! + positions[c + 2]!) / 3,
  ];
}

/** Keep only triangles whose centroid satisfies `predicate`, sharing positions. */
export function filterTriangles(
  mesh: MeshData,
  predicate: (x: number, y: number, z: number) => boolean,
): MeshData {
  const indices = effectiveIndices(mesh);
  const out: number[] = [];
  const count = Math.floor(indices.length / 3);
  for (let t = 0; t < count; t += 1) {
    const [x, y, z] = triangleCentroid(mesh, t, indices);
    if (predicate(x, y, z)) {
      out.push(indices[t * 3]!, indices[t * 3 + 1]!, indices[t * 3 + 2]!);
    }
  }
  return { positions: mesh.positions, indices: Uint32Array.from(out) };
}

/** Merge index buffers of triangle subsets that share one positions array. */
export function concatSharedPositions(parts: MeshData[]): MeshData {
  const usable = parts.filter((part) => part.positions.length > 0 && (part.indices?.length ?? 0) > 0);
  if (usable.length === 0) {
    return { positions: new Float32Array(0), indices: new Uint32Array(0) };
  }
  let total = 0;
  for (const part of usable) total += effectiveIndices(part).length;
  const indices = new Uint32Array(total);
  let offset = 0;
  for (const part of usable) {
    const idx = effectiveIndices(part);
    indices.set(idx, offset);
    offset += idx.length;
  }
  return { positions: usable[0]!.positions, indices };
}

/** Merge independent meshes with different positions into one indexed mesh. */
export function mergeMeshData(parts: MeshData[]): MeshData {
  const usable = parts.filter((part) => part.positions.length >= 3);
  if (usable.length === 0) {
    return { positions: new Float32Array(0), indices: new Uint32Array(0) };
  }

  let vertexTotal = 0;
  let indexTotal = 0;
  for (const part of usable) {
    vertexTotal += vertexCount(part);
    indexTotal += effectiveIndices(part).length;
  }

  const positions = new Float32Array(vertexTotal * 3);
  const indices = new Uint32Array(indexTotal);
  let vertexOffset = 0;
  let indexOffset = 0;
  for (const part of usable) {
    positions.set(part.positions, vertexOffset * 3);
    const source = effectiveIndices(part);
    for (let i = 0; i < source.length; i += 1) {
      indices[indexOffset + i] = source[i]! + vertexOffset;
    }
    vertexOffset += vertexCount(part);
    indexOffset += source.length;
  }
  return { positions, indices };
}

export function isEmpty(mesh: MeshData): boolean {
  return (mesh.indices?.length ?? 0) === 0;
}
