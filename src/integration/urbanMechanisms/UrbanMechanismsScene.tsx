import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import "./styles.css";
import * as THREE from "three";
import { Canvas, type ThreeEvent } from "@react-three/fiber";
import { Bvh } from "@react-three/drei";
import { Ecctrl, type EcctrlHandle } from "@pinkaphant/ecctrl";
import { EcctrlCameraControls } from "@pinkaphant/ecctrl/camera";
import {
  CapsuleCollider,
  CuboidCollider,
  RigidBody,
  useAfterPhysicsStep,
  useBeforePhysicsStep,
  type RapierRigidBody,
} from "@react-three/rapier";
import {
  disposeKhrBundle,
  loadKhrGlb,
  type KhrAssetBundle,
} from "@khr3/core";
import {
  KhrAssembly,
  PhysicsWorld,
  type KhrAssemblyHandle,
} from "@khr3/core/react";
import { ElevatorController, type ElevatorSnapshot } from "../../core/elevatorController";
import {
  ESCALATOR_LENGTH_M,
  ESCALATOR_WIDTH_M,
  EscalatorController,
  escalatorSupportHeightAt,
  type EscalatorSnapshot,
} from "../../core/escalatorController";
import { DrawbridgeController, type DrawbridgeSnapshot } from "../../core/drawbridgeController";
import {
  applyElevatorCounterweight,
  EscalatorRiderAdapter,
  prepareUrbanMechanismBundle,
  resolveUrbanMechanismControl,
  type Vec3,
} from "./runtime";

const ELEVATOR_POSITION = [-8, 0, 0] as const;
const ESCALATOR_POSITION = [5, 0, -2] as const;
const ESCALATOR_ORIGIN = [5, 0.22, -6.5] as const;
const PLAYER_SPAWN = [-8.25, 0.75, 0.15] as const;
const ELEVATOR_LUGGAGE_SPAWN = [-7.65, 0.35, 0.15] as const;
const ESCALATOR_LUGGAGE_SPAWN = [5.35, 0.52, -6.15] as const;

const ASSET_URLS = {
  elevator: new URL("../../../../CubicWave/out_sand3d/c12_elevator_3x3.glb", import.meta.url).href,
  escalator: new URL("../../../../CubicWave/out_sand3d/c12_escalator_3x9.glb", import.meta.url).href,
  southLeaf: new URL("../../../../CubicWave/out_sand3d/c12_drawbridge_leaf_3x6.glb", import.meta.url).href,
  northLeaf: new URL("../../../../CubicWave/out_sand3d/c12_drawbridge_leaf_3x6.glb", import.meta.url).href,
  southLock: new URL("../../../../CubicWave/out_sand3d/c12_drawbridge_locking_rest.glb", import.meta.url).href,
  northLock: new URL("../../../../CubicWave/out_sand3d/c12_drawbridge_locking_rest.glb", import.meta.url).href,
  barrier: new URL("../../../../CubicWave/out_sand3d/c12_toll_lane_barrier_6m.glb", import.meta.url).href,
} as const;

type AssetName = keyof typeof ASSET_URLS;
type LoadedBundles = Record<AssetName, KhrAssetBundle>;

interface BodySnapshot {
  position: [number, number, number];
  velocity: [number, number, number];
  mass: number;
}

export interface UrbanMechanismsSnapshot {
  frames: number;
  player: BodySnapshot & { grounded: boolean };
  elevatorLuggage: BodySnapshot;
  escalatorLuggage: BodySnapshot;
  elevator: ElevatorSnapshot;
  escalator: EscalatorSnapshot;
  drawbridge: DrawbridgeSnapshot;
}

export interface UrbanMechanismsDebug {
  ready: boolean;
  snapshot: () => UrbanMechanismsSnapshot;
  control: (name: string) => boolean;
  placePlayer: (position: Vec3) => void;
  placeElevatorLuggage: (position: Vec3) => void;
  placeEscalatorLuggage: (position: Vec3) => void;
}

declare global {
  interface Window {
    __URBAN_MECHANISMS__?: UrbanMechanismsDebug;
  }
}

