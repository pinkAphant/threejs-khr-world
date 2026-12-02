import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import * as THREE from "three";
import RAPIER from "@dimforge/rapier3d-compat";
import {
  disposeKhrBundle,
  loadKhrGlb,
  type JointRuntime,
  type KhrAssetBundle,
} from "@khr3/core";
import { ElevatorController } from "../src/core/elevatorController";
import {
  ESCALATOR_PATH_LENGTH_M,
  EscalatorController,
} from "../src/core/escalatorController";
import { DrawbridgeController } from "../src/core/drawbridgeController";
import {
  EscalatorRiderAdapter,
  HeadlessKhrAssembly,
  applyElevatorCounterweight,
  createRiderBody,
  prepareUrbanMechanismBundle,
  resolveUrbanMechanismControl,
} from "../src/integration/urbanMechanisms/runtime";

const ASSET_DIR = "/Users/nate/Documents/GitHub/CubicWave/out_sand3d";
const MECHANISM_ASSETS = [
  "c12_elevator_3x3.glb",
  "c12_elevator_6x6.glb",
  "c12_escalator_3x9.glb",
  "c12_drawbridge_leaf_3x6.glb",
  "c12_drawbridge_locking_rest.glb",
  "c12_toll_lane_barrier_6m.glb",
] as const;
const DT = 1 / 120;

await RAPIER.init({});

async function loadAsset(name: string): Promise<KhrAssetBundle> {
  return loadKhrGlb(fs.readFileSync(path.join(ASSET_DIR, name)));
}

function assertFiniteTransform(position: readonly number[], quaternion: readonly number[]): void {
  assert.equal(position.length, 3);
  assert.equal(quaternion.length, 4);
  assert.ok([...position, ...quaternion].every(Number.isFinite));
  assert.ok(Math.abs(Math.hypot(...quaternion) - 1) < 1e-5);
}

function trackBundleResources(bundle: KhrAssetBundle): {
  resourceCount: number;
  disposedCount: () => number;
} {
  const resources = new Set<THREE.BufferGeometry | THREE.Material | THREE.Texture>();
  bundle.scene.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    resources.add(object.geometry);
    const materials = Array.isArray(object.material) ? object.material : [object.material];
    for (const material of materials) {
      resources.add(material);
      for (const value of Object.values(material)) {
        if (value instanceof THREE.Texture) resources.add(value);
      }
    }
  });
  const disposed = new Set<unknown>();
  for (const resource of resources) {
    resource.addEventListener("dispose", () => disposed.add(resource));
  }
  return { resourceCount: resources.size, disposedCount: () => disposed.size };
}

function makeWorld(gravityY = -9.81): RAPIER.World {
  const world = new RAPIER.World({ x: 0, y: gravityY, z: 0 });
  world.timestep = DT;
  return world;
}

function stepElevator(world: RAPIER.World, controller: ElevatorController): void {
  controller.update(DT);
  world.step();
}

function waitForElevator(
  world: RAPIER.World,
  controller: ElevatorController,
  predicate: () => boolean,
  maxSeconds = 90,
): void {
  for (let i = 0; i < Math.ceil(maxSeconds / DT); i++) {
    stepElevator(world, controller);
    if (predicate()) return;
  }
  assert.fail(`Elevator condition timed out: ${JSON.stringify(controller.snapshot())}`);
}

function assertDoorSetClosed(snapshot: ReturnType<ElevatorController["snapshot"]>, exceptFloor?: number): void {
  for (const [name, door] of Object.entries(snapshot.doors)) {
    if (exceptFloor !== undefined && name.startsWith(`landing_${exceptFloor}_`)) continue;
    if (exceptFloor !== undefined && name.startsWith("lift_cab_door_")) continue;
    assert.equal(door.closed, true, `${name} should be measured closed`);
  }
}

test("real GLB/KHR reloads dispose every geometry, material, and texture across 24 loads", async () => {
  let loadCount = 0;
  let resourceCount = 0;
  for (let cycle = 0; cycle < 4; cycle++) {
    for (const name of MECHANISM_ASSETS) {
      const bundle = await loadAsset(name);
      loadCount++;
      const tracker = trackBundleResources(bundle);
      assert.ok(tracker.resourceCount > 0, `${name} has no trackable resources`);
      resourceCount += tracker.resourceCount;
      disposeKhrBundle(bundle);
      disposeKhrBundle(bundle);
      assert.equal(tracker.disposedCount(), tracker.resourceCount, `${name} leaked a GPU resource on cycle ${cycle}`);
    }
  }
  assert.equal(loadCount, 24);
  assert.ok(resourceCount > 24);
});

