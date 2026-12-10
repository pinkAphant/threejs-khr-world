import React, { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { useThree } from "@react-three/fiber";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { ConvexHullCollider, CuboidCollider, RigidBody } from "@react-three/rapier";
import {
  cloneKhrBundle,
  closedTargetForLimits,
  disposeKhrBundle,
  isJointOpen,
  openTargetForLimits,
  type KhrAssetBundle,
} from "@khr3/core";
import { KhrAssembly, type KhrAssemblyHandle } from "@khr3/core/react";
import type { EcctrlUserDataType } from "@pinkaphant/ecctrl";
import {
  SIDE_METRES,
  STOREY_METRES,
  triangleCorners,
  type InstanceBatch,
  type PieceKind,
} from "@khr3/c12";
import type { ZonePlacement } from "../core/kolmogorov";
import { createC12FacadeTexture, createC12PaverTexture } from "../shaders/kolmoTerrain";

const DOOR_HINGE_SPEC = { openingWidthM: 0.9, openingHeightM: 2.1 } as const;

const NOOP_RAYCAST = () => null;

function toMergeablePart(geo: THREE.BufferGeometry): THREE.BufferGeometry {
  const nonIdx = geo.index ? geo.toNonIndexed() : geo;
  if (!nonIdx.getAttribute("normal")) {
    nonIdx.computeVertexNormals();
  }
  if (!nonIdx.getAttribute("uv")) {
    const pos = nonIdx.getAttribute("position");
    const uvs = new Float32Array(pos.count * 2);
    for (let i = 0; i < pos.count; i++) {
      uvs[i * 2] = (pos.getX(i) + SIDE_METRES * 0.5) / SIDE_METRES;
      uvs[i * 2 + 1] = pos.getY(i) / STOREY_METRES;
    }
    nonIdx.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
  }
  if (nonIdx !== geo) geo.dispose();
  return nonIdx;
}

function mergeParts(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const prepared = parts.map(toMergeablePart);
  const merged = mergeGeometries(prepared, false);
  for (const p of prepared) p.dispose();
  merged.computeBoundingSphere();
  return merged;
}

function buildEquilateralPrism(height: number, yBottom: number): THREE.BufferGeometry {
  const corners = triangleCorners();
  const shape = new THREE.Shape();
  shape.moveTo(corners[0][0], corners[0][2]);
  shape.lineTo(corners[1][0], corners[1][2]);
  shape.lineTo(corners[2][0], corners[2][2]);
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, { depth: height, bevelEnabled: false });
  geo.rotateX(Math.PI * 0.5);
  geo.translate(0, yBottom + height, 0);
  geo.computeVertexNormals();
  return toMergeablePart(geo);
}

