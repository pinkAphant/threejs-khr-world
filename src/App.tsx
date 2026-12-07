import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { Bvh, OrbitControls } from "@react-three/drei";
import { easing } from "maath";
import type { OrbitControls as OrbitControlsImpl } from "three-stdlib";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { PhysicsWorld } from "@khr3/core/react";
import { useCustomGravity } from "@pinkaphant/ecctrl/gravity";
import { WorldProvider } from "koota/react";
import { detectSoftwareGl } from "./core/glCapabilities";
import { ISLAND_CAMERA_PRESETS, type IslandFocusId } from "./core/kolmogorov";
import {
  evaluateMultiPlanetGravity,
  getPlanetoidSpecs,
  type PlanetoidSpec,
} from "./core/planetoids";
import { ecsWorld, useEditorStore } from "./ecs/world";
import { usePartySync } from "./net/usePartySync";
import { PlanetSystem } from "./scene/PlanetSystem";
import { PlayerRig } from "./scene/PlayerRig";
import { TerrainSystem } from "./scene/TerrainSystem";
import { SUN_DIRECTION } from "./shaders/kolmoTerrain";
import { ControlDock, GravitySwitch } from "./ui/ControlDock";
import { RecipePanel } from "./ui/RecipePanel";
import { WorldTouchControls } from "./ui/WorldTouchControls";
import { installKhrRuntimeApi } from "./core/runtimeApi";
import { worldSimulationClock } from "./core/simulationClock";

const IS_SOFTWARE_GL = detectSoftwareGl();
const UrbanMechanismsScene = lazy(() =>
  import("./integration/urbanMechanisms/UrbanMechanismsScene").then((mod) => ({
    default: mod.UrbanMechanismsScene,
  })),
);

function SimulationClockBridge() {
  const tool = useEditorStore((s) => s.tool);
  useEffect(() => worldSimulationClock.resetAccumulator(), [tool]);
  useFrame((_, dt) => {
    worldSimulationClock.advance(dt);
  }, -100);
  return null;
}

function RuntimeProbe() {
  const gl = useThree((s) => s.gl);
  const mode = useEditorStore((s) => s.mode);
  const tool = useEditorStore((s) => s.tool);
  const activeChunkZ = useEditorStore((s) => s.activeChunkZ);
  const timing = useRef({ start: performance.now(), frames: 0 });
  useFrame(() => {
    timing.current.frames++;
    const now = performance.now();
    const elapsed = now - timing.current.start;
    if (elapsed < 1000) return;
    const context = gl.getContext();
    const extension = context.getExtension("WEBGL_debug_renderer_info");
    const renderer = extension ? String(context.getParameter(extension.UNMASKED_RENDERER_WEBGL)) : "unavailable";
    (window as unknown as Record<string, unknown>).__KHR3_PROBE__ = {
      fps: Math.round((timing.current.frames * 1000) / elapsed),
      drawCalls: gl.info.render.calls,
      triangles: gl.info.render.triangles,
      geometries: gl.info.memory.geometries,
      textures: gl.info.memory.textures,
      renderer,
      mode,
      tool,
      activeChunkZ,
    };
    timing.current = { start: now, frames: 0 };
  });
  return null;
}

/** Yields post-draw compositor breathing room on software-WebGL while keeping play mode live */
function SoftwareFramePacer() {
  const tool = useEditorStore((s) => s.tool);
  const invalidate = useThree((s) => s.invalidate);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    invalidate();
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      if (timerRef.current !== null) clearTimeout(timerRef.current);
    };
  }, [tool, invalidate]);

  useFrame(() => {
    if (tool !== "play") return;
    if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    // Schedule AFTER current synchronous gl.render() completes so compositor is never starved
    rafRef.current = requestAnimationFrame(() => {
      timerRef.current = setTimeout(() => invalidate(), 90);
    });
  });

  return null;
}

