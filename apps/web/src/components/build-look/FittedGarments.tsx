"use client";

import { useEffect, useMemo, useState } from "react";
import * as THREE from "three";
import type { AvatarLandmarks } from "./avatar/geometry/landmarks";
import type { MeshData } from "./avatar/geometry/mesh-data";
import type { GarmentKind } from "./avatar/geometry/regions";
import { buildGarmentShell } from "./avatar/geometry/shell";
import { meshDataToGeometry } from "./avatar/three-adapter";
import type { OutfitGarmentSlot, OutfitPiece } from "./types";

interface FittedGarmentsProps {
  bodyGeometry: MeshData;
  landmarks: AvatarLandmarks;
  pieces: OutfitPiece[];
  activePieceId: string | null;
  selectedSlot: OutfitGarmentSlot | null;
  onSelect?: (pieceId: string) => void;
}

const HIGHLIGHT_COLOR = "#06b6d4";

const RENDER_ORDER: Record<GarmentKind, number> = {
  trousers: 1,
  shirt: 2,
  shoes: 3,
  belt: 4,
  blazer: 5,
  "pocket-square": 6,
};

const POLYGON_OFFSET: Record<GarmentKind, number> = {
  trousers: -1,
  shirt: -1,
  shoes: -1,
  belt: -2,
  blazer: -2,
  "pocket-square": -2,
};

export function garmentKindForPiece(piece: OutfitPiece): GarmentKind | null {
  if (!piece.product) return null;
  switch (piece.slot) {
    case "top":
      return "shirt";
    case "outerwear":
      return "blazer";
    case "bottom":
      return "trousers";
    case "footwear":
      return "shoes";
    case "accessory": {
      const value = `${piece.name} ${piece.category}`.toLowerCase();
      if (/belt/.test(value)) return "belt";
      if (/pocket|handkerchief|square/.test(value)) return "pocket-square";
      return null;
    }
    default:
      return null;
  }
}

function useProductTexture(url: string | null): THREE.Texture | null {
  const [texture, setTexture] = useState<THREE.Texture | null>(null);

  useEffect(() => {
    setTexture(null);
    if (!url || !/^https:\/\//i.test(url)) return;

    let cancelled = false;
    const loader = new THREE.TextureLoader();
    loader.setCrossOrigin("anonymous");
    loader.load(
      url,
      (loaded) => {
        if (cancelled) {
          loaded.dispose();
          return;
        }
        loaded.colorSpace = THREE.SRGBColorSpace;
        setTexture(loaded);
      },
      undefined,
      () => {
        if (!cancelled) setTexture(null);
      },
    );

    return () => {
      cancelled = true;
    };
  }, [url]);

  useEffect(
    () => () => {
      texture?.dispose();
    },
    [texture],
  );

  return texture;
}

function GarmentMesh({
  piece,
  kind,
  bodyGeometry,
  landmarks,
  highlighted,
  onSelect,
}: {
  piece: OutfitPiece;
  kind: GarmentKind;
  bodyGeometry: MeshData;
  landmarks: AvatarLandmarks;
  highlighted: boolean;
  onSelect?: (pieceId: string) => void;
}) {
  const geometry = useMemo(
    () => meshDataToGeometry(buildGarmentShell(bodyGeometry, landmarks, kind)),
    [bodyGeometry, landmarks, kind],
  );
  const texture = useProductTexture(piece.product?.imageUrl ?? null);

  useEffect(() => () => geometry.dispose(), [geometry]);

  return (
    <mesh
      geometry={geometry}
      castShadow
      receiveShadow
      renderOrder={RENDER_ORDER[kind]}
      onClick={(event) => {
        event.stopPropagation();
        onSelect?.(piece.id);
      }}
    >
      <meshStandardMaterial
        color={piece.colorHex}
        map={texture}
        roughness={kind === "belt" || kind === "shoes" ? 0.4 : 0.82}
        metalness={kind === "belt" ? 0.35 : 0.02}
        emissive={highlighted ? HIGHLIGHT_COLOR : "#000000"}
        emissiveIntensity={highlighted ? 0.32 : 0}
        polygonOffset
        polygonOffsetFactor={POLYGON_OFFSET[kind]}
        polygonOffsetUnits={POLYGON_OFFSET[kind]}
        side={THREE.FrontSide}
      />
    </mesh>
  );
}

/**
 * Renders generated garment shells that hug the measured body.
 * A garment is only rendered when its piece has a verified product.
 */
export function FittedGarments({
  bodyGeometry,
  landmarks,
  pieces,
  activePieceId,
  selectedSlot,
  onSelect,
}: FittedGarmentsProps) {
  const fittable = useMemo(
    () =>
      pieces
        .map((piece) => ({ piece, kind: garmentKindForPiece(piece) }))
        .filter((entry): entry is { piece: OutfitPiece; kind: GarmentKind } => entry.kind !== null),
    [pieces],
  );

  return (
    <group>
      {fittable.map(({ piece, kind }) => (
        <GarmentMesh
          key={piece.id}
          piece={piece}
          kind={kind}
          bodyGeometry={bodyGeometry}
          landmarks={landmarks}
          highlighted={piece.id === activePieceId || piece.slot === selectedSlot}
          onSelect={onSelect}
        />
      ))}
    </group>
  );
}