function createC12PieceGeometry(kind: PieceKind): THREE.BufferGeometry {
  switch (kind) {
    case "FoundationSquare": {
      // Deep-anchored concrete plinth (-0.65m .. +0.20m) + beveled architectural water-table cap
      const base = new THREE.BoxGeometry(SIDE_METRES - 0.02, 0.82, SIDE_METRES - 0.02);
      base.translate(0, -0.24, 0);
      const cap = new THREE.BoxGeometry(SIDE_METRES + 0.04, 0.09, SIDE_METRES + 0.04);
      cap.translate(0, 0.21, 0);
      return mergeParts([base, cap]);
    }
    case "FoundationTriangle":
      return buildEquilateralPrism(0.86, -0.64);
    case "Street": {
      // Anchored plaza / sidewalk stone paver slab (-0.18m .. +0.10m)
      const slab = new THREE.BoxGeometry(SIDE_METRES - 0.02, 0.28, SIDE_METRES - 0.02);
      slab.translate(0, -0.04, 0);
      return toMergeablePart(slab);
    }
    case "Wall": {
      // Architectural cladding bay + top spandrel cornice + central mullion pilaster
      const panel = new THREE.BoxGeometry(SIDE_METRES, STOREY_METRES - 0.14, 0.22);
      panel.translate(0, (STOREY_METRES - 0.14) * 0.5 + 0.07, 0);

      const cornice = new THREE.BoxGeometry(SIDE_METRES + 0.06, 0.14, 0.30);
      cornice.translate(0, STOREY_METRES - 0.07, 0);

      const baseTrim = new THREE.BoxGeometry(SIDE_METRES + 0.03, 0.12, 0.26);
      baseTrim.translate(0, 0.06, 0);

      return mergeParts([panel, cornice, baseTrim]);
    }
    case "Doorway": {
      // Merged lintel + jamb doorway profile matching DOOR_HINGE_SPEC (0.9m x 2.1m opening) + entrance canopy
      const w = SIDE_METRES * 0.5;
      const dw = DOOR_HINGE_SPEC.openingWidthM * 0.5;
      const dh = DOOR_HINGE_SPEC.openingHeightM;
      const sh = STOREY_METRES;
      const shape = new THREE.Shape();
      shape.moveTo(-w, 0);
      shape.lineTo(-dw, 0);
      shape.lineTo(-dw, dh);
      shape.lineTo(dw, dh);
      shape.lineTo(dw, 0);
      shape.lineTo(w, 0);
      shape.lineTo(w, sh);
      shape.lineTo(-w, sh);
      shape.closePath();

      const wall = new THREE.ExtrudeGeometry(shape, { depth: 0.22, bevelEnabled: false });
      wall.translate(0, 0, -0.11);
      wall.computeVertexNormals();
      // Normalize UVs to [0..1] across the 3.0m x 3.0m bay so facade texture scales accurately
      const pos = wall.getAttribute("position");
      const uv = wall.getAttribute("uv");
      if (uv) {
        for (let i = 0; i < pos.count; i++) {
          uv.setXY(i, (pos.getX(i) + w) / SIDE_METRES, pos.getY(i) / STOREY_METRES);
        }
      }

      const canopy = new THREE.BoxGeometry(1.52, 0.11, 0.58);
      canopy.translate(0, dh + 0.14, 0.20);

      const cornice = new THREE.BoxGeometry(SIDE_METRES + 0.06, 0.14, 0.30);
      cornice.translate(0, STOREY_METRES - 0.07, 0);

      return mergeParts([wall, canopy, cornice]);
    }
    case "DoorLeaf": {
      const leaf = new THREE.BoxGeometry(
        DOOR_HINGE_SPEC.openingWidthM - 0.04,
        DOOR_HINGE_SPEC.openingHeightM - 0.04,
        0.07,
      );
      leaf.translate(0, DOOR_HINGE_SPEC.openingHeightM * 0.5, 0.03);
      const handle = new THREE.BoxGeometry(0.04, 0.26, 0.13);
      handle.translate(0.31, 1.02, 0.05);
      return mergeParts([leaf, handle]);
    }
    case "Floor": {
      const g = new THREE.BoxGeometry(SIDE_METRES, 0.2, SIDE_METRES);
      g.translate(0, 0.0, 0);
      return toMergeablePart(g);
    }
    case "FloorTriangle":
      return buildEquilateralPrism(0.2, -0.1);
    case "Roof": {
      // Overhanging roof deck + raised perimeter parapet coping walls
      const deck = new THREE.BoxGeometry(SIDE_METRES + 0.16, 0.18, SIDE_METRES + 0.16);
      deck.translate(0, 0.09, 0);

      const pSpan = SIDE_METRES + 0.14;
      const pOff = pSpan * 0.5 - 0.09;
      const pN = new THREE.BoxGeometry(pSpan, 0.22, 0.18);
      pN.translate(0, 0.28, pOff);
      const pS = new THREE.BoxGeometry(pSpan, 0.22, 0.18);
      pS.translate(0, 0.28, -pOff);
      const pE = new THREE.BoxGeometry(0.18, 0.22, pSpan - 0.36);
      pE.translate(pOff, 0.28, 0);
      const pW = new THREE.BoxGeometry(0.18, 0.22, pSpan - 0.36);
      pW.translate(-pOff, 0.28, 0);

      return mergeParts([deck, pN, pS, pE, pW]);
    }
    case "RoofTriangle":
      return buildEquilateralPrism(0.28, 0);
    case "Stairs": {
      // 10-step monolithic architectural stair flight climbing +3.0m across 3.0m
      const steps: THREE.BufferGeometry[] = [];
      const nSteps = 10;
      const treadD = SIDE_METRES / nSteps;
      const riseH = STOREY_METRES / nSteps;
      for (let i = 0; i < nSteps; i++) {
        const tread = new THREE.BoxGeometry(SIDE_METRES * 0.82, riseH * 1.05, treadD * 1.08);
        tread.translate(
          0,
          (i + 0.5) * riseH,
          -SIDE_METRES * 0.5 + (i + 0.5) * treadD,
        );
        steps.push(tread);
      }
      return mergeParts(steps);
    }
  }
}

