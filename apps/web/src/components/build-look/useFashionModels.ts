"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import {
  type FashionLicenseRecord,
  type FashionModelAsset,
  type FashionModelId,
} from "./fashion-model-catalog";
import { getAvatarProvider } from "./avatar/avatar-provider";
import { collectBodyMesh } from "./avatar/three-adapter";
import { detectLandmarks, type AvatarLandmarks } from "./avatar/geometry/landmarks";
import type { MeshData } from "./avatar/geometry/mesh-data";

export type FashionModelStatus = "checking" | "missing" | "loading" | "ready" | "error";

export interface FashionModelState {
  status: FashionModelStatus;
  asset: FashionModelAsset;
  scene: THREE.Group | null;
  license: FashionLicenseRecord;
  title: string;
  landmarks: AvatarLandmarks | null;
  bodyGeometry: MeshData | null;
  fittable: boolean;
  issues: string[];
  error: string | null;
  retry: () => void;
}

interface PreparedModel {
  scene: THREE.Group;
  license: FashionLicenseRecord;
  title: string;
  landmarks: AvatarLandmarks | null;
  bodyGeometry: MeshData | null;
  issues: string[];
}

interface GlbAssetExtras {
  author?: unknown;
  license?: unknown;
  source?: unknown;
  title?: unknown;
}

const ACCEPTED_LICENSES = new Set(["CC-BY-4.0", "CC0-1.0"]);

function readAssetMetadata(
  gltf: { parser?: { json?: { asset?: { extras?: GlbAssetExtras } } } },
  asset: FashionModelAsset,
): { license: FashionLicenseRecord; title: string; issue: string | null } {
  const extras = gltf.parser?.json?.asset?.extras ?? {};
  const rawLicense = typeof extras.license === "string" ? extras.license : "";
  const identifier = /CC-[A-Za-z0-9.-]+/.exec(rawLicense)?.[0] ?? asset.license.identifier;
  const holder =
    typeof extras.author === "string" && extras.author.trim()
      ? extras.author
      : asset.license.holder;
  const source =
    typeof extras.source === "string" && /^https?:\/\//i.test(extras.source)
      ? extras.source
      : asset.license.source;
  const title =
    typeof extras.title === "string" && extras.title.trim() ? extras.title : asset.title;
  const issue = ACCEPTED_LICENSES.has(identifier.toUpperCase())
    ? null
    : `Unsupported avatar licence '${identifier}'.`;
  return {
    license: { identifier, name: asset.license.name, holder, source },
    title,
    issue,
  };
}

const availabilityCache = new Map<string, Promise<boolean>>();
const modelCache = new Map<string, Promise<PreparedModel>>();

const MANNEQUIN_COLOR = "#b9b3aa";

function materialsOf(mesh: THREE.Mesh): THREE.Material[] {
  return Array.isArray(mesh.material) ? mesh.material : [mesh.material];
}

function probeAsset(path: string): Promise<boolean> {
  const cached = availabilityCache.get(path);
  if (cached) return cached;
  const request = fetch(path, { method: "HEAD", cache: "no-store" })
    .then((response) => response.ok)
    .catch(() => false);
  availabilityCache.set(path, request);
  return request;
}

export function normalizeToHeight(root: THREE.Object3D, targetHeight: number): void {
  root.updateMatrixWorld(true);
  const bounds = new THREE.Box3().setFromObject(root);
  const height = bounds.max.y - bounds.min.y;
  const scale = targetHeight / (height > 0 ? height : 1);
  root.scale.multiplyScalar(scale);

  // Re-measure after scaling, then translate in world space so the feet sit on
  // the floor and the body is centred. This also handles assets whose root node
  // already carries a translation.
  root.updateMatrixWorld(true);
  const scaled = new THREE.Box3().setFromObject(root);
  const center = scaled.getCenter(new THREE.Vector3());
  root.position.x -= center.x;
  root.position.y -= scaled.min.y;
  root.position.z -= center.z;
  root.updateMatrixWorld(true);
}

function validateMaterials(root: THREE.Object3D): string[] {
  const issues: string[] = [];
  let pbrCount = 0;
  let textureCount = 0;

  root.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    const materials = materialsOf(object);
    if (materials.length === 0) {
      issues.push(`${object.name || "mesh"}: no material assigned`);
      return;
    }
    for (const material of materials) {
      if (!(material instanceof THREE.MeshStandardMaterial)) continue;
      pbrCount += 1;
      if (material.map) textureCount += 1;
    }
  });

  if (pbrCount === 0) issues.push("The avatar has no PBR material.");
  if (textureCount === 0) {
    issues.push("The avatar body is untextured, so a neutral mannequin material is used.");
  }
  return issues;
}

