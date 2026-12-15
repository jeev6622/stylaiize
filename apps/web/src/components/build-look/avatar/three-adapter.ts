import * as THREE from "three";
import { effectiveIndices, mergeMeshData, type MeshData } from "./geometry/mesh-data";

/**
 * Extract an indexed mesh in the given matrix's space.
 *
 * `BufferAttribute#getX` already de-normalises quantised integer attributes
 * (KHR_mesh_quantization), so we read through it and transform manually into a
 * fresh Float32 buffer. Using `BufferGeometry.applyMatrix4` directly would
 * round the transformed values back through the integer attribute type.
 */
export function geometryToMeshData(
  geometry: THREE.BufferGeometry,
  matrix?: THREE.Matrix4,
): MeshData {
  const position = geometry.getAttribute("position");
  if (!position) return { positions: new Float32Array(0), indices: null };

  const positions = new Float32Array(position.count * 3);
  const vertex = new THREE.Vector3();
  for (let i = 0; i < position.count; i += 1) {
    vertex.fromBufferAttribute(position, i);
    if (matrix) vertex.applyMatrix4(matrix);
    positions[i * 3] = vertex.x;
    positions[i * 3 + 1] = vertex.y;
    positions[i * 3 + 2] = vertex.z;
  }

  const index = geometry.getIndex();
  const indices = index ? Uint32Array.from(index.array as ArrayLike<number>) : null;
  return { positions, indices };
}

export function meshDataToGeometry(mesh: MeshData): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(mesh.positions, 3));

  const indices = effectiveIndices(mesh);
  if (mesh.indices) {
    geometry.setIndex(new THREE.BufferAttribute(mesh.indices, 1));
  }

  // Planar front-projection UVs so product photos can be used as textures.
  // Bounds are taken from referenced vertices only, because shells keep the
  // full shared body vertex buffer but draw a subset of it.
  const { positions } = mesh;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < indices.length; i += 1) {
    const offset = indices[i]! * 3;
    const x = positions[offset]!;
    const y = positions[offset + 1]!;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  if (Number.isFinite(minX)) {
    const width = maxX - minX || 1;
    const height = maxY - minY || 1;
    const uvs = new Float32Array(positions.length / 3 * 2);
    for (let i = 0; i < indices.length; i += 1) {
      const offset = indices[i]! * 3;
      uvs[indices[i]! * 2] = (positions[offset]! - minX) / width;
      uvs[indices[i]! * 2 + 1] = (positions[offset + 1]! - minY) / height;
    }
    geometry.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
  }

  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  return geometry;
}

/** Collect the world-space geometry of every mesh under `root` into one mesh. */
export function collectBodyMesh(root: THREE.Object3D): MeshData {
  root.updateMatrixWorld(true);
  const parts: MeshData[] = [];
  root.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    if (!object.geometry.getAttribute("position")) return;
    const data = geometryToMeshData(object.geometry, object.matrixWorld);
    if (data.positions.length >= 3) parts.push(data);
  });
  return mergeMeshData(parts);
}