function trianglePrismPoints(bottom: number, top: number): Float32Array {
  const corners = triangleCorners();
  const points = new Float32Array(18);
  let offset = 0;
  for (const y of [bottom, top]) {
    for (const corner of corners) {
      points[offset++] = corner[0];
      points[offset++] = y;
      points[offset++] = corner[2];
    }
  }
  return points;
}

const C12_PIECE_STYLE: Record<
  PieceKind,
  { color: string; roughness: number; metalness: number; tex: "facade" | "paver" | "none"; tintable: boolean }
> = {
  FoundationSquare: { color: "#8a867e", roughness: 0.88, metalness: 0.05, tex: "paver", tintable: false },
  FoundationTriangle: { color: "#8a867e", roughness: 0.88, metalness: 0.05, tex: "paver", tintable: false },
  Street: { color: "#b8b2a6", roughness: 0.86, metalness: 0.04, tex: "paver", tintable: false },
  Wall: { color: "#ffffff", roughness: 0.68, metalness: 0.08, tex: "facade", tintable: true },
  Doorway: { color: "#f6f2eb", roughness: 0.66, metalness: 0.1, tex: "none", tintable: true },
  DoorLeaf: { color: "#8c4a27", roughness: 0.46, metalness: 0.28, tex: "none", tintable: false },
  Floor: { color: "#949088", roughness: 0.82, metalness: 0.06, tex: "paver", tintable: false },
  FloorTriangle: { color: "#949088", roughness: 0.82, metalness: 0.06, tex: "paver", tintable: false },
  Roof: { color: "#8e949c", roughness: 0.72, metalness: 0.18, tex: "paver", tintable: false },
  RoofTriangle: { color: "#8e949c", roughness: 0.72, metalness: 0.18, tex: "paver", tintable: false },
  Stairs: { color: "#cbd5e1", roughness: 0.54, metalness: 0.32, tex: "none", tintable: false },
};

const FACADE_PALETTE = [
  new THREE.Color("#f5f0e6"), // Warm honed limestone
  new THREE.Color("#eadbc8"), // Mojave desert travertine
  new THREE.Color("#eef2f6"), // Architectural precast off-white
  new THREE.Color("#e3cdb3"), // Warm terracotta-sandstone
  new THREE.Color("#dde4ec"), // Cool coastal slate-stone
];