test("real KHR assets expose finite named bodies, colliders, joint axes, limits, and drives", async () => {
  for (const name of ["c12_elevator_3x3.glb", "c12_elevator_6x6.glb"] as const) {
    const bundle = await loadAsset(name);
    try {
      prepareUrbanMechanismBundle(bundle);
      assert.equal(bundle.bodies.length, 16);
      assert.equal(bundle.bodies.reduce((sum, body) => sum + body.colliders.length, 0), 44);
      assert.equal(bundle.bodies.filter((body) => body.joint).length, 15);
      for (const body of bundle.bodies) {
        assert.ok(body.nodeName.length > 0);
        assertFiniteTransform(body.localPosition, body.localQuaternion);
        assert.ok(body.colliders.length > 0, `${body.nodeName} has no collision`);
        if (!body.joint) continue;
        assert.ok(Math.abs(Math.hypot(...body.joint.axis) - 1) < 1e-6);
        assert.ok(body.joint.limits && body.joint.limits.every(Number.isFinite));
        assert.ok(body.joint.drive && Number.isFinite(body.joint.drive.stiffness));
        assert.ok(body.joint.drive!.stiffness! > 0);
      }
      const lift = bundle.bodies.find((body) => body.nodeName === "elevator_lift")!;
      assert.deepEqual(lift.joint!.axis, [0, 1, 0]);
      assert.deepEqual(lift.joint!.limits, [0, 6]);
      for (const control of ["call_floor_0", "call_floor_1", "call_floor_2", "cab_floor_0", "cab_floor_1", "cab_floor_2"]) {
        assert.ok(bundle.scene.getObjectByName(control), `Missing physical control ${control}`);
      }
    } finally {
      disposeKhrBundle(bundle);
    }
  }

  const escalator = await loadAsset("c12_escalator_3x9.glb");
  try {
    assert.equal(escalator.bodies.length, 21);
    assert.equal(escalator.bodies.reduce((sum, body) => sum + body.colliders.length, 0), 21);
    assert.ok(escalator.bodies.every((body) => body.colliders.every((collider) => collider.shape.type === "trimesh")));
    const treads: THREE.Object3D[] = [];
    escalator.scene.traverse((object) => {
      if (/^escalator_step_\d\d$/.test(object.name)) treads.push(object);
    });
    assert.equal(treads.length, 24);
    assert.ok(escalator.scene.getObjectByName("escalator_direction_up"));
    assert.ok(escalator.scene.getObjectByName("escalator_direction_down"));
  } finally {
    disposeKhrBundle(escalator);
  }
});

test("headless Rapier assembly lifecycle returns all body, collider, and joint counts to zero", async () => {
  const bundle = await loadAsset("c12_elevator_3x3.glb");
  try {
    for (let cycle = 0; cycle < 3; cycle++) {
      const world = makeWorld();
      const assembly = new HeadlessKhrAssembly({ rapier: RAPIER, world, bundle, fixedRoot: true });
      assert.equal(world.bodies.len(), 16);
      assert.equal(world.colliders.len(), 44);
      assert.equal(world.impulseJoints.len(), 15);
      assembly.dispose();
      assert.equal(world.bodies.len(), 0);
      assert.equal(world.colliders.len(), 0);
      assert.equal(world.impulseJoints.len(), 0);
      world.free();
    }
  } finally {
    disposeKhrBundle(bundle);
  }
});

