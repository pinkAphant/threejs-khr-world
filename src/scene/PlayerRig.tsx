import React, { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { useFrame, useThree } from "@react-three/fiber";
import { easing } from "maath";
import { useRapier, type RapierRigidBody } from "@react-three/rapier";
import { ColliderDesc, RigidBodyDesc } from "@dimforge/rapier3d-compat";
import { Ecctrl, type EcctrlHandle } from "@pinkaphant/ecctrl";
import { useButtonStore, useJoystickStore } from "@pinkaphant/ecctrl/input";
import type { EcctrlVehicleHandle, VehicleInput } from "@pinkaphant/ecctrl/vehicle";
import {
  EcctrlCameraControls,
  type EcctrlCameraControlsHandle,
} from "@pinkaphant/ecctrl/camera";
import { useCustomGravity } from "@pinkaphant/ecctrl/gravity";
import {
  cloneKhrBundle,
  closedTargetForLimits,
  disposeKhrBundle,
  isJointOpen,
  openTargetForLimits,
  type KhrAssetBundle,
  type KhrDroneConfig,
} from "@khr3/core";
import { KhrVehicle, type KhrVehicleJointsHandle } from "@khr3/core/vehicle";
import { useQuery } from "koota/react";
import type { Entity } from "koota";
import { CHUNK_SIZE, LAKE_WATER_LEVEL, OASIS_WATER_LEVEL, WATER_LEVEL } from "../core/kolmogorov";
import {
  acquireMathCarInstance,
  buildExplorerSuitGroup,
  buildParametricSpeedboatGroup,
} from "../core/mathCar";
import { acquireWorldVtolInstance } from "../core/worldAssetLoader";
import { getPlanetoidSpecs, samplePlanetoidSurfaceRadius } from "../core/planetoids";
import { evaluateInlandSurface, evaluateOceanSurface, stepWatercraftHydrodynamics, watercraftTelemetrySink, type WaveSample } from "../core/water";
import { FIXED_SIMULATION_DT, worldSimulationClock } from "../core/simulationClock";
import { SPEEDBOAT_HULL_CONTRACT, SPEEDBOAT_HULL_PRINCIPAL_INERTIA } from "../core/boatHull";
import {
  PeerMeta,
  PeerPose,
  PeerTag,
  useEditorStore,
  vehicleTelemetrySink,
} from "../ecs/world";
import { sceneAssetForEntity, isVehicleEntity, useSceneStore } from "../core/sceneStore";
import type { PartySyncHandle } from "../net/usePartySync";

function ExplorerAvatarMesh({ suitColor }: { suitColor: string }) {
  const asset = useMemo(() => buildExplorerSuitGroup(suitColor), [suitColor]);
  useEffect(() => () => asset.dispose(), [asset]);
  return <primitive object={asset.group} />;
}

function SpeedboatHullMesh() {
  const asset = useMemo(() => buildParametricSpeedboatGroup(), []);
  useEffect(() => () => asset.dispose(), [asset]);
  return <primitive object={asset.group} />;
}

function PhysicalSpeedboat({
  position,
  rotY,
  onBody,
}: {
  position: [number, number, number];
  rotY: number;
  onBody: (body: RapierRigidBody | null) => void;
}) {
  const { world } = useRapier();
  const groupRef = useRef<THREE.Group>(null);
  const bodyRef = useRef<RapierRigidBody | null>(null);

  useEffect(() => {
    const rotation = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), rotY);
    const desc = RigidBodyDesc.dynamic()
      .setTranslation(...position)
      .setRotation({ x: rotation.x, y: rotation.y, z: rotation.z, w: rotation.w })
      .setCanSleep(false)
      .setAdditionalMassProperties(
        SPEEDBOAT_HULL_CONTRACT.massKg,
        { x: 0, y: SPEEDBOAT_HULL_CONTRACT.colliderOffset[1], z: 0 },
        { x: SPEEDBOAT_HULL_PRINCIPAL_INERTIA[0], y: SPEEDBOAT_HULL_PRINCIPAL_INERTIA[1], z: SPEEDBOAT_HULL_PRINCIPAL_INERTIA[2] },
        { x: 0, y: 0, z: 0, w: 1 },
      );
    const body = world.createRigidBody(desc);
    const [hx, hy, hz] = SPEEDBOAT_HULL_CONTRACT.colliderHalfExtents;
    const [ox, oy, oz] = SPEEDBOAT_HULL_CONTRACT.colliderOffset;
    const collider = ColliderDesc.cuboid(hx, hy, hz).setTranslation(ox, oy, oz).setDensity(0).setFriction(0.25);
    world.createCollider(collider, body);
    body.recomputeMassPropertiesFromColliders();
    bodyRef.current = body;
    onBody(body);
    return () => {
      onBody(null);
      bodyRef.current = null;
      if (body.isValid()) world.removeRigidBody(body);
    };
  }, [world]);

  useFrame(() => {
    const body = bodyRef.current;
    const group = groupRef.current;
    if (!body || !group || !body.isValid()) return;
    const t = body.translation();
    const r = body.rotation();
    group.position.set(t.x, t.y, t.z);
    group.quaternion.set(r.x, r.y, r.z, r.w);
  });

  return (
    <group ref={groupRef} position={position} rotation={[0, rotY, 0]}>
      <SpeedboatHullMesh />
    </group>
  );
}