function C12InstancedKind({
  batch,
  facadeTex,
  paverTex,
  visualOnly,
}: {
  batch: InstanceBatch;
  facadeTex: THREE.CanvasTexture;
  paverTex: THREE.CanvasTexture;
  visualOnly: boolean;
}) {
  const meshRef = useRef<THREE.InstancedMesh>(null);
  const geo = useMemo(() => createC12PieceGeometry(batch.kind), [batch.kind]);
  const style = C12_PIECE_STYLE[batch.kind];

  useEffect(() => {
    return () => geo.dispose();
  }, [geo]);

  useEffect(() => {
    const mesh = meshRef.current;
    if (!mesh) return;
    mesh.count = batch.count;
    mesh.instanceMatrix = new THREE.InstancedBufferAttribute(batch.matrices, 16);
    mesh.instanceMatrix.needsUpdate = true;

    if (style.tintable && batch.count > 0) {
      const colors = new Float32Array(batch.count * 3);
      const m = batch.matrices;
      for (let i = 0; i < batch.count; i++) {
        const o = i * 16;
        // Group adjacent modules into ~12m architectural building clusters
        const bx = Math.round(m[o + 12] / 12);
        const bz = Math.round(m[o + 14] / 12);
        const h = Math.abs((Math.imul(bx, 73856093) ^ Math.imul(bz, 19349663)) | 0);
        const col = FACADE_PALETTE[h % FACADE_PALETTE.length];
        colors[i * 3] = col.r;
        colors[i * 3 + 1] = col.g;
        colors[i * 3 + 2] = col.b;
      }
      mesh.instanceColor = new THREE.InstancedBufferAttribute(colors, 3);
      mesh.instanceColor.needsUpdate = true;
    }

    mesh.computeBoundingSphere();
  }, [batch, style.tintable]);

  const colliders = useMemo(() => {
    if (visualOnly) return [];
    if (
      batch.kind !== "FoundationSquare" &&
      batch.kind !== "FoundationTriangle" &&
      batch.kind !== "Wall" &&
      batch.kind !== "Doorway" &&
      batch.kind !== "Floor" &&
      batch.kind !== "FloorTriangle" &&
      batch.kind !== "Roof" &&
      batch.kind !== "RoofTriangle" &&
      batch.kind !== "Stairs"
    ) {
      return [];
    }
    const items: Array<{ pos: [number, number, number]; rotY: number }> = [];
    const m = batch.matrices;
    for (let i = 0; i < batch.count; i++) {
      const o = i * 16;
      const px = m[o + 12];
      const py = m[o + 13];
      const pz = m[o + 14];
      const rotY = Math.atan2(m[o + 8], m[o + 10]);
      items.push({ pos: [px, py, pz], rotY });
    }
    return items;
  }, [batch, visualOnly]);

  const mapTex = style.tex === "facade" ? facadeTex : style.tex === "paver" ? paverTex : null;
  const stairSlopeLen = Math.hypot(SIDE_METRES, STOREY_METRES);
  const stairSlopePitch = -Math.atan2(STOREY_METRES, SIDE_METRES);
  const doorSideW = (SIDE_METRES - DOOR_HINGE_SPEC.openingWidthM) * 0.5;
  const doorDx = DOOR_HINGE_SPEC.openingWidthM * 0.5 + doorSideW * 0.5;
  const doorLintelH = STOREY_METRES - DOOR_HINGE_SPEC.openingHeightM;

  return (
    <group>
      <instancedMesh
        ref={meshRef}
        args={[geo, undefined, Math.max(1, batch.count)]}
        castShadow
        receiveShadow
        raycast={NOOP_RAYCAST}
      >
        <meshStandardMaterial
          color={visualOnly ? "#67e8f9" : style.color}
          map={visualOnly ? null : mapTex}
          roughness={style.roughness}
          metalness={style.metalness}
          transparent={visualOnly}
          opacity={visualOnly ? 0.3 : 1}
          depthWrite={!visualOnly}
        />
      </instancedMesh>
      {colliders.length > 0 && (
        <RigidBody type="fixed" colliders={false} friction={0.85}>
          {colliders.map((c, idx) => {
            if (batch.kind === "FoundationTriangle" || batch.kind === "FloorTriangle" || batch.kind === "RoofTriangle") {
              const range = batch.kind === "FoundationTriangle" ? [-0.64, 0.22] : batch.kind === "FloorTriangle" ? [-0.1, 0.1] : [0, 0.28];
              return (
                <ConvexHullCollider
                  key={idx}
                  args={[trianglePrismPoints(range[0], range[1])]}
                  position={c.pos}
                  rotation={[0, c.rotY, 0]}
                />
              );
            }
            if (batch.kind === "Wall") {
              return (
                <CuboidCollider
                  key={idx}
                  args={[SIDE_METRES * 0.5, STOREY_METRES * 0.5, 0.12]}
                  position={[c.pos[0], c.pos[1] + STOREY_METRES * 0.5, c.pos[2]]}
                  rotation={[0, c.rotY, 0]}
                />
              );
            }
            if (batch.kind === "Doorway") {
              const cs = Math.cos(c.rotY);
              const sn = Math.sin(c.rotY);
              return (
                <React.Fragment key={idx}>
                  <CuboidCollider
                    args={[doorSideW * 0.5, STOREY_METRES * 0.5, 0.12]}
                    position={[c.pos[0] - doorDx * cs, c.pos[1] + STOREY_METRES * 0.5, c.pos[2] + doorDx * sn]}
                    rotation={[0, c.rotY, 0]}
                  />
                  <CuboidCollider
                    args={[doorSideW * 0.5, STOREY_METRES * 0.5, 0.12]}
                    position={[c.pos[0] + doorDx * cs, c.pos[1] + STOREY_METRES * 0.5, c.pos[2] - doorDx * sn]}
                    rotation={[0, c.rotY, 0]}
                  />
                  <CuboidCollider
                    args={[DOOR_HINGE_SPEC.openingWidthM * 0.5, doorLintelH * 0.5, 0.12]}
                    position={[
                      c.pos[0],
                      c.pos[1] + DOOR_HINGE_SPEC.openingHeightM + doorLintelH * 0.5,
                      c.pos[2],
                    ]}
                    rotation={[0, c.rotY, 0]}
                  />
                </React.Fragment>
              );
            }
            if (batch.kind === "Stairs") {
              return (
                <CuboidCollider
                  key={idx}
                  args={[SIDE_METRES * 0.41, 0.08, stairSlopeLen * 0.5]}
                  position={[c.pos[0], c.pos[1] + STOREY_METRES * 0.5, c.pos[2]]}
                  rotation={new THREE.Euler(stairSlopePitch, c.rotY, 0, "YXZ").toArray().slice(0, 3) as [number, number, number]}
                />
              );
            }
            return (
              <CuboidCollider
                key={idx}
                args={[SIDE_METRES * 0.5, 0.22, SIDE_METRES * 0.5]}
                position={[c.pos[0], c.pos[1] + 0.08, c.pos[2]]}
                rotation={[0, c.rotY, 0]}
              />
            );
          })}
        </RigidBody>
      )}
    </group>
  );
}