test("real three-storey elevator joint carries dynamic player and luggage with measured door interlocks", async () => {
  const bundle = await loadAsset("c12_elevator_3x3.glb");
  const world = makeWorld();
  try {
    const assembly = new HeadlessKhrAssembly({ rapier: RAPIER, world, bundle, fixedRoot: true });
    applyElevatorCounterweight(assembly.body("elevator_lift")!, bundle);
    const controller = new ElevatorController((name) => assembly.joint(name), { dwellSec: 1 });
    for (let i = 0; i < 10 / DT; i++) stepElevator(world, controller);
    assert.equal(controller.snapshot().phase, "idle");

    const liftBody = assembly.body("elevator_lift")!;
    const initialLiftY = liftBody.translation().y;
    const player = createRiderBody(world, {
      kind: "player",
      position: [-0.25, initialLiftY + 0.05 + 0.7, 0.15],
      massKg: 75,
    });
    const luggage = createRiderBody(world, {
      kind: "luggage",
      position: [0.35, initialLiftY + 0.05 + 0.3, 0.15],
      massKg: 25,
    });
    const initialPlayerY = player.translation().y;
    const initialLuggageY = luggage.translation().y;

    assert.equal(controller.selectFloor(2), true);
    let unsafeMovingFrames = 0;
    let maxUnsafeMovingFrames = 0;
    for (let i = 0; i < 90 / DT && controller.snapshot().currentFloor !== 2; i++) {
      stepElevator(world, controller);
      const snapshot = controller.snapshot();
      if (snapshot.phase === "moving" && Object.values(snapshot.doors).some((door) => !door.closed)) {
        unsafeMovingFrames++;
        maxUnsafeMovingFrames = Math.max(maxUnsafeMovingFrames, unsafeMovingFrames);
      } else {
        unsafeMovingFrames = 0;
      }
    }
    assert.ok(maxUnsafeMovingFrames <= 1, `Door interlock took ${maxUnsafeMovingFrames} moving frames to react`);
    waitForElevator(world, controller, () => controller.snapshot().phase === "open", 20);
    assertDoorSetClosed(controller.snapshot(), 2);
    waitForElevator(world, controller, () => (
      Math.abs(player.linvel().y) < 0.08 && Math.abs(luggage.linvel().y) < 0.08
      && Math.abs(player.translation().y - initialPlayerY - 6) < 0.18
      && Math.abs(luggage.translation().y - initialLuggageY - 6) < 0.18
    ), 20);
    assert.ok(Math.abs(controller.snapshot().liftCoordinate - 6) <= 0.035, JSON.stringify(controller.snapshot()));
    assert.ok(Math.abs(liftBody.translation().y - initialLiftY - 6) < 0.06);
    assert.ok(player.translation().y > liftBody.translation().y);
    assert.ok(luggage.translation().y > liftBody.translation().y);

    controller.selectFloor(0);
    waitForElevator(world, controller, () => controller.snapshot().phase === "open" && controller.snapshot().currentFloor === 0, 90);
    waitForElevator(world, controller, () => (
      Math.abs(player.linvel().y) < 0.08 && Math.abs(luggage.linvel().y) < 0.08
      && Math.abs(player.translation().y - initialPlayerY) < 0.18
      && Math.abs(luggage.translation().y - initialLuggageY) < 0.18
    ), 20);
    assert.ok(Math.abs(controller.snapshot().liftCoordinate) <= 0.035);

    controller.openDoors(0);
    waitForElevator(world, controller, () => controller.snapshot().phase === "open", 20);
    controller.selectFloor(1);
    assert.equal(controller.snapshot().phase, "closing");
    waitForElevator(world, controller, () => controller.snapshot().phase === "moving", 20);
    assertDoorSetClosed(controller.snapshot());
    assembly.dispose();
    assert.equal(world.bodies.len(), 2);
    assert.equal(world.impulseJoints.len(), 0);
  } finally {
    world.free();
    disposeKhrBundle(bundle);
  }
});

