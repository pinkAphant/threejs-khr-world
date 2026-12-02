import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import RAPIER from "@dimforge/rapier3d-compat";
import { parseVerticalCityRecipe } from "../src/integration/verticalCityRecipe";
import {
  loadVerticalCity,
  runVerticalCityElevatorCheck,
  runVerticalCityEscalatorCheck,
  runVerticalCityHotelEntranceCheck,
  runVerticalCityCurtainChecks,
  runVerticalCityTraversalChecks,
} from "../src/integration/verticalCityRuntime";

const runtimeRoot = fileURLToPath(new URL("../", import.meta.url));
const cubicWaveRoot = path.resolve(runtimeRoot, "../CubicWave");
const assetDirectory = path.join(cubicWaveRoot, "out_sand3d");
const recipe = parseVerticalCityRecipe(await readFile(path.join(cubicWaveRoot, "delivery/vertical-city/vertical-city.json"), "utf8"));
await RAPIER.init({});

test("serialized full city loads real GLBs into Three and Rapier with stable resources across three cycles", { timeout: 300_000 }, async () => {
  const resourceCycles: unknown[] = [];
  const physicsCycles: unknown[] = [];
  for (let cycle = 0; cycle < 3; cycle++) {
    const city = await loadVerticalCity({ recipe, assetDirectory, rapier: RAPIER });
    try {
      const expectedGlbs = new Set([...recipe.modules.map((module) => module.glb), ...recipe.rciLots.map((lot) => `${lot.assetId}.glb`)]);
      assert.equal(city.counts.authoredModules, recipe.modules.length);
      assert.equal(city.counts.rciLots, 4);
      assert.equal(city.counts.instances, recipe.modules.length + 4);
      assert.equal(city.counts.uniqueGlbs, expectedGlbs.size);
      assert.equal(city.mechanisms.size, 4);
      assert.equal(city.templates.size, expectedGlbs.size);
      assert.ok(city.counts.meshes > 100);
      assert.ok(city.counts.bodies > 600);
      assert.ok(city.counts.colliders > 600);
      assert.ok(city.counts.joints > 10);
      assert.equal(city.world.bodies.len(), city.counts.bodies);
      assert.equal(city.world.colliders.len(), city.counts.colliders);
      assert.equal(city.world.impulseJoints.len(), city.counts.joints);
      assert.ok(city.scene.children.length >= recipe.modules.length + 4);
      assert.ok(city.resourceCounts.geometries > 0);
      assert.ok(city.resourceCounts.materials > 0);
      resourceCycles.push(city.resourceCounts);
      physicsCycles.push({ bodies: city.counts.bodies, colliders: city.counts.colliders, joints: city.counts.joints });
      for (const bundle of city.templates.values()) {
        for (const body of bundle.bodies) {
          assert.ok([...body.localPosition, ...body.localQuaternion].every(Number.isFinite), body.nodeName);
          assert.ok(Math.abs(Math.hypot(...body.localQuaternion) - 1) < 1e-5, body.nodeName);
          for (const collider of body.colliders) {
            assert.ok([...collider.localPosition, ...collider.localQuaternion].every(Number.isFinite), body.nodeName);
            if (collider.shape.type === "trimesh") {
              assert.ok(collider.shape.vertices.length >= 9);
              assert.ok(collider.shape.indices.length >= 3);
              assert.ok(collider.shape.vertices.every(Number.isFinite));
            }
          }
          if (body.joint) {
            assert.ok(Math.abs(Math.hypot(...body.joint.axis) - 1) < 1e-6, body.nodeName);
            assert.ok(body.joint.limits === null || body.joint.limits.every(Number.isFinite), body.nodeName);
          }
        }
      }
      const roof = city.templates.get("c12_roof_urban_access_3x3.glb");
      const curtain = city.templates.get("c12_curtain_blackout_3m.glb");
      const guestRoom = city.templates.get("c12_hotel_room_standard_6x9.glb");
      assert.ok(roof && roof.bodies.length > 0 && roof.scene.children.length > 0);
      assert.ok(curtain && curtain.bodies.some((body) => body.joint?.kind === "prismatic"));
      assert.ok(guestRoom && guestRoom.bodies.some((body) => body.joint?.kind === "revolute"));
    } finally {
      city.dispose();
    }
    assert.equal(city.world.bodies.len(), 0);
    assert.equal(city.world.colliders.len(), 0);
    assert.equal(city.world.impulseJoints.len(), 0);
  }
  assert.deepEqual(resourceCycles[1], resourceCycles[0]);
  assert.deepEqual(resourceCycles[2], resourceCycles[0]);
  assert.deepEqual(physicsCycles[1], physicsCycles[0]);
  assert.deepEqual(physicsCycles[2], physicsCycles[0]);
});