function hasBlockingIssue(issues: string[]): boolean {
  return issues.some(
    (issue) =>
      issue.includes("no material") ||
      issue.includes("no PBR material") ||
      issue.includes("licence"),
  );
}

async function prepareModel(asset: FashionModelAsset): Promise<PreparedModel> {
  const [{ GLTFLoader }, skeletonUtils, { MeshoptDecoder }] = await Promise.all([
    import("three/examples/jsm/loaders/GLTFLoader.js"),
    import("three/examples/jsm/utils/SkeletonUtils.js"),
    import("three/examples/jsm/libs/meshopt_decoder.module.js"),
  ]);
  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);
  const gltf = await loader.loadAsync(asset.path);
  const root = skeletonUtils.clone(gltf.scene) as THREE.Group;

  root.rotation.y = asset.facingYaw;
  root.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    object.castShadow = true;
    object.receiveShadow = true;
    const materials = materialsOf(object).map((material) => {
      if (!(material instanceof THREE.MeshStandardMaterial)) return material;
      const clone = material.clone();
      clone.emissive = clone.emissive.clone();
      if (asset.kind === "fittable" && !clone.map) {
        clone.color = new THREE.Color(MANNEQUIN_COLOR);
        clone.roughness = 0.85;
        clone.metalness = 0;
      }
      return clone;
    });
    object.material = Array.isArray(object.material) ? materials : materials[0]!;
  });

  const metadata = readAssetMetadata(gltf, asset);
  const issues = validateMaterials(root);
  if (metadata.issue) issues.push(metadata.issue);
  normalizeToHeight(root, asset.targetHeightMeters);

  let bodyGeometry: MeshData | null = null;
  let landmarks: AvatarLandmarks | null = null;
  if (asset.kind === "fittable") {
    bodyGeometry = collectBodyMesh(root);
    landmarks = detectLandmarks(bodyGeometry);
  }

  return {
    scene: root,
    license: metadata.license,
    title: metadata.title,
    landmarks,
    bodyGeometry,
    issues,
  };
}

function loadModel(asset: FashionModelAsset): Promise<PreparedModel> {
  const cached = modelCache.get(asset.path);
  if (cached) return cached;
  const request = prepareModel(asset).catch((error: unknown) => {
    modelCache.delete(asset.path);
    throw error;
  });
  modelCache.set(asset.path, request);
  return request;
}

export function useFashionModels(selectedId: FashionModelId): FashionModelState {
  const provider = useMemo(() => getAvatarProvider(selectedId), [selectedId]);
  const asset = provider.asset;
  const [status, setStatus] = useState<FashionModelStatus>("checking");
  const [model, setModel] = useState<PreparedModel | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const activeRequest = useRef(0);

  const retry = useCallback(() => {
    modelCache.delete(asset.path);
    availabilityCache.delete(asset.path);
    setAttempt((value) => value + 1);
  }, [asset.path]);

  useEffect(() => {
    const requestId = activeRequest.current + 1;
    activeRequest.current = requestId;
    setModel(null);
    setError(null);
    setStatus("checking");
    let cancelled = false;

    void (async () => {
      try {
        const available = await probeAsset(asset.path);
        if (cancelled || requestId !== activeRequest.current) return;
        if (!available) {
          setStatus("missing");
          return;
        }

        setStatus("loading");
        const prepared = await loadModel(asset);
        if (cancelled || requestId !== activeRequest.current) return;

        if (hasBlockingIssue(prepared.issues)) {
          setError(prepared.issues.join(" "));
          setStatus("error");
          return;
        }

        setModel(prepared);
        setStatus("ready");
      } catch (loadError) {
        if (cancelled || requestId !== activeRequest.current) return;
        setError(loadError instanceof Error ? loadError.message : "The avatar could not be loaded.");
        setStatus("error");
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [asset, attempt]);

  return {
    status,
    asset,
    scene: model?.scene ?? null,
    license: model?.license ?? asset.license,
    title: model?.title ?? asset.title,
    landmarks: model?.landmarks ?? null,
    bodyGeometry: model?.bodyGeometry ?? null,
    fittable: provider.supportsGarmentFitting,
    issues: model?.issues ?? [],
    error,
    retry,
  };
}