test("real escalator trimesh supports dynamic player and luggage through complete up and down rides", async () => {
  const bundle = await loadAsset("c12_escalator_3x9.glb");
  const world = makeWorld();
  try {
    const assembly = new HeadlessKhrAssembly({ rapier: RAPIER, world, bundle, fixedRoot: true });
    assert.equal(assembly.bodies.size, 21);
    world.step();
    const origin = [0, 0.22, -4.5] as const;
    for (const horizontal of [0.4, 4.5, 8.6]) {
      const expectedSupport = horizontal < 1.901923788646368 ? 0 : horizontal > 7.098076211353632 ? 3 : (horizontal - 1.901923788646368) * Math.tan(Math.PI / 6);
      const ray = new RAPIER.Ray({ x: 0, y: origin[1] + expectedSupport + 1, z: origin[2] + horizontal }, { x: 0, y: -1, z: 0 });
      const hit = world.castRay(ray, 2, true);
      assert.ok(hit, `No real trimesh support at ${horizontal} m`);
      assert.ok(Math.abs((ray.origin.y - hit.timeOfImpact) - (origin[1] + expectedSupport)) < 0.03);
    }

    const controller = new EscalatorController({ speedMps: 0.75, maxRiderStepM: 0.05, direction: "up" });
    const player = createRiderBody(world, { kind: "player", position: [-0.3, 0.92, origin[2] + 0.35], massKg: 75 });
    const luggage = createRiderBody(world, { kind: "luggage", position: [0.35, 0.52, origin[2] + 0.35], massKg: 25 });
    const playerAdapter = new EscalatorRiderAdapter(controller, player, { id: "player", origin, footOffsetM: 0.7 });
    const luggageAdapter = new EscalatorRiderAdapter(controller, luggage, { id: "luggage", origin, footOffsetM: 0.3 });
    playerAdapter.attach();
    luggageAdapter.attach();

    const runRide = (end: "atUpperEnd" | "atLowerEnd") => {
      let maxSupportError = 0;
      for (let i = 0; i < 35 / DT; i++) {
        controller.update(DT);
        playerAdapter.update(DT);
        luggageAdapter.update(DT);
        world.step();
        for (const [body, footOffset] of [[player, 0.7], [luggage, 0.3]] as const) {
          const t = body.translation();
          const support = controller.rider(body === player ? "player" : "luggage")!;
          maxSupportError = Math.max(maxSupportError, Math.abs(t.y - footOffset - origin[1] - support.position[1]));
        }
        if (controller.rider("player")![end] && controller.rider("luggage")![end]) return maxSupportError;
      }
      assert.fail(`Escalator ${end} ride timed out: ${JSON.stringify(controller.snapshot())}`);
    };

    const upError = runRide("atUpperEnd");
    assert.ok(upError < 0.16, `Up-ride support error ${upError}`);
    assert.ok(player.translation().z > origin[2] + 8.7);
    assert.ok(luggage.translation().z > origin[2] + 8.7);
    assert.ok(Math.abs(player.translation().y - 3.92) < 0.16);
    assert.ok(Math.abs(luggage.translation().y - 3.52) < 0.16);
    assert.equal(controller.rider("player")!.distance, ESCALATOR_PATH_LENGTH_M);

    for (const [body, y] of [[player, 3.92], [luggage, 3.52]] as const) {
      body.setTranslation({ x: body.translation().x, y, z: origin[2] + 8.65 }, true);
      body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    }
    playerAdapter.attach();
    luggageAdapter.attach();
    controller.setDirection("down");
    const downError = runRide("atLowerEnd");
    assert.ok(downError < 0.16, `Down-ride support error ${downError}`);
    assert.ok(player.translation().z < origin[2] + 0.3);
    assert.ok(luggage.translation().z < origin[2] + 0.3);
    assert.ok(Math.abs(player.translation().y - 0.92) < 0.16);
    assert.ok(Math.abs(luggage.translation().y - 0.52) < 0.16);
    assembly.dispose();
    assert.equal(world.bodies.len(), 2);
    assert.equal(world.colliders.len(), 2);
  } finally {
    world.free();
    disposeKhrBundle(bundle);
  }
});

