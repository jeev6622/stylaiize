"use client";

import { useRef } from "react";
import { useFrame } from "@react-three/fiber";
import * as THREE from "three";
import { VIEW_YAW, type FashionView } from "./fashion-model-catalog";
import { FittedGarments } from "./FittedGarments";
import type { AvatarLandmarks } from "./avatar/geometry/landmarks";
import type { MeshData } from "./avatar/geometry/mesh-data";
import type { OutfitGarmentSlot, OutfitPiece } from "./types";

interface FashionModelProps {
  scene: THREE.Group;
  view: FashionView;
  pieces: OutfitPiece[];
  activePieceId: string | null;
  selectedSlot: OutfitGarmentSlot | null;
  bodyGeometry: MeshData | null;
  landmarks: AvatarLandmarks | null;
  fittable: boolean;
  onSelectPiece?: (pieceId: string) => void;
}

function shortestAngleDelta(current: number, target: number): number {
  return Math.atan2(Math.sin(target - current), Math.cos(target - current));
}

export function FashionModel({
  scene,
  view,
  pieces,
  activePieceId,
  selectedSlot,
  bodyGeometry,
  landmarks,
  fittable,
  onSelectPiece,
}: FashionModelProps) {
  const groupRef = useRef<THREE.Group>(null);
  const targetYaw = VIEW_YAW[view];

  useFrame((_, delta) => {
    const blend = Math.min(delta * 6, 1);
    if (groupRef.current) {
      const currentYaw = groupRef.current.rotation.y;
      groupRef.current.rotation.y += shortestAngleDelta(currentYaw, targetYaw) * blend;
    }
  });

  return (
    <group ref={groupRef}>
      <primitive object={scene} />
      {fittable && bodyGeometry && landmarks && pieces.length > 0 && (
        <FittedGarments
          bodyGeometry={bodyGeometry}
          landmarks={landmarks}
          pieces={pieces}
          activePieceId={activePieceId}
          selectedSlot={selectedSlot}
          onSelect={onSelectPiece}
        />
      )}
    </group>
  );
}