/** Procedural Rayleigh/Mie Sky Dome synced with horizon fog & sun direction */
function AtmosphericSkyDome() {
  const mode = useEditorStore((s) => s.mode);
  const { camera } = useThree();
  const meshRef = useRef<THREE.Mesh>(null);

  const skyMat = useMemo(
    () =>
      new THREE.ShaderMaterial({
        side: THREE.BackSide,
        depthWrite: false,
        uniforms: {
          uSunDir: { value: SUN_DIRECTION.clone() },
          uHorizonColor: { value: new THREE.Color("#b9d3ea") },
          uZenithColor: { value: new THREE.Color("#2b629e") },
        },
        vertexShader: /* glsl */ `
          varying vec3 vDir;
          void main() {
            vDir = normalize(position);
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: /* glsl */ `
          uniform vec3 uSunDir;
          uniform vec3 uHorizonColor;
          uniform vec3 uZenithColor;
          varying vec3 vDir;

          void main() {
            vec3 d = normalize(vDir);
            float h = clamp(d.y, 0.0, 1.0);
            vec3 sky = mix(uHorizonColor, uZenithColor, pow(h, 0.38));

            float sunAmt = max(dot(d, uSunDir), 0.0);
            vec3 mieGlow = vec3(1.0, 0.92, 0.76) * (pow(sunAmt, 12.0) * 0.24 + pow(sunAmt, 240.0) * 0.85);
            sky += mieGlow * smoothstep(-0.05, 0.15, d.y);

            gl_FragColor = vec4(sky, 1.0);
          }
        `,
      }),
    [],
  );

  useEffect(() => {
    if (mode === "highway") {
      skyMat.uniforms.uHorizonColor.value.set("#cfe2f5");
      skyMat.uniforms.uZenithColor.value.set("#1854a2");
    } else {
      skyMat.uniforms.uHorizonColor.value.set("#bdd6ec");
      skyMat.uniforms.uZenithColor.value.set("#235c9c");
    }
  }, [mode, skyMat]);

  useEffect(() => {
    return () => skyMat.dispose();
  }, [skyMat]);

  useFrame(() => {
    if (meshRef.current) {
      meshRef.current.position.copy(camera.position);
    }
  });

  if (mode === "planet") return null;

  return (
    <mesh ref={meshRef} material={skyMat} renderOrder={-10} frustumCulled={false} raycast={() => null}>
      <sphereGeometry args={[20000, 32, 20]} />
    </mesh>
  );
}

/** Procedural PMREM studio environment reflection without scene fog */
function SceneAtmosphere() {
  const mode = useEditorStore((s) => s.mode);
  const { gl, scene } = useThree();

  useEffect(() => {
    const pmrem = new THREE.PMREMGenerator(gl);
    const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = envTex;
    pmrem.dispose();
    return () => {
      envTex.dispose();
    };
  }, [gl, scene]);

  useEffect(() => {
    const bgHex =
      mode === "planet"
        ? "#03060e"
        : mode === "highway"
          ? "#cfe2f5"
          : "#bdd6ec";
    scene.background = new THREE.Color(bgHex);
    scene.fog = null;
  }, [mode, scene]);

  return null;
}

/** Smoothly frames camera across topologies and 4,500m Island Biome Landmarks */
function TopologyCameraFramer({
  orbitRef,
}: {
  orbitRef: React.RefObject<OrbitControlsImpl | null>;
}) {
  const mode = useEditorStore((s) => s.mode);
  const tool = useEditorStore((s) => s.tool);
  const islandFocus = useEditorStore((s) => s.islandFocus);
  const focusNonce = useEditorStore((s) => s.focusNonce);
  const { camera, invalidate } = useThree();

  const prevModeRef = useRef<string>("");
  const prevNonceRef = useRef<number>(-1);
  const animActiveRef = useRef(false);
  const goalPosRef = useRef(new THREE.Vector3(2380, 1420, 2860));
  const goalTargetRef = useRef(new THREE.Vector3(-60, 125, -80));

  // Support optional ?focus=lake|oasis|desert|mountain|snow|overview deep-link on initial load
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const qFocus = params.get("focus") as IslandFocusId | null;
    if (qFocus && qFocus in ISLAND_CAMERA_PRESETS) {
      useEditorStore.getState().setIslandFocus(qFocus);
    }
  }, []);

  // Cancel scripted glide immediately when user manually drags/zooms OrbitControls
  useEffect(() => {
    const ctrl = orbitRef.current;
    if (!ctrl) return;
    const onStart = () => {
      animActiveRef.current = false;
    };
    ctrl.addEventListener("start", onStart);
    return () => {
      ctrl.removeEventListener("start", onStart);
    };
  }, [orbitRef]);

  useEffect(() => {
    if (tool === "play") {
      animActiveRef.current = false;
      return;
    }

    const modeChanged = prevModeRef.current !== mode;
    const focusChanged = prevNonceRef.current !== focusNonce;
    if (!modeChanged && !focusChanged) return;

    const isFirstMount = prevModeRef.current === "";
    prevModeRef.current = mode;
    prevNonceRef.current = focusNonce;

    if (mode === "island") {
      const preset = ISLAND_CAMERA_PRESETS[islandFocus] ?? ISLAND_CAMERA_PRESETS.overview;
      goalPosRef.current.set(...preset.pos);
      goalTargetRef.current.set(...preset.target);

      if (isFirstMount || modeChanged || IS_SOFTWARE_GL) {
        camera.position.copy(goalPosRef.current);
        orbitRef.current?.target.copy(goalTargetRef.current);
        orbitRef.current?.update();
        animActiveRef.current = false;
        invalidate();
      } else {
        animActiveRef.current = true;
        invalidate();
      }
      return;
    }

    animActiveRef.current = false;
    if (mode === "highway") {
      camera.position.set(44, 24, -46);
      orbitRef.current?.target.set(6, 12, 165);
    } else if (mode === "racetrack") {
      camera.position.set(255, 148, 275);
      orbitRef.current?.target.set(0, 10, 0);
    } else if (mode === "c12") {
      camera.position.set(-42, 74, 34);
      orbitRef.current?.target.set(-160, 12, -138);
    } else if (mode === "planet") {
      camera.position.set(-105, 72, 345);
      orbitRef.current?.target.set(0, 4, 16);
    }
    orbitRef.current?.update();
    invalidate();
  }, [mode, tool, islandFocus, focusNonce, camera, orbitRef, invalidate]);

  useFrame((_, dt) => {
    if (!animActiveRef.current || !orbitRef.current || tool === "play") return;
    easing.damp3(camera.position, goalPosRef.current, 0.15, dt);
    easing.damp3(orbitRef.current.target, goalTargetRef.current, 0.15, dt);
    orbitRef.current.update();
    invalidate();

    if (
      camera.position.distanceToSquared(goalPosRef.current) < 4.0 &&
      orbitRef.current.target.distanceToSquared(goalTargetRef.current) < 1.0
    ) {
      camera.position.copy(goalPosRef.current);
      orbitRef.current.target.copy(goalTargetRef.current);
      orbitRef.current.update();
      animActiveRef.current = false;
    }
  });

  return null;
}

function CustomGravityBridge() {
  const seed = useEditorStore((s) => s.seed);
  const mode = useEditorStore((s) => s.mode);
  const setGravityField = useCustomGravity((s) => s.setGravityField);

  const modeRef = useRef(mode);
  const specsRef = useRef<PlanetoidSpec[]>([]);
  const gravOut = useMemo(() => new THREE.Vector3(0, -9.81, 0), []);

  useEffect(() => {
    modeRef.current = mode;
    specsRef.current = mode === "planet" ? getPlanetoidSpecs(seed) : [];
  }, [mode, seed]);

  useEffect(() => {
    setGravityField((pos: THREE.Vector3) => {
      if (modeRef.current === "planet") {
        return evaluateMultiPlanetGravity(pos, specsRef.current, gravOut);
      }
      return gravOut.set(0, -9.81, 0);
    });
  }, [setGravityField, gravOut]);

  return null;
}

export function App() {
  useEffect(() => installKhrRuntimeApi(), []);
  useEffect(() => () => useEditorStore.getState().disposeImportedWorldAssets(), []);
  const netRef = usePartySync();
  const mode = useEditorStore((s) => s.mode);
  const tool = useEditorStore((s) => s.tool);
  const orbitRef = useRef<OrbitControlsImpl>(null);

  const [urbanActive, setUrbanActive] = useState(false);
  const [spawnPoint, setSpawnPoint] = useState<[number, number, number]>([680, 42, 420]);
  const [boatSpawn, setBoatSpawn] = useState<{
    pos: [number, number, number];
    rotY: number;
  } | null>(null);
  const [portalPose, setPortalPose] = useState<{
    pos: [number, number, number];
    rotY: number;
  } | null>(null);
  const [orbitEnabled, setOrbitEnabled] = useState(true);
  const [groundSampler, setGroundSampler] = useState<(x: number, z: number) => number>(() => () => 0);

  const handleSpawnReady = useCallback((sp: [number, number, number]) => {
    setSpawnPoint(sp);
  }, []);

  const handleBoatSpawnReady = useCallback(
    (pose: { pos: [number, number, number]; rotY: number } | null) => {
      setBoatSpawn(pose);
    },
    [],
  );

  const handlePortalPose = useCallback(
    (pose: { pos: [number, number, number]; rotY: number } | null) => {
      setPortalPose(pose);
    },
    [],
  );

  const handleGroundSamplerReady = useCallback((sampler: (x: number, z: number) => number) => {
    setGroundSampler(() => sampler);
  }, []);

  if (urbanActive) {
    return (
      <div className="relative w-full h-full overflow-hidden bg-[#0a0f14]">
        <Suspense
          fallback={
            <div className="w-full h-full grid place-items-center text-slate-300 font-mono text-xs">
              Loading live KHR urban mechanisms…
            </div>
          }
        >
          <UrbanMechanismsScene embedded />
        </Suspense>
        <GravitySwitch urbanActive onToggleUrban={setUrbanActive} />
      </div>
    );
  }

  return (
    <WorldProvider world={ecsWorld}>
      <div className="relative w-full h-full overflow-hidden bg-[#0b1320]">
        <Canvas
          frameloop={IS_SOFTWARE_GL ? "demand" : "always"}
          shadows={!IS_SOFTWARE_GL}
          dpr={IS_SOFTWARE_GL ? 1 : [1, 2]}
          style={{ width: "100%", height: "100%", touchAction: "none" }}
          gl={{
            antialias: !IS_SOFTWARE_GL,
            powerPreference: "high-performance",
            toneMapping: THREE.ACESFilmicToneMapping,
            toneMappingExposure: 1.05,
          }}
          camera={{ position: [2380, 1380, 2860], fov: 45, near: 1.0, far: 26000 }}
        >
          {IS_SOFTWARE_GL && <SoftwareFramePacer />}
          <SimulationClockBridge />
          <RuntimeProbe />
          <SceneAtmosphere />
          <AtmosphericSkyDome />
          <CustomGravityBridge />
          <TopologyCameraFramer orbitRef={orbitRef} />

          {/* Crisp Golden Cross-Sun Key Light + Cool Rayleigh Sky/Ground Hemisphere Fill */}
          <hemisphereLight args={["#cde5fa", "#463d31", 0.76]} />
          <directionalLight
            position={[
              SUN_DIRECTION.x * 2600,
              SUN_DIRECTION.y * 2600,
              SUN_DIRECTION.z * 2600,
            ]}
            intensity={1.58}
            color="#fff4de"
            castShadow={!IS_SOFTWARE_GL}
            shadow-mapSize={[2048, 2048]}
            shadow-camera-left={-1800}
            shadow-camera-right={1800}
            shadow-camera-top={1800}
            shadow-camera-bottom={-1800}
            shadow-camera-near={200}
            shadow-camera-far={6200}
            shadow-bias={-0.0005}
            shadow-normalBias={0.05}
          />

          {tool !== "play" && (
            <OrbitControls
              ref={orbitRef}
              makeDefault
              enabled={orbitEnabled}
              enableDamping={!IS_SOFTWARE_GL}
              dampingFactor={0.08}
              maxDistance={7200}
              minDistance={8}
              maxPolarAngle={mode === "planet" ? Math.PI : Math.PI * 0.49}
            />
          )}

          <PhysicsWorld gravity={[0, 0, 0]}>
            <Bvh firstHitOnly>
              {mode === "planet" ? (
                <PlanetSystem
                  onSpawnReady={handleSpawnReady}
                  onBoatSpawnReady={handleBoatSpawnReady}
                  onPortalPose={handlePortalPose}
                />
              ) : (
                <TerrainSystem
                  onSpawnReady={handleSpawnReady}
                  onBoatSpawnReady={handleBoatSpawnReady}
                  onPortalPose={handlePortalPose}
                  onGroundSamplerReady={handleGroundSamplerReady}
                  setOrbitEnabled={setOrbitEnabled}
                />
              )}

              <PlayerRig
                spawnPoint={spawnPoint}
                boatSpawn={boatSpawn}
                portalPose={portalPose}
                sampleGround={groundSampler}
                netRef={netRef}
              />
            </Bvh>
          </PhysicsWorld>
        </Canvas>

        <ControlDock />
        <WorldTouchControls />
        <GravitySwitch urbanActive={false} onToggleUrban={setUrbanActive} />
        <RecipePanel />
      </div>
    </WorldProvider>
  );
}