test("real drawbridge joints fail closed through open, locked close, and a stalled-leaf cycle", async () => {
  const [southBundle, northBundle, southLockBundle, northLockBundle, barrierBundle] = await Promise.all([
    loadAsset("c12_drawbridge_leaf_3x6.glb"),
    loadAsset("c12_drawbridge_leaf_3x6.glb"),
    loadAsset("c12_drawbridge_locking_rest.glb"),
    loadAsset("c12_drawbridge_locking_rest.glb"),
    loadAsset("c12_toll_lane_barrier_6m.glb"),
  ]);
  const world = makeWorld();
  try {
    const south = new HeadlessKhrAssembly({ rapier: RAPIER, world, bundle: southBundle, fixedRoot: true, position: [0, 0, 0] });
    const north = new HeadlessKhrAssembly({ rapier: RAPIER, world, bundle: northBundle, fixedRoot: true, position: [8, 0, 0] });
    const southLock = new HeadlessKhrAssembly({ rapier: RAPIER, world, bundle: southLockBundle, fixedRoot: true, position: [0, 0, 10] });
    const northLock = new HeadlessKhrAssembly({ rapier: RAPIER, world, bundle: northLockBundle, fixedRoot: true, position: [8, 0, 10] });
    const barrier = new HeadlessKhrAssembly({ rapier: RAPIER, world, bundle: barrierBundle, fixedRoot: true, position: [0, 0, 20] });
    const joint = (assembly: HeadlessKhrAssembly, name: string): JointRuntime => {
      const result = assembly.joint(name);
      assert.ok(result, `Missing live joint ${name}`);
      return result;
    };
    const controller = new DrawbridgeController({
      leaves: {
        south: { joint: joint(south, "drawbridge_leaf_hinge"), openTargetRad: Math.PI * 75 / 180, lock: joint(southLock, "drawbridge_lock_bolt") },
        north: { joint: joint(north, "drawbridge_leaf_hinge"), openTargetRad: Math.PI * 75 / 180, lock: joint(northLock, "drawbridge_lock_bolt") },
      },
      laneBarrier: joint(barrier, "toll_barrier_hinge"),
      lockStableTimeS: 0.1,
    });
    const states = new Set<string>();
    const update = () => {
      states.add(controller.getSnapshot().state);
      const snapshot = controller.update(DT);
      states.add(snapshot.state);
      assert.equal(snapshot.deckTraversable, snapshot.locked);
      if (!snapshot.locked) assert.equal(snapshot.trafficBlocked, true);
      if (!snapshot.trafficBlocked) {
        assert.equal(snapshot.locked, true);
        assert.ok(Object.values(snapshot.leaves).every((value) => Math.abs(value) < 0.015));
        assert.ok(Object.values(snapshot.locks).every((value) => Math.abs(value - 0.2) < 0.008));
      }
      world.step();
      return snapshot;
    };
    const waitFor = (state: string, seconds = 240) => {
      for (let i = 0; i < seconds / DT; i++) if (update().state === state) return;
      assert.fail(`Drawbridge did not reach ${state}: ${JSON.stringify(controller.getSnapshot())}`);
    };

    controller.requestOpen();
    waitFor("open");
    assert.equal(controller.getSnapshot().trafficBlocked, true);
    assert.ok(Math.abs(controller.getSnapshot().laneBarrier) < 0.015);
    controller.requestClosed();
    waitFor("closed");
    assert.equal(controller.getSnapshot().locked, true);
    assert.equal(controller.getSnapshot().trafficBlocked, false);
    for (const state of ["closing-barrier", "unlocking", "opening", "open", "closing", "locking", "opening-barrier", "closed"]) {
      assert.ok(states.has(state), `Missing physical sequencer state ${state}`);
    }

    controller.requestOpen();
    waitFor("opening");
    for (const assembly of [south, north]) assembly.body("drawbridge_leaf_hinge")!.setBodyType(RAPIER.RigidBodyType.Fixed, true);
    for (let i = 0; i < 2 / DT; i++) update();
    assert.equal(controller.getSnapshot().state, "opening");
    assert.equal(controller.getSnapshot().trafficBlocked, true);
    assert.equal(controller.getSnapshot().deckTraversable, false);
    assert.ok(Math.abs(controller.getSnapshot().laneBarrier) < 0.015);
  } finally {
    world.free();
    for (const bundle of [southBundle, northBundle, southLockBundle, northLockBundle, barrierBundle]) disposeKhrBundle(bundle);
  }
});

test("physical control names resolve to elevator, escalator, and drawbridge commands", () => {
  assert.deepEqual(resolveUrbanMechanismControl("call_floor_2"), { mechanism: "elevator", action: "call", floor: 2 });
  assert.deepEqual(resolveUrbanMechanismControl("cab_floor_1"), { mechanism: "elevator", action: "selectFloor", floor: 1 });
  assert.deepEqual(resolveUrbanMechanismControl("escalator_direction_up"), { mechanism: "escalator", action: "direction", direction: "up" });
  assert.deepEqual(resolveUrbanMechanismControl("escalator_direction_down"), { mechanism: "escalator", action: "direction", direction: "down" });
  assert.deepEqual(resolveUrbanMechanismControl("drawbridge_toggle"), { mechanism: "drawbridge", action: "toggle" });
  assert.equal(resolveUrbanMechanismControl("cab_right_glass"), null);
});