/** Renders all `@khr3/c12` `instanceBatches` in 1 draw call per `PieceKind` with architectural PBR textures */
export function C12BatchRenderer({ batches, visualOnly = false }: { batches: InstanceBatch[]; visualOnly?: boolean }) {
  const { gl } = useThree();
  const maxAniso = gl.capabilities.getMaxAnisotropy();
  const facadeTex = useMemo(() => createC12FacadeTexture(maxAniso), [maxAniso]);
  const paverTex = useMemo(() => createC12PaverTexture(maxAniso), [maxAniso]);

  useEffect(() => {
    return () => {
      facadeTex.dispose();
      paverTex.dispose();
    };
  }, [facadeTex, paverTex]);

  if (batches.length === 0) return null;
  return (
    <group name="C12SettlementRoot">
      {batches.map((b) => (
        <C12InstancedKind key={b.kind} batch={b} facadeTex={facadeTex} paverTex={paverTex} visualOnly={visualOnly} />
      ))}
    </group>
  );
}

/** Racetrack Start/Finish Gantry across main straight */
export function RacetrackStartGantry({
  pos,
  rotY,
  halfWidth,
}: {
  pos: [number, number, number];
  rotY: number;
  halfWidth: number;
}) {
  const pillarX = halfWidth + 1.4;
  return (
    <group position={pos} rotation={[0, rotY, 0]}>
      <RigidBody type="fixed" colliders={false}>
        <CuboidCollider args={[0.45, 3.4, 0.45]} position={[-pillarX, 3.4, 0]} />
        <CuboidCollider args={[0.45, 3.4, 0.45]} position={[pillarX, 3.4, 0]} />
        <mesh position={[-pillarX, 3.4, 0]} castShadow>
          <boxGeometry args={[0.85, 6.8, 0.85]} />
          <meshStandardMaterial color="#334155" roughness={0.45} metalness={0.62} />
        </mesh>
        <mesh position={[pillarX, 3.4, 0]} castShadow>
          <boxGeometry args={[0.85, 6.8, 0.85]} />
          <meshStandardMaterial color="#334155" roughness={0.45} metalness={0.62} />
        </mesh>
        <mesh position={[0, 6.45, 0]} castShadow>
          <boxGeometry args={[pillarX * 2 + 1.2, 0.95, 1.1]} />
          <meshStandardMaterial color="#0f172a" roughness={0.42} metalness={0.68} />
        </mesh>
        {/* 5 Red FIA Start Lights */}
        {[-2.4, -1.2, 0, 1.2, 2.4].map((lx) => (
          <mesh key={lx} position={[lx, 6.3, 0.6]}>
            <boxGeometry args={[0.45, 0.45, 0.18]} />
            <meshStandardMaterial
              color="#ef4444"
              emissive="#dc2626"
              emissiveIntensity={0.85}
              roughness={0.3}
            />
          </mesh>
        ))}
      </RigidBody>
    </group>
  );
}