function MountedMathCar({
  position,
  vehicleRef,
  jointsRef,
  brakeMatRef,
  reverseMatRef,
}: {
  position: [number, number, number];
  vehicleRef: React.RefObject<EcctrlVehicleHandle | null>;
  jointsRef: React.RefObject<KhrVehicleJointsHandle | null>;
  brakeMatRef: React.MutableRefObject<THREE.MeshStandardMaterial | null>;
  reverseMatRef: React.MutableRefObject<THREE.MeshStandardMaterial | null>;
}) {
  const instance = useMemo(() => acquireMathCarInstance(), []);

  useEffect(() => {
    brakeMatRef.current = instance.brakeMat;
    reverseMatRef.current = instance.reverseMat;
    return () => {
      brakeMatRef.current = null;
      reverseMatRef.current = null;
      instance.dispose();
    };
  }, [instance, brakeMatRef, reverseMatRef]);

  return (
    <KhrVehicle
      ref={vehicleRef}
      jointsRef={jointsRef}
      bundle={instance.bundle}
      position={position}
      enableCustomGravity
      gravityDirLerpSpeed={8}
      canSleep={false}
    />
  );
}

function MountedWorldVtol({
  position,
  vehicleRef,
  jointsRef,
}: {
  position: [number, number, number];
  vehicleRef: React.RefObject<EcctrlVehicleHandle | null>;
  jointsRef: React.RefObject<KhrVehicleJointsHandle | null>;
}) {
  const instance = useMemo(() => acquireWorldVtolInstance(), []);
  useEffect(() => () => instance.dispose(), [instance]);

  return (
    <KhrVehicle
      ref={vehicleRef}
      jointsRef={jointsRef}
      bundle={instance.bundle}
      position={position}
      enableCustomGravity
      gravityDirLerpSpeed={8}
      canSleep={false}
    />
  );
}

function MountedCustomKhrVehicle({
  sourceBundle,
  position,
  rotation,
  vehicleRef,
  jointsRef,
}: {
  sourceBundle: KhrAssetBundle;
  position: [number, number, number];
  rotation: [number, number, number];
  vehicleRef?: React.RefObject<EcctrlVehicleHandle | null>;
  jointsRef?: React.RefObject<KhrVehicleJointsHandle | null>;
}) {
  const cloned = useMemo(() => cloneKhrBundle(sourceBundle), [sourceBundle]);
  useEffect(() => () => disposeKhrBundle(cloned), [cloned]);

  return (
    <KhrVehicle
      ref={vehicleRef}
      jointsRef={jointsRef}
      bundle={cloned}
      position={position}
      rotation={rotation}
      enableCustomGravity
      gravityDirLerpSpeed={8}
      canSleep={false}
    />
  );
}

function RemotePeerAvatar({ entity }: { entity: Entity }) {
  const groupRef = useRef<THREE.Group>(null);
  const meta = entity.get(PeerMeta);

  useFrame((_, dt) => {
    const pose = entity.get(PeerPose);
    if (!pose || !groupRef.current) return;
    easing.damp(pose, "x", pose.tx, 0.07, dt);
    easing.damp(pose, "y", pose.ty, 0.07, dt);
    easing.damp(pose, "z", pose.tz, 0.07, dt);
    easing.dampAngle(pose, "ry", pose.try, 0.07, dt);
    groupRef.current.position.set(pose.x, pose.y, pose.z);
    groupRef.current.rotation.y = pose.ry;
  });

  return (
    <group ref={groupRef}>
      <ExplorerAvatarMesh suitColor={meta?.color ?? "#f59e0b"} />
    </group>
  );
}

interface PlayerRigProps {
  spawnPoint: [number, number, number];
  boatSpawn: { pos: [number, number, number]; rotY: number } | null;
  portalPose: { pos: [number, number, number]; rotY: number } | null;
  sampleGround: (x: number, z: number) => number;
  netRef: React.RefObject<PartySyncHandle>;
}

const _camTarget = new THREE.Vector3();
const _camPos = new THREE.Vector3();
const _camTangentZ = new THREE.Vector3();
const _camTangentX = new THREE.Vector3();
const _refForward = new THREE.Vector3(0, 0, 1);
const _refRight = new THREE.Vector3(1, 0, 0);
const _smoothedUp = new THREE.Vector3(0, 1, 0);
const _worldUp = new THREE.Vector3(0, 1, 0);
const _uprightQuat = new THREE.Quaternion();
const _boatPosVec = new THREE.Vector3();
const _velVec = new THREE.Vector3();

interface RigKeys {
  forward: boolean;
  backward: boolean;
  leftward: boolean;
  rightward: boolean;
  yawLeft: boolean;
  yawRight: boolean;
  descend: boolean;
  run: boolean;
  jump: boolean;
}