test("both compact elevators complete measured 0 to 2 to 1 to 0 rides with a dynamic rider", { timeout: 180_000 }, async () => {
  for (const mechanism of recipe.liveMechanisms.filter((candidate) => candidate.kind === "elevator")) {
    const result = await runVerticalCityElevatorCheck({ recipe, mechanismId: mechanism.id, assetDirectory, rapier: RAPIER });
    assert.equal(result.status, "run", result.error);
    assert.deepEqual(result.visitedFloors, [0, 2, 1, 0]);
    assert.ok(result.maxFloorErrorM <= 0.035);
    assert.ok(result.maxRiderErrorM < 0.18);
    assert.equal(result.maxUnsafeMovingFrames <= 1, true);
  }
});

test("both escalators complete real up and down rides with a dynamic rider", { timeout: 180_000 }, async () => {
  for (const mechanism of recipe.liveMechanisms.filter((candidate) => candidate.kind === "escalator")) {
    const result = await runVerticalCityEscalatorCheck({ recipe, mechanismId: mechanism.id, assetDirectory, rapier: RAPIER });
    assert.equal(result.status, "run", result.error);
    assert.equal(result.upCompleted, true);
    assert.equal(result.downCompleted, true);
    assert.ok(result.maxSupportErrorM < 0.16);
    assert.equal(result.supportRayHits, 3);
  }
});

test("hotel arrival opens both real entrance joints and closes them after departure", { timeout: 60_000 }, async () => {
  const result = await runVerticalCityHotelEntranceCheck({ recipe, assetDirectory, rapier: RAPIER });
  assert.equal(result.status, "run", result.error);
  assert.equal(result.opened, true);
  assert.equal(result.closedAfterDeparture, true);
  assert.ok(result.maxLeftTravelM > 1.1);
  assert.ok(result.maxRightTravelM > 1.1);
});

test("all six assembled curtain packs open, half-close, and close through twelve real joints", { timeout: 180_000 }, async () => {
  const results = await runVerticalCityCurtainChecks({ recipe, assetDirectory, rapier: RAPIER });
  assert.equal(results.length, 6);
  assert.equal(results.reduce((sum, result) => sum + result.joints.length, 0), 12);
  for (const result of results) {
    assert.equal(result.status, "run", result.error);
    assert.equal(result.joints.length, 2);
    assert.ok(result.maxOpenErrorM < 0.025);
    assert.ok(result.maxHalfErrorM < 0.025);
    assert.ok(result.maxClosedErrorM < 0.025);
  }
});

test("dynamic capsules complete every contracted route in the assembled city", { timeout: 900_000 }, async () => {
  const results = await runVerticalCityTraversalChecks({ recipe, assetDirectory, rapier: RAPIER });
  assert.deepEqual(results.map((result) => result.id), recipe.routes.map((route) => route.id));
  for (const result of results) {
    const route = recipe.routes.find((candidate) => candidate.id === result.id)!;
    assert.equal(result.status, "run", result.error);
    assert.equal(result.completedWaypoints, result.totalWaypoints);
    assert.ok(result.maxVerticalErrorM < 0.5);
    assert.ok(Number.isFinite(result.elapsedSimSeconds));
    assert.deepEqual([...(result.openedDoorJoints ?? [])].sort(), [...(route.doorJointNames ?? [])].sort());
    if (route.doorJointNames?.length) assert.ok((result.maxDoorErrorRad ?? Infinity) < 0.05);
  }
  assert.ok(results.find((result) => result.id === "hotel-covered-arrival")?.entranceOpened);
  const tower = results.find((result) => result.id === "tower-roof-stair-route")!;
  assert.equal(tower.highestStoreyReached, 12);
  assert.ok(tower.finalPosition);
  assert.ok(Math.abs(tower.finalPosition[0] + 17.25) < 0.3);
  assert.ok(Math.abs(tower.finalPosition[1] - 36.9) < 0.5);
  assert.ok(Math.abs(tower.finalPosition[2] - 12.6) < 0.3);
});
