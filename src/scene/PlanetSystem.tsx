import React, { useEffect, useMemo } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import { RigidBody } from "@react-three/rapier";
import { KhrCollider } from "@khr3/core/react";
import { childSeed, mulberry32, seedFrom } from "@khr3/roads";
import { buildPlanetoidMesh, getPlanetoidSpecs } from "../core/planetoids";
import { worldSimulationClock } from "../core/simulationClock";
import { useEditorStore } from "../ecs/world";
import {
  createPlanetAtmosphereMaterial,
  createPlanetSurfaceMaterial,
  createSphericalWaterMaterial,
} from "../shaders/kolmoTerrain";

const NOOP_RAYCAST = () => null;

/**
 * 4,200-Star Spectral OBAFGKM Deep-Space Celestial Sphere (`gl_PointCoord` anti-aliased pinpoints).
 */
function CosmicStarfield({ seed }: { seed: string }) {
  const { geo, mat } = useMemo(() => {
    const rng = mulberry32(childSeed(seedFrom(seed), "starfield"));
    const count = 4200;
    const positions = new Float32Array(count * 3);
    const colors = new Float32Array(count * 3);
    const sizes = new Float32Array(count);

    // Realistic blackbody stellar chromaticities (blue-white B/A, solar G, warm K/M)
    const palette = [
      [0.64, 0.78, 1.0],
      [0.86, 0.92, 1.0],
      [0.99, 0.98, 0.96],
      [1.0, 0.93, 0.78],
      [1.0, 0.80, 0.58],
    ];

    for (let i = 0; i < count; i++) {
      const z = rng() * 2 - 1;
      const a = rng() * Math.PI * 2;
      const rProj = Math.sqrt(Math.max(0, 1 - z * z));
      const dist = 1400 + rng() * 2600;

      positions[i * 3] = rProj * Math.cos(a) * dist;
      positions[i * 3 + 1] = z * dist;
      positions[i * 3 + 2] = rProj * Math.sin(a) * dist;

      const cIdx = Math.min(palette.length - 1, Math.floor(Math.pow(rng(), 1.35) * palette.length));
      const lum = 0.45 + Math.pow(rng(), 2.2) * 0.65;
      colors[i * 3] = palette[cIdx][0] * lum;
      colors[i * 3 + 1] = palette[cIdx][1] * lum;
      colors[i * 3 + 2] = palette[cIdx][2] * lum;

      sizes[i] = 1.2 + Math.pow(rng(), 3.0) * 3.2;
    }

    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    g.setAttribute("aColor", new THREE.BufferAttribute(colors, 3));
    g.setAttribute("aSize", new THREE.BufferAttribute(sizes, 1));

    const m = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        attribute vec3 aColor;
        attribute float aSize;
        varying vec3 vColor;

        void main() {
          vColor = aColor;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = aSize;
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        varying vec3 vColor;

        void main() {
          vec2 d = gl_PointCoord - vec2(0.5);
          float r = length(d) * 2.0;
          if (r > 1.0) discard;
          float glow = exp(-r * r * 3.8);
          gl_FragColor = vec4(vColor * glow, glow);
        }
      `,
    });

    return { geo: g, mat: m };
  }, [seed]);

  useEffect(() => {
    return () => {
      geo.dispose();
      mat.dispose();
    };
  }, [geo, mat]);

  return <points geometry={geo} material={mat} frustumCulled={false} raycast={NOOP_RAYCAST} />;
}

interface PlanetSystemProps {
  onSpawnReady: (spawn: [number, number, number]) => void;
  onBoatSpawnReady: (pose: { pos: [number, number, number]; rotY: number } | null) => void;
  onPortalPose: (pose: { pos: [number, number, number]; rotY: number } | null) => void;
}

export function PlanetSystem({
  onSpawnReady,
  onBoatSpawnReady,
  onPortalPose,
}: PlanetSystemProps) {
  const seed = useEditorStore((s) => s.seed);
  const waterMat = useMemo(() => createSphericalWaterMaterial(), []);
  const surfaceMats = useMemo(
    () => ({
      terra: createPlanetSurfaceMaterial("terra"),
      moon: createPlanetSurfaceMaterial("moon"),
      cryo: createPlanetSurfaceMaterial("cryo"),
    }),
    [],
  );
  const atmoMats = useMemo(
    () => ({
      terra: createPlanetAtmosphereMaterial("#4da6ff"),
      cryo: createPlanetAtmosphereMaterial("#67e8f9"),
    }),
    [],
  );

  const builtPlanets = useMemo(() => {
    const specs = getPlanetoidSpecs(seed);
    return specs.map((spec) => buildPlanetoidMesh(seed, spec));
  }, [seed]);

  useEffect(() => {
    return () => {
      for (const p of builtPlanets) {
        p.geometry.dispose();
        p.oceanGeometry?.dispose();
      }
    };
  }, [builtPlanets]);

  useEffect(() => {
    return () => {
      waterMat.dispose();
      surfaceMats.terra.dispose();
      surfaceMats.moon.dispose();
      surfaceMats.cryo.dispose();
      atmoMats.terra.dispose();
      atmoMats.cryo.dispose();
    };
  }, [waterMat, surfaceMats, atmoMats]);

  useEffect(() => {
    onPortalPose(null);
    const primaryBuilt = builtPlanets[0];
    if (primaryBuilt) {
      const { spec, geometry } = primaryBuilt;
      // Pick the highest north-hemisphere continental point near +Y for dry player spawn
      const posAttr = geometry.attributes.position as THREE.BufferAttribute;
      let bestY = spec.radiusM + 4.5;
      let bestX = 0;
      let bestZ = 0;
      for (let i = 0; i < posAttr.count; i += 8) {
        const vx = posAttr.getX(i);
        const vy = posAttr.getY(i);
        const vz = posAttr.getZ(i);
        const r = Math.hypot(vx, vy, vz);
        if (vy > spec.radiusM * 0.86 && r > bestY) {
          bestY = r;
          bestX = vx;
          bestZ = vz;
        }
      }
      const invR = 1 / (Math.hypot(bestX, bestY, bestZ) || 1);
      const liftR = bestY + 2.6;
      onSpawnReady([
        spec.center.x + bestX * invR * liftR,
        spec.center.y + bestY * invR * liftR,
        spec.center.z + bestZ * invR * liftR,
      ]);
      onBoatSpawnReady({
        pos: [
          spec.center.x + 14,
          spec.center.y + spec.oceanRadiusM + 1.2,
          spec.center.z + 10,
        ],
        rotY: 0,
      });
    }
  }, [builtPlanets, onSpawnReady, onBoatSpawnReady, onPortalPose]);

  useFrame((state) => {
    waterMat.uniforms.uTime.value = worldSimulationClock.time;
  });

  return (
    <group name="MultiPlanetSystem">
      <CosmicStarfield seed={seed} />

      {builtPlanets.map(({ spec, geometry, oceanGeometry, colliderVertices, colliderIndices }) => (
        <group
          key={spec.id}
          position={[spec.center.x, spec.center.y, spec.center.z]}
        >
          <RigidBody type="fixed" colliders={false} friction={0.95}>
            <KhrCollider
              c={{
                shape: {
                  type: "trimesh",
                  vertices: colliderVertices,
                  indices: colliderIndices,
                  meshNodeName: spec.id,
                },
                localPosition: [0, 0, 0],
                localQuaternion: [0, 0, 0, 1],
                friction: 0.95,
              }}
            />
            <mesh
              geometry={geometry}
              material={surfaceMats[spec.palette]}
              castShadow
              receiveShadow
            />
          </RigidBody>

          {spec.hasOcean && oceanGeometry && (
            <mesh
              geometry={oceanGeometry}
              material={waterMat}
              renderOrder={2}
              raycast={NOOP_RAYCAST}
            />
          )}

          {spec.atmosphereHex && (
            <mesh
              material={spec.palette === "cryo" ? atmoMats.cryo : atmoMats.terra}
              renderOrder={3}
              raycast={NOOP_RAYCAST}
            >
              <sphereGeometry args={[spec.radiusM * 1.135, 64, 48]} />
            </mesh>
          )}
        </group>
      ))}
    </group>
  );
}