function buildUniversalKhrVehicleInput(
  k: RigKeys,
  bundle: KhrAssetBundle,
  grounded: boolean,
): VehicleInput {
  const hasWheels = bundle.wheels.length > 0;
  const hasProps = bundle.propellers.length > 0;
  const flightMode: NonNullable<KhrDroneConfig["controlMode"]> | null = hasProps
    ? (bundle.flightTune?.controlMode ?? bundle.droneTune?.controlMode ?? "VELOCITY")
    : null;

  if (!hasProps) {
    return {
      forward: k.forward,
      backward: k.backward,
      steerLeft: k.leftward,
      steerRight: k.rightward,
      brake: k.jump || k.descend,
    };
  }

  if (flightMode === "6DOF") {
    return {
      forward: k.forward,
      backward: k.backward,
      rollLeft: k.leftward,
      rollRight: k.rightward,
      throttleUp: k.jump || k.run,
      throttleDown: k.descend && !k.forward && !k.backward,
      brake: k.descend && !k.jump && !k.forward && !k.backward && !k.leftward && !k.rightward,
      yawLeft: k.yawLeft,
      yawRight: k.yawRight,
    };
  }

  if (flightMode === "FLIGHT") {
    return {
      forward: grounded && (k.jump || k.run),
      backward: false,
      steerLeft: grounded && (k.yawLeft || k.leftward),
      steerRight: grounded && (k.yawRight || k.rightward),
      brake: grounded && k.descend,
      throttleUp: k.jump || k.run,
      throttleDown: k.descend,
      yawLeft: k.yawLeft,
      yawRight: k.yawRight,
      pitchBackward: k.backward,
      pitchForward: k.forward,
      rollLeft: !grounded && k.leftward,
      rollRight: !grounded && k.rightward,
    };
  }

  // Hybrid car+VTOL or pure VTOL (`VELOCITY` / `POSITION`):
  const airborne = !hasWheels || !grounded;
  return {
    forward: (!airborne && k.forward) || (airborne && k.forward),
    backward: !airborne && k.backward,
    steerLeft: !airborne && k.leftward,
    steerRight: !airborne && k.rightward,
    brake: !airborne && k.descend,
    throttleUp: k.jump || k.run,
    throttleDown: airborne && k.descend,
    yawLeft: k.yawLeft,
    yawRight: k.yawRight,
    pitchForward: airborne && k.forward,
    pitchBackward: airborne && k.backward,
    rollLeft: airborne && k.leftward,
    rollRight: airborne && k.rightward,
  };
}

