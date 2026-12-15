import { readFileSync } from "node:fs";
import path from "node:path";
import { NodeIO } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import { MeshoptDecoder } from "meshoptimizer";
import {
  GLTFLoader,
  type GLTF,
} from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder as ThreeMeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { beforeAll, describe, expect, it } from "vitest";
import { collectBodyMesh, meshDataToGeometry } from "../three-adapter";
import { normalizeToHeight } from "../../useFashionModels";
import {
  computeBounds,
  effectiveIndices,
  type MeshData,
} from "./mesh-data";
import { detectLandmarks, landmarkFractions, type AvatarLandmarks } from "./landmarks";
import { splitRegions } from "./regions";
import { buildGarmentShell, offsetShell } from "./shell";

const MODEL_PATH = path.resolve(process.cwd(), "public/models/male_body.glb");

let body: MeshData;
let landmarks: AvatarLandmarks;

beforeAll(async () => {
  const io = new NodeIO()
    .registerExtensions(ALL_EXTENSIONS)
    .registerDependencies({ "meshopt.decoder": MeshoptDecoder });
  const document = await io.read(MODEL_PATH);
  const primitive = document.getRoot().listMeshes()[0]!.listPrimitives()[0]!;
  const position = primitive.getAttribute("POSITION")!;
  const indices = primitive.getIndices();
  body = {
    positions: position.getArray()!.slice() as Float32Array,
    indices: indices ? Uint32Array.from(indices.getArray()!) : null,
  };
  landmarks = detectLandmarks(body);
});

describe("detectLandmarks", () => {
  it("finds ordered landmarks inside the mesh bounds", () => {
    const ordered = [
      landmarks.ankle,
      landmarks.knee,
      landmarks.crotch,
      landmarks.wrist,
      landmarks.hip,
      landmarks.waist,
      landmarks.chest,
      landmarks.armpit,
      landmarks.shoulder,
    ];
    for (let i = 1; i < ordered.length; i += 1) {
      expect(ordered[i]!).toBeGreaterThan(ordered[i - 1]!);
    }

    const bounds = computeBounds(body);
    expect(landmarks.ankle).toBeGreaterThanOrEqual(bounds.min[1]);
    expect(landmarks.shoulder).toBeLessThanOrEqual(bounds.max[1]);
    expect(landmarks.height).toBeCloseTo(bounds.max[1] - bounds.min[1], 3);
  });

  it("produces human-plausible proportions for the reference body", () => {
    const fractions = landmarkFractions(landmarks);
    expect(fractions.ankle).toBeGreaterThan(0.03);
    expect(fractions.ankle).toBeLessThan(0.18);
    expect(fractions.crotch).toBeGreaterThan(0.35);
    expect(fractions.crotch).toBeLessThan(0.55);
    expect(fractions.armpit).toBeGreaterThan(0.6);
    expect(fractions.armpit).toBeLessThan(0.8);
    expect(fractions.shoulder).toBeGreaterThan(0.76);
    expect(fractions.shoulder).toBeLessThan(0.92);
    expect(landmarks.hipHalfWidth).toBeGreaterThan(landmarks.waistHalfWidth);
    expect(landmarks.shoulderHalfWidth).toBeGreaterThan(landmarks.chestHalfWidth);
  });
});

describe("region splitting", () => {
  it("partitions every triangle into exactly one region", () => {
    const total = Math.floor(effectiveIndices(body).length / 3);
    const regions = splitRegions(body, landmarks);
    const counts = Object.fromEntries(
      Object.entries(regions).map(([name, region]) => [name, Math.floor((region.indices?.length ?? 0) / 3)]),
    ) as Record<keyof typeof regions, number>;
    const sum = Object.values(counts).reduce((acc, value) => acc + value, 0);
    expect(sum).toBe(total);
    expect(counts.torso).toBeGreaterThan(0);
    expect(counts.arms).toBeGreaterThan(0);
    expect(counts.legs).toBeGreaterThan(0);
    expect(counts.feet).toBeGreaterThan(0);
    expect(counts.head).toBeGreaterThan(0);
  });
});