/** Explicit user-stamped industrial portals, shafts, and service bays */
export function ZoneStructure({ zone }: { zone: ZonePlacement }) {
  const isDeepDive = zone.code === "KHR3-C12";
  const isKHR3 = zone.code === "KHR3";

  return (
    <group position={[zone.x, zone.y, zone.z]} rotation={[0, zone.rot, 0]}>
      <RigidBody type="fixed" colliders={false} friction={0.9}>
        <CuboidCollider args={[zone.r * 0.56, 0.35, zone.r * 0.56]} position={[0, -0.25, 0]} />
        <mesh position={[0, -0.18, 0]} receiveShadow>
          <boxGeometry args={[zone.r * 1.12, 0.65, zone.r * 1.12]} />
          <meshStandardMaterial color="#686d73" roughness={0.88} metalness={0.08} />
        </mesh>

        {(isDeepDive || isKHR3) && (
          <group position={[0, 0, -2.4]}>
            <CuboidCollider args={[1.25, 3.2, 2.2]} position={[-4.8, 3.1, 0]} />
            <CuboidCollider args={[1.25, 3.2, 2.2]} position={[4.8, 3.1, 0]} />
            <CuboidCollider args={[6.1, 1.3, 2.2]} position={[0, 6.25, 0]} />

            <mesh position={[-4.8, 3.1, 0]} castShadow receiveShadow>
              <boxGeometry args={[2.5, 6.4, 4.4]} />
              <meshStandardMaterial color="#697075" roughness={0.78} metalness={0.16} />
            </mesh>
            <mesh position={[4.8, 3.1, 0]} castShadow receiveShadow>
              <boxGeometry args={[2.5, 6.4, 4.4]} />
              <meshStandardMaterial color="#697075" roughness={0.78} metalness={0.16} />
            </mesh>
            <mesh position={[0, 6.25, 0]} castShadow receiveShadow>
              <boxGeometry args={[12.2, 2.6, 4.7]} />
              <meshStandardMaterial color="#585f63" roughness={0.72} metalness={0.22} />
            </mesh>

            <mesh position={[0, 5.05, 2.38]}>
              <boxGeometry args={[8.4, 0.58, 0.24]} />
              <meshStandardMaterial
                color={isDeepDive ? "#f59e0b" : "#ea580c"}
                roughness={0.38}
                metalness={0.62}
              />
            </mesh>
          </group>
        )}

        {zone.code === "SHAFT" && (
          <group>
            <mesh position={[0, 0.95, 0]} castShadow>
              <cylinderGeometry args={[4.5, 5.0, 1.9, 16, 1, true]} />
              <meshStandardMaterial
                color="#646a6e"
                roughness={0.76}
                metalness={0.22}
                side={THREE.DoubleSide}
              />
            </mesh>
            <mesh position={[0, -2.8, 0]}>
              <cylinderGeometry args={[4.0, 4.0, 6.4, 16]} />
              <meshBasicMaterial color="#07090d" />
            </mesh>
            <CuboidCollider args={[0.4, 2.8, 0.4]} position={[-4.6, 2.8, 0]} />
            <CuboidCollider args={[0.4, 2.8, 0.4]} position={[4.6, 2.8, 0]} />
            <mesh position={[-4.6, 2.8, 0]} castShadow>
              <boxGeometry args={[0.75, 5.6, 0.75]} />
              <meshStandardMaterial color="#3c444c" roughness={0.45} metalness={0.68} />
            </mesh>
            <mesh position={[4.6, 2.8, 0]} castShadow>
              <boxGeometry args={[0.75, 5.6, 0.75]} />
              <meshStandardMaterial color="#3c444c" roughness={0.45} metalness={0.68} />
            </mesh>
            <mesh position={[0, 5.45, 0]} castShadow>
              <boxGeometry args={[10.4, 0.65, 0.9]} />
              <meshStandardMaterial color="#d97706" roughness={0.42} metalness={0.55} />
            </mesh>
          </group>
        )}

        {zone.code === "BUNKER" && (
          <group>
            <CuboidCollider args={[0.35, 2.1, 4.4]} position={[-4.6, 2.1, 0]} />
            <CuboidCollider args={[0.35, 2.1, 4.4]} position={[4.6, 2.1, 0]} />
            <CuboidCollider args={[4.95, 2.1, 0.35]} position={[0, 2.1, -4.2]} />
            <CuboidCollider args={[5.1, 0.3, 4.6]} position={[0, 4.35, 0]} />

            <mesh position={[-4.6, 2.1, 0]} castShadow receiveShadow>
              <boxGeometry args={[0.65, 4.2, 8.8]} />
              <meshStandardMaterial color="#cbd5e1" roughness={0.78} metalness={0.12} />
            </mesh>
            <mesh position={[4.6, 2.1, 0]} castShadow receiveShadow>
              <boxGeometry args={[0.65, 4.2, 8.8]} />
              <meshStandardMaterial color="#cbd5e1" roughness={0.78} metalness={0.12} />
            </mesh>
            <mesh position={[0, 2.1, -4.2]} castShadow receiveShadow>
              <boxGeometry args={[9.8, 4.2, 0.65]} />
              <meshStandardMaterial color="#cbd5e1" roughness={0.8} metalness={0.12} />
            </mesh>
            <mesh position={[0, 3.65, 4.2]} castShadow>
              <boxGeometry args={[8.6, 0.9, 0.45]} />
              <meshStandardMaterial color="#d97706" roughness={0.42} metalness={0.52} />
            </mesh>
            <mesh position={[0, 4.35, 0]} castShadow receiveShadow>
              <boxGeometry args={[10.4, 0.55, 9.6]} />
              <meshStandardMaterial color="#334155" roughness={0.58} metalness={0.35} />
            </mesh>
          </group>
        )}
      </RigidBody>
    </group>
  );
}


/** One independently owned KHR assembly instance with real colliders and actuatable joints. */
export function PlacedKhrAssembly({
  sourceBundle,
  position,
  rotation,
}: {
  sourceBundle: KhrAssetBundle;
  position: [number, number, number];
  rotation: [number, number, number];
}) {
  const bundle = useMemo(() => cloneKhrBundle(sourceBundle), [sourceBundle]);
  const assemblyRef = useRef<KhrAssemblyHandle>(null);
  useEffect(() => () => disposeKhrBundle(bundle), [bundle]);
  return (
    <KhrAssembly
      ref={assemblyRef}
      bundle={bundle}
      position={position}
      rotation={rotation}
      fixedRoot
      enableCustomGravity
      onDoubleClick={(event) => {
        event.stopPropagation();
        const asm = assemblyRef.current;
        if (!asm) return;
        for (const name of asm.jointNames) {
          const rt = asm.getJointRuntime(name);
          if (!rt || rt.detached || !rt.limits) continue;
          asm.setJointTarget(name, isJointOpen(rt) ? closedTargetForLimits(rt.limits) : openTargetForLimits(rt.limits));
        }
      }}
    />
  );
}