function bodySnapshot(body: RapierRigidBody | null): BodySnapshot {
  if (!body) return { position: [NaN, NaN, NaN], velocity: [NaN, NaN, NaN], mass: NaN };
  const position = body.translation();
  const velocity = body.linvel();
  return {
    position: [position.x, position.y, position.z],
    velocity: [velocity.x, velocity.y, velocity.z],
    mass: body.mass(),
  };
}

function Platform({ position, size }: { position: Vec3; size: Vec3 }) {
  return (
    <RigidBody type="fixed" colliders={false} position={[...position]}>
      <CuboidCollider args={[size[0] / 2, size[1] / 2, size[2] / 2]} friction={0.9} />
      <mesh receiveShadow>
        <boxGeometry args={[...size]} />
        <meshStandardMaterial color="#46535a" roughness={0.88} />
      </mesh>
    </RigidBody>
  );
}

function MechanismWorld({
  bundles,
  onTelemetry,
}: {
  bundles: LoadedBundles;
  onTelemetry: (snapshot: UrbanMechanismsSnapshot) => void;
}) {
  const elevatorRef = useRef<KhrAssemblyHandle>(null);
  const escalatorRef = useRef<KhrAssemblyHandle>(null);
  const southLeafRef = useRef<KhrAssemblyHandle>(null);
  const northLeafRef = useRef<KhrAssemblyHandle>(null);
  const southLockRef = useRef<KhrAssemblyHandle>(null);
  const northLockRef = useRef<KhrAssemblyHandle>(null);
  const barrierRef = useRef<KhrAssemblyHandle>(null);
  const playerRef = useRef<EcctrlHandle>(null);
  const elevatorLuggageRef = useRef<RapierRigidBody>(null);
  const escalatorLuggageRef = useRef<RapierRigidBody>(null);
  const elevatorControllerRef = useRef<ElevatorController | null>(null);
  const drawbridgeControllerRef = useRef<DrawbridgeController | null>(null);
  const escalatorController = useMemo(() => new EscalatorController({
    speedMps: 0.75,
    maxRiderStepM: 0.05,
    direction: "stopped",
  }), []);
  const escalatorAdaptersRef = useRef<{
    player: EscalatorRiderAdapter;
    luggage: EscalatorRiderAdapter;
  } | null>(null);
  const framesRef = useRef(0);
  const lastTelemetryRef = useRef(0);
  const resetCounterweightRef = useRef<(() => void) | null>(null);
  const telemetryCallbackRef = useRef(onTelemetry);
  telemetryCallbackRef.current = onTelemetry;

  const handleControl = useCallback((name: string): boolean => {
    const control = resolveUrbanMechanismControl(name);
    if (!control) return false;
    if (control.mechanism === "elevator") {
      const controller = elevatorControllerRef.current;
      if (!controller) return false;
      return control.action === "call" ? controller.call(control.floor) : controller.selectFloor(control.floor);
    }
    if (control.mechanism === "escalator") {
      escalatorController.setDirection(control.direction);
      return true;
    }
    const controller = drawbridgeControllerRef.current;
    if (!controller) return false;
    controller.toggle();
    return true;
  }, [escalatorController]);

  const handleMeshClick = useCallback((event: ThreeEvent<MouseEvent>) => {
    let object: THREE.Object3D | null = event.object;
    while (object) {
      if (resolveUrbanMechanismControl(object.name)) {
        event.stopPropagation();
        handleControl(object.name);
        return;
      }
      object = object.parent;
    }
  }, [handleControl]);

  const readSnapshot = useCallback((): UrbanMechanismsSnapshot => {
    const elevator = elevatorControllerRef.current;
    const drawbridge = drawbridgeControllerRef.current;
    if (!elevator || !drawbridge) throw new Error("Urban mechanism controllers are not ready");
    return {
      frames: framesRef.current,
      player: {
        ...bodySnapshot(playerRef.current?.body ?? null),
        grounded: playerRef.current?.isOnGround ?? false,
      },
      elevatorLuggage: bodySnapshot(elevatorLuggageRef.current),
      escalatorLuggage: bodySnapshot(escalatorLuggageRef.current),
      elevator: elevator.snapshot(),
      escalator: escalatorController.snapshot(),
      drawbridge: drawbridge.getSnapshot(),
    };
  }, [escalatorController]);

  useEffect(() => {
    const debug: UrbanMechanismsDebug = {
      ready: false,
      snapshot: readSnapshot,
      control: handleControl,
      placePlayer: (position) => {
        const body = playerRef.current?.body;
        if (!body) return;
        body.setTranslation({ x: position[0], y: position[1], z: position[2] }, true);
        body.setLinvel({ x: 0, y: 0, z: 0 }, true);
        body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      },
      placeElevatorLuggage: (position) => {
        const body = elevatorLuggageRef.current;
        if (!body) return;
        body.setTranslation({ x: position[0], y: position[1], z: position[2] }, true);
        body.setLinvel({ x: 0, y: 0, z: 0 }, true);
        body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      },
      placeEscalatorLuggage: (position) => {
        const body = escalatorLuggageRef.current;
        if (!body) return;
        body.setTranslation({ x: position[0], y: position[1], z: position[2] }, true);
        body.setLinvel({ x: 0, y: 0, z: 0 }, true);
        body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      },
    };
    window.__URBAN_MECHANISMS__ = debug;
    return () => {
      try {
        resetCounterweightRef.current?.();
      } catch {
        // Rapier world may already be torn down on scene unmount.
      }
      resetCounterweightRef.current = null;
      elevatorControllerRef.current = null;
      drawbridgeControllerRef.current = null;
      escalatorAdaptersRef.current = null;
      if (window.__URBAN_MECHANISMS__ === debug) delete window.__URBAN_MECHANISMS__;
    };
  }, [handleControl, readSnapshot]);

  useBeforePhysicsStep((world) => {
    const dt = world.timestep;
    if (!(dt > 0)) return;
    const elevatorHandle = elevatorRef.current;
    if (!elevatorControllerRef.current && elevatorHandle) {
      const required = [
        "elevator_lift",
        "lift_cab_door_left_slide",
        "lift_cab_door_right_slide",
        ...[0, 1, 2].flatMap((floor) => [
          `landing_${floor}_door_left_slide`,
          `landing_${floor}_door_right_slide`,
        ]),
      ];
      if (required.every((name) => elevatorHandle.jointNames.includes(name))) {
        elevatorControllerRef.current = new ElevatorController(
          (name) => elevatorHandle.getJointRuntime(name),
          { dwellSec: 2 },
        );
      }
    }

    if (!drawbridgeControllerRef.current && southLeafRef.current && northLeafRef.current
      && southLockRef.current && northLockRef.current && barrierRef.current) {
      const southLeaf = southLeafRef.current.getJointRuntime("drawbridge_leaf_hinge");
      const northLeaf = northLeafRef.current.getJointRuntime("drawbridge_leaf_hinge");
      const southLock = southLockRef.current.getJointRuntime("drawbridge_lock_bolt");
      const northLock = northLockRef.current.getJointRuntime("drawbridge_lock_bolt");
      const laneBarrier = barrierRef.current.getJointRuntime("toll_barrier_hinge");
      if (southLeaf && northLeaf && southLock && northLock && laneBarrier) {
        drawbridgeControllerRef.current = new DrawbridgeController({
          leaves: {
            south: { joint: southLeaf, openTargetRad: Math.PI * 75 / 180, lock: southLock },
            north: { joint: northLeaf, openTargetRad: Math.PI * 75 / 180, lock: northLock },
          },
          laneBarrier,
          lockStableTimeS: 0.1,
        });
      }
    }

    const liftBody = elevatorHandle?.getBody("elevator_lift");
    if (liftBody) resetCounterweightRef.current = applyElevatorCounterweight(liftBody, bundles.elevator);
    elevatorControllerRef.current?.update(dt);
    drawbridgeControllerRef.current?.update(dt);
    escalatorController.update(dt);

    const playerBody = playerRef.current?.body;
    const playerCollider = playerRef.current?.collider;
    if (playerCollider && Math.abs(playerCollider.mass() - 75) > 1e-6) playerCollider.setMass(75);
    const luggageBody = escalatorLuggageRef.current;
    if (playerBody && luggageBody && !escalatorAdaptersRef.current) {
      escalatorAdaptersRef.current = {
        player: new EscalatorRiderAdapter(escalatorController, playerBody, {
          id: "player",
          origin: ESCALATOR_ORIGIN,
          footOffsetM: 0.7,
        }),
        luggage: new EscalatorRiderAdapter(escalatorController, luggageBody, {
          id: "luggage",
          origin: ESCALATOR_ORIGIN,
          footOffsetM: 0.3,
        }),
      };
    }

    const adapters = escalatorAdaptersRef.current;
    if (adapters && playerBody && luggageBody) {
      for (const [id, adapter, body, footOffset] of [
        ["player", adapters.player, playerBody, 0.7],
        ["luggage", adapters.luggage, luggageBody, 0.3],
      ] as const) {
        const translation = body.translation();
        const local = [
          translation.x - ESCALATOR_ORIGIN[0],
          translation.y - footOffset - ESCALATOR_ORIGIN[1],
          translation.z - ESCALATOR_ORIGIN[2],
        ] as const;
        let rider = escalatorController.rider(id);
        if (!rider && Math.abs(local[0]) <= ESCALATOR_WIDTH_M / 2
          && local[2] >= 0 && local[2] <= ESCALATOR_LENGTH_M
          && Math.abs(local[1] - escalatorSupportHeightAt(local[2])) <= 0.35) {
          adapter.attach();
          rider = escalatorController.rider(id);
        }
        if (rider && ((rider.atUpperEnd && escalatorController.snapshot().direction === "up")
          || (rider.atLowerEnd && escalatorController.snapshot().direction === "down"))) {
          adapter.detach();
        } else {
          adapter.update(dt);
        }
      }
    }

    const debug = window.__URBAN_MECHANISMS__;
    if (debug) debug.ready = Boolean(
      elevatorControllerRef.current && drawbridgeControllerRef.current
      && playerRef.current?.body && elevatorLuggageRef.current && escalatorLuggageRef.current,
    );
  });

  useAfterPhysicsStep(() => {
    framesRef.current += 1;
    const now = performance.now();
    if (now - lastTelemetryRef.current >= 100 && elevatorControllerRef.current && drawbridgeControllerRef.current) {
      lastTelemetryRef.current = now;
      telemetryCallbackRef.current(readSnapshot());
    }
  });

  const treads = useMemo(() => {
    const result: THREE.Object3D[] = [];
    bundles.escalator.scene.traverse((object) => {
      if (/^escalator_step_\d\d$/.test(object.name)) result.push(object);
    });
    return result.sort((a, b) => a.name.localeCompare(b.name));
  }, [bundles.escalator]);

  useEffect(() => {
    escalatorController.setStepVisuals(treads);
    return () => escalatorController.setStepVisuals([]);
  }, [escalatorController, treads]);

  return (
    <>
      <color attach="background" args={["#9aabb4"]} />
      <hemisphereLight args={["#e8f3f5", "#39464a", 2.2]} />
      <directionalLight position={[-12, 24, 8]} intensity={3.1} color="#fff1d8" castShadow />
      <EcctrlCameraControls minDistance={3} maxDistance={35} maxPolarAngle={Math.PI * 0.49} smoothTime={0.08} />

      <RigidBody type="fixed" colliders={false} position={[0, -0.15, 5]}>
        <CuboidCollider args={[25, 0.15, 30]} friction={0.9} />
        <mesh receiveShadow>
          <boxGeometry args={[50, 0.3, 60]} />
          <meshStandardMaterial color="#7f8b86" roughness={0.96} />
        </mesh>
      </RigidBody>
      <Platform position={[-8, 3, 3.05]} size={[3, 0.1, 3]} />
      <Platform position={[-8, 6, 3.05]} size={[3, 0.1, 3]} />
      <Platform position={[5, 0.17, -7.75]} size={[3, 0.1, 2.5]} />
      <Platform position={[5, 3.17, 3.75]} size={[3, 0.1, 2.5]} />

      <KhrAssembly ref={elevatorRef} bundle={bundles.elevator} position={[...ELEVATOR_POSITION]} fixedRoot onClick={handleMeshClick} />
      <KhrAssembly ref={escalatorRef} bundle={bundles.escalator} position={[...ESCALATOR_POSITION]} fixedRoot onClick={handleMeshClick} />
      <KhrAssembly ref={southLeafRef} bundle={bundles.southLeaf} position={[-3, 0, 12]} fixedRoot />
      <KhrAssembly ref={northLeafRef} bundle={bundles.northLeaf} position={[3, 0, 12]} rotation={[0, Math.PI, 0]} fixedRoot />
      <KhrAssembly ref={southLockRef} bundle={bundles.southLock} position={[-3, 0, 16]} fixedRoot />
      <KhrAssembly ref={northLockRef} bundle={bundles.northLock} position={[3, 0, 16]} rotation={[0, Math.PI, 0]} fixedRoot />
      <KhrAssembly ref={barrierRef} bundle={bundles.barrier} position={[0, 0, 8]} fixedRoot />

      <mesh name="drawbridge_toggle" position={[6, 0.8, 9]} onClick={handleMeshClick} castShadow>
        <boxGeometry args={[0.35, 1.6, 0.35]} />
        <meshStandardMaterial color="#d7a83e" emissive="#704800" emissiveIntensity={0.4} />
      </mesh>

      <Ecctrl
        ref={playerRef}
        position={[...PLAYER_SPAWN]}
        capsuleHalfHeight={0.4}
        capsuleRadius={0.3}
        maxWalkVel={4.2}
        maxRunVel={7}
        jumpVel={6}
        enableToggleRun={false}
        groundDetection="shapeCast"
        slopeMaxAngle={Math.PI / 2.3}
        followPlatform
      >
        <mesh castShadow>
          <capsuleGeometry args={[0.3, 0.8, 8, 16]} />
          <meshStandardMaterial color="#d9eee9" roughness={0.55} />
        </mesh>
      </Ecctrl>

      <RigidBody ref={elevatorLuggageRef} colliders={false} position={[...ELEVATOR_LUGGAGE_SPAWN]} lockRotations ccd canSleep={false}>
        <CapsuleCollider args={[0.05, 0.25]} mass={25} friction={0.85} restitution={0} />
        <mesh castShadow>
          <boxGeometry args={[0.42, 0.5, 0.3]} />
          <meshStandardMaterial color="#d99a42" roughness={0.65} />
        </mesh>
      </RigidBody>
      <RigidBody ref={escalatorLuggageRef} colliders={false} position={[...ESCALATOR_LUGGAGE_SPAWN]} lockRotations ccd canSleep={false}>
        <CapsuleCollider args={[0.05, 0.25]} mass={25} friction={0.85} restitution={0} />
        <mesh castShadow>
          <boxGeometry args={[0.42, 0.5, 0.3]} />
          <meshStandardMaterial color="#ba7042" roughness={0.65} />
        </mesh>
      </RigidBody>
    </>
  );
}