describe("garment shells", () => {
  it("builds non-empty shells for every fittable garment kind", () => {
    for (const kind of ["shirt", "blazer", "trousers", "shoes", "belt", "pocket-square"] as const) {
      const shell = buildGarmentShell(body, landmarks, kind);
      const tris = Math.floor((shell.indices?.length ?? 0) / 3);
      expect(tris).toBeGreaterThan(0);
      expect(shell.positions.length).toBeGreaterThan(0);
    }
  });

  it("extracts correctly scaled world-space geometry through three.js", async () => {
    const buffer = readFileSync(MODEL_PATH);
    const arrayBuffer = new ArrayBuffer(buffer.byteLength);
    new Uint8Array(arrayBuffer).set(buffer);
    const loader = new GLTFLoader();
    loader.setMeshoptDecoder(ThreeMeshoptDecoder);
    const gltf = await new Promise<GLTF>((resolve, reject) => {
      loader.parse(arrayBuffer, "", resolve, reject);
    });
    const worldBody = collectBodyMesh(gltf.scene);
    const worldBounds = computeBounds(worldBody);
    const worldHeight = worldBounds.max[1] - worldBounds.min[1];
    // The source model is ~180 native units tall; de-normalisation should
    // restore that scale rather than leaving raw int16 magnitudes.
    expect(worldHeight).toBeGreaterThan(150);
    expect(worldHeight).toBeLessThan(250);

    const worldLandmarks = detectLandmarks(worldBody);
    expect(landmarkFractions(worldLandmarks).crotch).toBeCloseTo(0.418, 2);
    expect(landmarkFractions(worldLandmarks).shoulder).toBeCloseTo(0.832, 2);

    normalizeToHeight(gltf.scene, 1.75);
    const normalized = collectBodyMesh(gltf.scene);
    const normalizedBounds = computeBounds(normalized);
    expect(normalizedBounds.max[1] - normalizedBounds.min[1]).toBeCloseTo(1.75, 1);
    expect(normalizedBounds.min[1]).toBeCloseTo(0, 1);
    expect((normalizedBounds.min[0] + normalizedBounds.max[0]) / 2).toBeCloseTo(0, 1);
    expect((normalizedBounds.min[2] + normalizedBounds.max[2]) / 2).toBeCloseTo(0, 1);

    const normalizedLandmarks = detectLandmarks(normalized);
    expect(normalizedLandmarks.shoulder).toBeCloseTo(1.456, 1);
    expect(normalizedLandmarks.waist).toBeCloseTo(0.964, 1);
    expect(normalizedLandmarks.ankle).toBeCloseTo(0.185, 1);

    const worldFractions = landmarkFractions(worldLandmarks);
    const normalizedFractions = landmarkFractions(normalizedLandmarks);
    for (const key of Object.keys(worldFractions) as Array<keyof typeof worldFractions>) {
      expect(normalizedFractions[key]).toBeCloseTo(worldFractions[key]!, 2);
    }
  });

  it("builds planar UVs from referenced vertices", () => {
    const square = {
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 99, 99, 0]),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
    };
    const geometry = meshDataToGeometry(square);
    const uv = geometry.getAttribute("uv");
    expect(uv).toBeDefined();
    expect(uv.count).toBe(5);
    expect(uv.getX(0)).toBe(0);
    expect(uv.getY(0)).toBe(0);
    expect(uv.getX(2)).toBe(1);
    expect(uv.getY(2)).toBe(1);
    // The unreferenced vertex sits outside the projected bounds but is unused.
    expect(uv.getX(4)).toBe(0);
    expect(uv.getY(4)).toBe(0);
  });

  it("offsets geometry along its surface normal", () => {
    const plane: MeshData = {
      positions: new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
    };
    const shell = offsetShell(plane, 0.25);
    for (let i = 2; i < shell.positions.length; i += 3) {
      expect(shell.positions[i]!).toBeCloseTo(0.25, 4);
    }
  });
});