export function PlayerRig({ spawnPoint, boatSpawn, portalPose, sampleGround, netRef }: PlayerRigProps) {
  const seed = useEditorStore((s) => s.seed);
  const tool = useEditorStore((s) => s.tool);
  const mode = useEditorStore((s) => s.mode);
  const driveMode = useEditorStore((s) => s.driveMode);
  const customVehicleAsset = useEditorStore((s) => s.customVehicleAsset);
  const scene = useSceneStore((s) => s.scene);
  const sceneAssets = useSceneStore((s) => s.assets);
  const selectedVehicleEntityId = useSceneStore((s) => s.selectedVehicleEntityId);
  const selectedVehicleEntity = scene.entities.find((entity) => entity.id === selectedVehicleEntityId);
  const selectedVehicleAssetKey = selectedVehicleEntity ? sceneAssetForEntity(scene, selectedVehicleEntity) : null;
  const selectedSceneVehicleAsset = selectedVehicleAssetKey ? sceneAssets[selectedVehicleAssetKey] : undefined;
  const activeCustomVehicleBundle = customVehicleAsset?.bundle ?? selectedSceneVehicleAsset?.bundle;
  const cycleDriveMode = useEditorStore((s) => s.cycleDriveMode);
  const setMode = useEditorStore((s) => s.setMode);
  const setActiveChunkZ = useEditorStore((s) => s.setActiveChunkZ);

  const [localSpawn, setLocalSpawn] = useState<[number, number, number]>(spawnPoint);
  const lastActivePosRef = useRef<THREE.Vector3>(new THREE.Vector3(...spawnPoint));
  const lastActiveUpRef = useRef<THREE.Vector3>(new THREE.Vector3(0, 1, 0));
  const portalCooldownRef = useRef(0);

  const peers = useQuery(PeerTag, PeerMeta, PeerPose);
  const ecctrlRef = useRef<EcctrlHandle>(null);
  const joystickRef = useRef({ x: 0, y: 0 });
  const vehicleRef = useRef<EcctrlVehicleHandle>(null);
  const jointsRef = useRef<KhrVehicleJointsHandle>(null);
  const brakeMatRef = useRef<THREE.MeshStandardMaterial | null>(null);
  const reverseMatRef = useRef<THREE.MeshStandardMaterial | null>(null);
  const boatBodyRef = useRef<RapierRigidBody>(null);
  const camCtrlRef = useRef<EcctrlCameraControlsHandle>(null);
  const lastNetSendRef = useRef(0);
  const initializedCamRef = useRef(false);
  const lastBoatDebugRef = useRef(0);

  const lastSpeedIntRef = useRef(-1);
  const lastGearStrRef = useRef("");
  const lastRpmIntRef = useRef(-1);
  const lastSlipIntRef = useRef(-1);
  const lastVehicleDebugRef = useRef(0);
  const doorsOpenRef = useRef(false);
  const hoodOpenRef = useRef(false);

  const { camera, invalidate } = useThree();

  const planetOceanSpec = useMemo(() => {
    if (mode !== "planet") return null;
    const p = getPlanetoidSpecs(seed)[0];
    return {
      kind: "spherical" as const,
      center: p.center.clone(),
      radiusM: p.oceanRadiusM,
      densityKgM3: 1025,
      bedAltitudeAt: (unit: THREE.Vector3) => samplePlanetoidSurfaceRadius(seed, p, unit) - p.oceanRadiusM,
    };
  }, [mode, seed]);

  const toggleCarDoors = useMemo(
    () => () => {
      const j = jointsRef.current;
      if (!j) return;
      const nextOpen = !doorsOpenRef.current;
      doorsOpenRef.current = nextOpen;
      if (driveMode === "car") {
        j.setJointTarget("door_fl", nextOpen ? -1.04 : 0);
        j.setJointTarget("door_fr", nextOpen ? 1.04 : 0);
      } else {
        for (const name of j.jointNames) {
          const rt = j.getJointRuntime(name);
          if (!rt || rt.detached || !rt.limits) continue;
          j.setJointTarget(name, isJointOpen(rt) ? closedTargetForLimits(rt.limits) : openTargetForLimits(rt.limits));
        }
      }
      invalidate();
    },
    [driveMode, invalidate],
  );

  const toggleCarHood = useMemo(
    () => () => {
      const j = jointsRef.current;
      if (!j) return;
      const nextOpen = !hoodOpenRef.current;
      hoodOpenRef.current = nextOpen;
      j.setJointTarget("hood", nextOpen ? -0.82 : 0);
      invalidate();
    },
    [invalidate],
  );

  useEffect(() => {
    vehicleTelemetrySink.toggleDoors = toggleCarDoors;
    vehicleTelemetrySink.toggleHood = toggleCarHood;
    return () => {
      vehicleTelemetrySink.toggleDoors = null;
      vehicleTelemetrySink.toggleHood = null;
    };
  }, [toggleCarDoors, toggleCarHood]);

  useEffect(() => {
    doorsOpenRef.current = false;
    hoodOpenRef.current = false;
  }, [driveMode, mode, tool]);

  useEffect(() => {
    setLocalSpawn(spawnPoint);
    lastActivePosRef.current.set(spawnPoint[0], spawnPoint[1], spawnPoint[2]);
    lastActiveUpRef.current.set(0, 1, 0);
    _smoothedUp.set(0, 1, 0);
    initializedCamRef.current = false;
  }, [spawnPoint]);

  const effectiveBoatPose = useMemo<{ pos: [number, number, number]; rotY: number }>(() => {
    if (driveMode !== "boat" || !boatSpawn) {
      return { pos: localSpawn, rotY: 0 };
    }
    const p = lastActivePosRef.current;
    const wave: WaveSample = { dispX: 0, dispY: 0, dispZ: 0, velX: 0, velY: 0, velZ: 0, jacobian: 1 };
    if (mode === "island") {
      const dLake = Math.hypot(p.x + 880, p.z - 360);
      const dOasis = Math.hypot(p.x - 920, p.z - 540);
      if (dLake < 520) {
        const wy = evaluateInlandSurface(-880, 360, 0, sampleGround(-880, 360), LAKE_WATER_LEVEL, wave).dispY;
        return { pos: [-880, LAKE_WATER_LEVEL + wy + 0.22, 360], rotY: 0 };
      }
      if (dOasis < 240) {
        const wy = evaluateInlandSurface(920, 540, 0, sampleGround(920, 540), OASIS_WATER_LEVEL, wave).dispY;
        return { pos: [920, OASIS_WATER_LEVEL + wy + 0.22, 540], rotY: 0 };
      }
      const [bx, , bz] = boatSpawn.pos;
      const wy = evaluateOceanSurface(bx, bz, 0, sampleGround(bx, bz), WATER_LEVEL, wave).dispY;
      return { pos: [bx, WATER_LEVEL + wy + 0.22, bz], rotY: boatSpawn.rotY };
    } else if (mode === "planet") {
      return boatSpawn;
    }
    return boatSpawn;
  }, [driveMode, boatSpawn, mode, localSpawn, sampleGround]);

  useEffect(() => {
    const root = window as unknown as Record<string, unknown>;
    const previous = root.__KHR3_BOAT_DEBUG__ as Record<string, unknown> | undefined;
    root.__KHR3_BOAT_DEBUG__ = {
      mode,
      driveMode,
      effective: effectiveBoatPose.pos,
      berth: boatSpawn?.pos ?? null,
      localSpawn,
      lastActive: lastActivePosRef.current.toArray(),
      lastFall: previous?.lastFall,
    };
  }, [effectiveBoatPose, boatSpawn, localSpawn, mode, driveMode]);

  useEffect(() => {
    if (driveMode === "boat") {
      lastActivePosRef.current.set(...effectiveBoatPose.pos);
      initializedCamRef.current = false;
    } else if (mode === "island") {
      const p = lastActivePosRef.current;
      if (p.y < WATER_LEVEL + 1.2) {
        setLocalSpawn(spawnPoint);
      }
    }
  }, [driveMode, effectiveBoatPose, mode, spawnPoint]);

  const keysRef = useRef<RigKeys>({
    forward: false,
    backward: false,
    leftward: false,
    rightward: false,
    yawLeft: false,
    yawRight: false,
    descend: false,
    run: false,
    jump: false,
  });

  useEffect(() => {
    const handleKey = (e: KeyboardEvent, down: boolean) => {
      if (document.activeElement?.tagName === "INPUT") return;
      switch (e.code) {
        case "KeyW":
        case "ArrowUp":
          keysRef.current.forward = down;
          break;
        case "KeyS":
        case "ArrowDown":
          keysRef.current.backward = down;
          break;
        case "KeyA":
        case "ArrowLeft":
          keysRef.current.leftward = down;
          break;
        case "KeyD":
        case "ArrowRight":
          keysRef.current.rightward = down;
          break;
        case "KeyQ":
          keysRef.current.yawLeft = down;
          break;
        case "KeyE":
          keysRef.current.yawRight = down;
          break;
        case "KeyC":
        case "ControlLeft":
          keysRef.current.descend = down;
          break;
        case "ShiftLeft":
        case "ShiftRight":
          keysRef.current.run = down;
          break;
        case "Space":
          keysRef.current.jump = down;
          break;
        case "KeyO":
          if (down && !e.repeat && useEditorStore.getState().tool === "play") {
            toggleCarDoors();
          }
          break;
        case "KeyU":
          if (down && !e.repeat && useEditorStore.getState().tool === "play") {
            toggleCarHood();
          }
          break;
        case "KeyV":
          if (down && !e.repeat && useEditorStore.getState().tool === "play") {
            const p = lastActivePosRef.current;
            const u = lastActiveUpRef.current;
            setLocalSpawn([p.x + u.x * 1.4, p.y + u.y * 1.4, p.z + u.z * 1.4]);
            initializedCamRef.current = false;
            cycleDriveMode();
          }
          break;
        case "KeyR":
          if (down && !e.repeat) {
            const u = lastActiveUpRef.current;
            _uprightQuat.setFromUnitVectors(_worldUp, u);
            const activeRb = vehicleRef.current?.body ?? boatBodyRef.current;
            if (activeRb && activeRb.isValid()) {
              const tr = activeRb.translation();
              activeRb.setTranslation(
                { x: tr.x + u.x * 1.8, y: tr.y + u.y * 1.8, z: tr.z + u.z * 1.8 },
                true,
              );
              activeRb.setRotation(
                { x: _uprightQuat.x, y: _uprightQuat.y, z: _uprightQuat.z, w: _uprightQuat.w },
                true,
              );
              activeRb.setLinvel({ x: 0, y: 0, z: 0 }, true);
              activeRb.setAngvel({ x: 0, y: 0, z: 0 }, true);
              jointsRef.current?.syncBodiesToParent();
            }
          }
          break;
      }
    };

    const onDown = (e: KeyboardEvent) => handleKey(e, true);
    const onUp = (e: KeyboardEvent) => handleKey(e, false);
    const onBlur = () => {
      keysRef.current = {
        forward: false,
        backward: false,
        leftward: false,
        rightward: false,
        yawLeft: false,
        yawRight: false,
        descend: false,
        run: false,
        jump: false,
      };
    };

    window.addEventListener("keydown", onDown);
    window.addEventListener("keyup", onUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onDown);
      window.removeEventListener("keyup", onUp);
      window.removeEventListener("blur", onBlur);
    };
  }, [cycleDriveMode, toggleCarDoors, toggleCarHood]);

  useEffect(() => {
    if (tool === "play") initializedCamRef.current = false;
  }, [tool, driveMode]);

  const prevTouchInteractRef = useRef(false);
  const mergedKeysRef = useRef<RigKeys>({
    forward: false,
    backward: false,
    leftward: false,
    rightward: false,
    yawLeft: false,
    yawRight: false,
    descend: false,
    run: false,
    jump: false,
  });

  useFrame((state, dt) => {
    const now = performance.now();

    if (tool !== "play") {
      if (now - lastNetSendRef.current > 100) {
        lastNetSendRef.current = now;
        netRef.current.sendPose(
          [
            Number((camera.position.x * 0.25).toFixed(2)),
            6,
            Number((camera.position.z * 0.25).toFixed(2)),
          ],
          Number(camera.rotation.y.toFixed(2)),
        );
      }
      return;
    }

    const rawK = keysRef.current;
    const joys = useJoystickStore.getState().joysticks;
    const stick = joys.left?.active ? joys.left : joys.default;
    const btns = useButtonStore.getState().buttons;
    const touchInteract = Boolean(btns.interact);
    if (touchInteract && !prevTouchInteractRef.current) {
      cycleDriveMode();
    }
    prevTouchInteractRef.current = touchInteract;

    const k = mergedKeysRef.current;
    k.forward = rawK.forward || Boolean(stick?.active && stick.y > 0.22);
    k.backward = rawK.backward || Boolean(stick?.active && stick.y < -0.22);
    k.leftward = rawK.leftward || Boolean(stick?.active && stick.x < -0.22);
    k.rightward = rawK.rightward || Boolean(stick?.active && stick.x > 0.22);
    k.yawLeft = rawK.yawLeft;
    k.yawRight = rawK.yawRight;
    k.run = rawK.run || Boolean(btns.run);
    k.jump = rawK.jump || Boolean(btns.jump && driveMode !== "vtol");
    k.descend = rawK.descend || Boolean(btns.jump && driveMode === "vtol");
    let activePos: THREE.Vector3 | null = null;
    let activeUp: THREE.Vector3 | null = null;
    let activeBody: RapierRigidBody | null = null;

    if (driveMode === "car") {
      const veh = vehicleRef.current;
      if (!veh) return;
      veh.setMovement({
        forward: k.forward,
        backward: k.backward,
        steerLeft: k.leftward,
        steerRight: k.rightward,
        brake: k.jump || k.descend,
      });
      activePos = veh.currPos;
      activeUp = veh.upAxis;
      activeBody = veh.body;

      const fwdVel = veh.currLinVel.dot(veh.bodyZAxis);
      const isBraking = k.jump || k.descend || (k.backward && fwdVel > 1.2) || (k.forward && fwdVel < -1.2);
      const isReversing = k.backward && fwdVel <= 1.2;

      if (brakeMatRef.current) {
        brakeMatRef.current.emissiveIntensity = isBraking ? 3.8 : 1.05;
      }
      if (reverseMatRef.current) {
        reverseMatRef.current.emissiveIntensity = isReversing ? 2.6 : 0.0;
      }

      const speedKmh = Math.round(veh.currLinVel.length() * 3.6);
      const rpm = Math.max(850, Math.round(veh.engineRPM));
      let peakSlip = 0;
      for (const wRef of veh.wheelsInfo.values()) {
        const w = wRef.current;
        if (w && w.rayHit && w.slipStrength > peakSlip) peakSlip = w.slipStrength;
      }
      const slipPct = Math.min(99, Math.round(peakSlip * 100));
      const gearStr = isReversing
        ? "R"
        : speedKmh < 1 && !k.forward
          ? "N"
          : String((veh.gearIndex ?? 0) + 1);

      if (import.meta.env.DEV && now - lastVehicleDebugRef.current >= 100) {
        lastVehicleDebugRef.current = now;
        const wheels: Array<Record<string, unknown>> = [];
        let chassisClearanceM = Number.POSITIVE_INFINITY;
        for (const [name, wheelRef] of veh.wheelsInfo) {
          const wheel = wheelRef.current;
          if (!wheel) continue;
          const suspensionM = wheel.rayPos && wheel.supPos ? wheel.rayPos.distanceTo(wheel.supPos) : 0;
          const compressionM = Math.max(0, (wheel.rayLength ?? 0) - suspensionM);
          if (wheel.rayHit) {
            chassisClearanceM = Math.min(chassisClearanceM, veh.currPos.y + 0.22 - wheel.rayHitPos.y);
          }
          wheels.push({
            name,
            rayHit: Boolean(wheel.rayHit),
            hitPoint: wheel.rayHitPos.toArray(),
            hitNormal: wheel.rayHitNormal.toArray(),
            compressionM,
            suspensionM,
            rayLength: wheel.rayLength,
            springK: wheel.springK,
            dampingC: wheel.dampingC,
            rayPos: wheel.rayPos.toArray(),
            supPos: wheel.supPos.toArray(),
            slipStrength: wheel.slipStrength,
            lngSlipRatio: wheel.lngSlipRatio,
            latSlipRatio: wheel.latSlipRatio,
            wheelAngVel: wheel.wheelAngVel,
            driveTorque: wheel.driveTorque,
          });
        }
        (window as unknown as Record<string, unknown>).__KHR3_VEHICLE_DEBUG__ = {
          simulationTime: worldSimulationClock.time,
          frameSteps: worldSimulationClock.frameSteps,
          speedKmh,
          engineRPM: rpm,
          gearIndex: veh.gearIndex,
          position: veh.currPos.toArray(),
          chassisClearanceM,
          wheels,
        };
      }

      if (speedKmh !== lastSpeedIntRef.current && vehicleTelemetrySink.speedEl) {
        lastSpeedIntRef.current = speedKmh;
        vehicleTelemetrySink.speedEl.textContent = `${speedKmh} km/h`;
      }
      if (gearStr !== lastGearStrRef.current && vehicleTelemetrySink.gearEl) {
        lastGearStrRef.current = gearStr;
        vehicleTelemetrySink.gearEl.textContent = `G${gearStr}`;
      }
      if (Math.abs(rpm - lastRpmIntRef.current) >= 25 && vehicleTelemetrySink.rpmEl) {
        lastRpmIntRef.current = rpm;
        vehicleTelemetrySink.rpmEl.textContent = `${rpm} RPM`;
      }
      if (slipPct !== lastSlipIntRef.current && vehicleTelemetrySink.slipEl) {
        lastSlipIntRef.current = slipPct;
        vehicleTelemetrySink.slipEl.textContent = `Slip ${slipPct}%`;
      }
    } else if (driveMode === "vtol") {
      const veh = vehicleRef.current;
      if (!veh) return;
      veh.setMovement({
        forward: k.forward,
        throttleUp: k.jump || k.run,
        throttleDown: k.descend,
        yawLeft: k.yawLeft,
        yawRight: k.yawRight,
        pitchForward: k.forward,
        pitchBackward: k.backward,
        rollLeft: k.leftward,
        rollRight: k.rightward,
      });
      activePos = veh.currPos;
      activeUp = veh.upAxis;
      activeBody = veh.body;

      const speedKmh = Math.round(veh.currLinVel.length() * 3.6);
      let thrustN = 0;
      for (const p of veh.propellersInfo.values()) {
        thrustN += (p.current.maxThrust ?? 0) * p.current.finalThrottle;
      }
      const kN = Math.round(thrustN / 100) / 10;
      if (speedKmh !== lastSpeedIntRef.current && vehicleTelemetrySink.speedEl) {
        lastSpeedIntRef.current = speedKmh;
        vehicleTelemetrySink.speedEl.textContent = `${speedKmh} km/h · ${kN.toFixed(1)} kN`;
      }
    } else if (driveMode === "custom" && activeCustomVehicleBundle) {
      const veh = vehicleRef.current;
      if (!veh) return;
      let grounded = false;
      for (const w of veh.wheelsInfo.values()) grounded ||= w.current.rayHit !== null;
      veh.setMovement(buildUniversalKhrVehicleInput(k, activeCustomVehicleBundle, grounded));
      activePos = veh.currPos;
      activeUp = veh.upAxis;
      activeBody = veh.body;

      const speedKmh = Math.round(veh.currLinVel.length() * 3.6);
      if (speedKmh !== lastSpeedIntRef.current && vehicleTelemetrySink.speedEl) {
        lastSpeedIntRef.current = speedKmh;
        vehicleTelemetrySink.speedEl.textContent = `${speedKmh} km/h`;
      }
    } else if (driveMode === "boat") {
      const rb = boatBodyRef.current;
      if (!rb || !rb.isValid()) return;
      const { applyGravityField, gravityField } = useCustomGravity.getState();
      const initialTranslation = rb.translation();

      let activeWaterY = WATER_LEVEL;
      if (mode === "island") {
        if (Math.hypot(initialTranslation.x + 880, initialTranslation.z - 360) < 540 && initialTranslation.y > 40) {
          activeWaterY = LAKE_WATER_LEVEL;
        } else if (Math.hypot(initialTranslation.x - 920, initialTranslation.z - 540) < 220 && initialTranslation.y > 5) {
          activeWaterY = OASIS_WATER_LEVEL;
        }
      }

      const throttle = (k.forward ? 1 : 0) - (k.backward ? 0.65 : 0);
      const steer = (k.leftward ? 1 : 0) - (k.rightward ? 1 : 0);
      const waterSpec =
        mode === "planet" && planetOceanSpec
          ? planetOceanSpec
          : {
              kind: "planar" as const,
              levelY: activeWaterY,
              densityKgM3: 1025,
              waveModel: activeWaterY === WATER_LEVEL ? "ocean" as const : "inland" as const,
              seabedAt: sampleGround,
            };

      for (let step = 0; step < worldSimulationClock.frameSteps; step++) {
        const stepTime = worldSimulationClock.stepTime(step);
        applyGravityField(rb, FIXED_SIMULATION_DT);
        stepWatercraftHydrodynamics(
          rb,
          { throttle, steer, boost: k.run },
          gravityField,
          waterSpec,
          stepTime,
          FIXED_SIMULATION_DT,
        );
      }
      const tr = rb.translation();
      _boatPosVec.set(tr.x, tr.y, tr.z);
      const g = gravityField(_boatPosVec);
      lastActiveUpRef.current.copy(g).normalize().negate();
      activePos = _boatPosVec;
      activeUp = lastActiveUpRef.current;
      activeBody = rb;

      const lv = rb.linvel();
      const knotsKmh = Math.round(_velVec.set(lv.x, lv.y, lv.z).length() * 3.6);
      if (knotsKmh !== lastSpeedIntRef.current && vehicleTelemetrySink.speedEl) {
        lastSpeedIntRef.current = knotsKmh;
        vehicleTelemetrySink.speedEl.textContent = `${knotsKmh} km/h`;
      }
    } else {
      const chr = ecctrlRef.current;
      if (!chr) return;
      chr.setMovement({
        forward: k.forward,
        backward: k.backward,
        leftward: k.leftward,
        rightward: k.rightward,
        joystick: joystickRef.current,
        run: k.run,
        jump: k.jump,
      });
      activePos = chr.currPos;
      activeUp = chr.upAxis;
      activeBody = chr.body;
      const walkKmh = Math.round(chr.currLinVel.length() * 3.6);
      if (walkKmh !== lastSpeedIntRef.current && vehicleTelemetrySink.speedEl) {
        lastSpeedIntRef.current = walkKmh;
        vehicleTelemetrySink.speedEl.textContent = `${walkKmh} km/h`;
      }
    }

    if (!activePos || !activeUp || !activeBody) return;

    lastActivePosRef.current.copy(activePos);
    lastActiveUpRef.current.copy(activeUp);
    if (driveMode === "boat" && now - lastBoatDebugRef.current > 250) {
      lastBoatDebugRef.current = now;
      const debug = (window as unknown as Record<string, unknown>).__KHR3_BOAT_DEBUG__ as Record<string, unknown> | undefined;
      if (debug) {
        debug.active = activePos.toArray();
        debug.velocity = activeBody.linvel();
        debug.simulationTime = worldSimulationClock.time;
        debug.frameSteps = worldSimulationClock.frameSteps;
        debug.mass = activeBody.mass();
        debug.bodyGravityScale = activeBody.gravityScale();
        debug.forces = { ...watercraftTelemetrySink };
      }
    }

    if (camCtrlRef.current) {
      if (mode === "planet") {
        easing.damp3(_smoothedUp, activeUp, 0.125, dt);
        _smoothedUp.normalize();
        camCtrlRef.current.setUp(_smoothedUp);
      } else if (_smoothedUp.distanceToSquared(_worldUp) > 1e-4) {
        _smoothedUp.set(0, 1, 0);
        camCtrlRef.current.setUp(_smoothedUp);
      }

      const eyeLift =
        driveMode === "foot" ? 0.92 : driveMode === "car" ? 0.96 : driveMode === "vtol" ? 1.15 : 1.25;
      _camTarget.copy(activePos).addScaledVector(_smoothedUp, eyeLift);

      if (!initializedCamRef.current) {
        initializedCamRef.current = true;
        const rot = activeBody.rotation();
        _uprightQuat.set(rot.x, rot.y, rot.z, rot.w);
        _camTangentZ.set(0, 0, 1).applyQuaternion(_uprightQuat).projectOnPlane(_smoothedUp);
        if (_camTangentZ.lengthSq() < 1e-4) {
          _camTangentZ.copy(_refForward).projectOnPlane(_smoothedUp);
        }
        if (_camTangentZ.lengthSq() < 1e-4) {
          _camTangentZ.copy(_refRight).projectOnPlane(_smoothedUp);
        }
        _camTangentZ.normalize();
        _camTangentX.crossVectors(_smoothedUp, _camTangentZ).normalize();

        const backDist =
          driveMode === "car" ? -5.8 : driveMode === "vtol" ? -8.2 : driveMode === "boat" ? -8.8 : -6.6;
        const sideDist = driveMode === "car" ? 2.15 : driveMode === "vtol" ? 1.6 : driveMode === "boat" ? 1.85 : 1.4;
        const heightDist =
          driveMode === "car" ? 2.05 : driveMode === "vtol" ? 3.1 : driveMode === "boat" ? 2.85 : 3.2;

        _camPos
          .copy(activePos)
          .addScaledVector(_smoothedUp, heightDist)
          .addScaledVector(_camTangentZ, backDist)
          .addScaledVector(_camTangentX, sideDist);

        void camCtrlRef.current.setLookAt(
          _camPos.x,
          _camPos.y,
          _camPos.z,
          _camTarget.x,
          _camTarget.y,
          _camTarget.z,
          false,
        );
      } else {
        void camCtrlRef.current.moveTo(_camTarget.x, _camTarget.y, _camTarget.z, true);
      }
    }

    if (
      mode === "island" &&
      portalPose &&
      now - portalCooldownRef.current > 2000 &&
      Math.hypot(activePos.x - portalPose.pos[0], activePos.z - portalPose.pos[2]) < 6.0
    ) {
      portalCooldownRef.current = now;
      setMode("highway");
      return;
    }

    if (mode === "highway") {
      const currentCz = Math.floor(activePos.z / CHUNK_SIZE);
      if (useEditorStore.getState().activeChunkZ !== currentCz) {
        setActiveChunkZ(currentCz);
      }
    }

    if (mode !== "planet" && activePos.y < -32) {
      const debug = (window as unknown as Record<string, unknown>).__KHR3_BOAT_DEBUG__ as Record<string, unknown> | undefined;
      if (debug && driveMode === "boat") {
        debug.lastFall = {
          active: activePos.toArray(),
          velocity: activeBody.linvel(),
          forces: { ...watercraftTelemetrySink },
          simulationTime: worldSimulationClock.time,
        };
      }
      activeBody.setTranslation(
        { x: spawnPoint[0], y: spawnPoint[1] + 2.5, z: spawnPoint[2] },
        true,
      );
      activeBody.setLinvel({ x: 0, y: 0, z: 0 }, true);
      activeBody.setAngvel({ x: 0, y: 0, z: 0 }, true);
      jointsRef.current?.syncBodiesToParent();
      initializedCamRef.current = false;
    }

    if (now - lastNetSendRef.current > 50) {
      lastNetSendRef.current = now;
      netRef.current.sendPose(
        [
          Number(activePos.x.toFixed(2)),
          Number(activePos.y.toFixed(2)),
          Number(activePos.z.toFixed(2)),
        ],
        Number(camera.rotation.y.toFixed(2)),
      );
    }
  });

  return (
    <>
      {tool === "play" && (
        <>
          <EcctrlCameraControls
            ref={camCtrlRef}
            minDistance={2.6}
            maxDistance={46}
            maxPolarAngle={mode === "planet" ? Math.PI : Math.PI * 0.485}
            smoothTime={0.07}
          />

          {driveMode === "car" && (
            <MountedMathCar
              position={localSpawn}
              vehicleRef={vehicleRef}
              jointsRef={jointsRef}
              brakeMatRef={brakeMatRef}
              reverseMatRef={reverseMatRef}
            />
          )}

          {driveMode === "vtol" && (
            <MountedWorldVtol
              position={[localSpawn[0], localSpawn[1] + 0.6, localSpawn[2]]}
              vehicleRef={vehicleRef}
              jointsRef={jointsRef}
            />
          )}

          {scene.entities.filter((entity) => isVehicleEntity(scene, entity)).map((entity) => {
            const key = sceneAssetForEntity(scene, entity);
            const asset = key ? sceneAssets[key] : undefined;
            if (!asset) return null;
            const selected = driveMode === "custom" && !customVehicleAsset && entity.id === selectedVehicleEntityId;
            const euler = new THREE.Euler().setFromQuaternion(new THREE.Quaternion(...entity.transform.rotation));
            return (
              <MountedCustomKhrVehicle
                key={entity.id}
                sourceBundle={asset.bundle}
                position={entity.transform.position}
                rotation={[euler.x, euler.y, euler.z]}
                vehicleRef={selected ? vehicleRef : undefined}
                jointsRef={selected ? jointsRef : undefined}
              />
            );
          })}

          {driveMode === "custom" && customVehicleAsset && (
            <MountedCustomKhrVehicle
              key={customVehicleAsset.id}
              sourceBundle={customVehicleAsset.bundle}
              position={[localSpawn[0], localSpawn[1] + 0.6, localSpawn[2]]}
              rotation={[0, 0, 0]}
              vehicleRef={vehicleRef}
              jointsRef={jointsRef}
            />
          )}

          {driveMode === "boat" && boatSpawn && (
            <PhysicalSpeedboat
              key={`boat-${mode}-${effectiveBoatPose.pos[0]}-${effectiveBoatPose.pos[2]}`}
              position={effectiveBoatPose.pos}
              rotY={effectiveBoatPose.rotY}
              onBody={(body) => { boatBodyRef.current = body; }}
            />
          )}

          {driveMode === "foot" && (
            <Ecctrl
              ref={ecctrlRef}
              position={localSpawn}
              enableCustomGravity
              gravityDirLerpSpeed={8}
              capsuleHalfHeight={0.4}
              capsuleRadius={0.32}
              maxWalkVel={5.8}
              maxRunVel={13.5}
              jumpVel={7.6}
              enableToggleRun={false}
              groundDetection="shapeCast"
              slopeMaxAngle={Math.PI / 2.3}
            >
              <ExplorerAvatarMesh suitColor="#e2e8f0" />
            </Ecctrl>
          )}
        </>
      )}

      {peers.map((entity) => (
        <RemotePeerAvatar key={entity.id()} entity={entity} />
      ))}
    </>
  );
}
