import React, { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { type ThreeEvent, useFrame, useThree } from "@react-three/fiber";
import { acceleratedRaycast, MeshBVH } from "three-mesh-bvh";
import { exportKhrGlb } from "@khr3/core";
import { createHeightfieldGeometry } from "@khr3/world/terrain";
import { KhrHeightfield } from "./KhrHeightfield";
import { instanceBatches, poseToFloat, poseToJSON, SIDE_METRES, STOREY_METRES } from "@khr3/c12";
import { roadFromPoints } from "@khr3/roads";
import { snapC12Foundation, snapSplineNode } from "../core/c12Editor";
import { instantiateHouseRecipeAtPose } from "../core/houseRecipes";
import { worldSimulationClock } from "../core/simulationClock";
import type { SplineNode } from "../types/protocol";

const NOOP_RAYCAST = () => null;
const C12_PREVIEW_HALF_WIDTH = 3;
import {
  buildKolmogorovWorld,
  buildRoadRibbonGeometry,
  WATER_LEVEL,
  type InlandWaterBody,
  type TerrainChunkBuilt,
} from "../core/kolmogorov";
import { makeOpId, useEditorStore } from "../ecs/world";
import { sceneAssetForEntity, isVehicleEntity, useSceneStore } from "../core/sceneStore";
import {
  createFlatTerrainMaterial,
  createInlandWaterMaterial,
  createOceanWaterMaterial,
  createRacetrackTexture,
  createRoadTexture,
} from "../shaders/kolmoTerrain";
import {
  C12BatchRenderer,
  PlacedKhrAssembly,
  RacetrackStartGantry,
  ZoneStructure,
} from "./ZoneStructures";
import { useKolmogorovWorld } from "./useKolmogorovWorld";

interface TerrainChunkMeshProps {
  chunk: TerrainChunkBuilt;
  material: THREE.ShaderMaterial;
  colliderVersion: number;
  raycastActive: boolean;
  onPointerDown: (e: ThreeEvent<PointerEvent>) => void;
  onPointerMove: (e: ThreeEvent<PointerEvent>) => void;
}

function TerrainChunkMesh({
  chunk,
  material,
  colliderVersion,
  raycastActive,
  onPointerDown,
  onPointerMove,
}: TerrainChunkMeshProps) {
  const geometry = useMemo(() => {
    const geo = createHeightfieldGeometry(
      chunk.heights,
      chunk.size,
      chunk.size,
      chunk.segments,
      chunk.segments,
      "row-major",
    );
    geo.setAttribute("normal", new THREE.BufferAttribute(chunk.normals, 3));
    geo.setAttribute("aRoad", new THREE.BufferAttribute(chunk.roadMask, 1));
    geo.setAttribute("aBiome", new THREE.BufferAttribute(chunk.biomeData, 4));
    geo.computeBoundingSphere();
    return geo;
  }, [chunk.heights, chunk.normals, chunk.roadMask, chunk.biomeData, chunk.size, chunk.segments]);

  useEffect(() => {
    const bvhHolder = geometry as unknown as { boundsTree?: MeshBVH };
    if (raycastActive && !bvhHolder.boundsTree) {
      bvhHolder.boundsTree = new MeshBVH(geometry);
    }
  }, [raycastActive, geometry]);

  useEffect(() => {
    return () => {
      (geometry as unknown as { boundsTree?: MeshBVH }).boundsTree = undefined;
      geometry.dispose();
    };
  }, [geometry]);

  return (
    <group position={[chunk.centerX, 0, chunk.centerZ]}>
      <mesh
        geometry={geometry}
        material={material}
        raycast={raycastActive ? acceleratedRaycast : NOOP_RAYCAST}
        onPointerDown={raycastActive ? onPointerDown : undefined}
        onPointerMove={raycastActive ? onPointerMove : undefined}
        receiveShadow
        castShadow
      />
      <KhrHeightfield
        heights={chunk.rapierHeights}
        segments={chunk.segments}
        size={[chunk.size, chunk.size]}
        friction={0.85}
        version={colliderVersion}
      />
    </group>
  );
}

function InlandWaterMesh({
  body,
  sampleGround,
  fogHex,
}: {
  body: InlandWaterBody;
  sampleGround: (x: number, z: number) => number;
  fogHex: string;
}) {
  const mat = useMemo(() => createInlandWaterMaterial(body.style), [body.style]);

  useEffect(() => {
    mat.uniforms.uFogColor.value.set(fogHex);
  }, [mat, fogHex]);

  useEffect(() => {
    return () => mat.dispose();
  }, [mat]);

  const geo = useMemo(() => {
    const g = new THREE.PlaneGeometry(body.spanX, body.spanZ, body.segments, body.segments);
    g.rotateX(-Math.PI * 0.5);
    const pos = g.attributes.position as THREE.BufferAttribute;
    const seabed = new Float32Array(pos.count);
    const basinR = new Float32Array(pos.count);
    for (let i = 0; i < pos.count; i++) {
      const lx = pos.getX(i);
      const lz = pos.getZ(i);
      const wx = body.centerX + lx;
      const wz = body.centerZ + lz;
      seabed[i] = sampleGround(wx, wz);
      basinR[i] = Math.hypot(lx / body.rx, lz / body.rz);
    }
    g.setAttribute("aSeabedY", new THREE.BufferAttribute(seabed, 1));
    g.setAttribute("aBasinR", new THREE.BufferAttribute(basinR, 1));
    g.computeBoundingSphere();
    return g;
  }, [body, sampleGround]);

  useEffect(() => {
    return () => geo.dispose();
  }, [geo]);

  useFrame((state) => {
    mat.uniforms.uTime.value = worldSimulationClock.time;
  });

  return (
    <mesh
      position={[body.centerX, body.levelY, body.centerZ]}
      geometry={geo}
      material={mat}
      raycast={() => null}
      renderOrder={3}
    />
  );
}

interface TerrainSystemProps {
  onSpawnReady: (spawn: [number, number, number]) => void;
  onBoatSpawnReady: (pose: { pos: [number, number, number]; rotY: number } | null) => void;
  onPortalPose: (pose: { pos: [number, number, number]; rotY: number } | null) => void;
  onGroundSamplerReady: (sampler: (x: number, z: number) => number) => void;
  setOrbitEnabled: (enabled: boolean) => void;
}

export function TerrainSystem({
  onSpawnReady,
  onBoatSpawnReady,
  onPortalPose,
  onGroundSamplerReady,
  setOrbitEnabled,
}: TerrainSystemProps) {
  const seed = useEditorStore((s) => s.seed);
  const mode = useEditorStore((s) => s.mode);
  const ops = useEditorStore((s) => s.ops);
  const activeChunkZ = useEditorStore((s) => s.activeChunkZ);
  const tool = useEditorStore((s) => s.tool);
  const brushRadius = useEditorStore((s) => s.brushRadius);
  const brushStrength = useEditorStore((s) => s.brushStrength);
  const zonePreset = useEditorStore((s) => s.zonePreset);
  const c12Yaw = useEditorStore((s) => s.c12Yaw);
  const c12Width = useEditorStore((s) => s.c12Width);
  const c12Depth = useEditorStore((s) => s.c12Depth);
  const c12Storeys = useEditorStore((s) => s.c12Storeys);
  const roadSnap = useEditorStore((s) => s.roadSnap);
  const closeRoadSpline = useEditorStore((s) => s.closeRoadSpline);
  const activeHouseRecipe = useEditorStore((s) => s.activeHouseRecipe);
  const scene = useSceneStore((s) => s.scene);
  const sceneAssets = useSceneStore((s) => s.assets);
  const colliderVersion = useEditorStore((s) => s.colliderVersion);
  const exportGlbNonce = useEditorStore((s) => s.exportGlbNonce);
  const pushOp = useEditorStore((s) => s.pushOp);
  const bumpCollider = useEditorStore((s) => s.bumpCollider);
  const placeCustomAssemblyAt = useEditorStore((s) => s.placeCustomAssemblyAt);
  const setStatusMessage = useEditorStore((s) => s.setStatusMessage);

  const [dragNodeIdx, setDragNodeIdx] = useState<number | null>(null);
  const [c12GhostPose, setC12GhostPose] = useState<[number, number, number] | null>(null);
  const [c12GhostYaw, setC12GhostYaw] = useState(0);
  const [roadDraft, setRoadDraft] = useState<SplineNode[]>([]);
  const roadDraftRef = useRef<SplineNode[]>([]);
  const isRoadDrawingRef = useRef(false);
  const isSculptingRef = useRef(false);
  const lastSculptTimeRef = useRef(0);
  const handledExportRef = useRef(exportGlbNonce);
  const { gl } = useThree();

  const built = useKolmogorovWorld(seed, mode, ops, activeChunkZ);

  const initialSpawnKeyRef = useRef("");
  useEffect(() => {
    const key = `${seed}:${mode}`;
    if (initialSpawnKeyRef.current !== key) {
      initialSpawnKeyRef.current = key;
      onSpawnReady(built.spawnPoint);
    }
  }, [seed, mode, built.spawnPoint, onSpawnReady]);

  useEffect(() => {
    onPortalPose(built.portalPose);
    onBoatSpawnReady(built.boatSpawn);
    onGroundSamplerReady(built.sampleSeabedOrGround);
  }, [built.portalPose, built.boatSpawn, built.sampleSeabedOrGround, onPortalPose, onBoatSpawnReady, onGroundSamplerReady]);

  const terrainMat = useMemo(() => createFlatTerrainMaterial(), []);
  const oceanMat = useMemo(() => createOceanWaterMaterial(), []);
  const roadTex = useMemo(() => createRoadTexture(gl.capabilities.getMaxAnisotropy()), [gl]);
  const crossroadTex = useMemo(() => createRoadTexture(gl.capabilities.getMaxAnisotropy(), false), [gl]);
  const trackTex = useMemo(
    () => createRacetrackTexture(gl.capabilities.getMaxAnisotropy()),
    [gl],
  );

  useEffect(() => {
    return () => {
      terrainMat.dispose();
      oceanMat.dispose();
      roadTex.dispose();
      crossroadTex.dispose();
      trackTex.dispose();
    };
  }, [terrainMat, oceanMat, roadTex, crossroadTex, trackTex]);

  // High-resolution Coast-Concentrated Ocean Geometry with Exact Seabed Bathymetry (`aSeabedY`)
  const hasOcean = mode !== "highway";
  const oceanGeo = useMemo(() => {
    if (!hasOcean) return null;
    const isIsland = mode === "island";
    const halfSpan = isIsland ? 60000 : 3200;
    const segs = isIsland ? 256 : 220;
    const focusX = mode === "c12" ? -160 : 0;
    const focusZ = mode === "c12" ? -160 : 0;
    const g = new THREE.PlaneGeometry(halfSpan * 2, halfSpan * 2, segs, segs);
    g.rotateX(-Math.PI * 0.5);
    const pos = g.attributes.position as THREE.BufferAttribute;
    const seabed = new Float32Array(pos.count);

    for (let i = 0; i < pos.count; i++) {
      const ux = pos.getX(i) / halfSpan;
      const uz = pos.getZ(i) / halfSpan;
      // Concentrate ocean vertices tightly around the shoreline (~3-6m spacing) while spanning to the horizon
      const warpLinear = isIsland ? 0.21 : 0.19;
      const wx = focusX + halfSpan * ux * (warpLinear + (1 - warpLinear) * ux * ux);
      const wz = focusZ + halfSpan * uz * (warpLinear + (1 - warpLinear) * uz * uz);
      pos.setXYZ(i, wx, 0, wz);
      seabed[i] = built.sampleSeabedOrGround(wx, wz);
    }
    pos.needsUpdate = true;
    g.setAttribute("aSeabedY", new THREE.BufferAttribute(seabed, 1));
    g.computeBoundingSphere();
    return g;
  }, [hasOcean, mode, built]);

  useEffect(() => {
    return () => oceanGeo?.dispose();
  }, [oceanGeo]);

  const roadGeometries = useMemo(
    () =>
      built.roadNetworks.map((network) => ({
        ...network,
        geometry: buildRoadRibbonGeometry(network.samples, network.halfWidth, network.closed),
      })),
    [built.roadNetworks],
  );

  const draftRoadGeo = useMemo(() => {
    if (roadDraft.length < 2) return null;
    const points = roadDraft.map((p) => [
      p.x,
      built.sampleSeabedOrGround(p.x, p.z) + 0.42,
      p.z,
    ] as [number, number, number]);
    if (closeRoadSpline && points.length > 2) points.push(points[0]);
    const road = roadFromPoints(points, C12_PREVIEW_HALF_WIDTH, 2.5);
    const samples = road.samples.map((s) => ({
      x: s.pos[0], y: s.pos[1], z: s.pos[2], tx: s.tangent[0], tz: s.tangent[2],
    }));
    return buildRoadRibbonGeometry(samples, C12_PREVIEW_HALF_WIDTH, closeRoadSpline);
  }, [roadDraft, closeRoadSpline, built]);

  const houseGhost = useMemo(() => {
    if (tool !== "house" || !c12GhostPose) return null;
    const root = snapC12Foundation(
      "FoundationSquare",
      c12GhostPose[0], c12GhostPose[1], c12GhostPose[2], c12GhostYaw, built.c12Pieces,
    );
    return instanceBatches(instantiateHouseRecipeAtPose(activeHouseRecipe, root));
  }, [tool, c12GhostPose, c12GhostYaw, activeHouseRecipe, built.c12Pieces]);

  useEffect(() => {
    return () => {
      for (const road of roadGeometries) road.geometry.dispose();
      draftRoadGeo?.dispose();
    };
  }, [roadGeometries, draftRoadGeo]);

  // SimReady Khronos `.glb` Export via `@khr3/core` `exportKhrGlb`
  useEffect(() => {
    if (exportGlbNonce === handledExportRef.current) return;
    handledExportRef.current = exportGlbNonce;

    const root = new THREE.Group();
    root.name = `khr3_${mode}_${seed}`;
    const exportSpecs: Array<{
      nodeName: string;
      collider: { meshNodeName: string; friction: number };
    }> = [];
    const disposables: Array<THREE.BufferGeometry | THREE.Material> = [];

    built.chunks.forEach((chunk) => {
      const cGeo = createHeightfieldGeometry(
        chunk.heights,
        chunk.size,
        chunk.size,
        chunk.segments,
        chunk.segments,
        "row-major",
      );
      cGeo.setAttribute("normal", new THREE.BufferAttribute(chunk.normals.slice(), 3));
      const cMat = new THREE.MeshStandardMaterial({
        color: "#4a6b3b",
        roughness: 0.88,
      });
      const cMesh = new THREE.Mesh(cGeo, cMat);
      cMesh.name = `TerrainChunk_${chunk.key}`;
      cMesh.position.set(chunk.centerX, 0, chunk.centerZ);
      root.add(cMesh);
      exportSpecs.push({
        nodeName: cMesh.name,
        collider: { meshNodeName: cMesh.name, friction: 0.85 },
      });
      disposables.push(cGeo, cMat);
    });

    for (const road of roadGeometries) {
      if (road.samples.length < 2) continue;
      const rGeo = road.geometry.clone();
      const rMat = new THREE.MeshStandardMaterial({ color: "#282c32", roughness: 0.85 });
      const rMesh = new THREE.Mesh(rGeo, rMat);
      rMesh.name = `Road_${road.id.replace(/[^a-zA-Z0-9_-]/g, "_")}`;
      root.add(rMesh);
      exportSpecs.push({ nodeName: rMesh.name, collider: { meshNodeName: rMesh.name, friction: 0.95 } });
      disposables.push(rGeo, rMat);
    }

    void (async () => {
      try {
        const glbBuffer = await exportKhrGlb(root, exportSpecs, {
          khr3Seed: seed,
          khr3Topology: mode,
          khr3ArtifactScope: "terrain-and-road-network",
          khr3RoadCount: roadGeometries.length,
        });
        const blob = new Blob([glbBuffer], { type: "model/gltf-binary" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `khr3-${mode}-${seed}-terrain-roads.glb`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 2000);
        setStatusMessage(`Exported terrain + ${roadGeometries.length} road splines`);
      } catch (error) {
        setStatusMessage(`GLB export failed: ${error instanceof Error ? error.message : String(error)}`);
      } finally {
        for (const d of disposables) d.dispose();
      }
    })();
  }, [exportGlbNonce, mode, seed, built.chunks, roadGeometries, setStatusMessage]);

  const fogHex = mode === "highway" ? "#cfe2f5" : "#bdd6ec";

  useEffect(() => {
    const activeRadius =
      tool === "zone" ? (zonePreset === "KHR3-C12" ? 15 : 9) : brushRadius;
    terrainMat.uniforms.uBrushRadius.value = activeRadius;
    const c12Placement = tool === "house" || (tool === "zone" && (zonePreset === "C12" || zonePreset === "C12_TRI"));
    terrainMat.uniforms.uBrushActive.value =
      tool === "raise" || tool === "lower" || (tool === "zone" && !c12Placement)
        ? 1.0
        : 0.0;
    terrainMat.uniforms.uC12GridActive.value = c12Placement ? 1.0 : 0.0;
    terrainMat.uniforms.uAridBlend.value = mode === "highway" ? 1.0 : 0.0;

    const fogNear = mode === "island" ? 3200.0 : 1150.0;
    const fogFar = mode === "island" ? 11800.0 : 3600.0;
    terrainMat.uniforms.uFogNear.value = fogNear;
    terrainMat.uniforms.uFogFar.value = fogFar;
    oceanMat.uniforms.uFogNear.value = fogNear;
    oceanMat.uniforms.uFogFar.value = fogFar;

    terrainMat.uniforms.uFogColor.value.set(fogHex);
    oceanMat.uniforms.uFogColor.value.set(fogHex);
  }, [tool, brushRadius, zonePreset, mode, fogHex, terrainMat, oceanMat]);

  useFrame((state) => {
    oceanMat.uniforms.uTime.value = worldSimulationClock.time;
  });

  useEffect(() => {
    const onUp = () => {
      if (isRoadDrawingRef.current) {
        isRoadDrawingRef.current = false;
        const points = roadDraftRef.current;
        roadDraftRef.current = [];
        setRoadDraft([]);
        setOrbitEnabled(true);
        if (points.length >= 2 && (!closeRoadSpline || points.length >= 3)) {
          pushOp({
            id: makeOpId(), t: "spline", points, closed: closeRoadSpline,
            halfWidth: SIDE_METRES, snap: roadSnap,
          });
          bumpCollider();
        }
      }
      if (isSculptingRef.current || dragNodeIdx !== null) {
        isSculptingRef.current = false;
        setDragNodeIdx(null);
        setOrbitEnabled(true);
        bumpCollider();
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.code !== "Escape") return;
      isRoadDrawingRef.current = false;
      roadDraftRef.current = [];
      setRoadDraft([]);
      setOrbitEnabled(true);
    };
    window.addEventListener("pointerup", onUp);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("keydown", onKey);
    };
  }, [dragNodeIdx, setOrbitEnabled, bumpCollider, closeRoadSpline, pushOp, roadSnap]);

  const applySculpt = (pt: THREE.Vector3) => {
    const now = performance.now();
    if (now - lastSculptTimeRef.current < 36) return;
    lastSculptTimeRef.current = now;
    const sign = tool === "raise" ? 1 : -1;
    pushOp({
      id: makeOpId(),
      t: "sculpt",
      x: Number(pt.x.toFixed(2)),
      z: Number(pt.z.toFixed(2)),
      r: brushRadius,
      d: Number((sign * brushStrength).toFixed(2)),
    });
  };

  const handlePointerDown = (e: ThreeEvent<PointerEvent>) => {
    if (e.button !== 0) return;
    if (tool === "raise" || tool === "lower") {
      e.stopPropagation();
      isSculptingRef.current = true;
      setOrbitEnabled(false);
      applySculpt(e.point);
    } else if (tool === "road") {
      e.stopPropagation();
      const node = snapSplineNode(e.point.x, e.point.z, roadSnap);
      isRoadDrawingRef.current = true;
      roadDraftRef.current = [node];
      setRoadDraft([node]);
      setOrbitEnabled(false);
    } else if (tool === "house") {
      e.stopPropagation();
      const groundY = built.sampleSeabedOrGround(e.point.x, e.point.z);
      const root = snapC12Foundation("FoundationSquare", e.point.x, groundY, e.point.z, c12Yaw, built.c12Pieces);
      const f = poseToFloat(root);
      pushOp({
        id: makeOpId(), t: "house", recipe: activeHouseRecipe,
        xSteps: Math.round(e.point.x * 4), ySteps: Math.round(groundY * 4), zSteps: Math.round(e.point.z * 4),
        yawStep: root.yaw, rootPose: poseToJSON(root),
      });
      setC12GhostPose(f.position);
    } else if (tool === "zone") {
      e.stopPropagation();
      if (zonePreset === "C12" || zonePreset === "C12_TRI") {
        const kind = zonePreset === "C12_TRI" ? "FoundationTriangle" : "FoundationSquare";
        const groundY = built.sampleSeabedOrGround(e.point.x, e.point.z);
        const pose = snapC12Foundation(kind, e.point.x, groundY, e.point.z, c12Yaw, built.c12Pieces);
        const f = poseToFloat(pose);
        pushOp({
          id: makeOpId(), t: "zone", code: zonePreset,
          x: f.position[0], z: f.position[2], rot: f.yaw, r: 9,
          yawStep: pose.yaw, pose: poseToJSON(pose),
          w: c12Width, dCells: c12Depth, storeys: c12Storeys,
        });
      } else if (zonePreset === "CUSTOM_GLB") {
        placeCustomAssemblyAt(e.point.x, e.point.y, e.point.z, (c12Yaw * Math.PI) / 6);
      } else {
        const rot = Math.atan2(-e.point.x, -e.point.z);
        pushOp({
          id: makeOpId(), t: "zone", code: zonePreset,
          x: Number(e.point.x.toFixed(2)), z: Number(e.point.z.toFixed(2)),
          rot: Number(rot.toFixed(3)), r: zonePreset === "KHR3-C12" ? 15 : 12,
        });
      }
    }
  };

  const handlePointerMove = (e: ThreeEvent<PointerEvent>) => {
    terrainMat.uniforms.uBrushPos.value.copy(e.point);
    if (tool === "house" || (tool === "zone" && (zonePreset === "C12" || zonePreset === "C12_TRI"))) {
      const kind = tool === "zone" && zonePreset === "C12_TRI" ? "FoundationTriangle" : "FoundationSquare";
      const groundY = built.sampleSeabedOrGround(e.point.x, e.point.z);
      const pose = snapC12Foundation(kind, e.point.x, groundY, e.point.z, c12Yaw, built.c12Pieces);
      const f = poseToFloat(pose);
      setC12GhostPose(f.position);
      setC12GhostYaw(pose.yaw);
    } else if (c12GhostPose !== null) {
      setC12GhostPose(null);
    }

    if (isRoadDrawingRef.current && tool === "road") {
      e.stopPropagation();
      const points = roadDraftRef.current;
      const previous = points[points.length - 1];
      const minDistance = roadSnap === "c12" ? 2.5 : 5;
      if (previous && Math.hypot(e.point.x - previous.x, e.point.z - previous.z) >= minDistance && points.length < 128) {
        const node = snapSplineNode(e.point.x, e.point.z, roadSnap, previous);
        if (Math.hypot(node.x - previous.x, node.z - previous.z) > 0.5) {
          const next = [...points, node];
          roadDraftRef.current = next;
          setRoadDraft(next);
        }
      }
    } else if (isSculptingRef.current && (tool === "raise" || tool === "lower")) {
      e.stopPropagation();
      applySculpt(e.point);
    } else if (dragNodeIdx !== null && tool === "road") {
      e.stopPropagation();
      const maxBound = built.worldSpanX * 0.46;
      const clampedX = Math.max(-maxBound, Math.min(maxBound, e.point.x));
      const clampedZ = Math.max(-maxBound, Math.min(maxBound, e.point.z));
      pushOp({
        id: makeOpId(), t: "road", i: dragNodeIdx,
        x: Number(clampedX.toFixed(2)), z: Number(clampedZ.toFixed(2)),
      });
    }
  };

  useEffect(() => {
    gl.domElement.style.cursor =
      tool === "raise" || tool === "lower" || tool === "zone" || tool === "house" || tool === "road"
        ? "crosshair"
        : dragNodeIdx !== null
          ? "grabbing"
          : "default";
  }, [tool, dragNodeIdx, gl]);

  const startGantry = useMemo(() => {
    if (mode !== "racetrack" || built.roadSamples.length < 3) return null;
    const a = built.roadSamples[0];
    const b = built.roadSamples[1];
    const rotY = Math.atan2(b.x - a.x, b.z - a.z);
    return { pos: [a.x, a.y, a.z] as [number, number, number], rotY };
  }, [mode, built.roadSamples]);

  return (
    <group>
      {/* High-Resolution Multi-Chunk Smooth Analytical Terrain + BVH + Rapier WASM Heightfields */}
      {built.chunks.map((chunk) => (
        <TerrainChunkMesh
          key={`${seed}-${mode}-${chunk.key}`}
          chunk={chunk}
          material={terrainMat}
          colliderVersion={colliderVersion}
          raycastActive={tool === "raise" || tool === "lower" || tool === "zone" || tool === "house" || tool === "road" || dragNodeIdx !== null}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
        />
      ))}

      {/* Every road shares the same terrain-grader samples: ring, track, crossroads, and user splines. */}
      {roadGeometries.map((road) => (
        <mesh key={road.id} geometry={road.geometry} position={[0, road.kind === "primary" ? 0.025 : 0, 0]} raycast={NOOP_RAYCAST} receiveShadow>
          <meshStandardMaterial
            map={mode === "racetrack" && road.kind === "primary" ? trackTex : road.kind === "crossroad" ? crossroadTex : roadTex}
            roughness={0.84}
            metalness={0.05}
            polygonOffset
            polygonOffsetFactor={-1}
            polygonOffsetUnits={-1}
          />
        </mesh>
      ))}
      {draftRoadGeo && (
        <mesh geometry={draftRoadGeo} raycast={NOOP_RAYCAST} renderOrder={4}>
          <meshStandardMaterial color="#67e8f9" emissive="#0e7490" emissiveIntensity={0.8} transparent opacity={0.72} depthWrite={false} />
        </mesh>
      )}

      {/* Racetrack Start/Finish Gantry */}
      {startGantry && (
        <RacetrackStartGantry
          pos={startGantry.pos}
          rotY={startGantry.rotY}
          halfWidth={built.roadHalfWidth}
        />
      )}

      {/* Exact C12 square / triangle / full-recipe previews. */}
      {tool === "zone" && (zonePreset === "C12" || zonePreset === "C12_TRI") && c12GhostPose && (
        <group position={c12GhostPose} rotation={[0, (c12GhostYaw * Math.PI) / 6, 0]}>
          <mesh position={[0, zonePreset === "C12" ? STOREY_METRES * c12Storeys * 0.5 : 0.15, 0]} raycast={() => null}>
            {zonePreset === "C12_TRI" ? (
              <cylinderGeometry args={[SIDE_METRES * 0.58, SIDE_METRES * 0.58, 0.3, 3]} />
            ) : (
              <boxGeometry args={[SIDE_METRES * c12Width, STOREY_METRES * c12Storeys, SIDE_METRES * c12Depth]} />
            )}
            <meshBasicMaterial color="#38bdf8" transparent opacity={0.2} depthWrite={false} polygonOffset polygonOffsetFactor={-1} polygonOffsetUnits={-1} />
          </mesh>
        </group>
      )}
      {houseGhost && <C12BatchRenderer batches={houseGhost} visualOnly />}

      {/* Interactive Road / Racetrack Spline Control Handles */}
      {tool === "road" &&
        built.roadNodes.map((node, idx) => {
          const sampleIdx = Math.min(
            built.roadSamples.length - 1,
            Math.floor((idx / Math.max(1, built.roadNodes.length)) * built.roadSamples.length),
          );
          const y = (built.roadSamples[sampleIdx]?.y ?? 6) + 4.5;
          const isDragging = dragNodeIdx === idx;
          return (
            <group
              key={idx}
              position={[node.x, y, node.z]}
              onPointerDown={(e) => {
                e.stopPropagation();
                setDragNodeIdx(idx);
                setOrbitEnabled(false);
              }}
            >
              <mesh>
                <octahedronGeometry args={[4.2, 0]} />
                <meshStandardMaterial
                  color={isDragging ? "#ef4444" : "#f59e0b"}
                  emissive={isDragging ? "#dc2626" : "#b45309"}
                  emissiveIntensity={0.35}
                  roughness={0.35}
                  metalness={0.4}
                />
              </mesh>
              <mesh position={[0, -2.4, 0]}>
                <cylinderGeometry args={[0.22, 0.22, 4.8, 12]} />
                <meshStandardMaterial color="#e2e8f0" roughness={0.5} />
              </mesh>
            </group>
          );
        })}

      {/* Smooth Analytical Trochoidal + Beer-Lambert Bathymetry Ocean */}
      {oceanGeo && (
        <mesh
          position={[0, WATER_LEVEL, 0]}
          geometry={oceanGeo}
          material={oceanMat}
          raycast={() => null}
          renderOrder={2}
        />
      )}

      {/* Perched Highland Glacial Lake (+76.0m) & Recessed Artesian Desert Oasis Lagoon (+16.5m) */}
      {built.inlandWaters.map((body) => (
        <InlandWaterMesh
          key={`${seed}-${body.id}`}
          body={body}
          sampleGround={built.sampleSeabedOrGround}
          fogHex={fogHex}
        />
      ))}

      {/* `@khr3/c12` Settlements (C12 / Highway modes or explicit user stamps) */}
      <C12BatchRenderer batches={built.c12Batches} />

      {/* Imported KHR assemblies are local instances with independent physics ownership. */}
      {scene.entities.filter((entity) => !isVehicleEntity(scene, entity)).map((entity) => {
        const key = sceneAssetForEntity(scene, entity);
        const asset = key ? sceneAssets[key] : undefined;
        if (!asset) return null;
        const euler = new THREE.Euler().setFromQuaternion(new THREE.Quaternion(...entity.transform.rotation));
        return (
          <PlacedKhrAssembly
            key={entity.id}
            sourceBundle={asset.bundle}
            position={entity.transform.position}
            rotation={[euler.x, euler.y, euler.z]}
          />
        );
      })}

      {/* Explicit User-Stamped Structures */}
      {built.zones.map((z) => (
        <ZoneStructure key={z.id} zone={z} />
      ))}
    </group>
  );
}
