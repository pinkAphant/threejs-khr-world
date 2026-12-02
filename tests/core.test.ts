import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import {
  latticePose,
  localSockets,
  poseEq,
  snapPose,
  worldSockets,
} from "@khr3/c12";
import { seedFrom } from "@khr3/roads";
import {
  buildKolmogorovWorld,
  evaluateHighwayBiome,
  evaluateInfiniteCrossroadY,
  evaluateInfiniteCrossroadZ,
  evaluateInfiniteHighwayX,
  evaluateInfiniteHighwayY,
} from "../src/core/kolmogorov";
import {
  createHouseRecipe,
  instantiateHouseRecipe,
  parseHouseRecipe,
  serializeHouseRecipe,
  STARTER_HOUSE_RECIPE,
} from "../src/core/houseRecipes";
import { evaluateMultiPlanetGravity, getPlanetoidSpecs } from "../src/core/planetoids";

test("C12 six-triangle socket ring closes with exact equality", () => {
  const own = localSockets("FoundationTriangle").findIndex((s) => s.kind === "edge" && s.yaw === 10);
  let pose = latticePose(8, 4, 0);
  const first = pose;
  for (let i = 0; i < 6; i++) {
    const target = worldSockets("FoundationTriangle", pose).find(
      (s) => s.kind === "edge" && s.yaw === (2 + pose.yaw) % 12,
    );
    assert.ok(target);
    pose = snapPose("FoundationTriangle", target, own);
  }
  assert.equal(poseEq(pose, first), true);
});

test("house recipe JSON round trip preserves every exact module coordinate", () => {
  const recipe = createHouseRecipe("test-house", "Test House", STARTER_HOUSE_RECIPE.modules);
  const roundTripped = parseHouseRecipe(serializeHouseRecipe(recipe));
  assert.deepEqual(roundTripped, recipe);
  const pieces = instantiateHouseRecipe(roundTripped, { xSteps: 48, ySteps: 24, zSteps: -96, yaw: 7 });
  assert.ok(pieces.length > 100);
  assert.ok(pieces.every((piece) => piece.pose.yaw >= 0 && piece.pose.yaw < 12));
  assert.throws(() => parseHouseRecipe("{not-json"), /Invalid house recipe JSON/);
  assert.throws(() => createHouseRecipe("bad", "Bad", []), /1\.\.256 modules/);
  assert.throws(() => createHouseRecipe("bad", "Bad", [{ ...STARTER_HOUSE_RECIPE.modules[0], yaw: 12 }]), /yaw/);
});

test("island ring road is closed and its graded terrain agrees with spline elevations", () => {
  const world = buildKolmogorovWorld("K7M9P2QR", "island", [], 0);
  assert.equal(world.roadClosed, true);
  assert.equal(world.roadNetworks[0].kind, "primary");
  assert.ok(world.roadSamples.length > 1000);
  for (let i = 0; i < world.roadSamples.length; i += 137) {
    const sample = world.roadSamples[i];
    const ground = world.sampleSeabedOrGround(sample.x, sample.z);
    assert.ok(Math.abs(ground - sample.y) < 0.002, `road/terrain mismatch at ${i}: ${ground} vs ${sample.y}`);
  }
});

test("island berth and full outward channel preserve speedboat clearance", () => {
  const world = buildKolmogorovWorld("K7M9P2QR", "island", []);
  assert.ok(world.boatSpawn, "Expected island boatSpawn");
  const [bx, , bz] = world.boatSpawn!.pos;
  const heading = world.boatSpawn!.rotY;
  assert.ok(world.sampleSeabedOrGround(bx, bz) < -2.5, "Boat berth must have >2.5m water depth");

  for (let distance = 0; distance <= 600; distance += 5) {
    for (const lane of [-12, 0, 12]) {
      const x = bx + Math.sin(heading) * distance + Math.cos(heading) * lane;
      const z = bz + Math.cos(heading) * distance - Math.sin(heading) * lane;
      const bed = world.sampleSeabedOrGround(x, z);
      assert.ok(
        bed < -4,
        `Channel sandbar at ${distance}m, lane ${lane}m (${x.toFixed(2)}, ${z.toFixed(2)}): depth=${(-bed).toFixed(2)}m`,
      );
    }
  }
});

test("perpendicular crossroads hit the exact main-road intersection after smoothing", () => {
  const seed = seedFrom("K7M9P2QR");
  for (const crossZ of [-3072, -1536, 0, 1536, 3072]) {
    const x = evaluateInfiniteHighwayX(seed, crossZ);
    assert.ok(Math.abs(evaluateInfiniteCrossroadZ(seed, crossZ, x) - crossZ) < 1e-10);
    assert.ok(Math.abs(evaluateInfiniteCrossroadY(seed, crossZ, x) - evaluateInfiniteHighwayY(seed, crossZ)) < 1e-10);
  }
});

test("infinite highway climate is deterministic and varies over long drives", () => {
  const seed = seedFrom("K7M9P2QR");
  const values: number[] = [];
  for (let z = -12000; z <= 12000; z += 1500) {
    const a = evaluateHighwayBiome(seed, 0, z);
    const b = evaluateHighwayBiome(seed, 0, z);
    assert.deepEqual(a, b);
    values.push(Math.round(a.arid * 10));
  }
  assert.ok(new Set(values).size >= 4, `insufficient biome variation: ${values.join(",")}`);
});