export function UrbanMechanismsScene({ embedded = false }: { embedded?: boolean } = {}) {
  const [bundles, setBundles] = useState<LoadedBundles | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [telemetry, setTelemetry] = useState<UrbanMechanismsSnapshot | null>(null);
  const onTelemetry = useCallback((snapshot: UrbanMechanismsSnapshot) => setTelemetry(snapshot), []);

  useEffect(() => {
    let active = true;
    const loaded: KhrAssetBundle[] = [];
    const load = async () => {
      try {
        const entries = await Promise.all(Object.entries(ASSET_URLS).map(async ([name, url]) => {
          const response = await fetch(url);
          if (!response.ok) throw new Error(`${name}: HTTP ${response.status} loading ${url}`);
          const bundle = await loadKhrGlb(new Uint8Array(await response.arrayBuffer()));
          loaded.push(bundle);
          prepareUrbanMechanismBundle(bundle);
          return [name, bundle] as const;
        }));
        if (!active) {
          for (const bundle of loaded) disposeKhrBundle(bundle);
          return;
        }
        setBundles(Object.fromEntries(entries) as LoadedBundles);
      } catch (cause) {
        for (const bundle of loaded) disposeKhrBundle(bundle);
        if (active) setError(cause instanceof Error ? cause.message : String(cause));
      }
    };
    void load();
    return () => {
      active = false;
      for (const bundle of loaded) disposeKhrBundle(bundle);
    };
  }, []);

  const control = useCallback((name: string) => {
    window.__URBAN_MECHANISMS__?.control(name);
  }, []);

  return (
    <main className={embedded ? "urban-scene urban-scene--embedded" : "urban-scene"}>
      {bundles && (
        <div className="urban-canvas">
          <Canvas
            shadows
            dpr={[1, 1.5]}
            camera={{ position: [-17, 11, 18], fov: 48, near: 0.05, far: 180 }}
            gl={{ antialias: true, powerPreference: "high-performance" }}
          >
            <PhysicsWorld gravity={[0, -9.81, 0]} maxDelta={1 / 60}>
              <Bvh firstHitOnly>
                <MechanismWorld bundles={bundles} onTelemetry={onTelemetry} />
              </Bvh>
            </PhysicsWorld>
          </Canvas>
        </div>
      )}

      {!bundles && !error && (
        <div className="urban-status" role="status">
          <strong>Loading live KHR mechanisms</strong>
          <span>Seven GLB instances · Rapier joints · Ecctrl</span>
        </div>
      )}
      {error && (
        <div className="urban-status urban-error" role="alert">
          <strong>Mechanism scene failed to load</strong>
          <span>{error}</span>
        </div>
      )}

      <section className="urban-hud" aria-label="Urban mechanism controls">
        <p className="urban-eyebrow">CubicWave · C12 live integration</p>
        <h1>Urban mechanisms</h1>
        <p className="urban-subtitle">Real KHR bodies and limits. Motion is solved by Rapier, including the character and luggage.</p>

        <div className="urban-section">
          <h2>Three-storey elevator</h2>
          <p className="urban-readout">
            {telemetry ? `${telemetry.elevator.phase} · floor ${telemetry.elevator.currentFloor ?? "—"} · ${telemetry.elevator.liftCoordinate.toFixed(3)} m` : "Waiting for joints…"}
          </p>
          <div className="urban-buttons">
            {[0, 1, 2].map((floor) => <button key={`call-${floor}`} type="button" onClick={() => control(`call_floor_${floor}`)}>Call {floor}</button>)}
            {[0, 1, 2].map((floor) => <button key={`cab-${floor}`} type="button" onClick={() => control(`cab_floor_${floor}`)}>Cab {floor}</button>)}
          </div>
        </div>

        <div className="urban-section">
          <h2>Escalator</h2>
          <p className="urban-readout">
            {telemetry ? `${telemetry.escalator.direction} · ${telemetry.escalator.riders.length} supported rider${telemetry.escalator.riders.length === 1 ? "" : "s"}` : "Waiting for support…"}
          </p>
          <div className="urban-buttons two">
            <button type="button" onClick={() => control("escalator_direction_up")}>Direction up</button>
            <button type="button" onClick={() => control("escalator_direction_down")}>Direction down</button>
          </div>
        </div>

        <div className="urban-section">
          <h2>Drawbridge</h2>
          <p className={`urban-readout ${telemetry?.drawbridge.trafficBlocked === false ? "urban-safe" : "urban-blocked"}`}>
            {telemetry ? `${telemetry.drawbridge.state} · ${telemetry.drawbridge.trafficBlocked ? "traffic blocked" : "deck traversable"}` : "Waiting for interlocks…"}
          </p>
          <div className="urban-buttons two">
            <button type="button" onClick={() => control("drawbridge_toggle")}>Toggle bridge</button>
            <button type="button" onClick={() => control("call_floor_0")}>Return lift</button>
          </div>
        </div>
      </section>
      <div className="urban-help">WASD move · Space jump · Drag to orbit · Click physical controls</div>
    </main>
  );
}