test("user free splines join the render and terrain road network", () => {
  const world = buildKolmogorovWorld("K7M9P2QR", "racetrack", [{
    id: "user-road-test", t: "spline", closed: false, halfWidth: 3, snap: "free",
    points: [{ x: -80, z: -40 }, { x: -30, z: 20 }, { x: 40, z: 60 }],
  }]);
  const user = world.roadNetworks.find((road) => road.id === "user-road-test");
  assert.ok(user);
  assert.ok(user.samples.length > 10);
  for (const sample of [user.samples[0], user.samples[Math.floor(user.samples.length / 2)]]) {
    assert.ok(Math.abs(world.sampleSeabedOrGround(sample.x, sample.z) - sample.y) < 0.002);
  }
});

test("planet gravity remains finite and continuous through well handoffs", () => {
  const specs = getPlanetoidSpecs("K7M9P2QR");
  const out = new THREE.Vector3();
  for (const planet of specs) {
    evaluateMultiPlanetGravity(planet.center, specs, out);
    assert.ok(Number.isFinite(out.x + out.y + out.z));
  }
  const a = specs[0].center.clone().add(new THREE.Vector3(specs[0].radiusM, 0, 0));
  const b = specs[1].center.clone().add(new THREE.Vector3(-specs[1].radiusM, 0, 0));
  evaluateMultiPlanetGravity(a.clone().lerp(b, 0.499), specs, out);
  const before = out.clone();
  evaluateMultiPlanetGravity(a.clone().lerp(b, 0.501), specs, out);
  assert.ok(before.distanceTo(out) < 2, `discontinuous handoff: ${before.toArray()} -> ${out.toArray()}`);
});

test("closed road ribbons wrap and carriageway exactly matches collision roadbed", async () => {
  const { buildRoadRibbonGeometry } = await import("../src/core/kolmogorov");
  const samples = [
    { x: 0, y: 2, z: 0, tx: 0, tz: 1 },
    { x: 0, y: 2, z: 2, tx: 0, tz: 1 },
    { x: 0, y: 2, z: 4, tx: 0, tz: 1 },
  ];
  const wrapped = buildRoadRibbonGeometry(samples, 3, true);
  assert.equal(wrapped.getIndex()!.count, 3 * 4 * 6);
  const positions = wrapped.getAttribute("position");
  for (let row = 0; row < samples.length; row++) {
    for (const lane of [1, 2, 3]) assert.equal(positions.getY(row * 5 + lane), 2);
  }
  wrapped.dispose();

  const duplicated = buildRoadRibbonGeometry([samples[0], samples[1], samples[0]], 3, true);
  assert.equal(duplicated.getIndex()!.count, 2 * 4 * 6);
  duplicated.dispose();
});

test("math car torque reaches zero at redline and never resumes above it", async () => {
  const { bakeCurveLUT, evaluateCurveLUT } = await import("@pinkaphant/ecctrl/curves");
  const { MATH_CAR_TUNE } = await import("../src/core/mathCar");
  const curve = bakeCurveLUT(MATH_CAR_TUNE.engineTorqueCurveData!.points, 64);
  assert.ok(evaluateCurveLUT(0.94, curve) > 0);
  assert.equal(evaluateCurveLUT(1, curve), 0);
  assert.equal(evaluateCurveLUT(1.001, curve), 0);
  assert.equal(evaluateCurveLUT(1.5, curve), 0);
});

test("highway crossings reuse stable overlapping chunks without changing collision arrays", () => {
  const first = buildKolmogorovWorld("K7M9P2QR", "highway", [], 0);
  const second = buildKolmogorovWorld("K7M9P2QR", "highway", [], 1, undefined, first);
  const previous = new Map(first.chunks.map((chunk) => [chunk.key, chunk]));
  let reused = 0;
  for (const chunk of second.chunks) {
    const before = previous.get(chunk.key);
    if (!before) continue;
    reused++;
    assert.equal(chunk, before);
    assert.equal(chunk.heights, before.heights);
    assert.equal(chunk.rapierHeights, before.rapierHeights);
    assert.equal(chunk.normals, before.normals);
    assert.equal(second.sampleSeabedOrGround(chunk.centerX, chunk.centerZ), first.sampleSeabedOrGround(chunk.centerX, chunk.centerZ));
  }
  assert.equal(reused, 8);
  assert.equal(second.chunks.length, 10);
});

test("deferred highway chunk generation keeps road evaluation on the owning thread", () => {
  const first = buildKolmogorovWorld("K7M9P2QR", "highway", [], 0);
  const deferred = buildKolmogorovWorld("K7M9P2QR", "highway", [], 1, undefined, first, true);
  assert.equal(deferred.chunks.length, 0);
  assert.ok(deferred.road);
  assert.ok(Number.isFinite(deferred.sampleSeabedOrGround(12, 40)));
  const generated = buildKolmogorovWorld("K7M9P2QR", "highway", [], 1);
  const previous = new Map(first.chunks.map((chunk) => [chunk.key, chunk]));
  const merged = {
    ...deferred,
    chunks: generated.chunks.map((chunk) => previous.get(chunk.key) ?? chunk),
  };
  assert.equal(merged.chunks.length, 10);
  assert.equal(merged.chunks.filter((chunk) => previous.get(chunk.key) === chunk).length, 8);
});
