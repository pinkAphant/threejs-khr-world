import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import type { RapierRigidBody } from "@react-three/rapier";
import { FixedSimulationClock, FIXED_SIMULATION_DT, MAX_SIMULATION_SUBSTEPS } from "../src/core/simulationClock";
import {
  evaluateInlandSurface,
  evaluateOceanSurface,
  evaluateSphericalSurface,
  evaluateTrochoidalWave,
  stepWatercraftHydrodynamics,
  type WaveSample,
} from "../src/core/water";
import {
  SPEEDBOAT_HULL_CONTRACT,
  SPEEDBOAT_HULL_STATIONS,
  SPEEDBOAT_HULL_VOLUME_M3,
} from "../src/core/boatHull";

function wave(): WaveSample {
  return { dispX: 0, dispY: 0, dispZ: 0, velX: 0, velY: 0, velZ: 0, jacobian: 1 };
}

test("fixed clock produces identical simulated time at 10/30/60/120 FPS", () => {
  for (const fps of [10, 30, 60, 120]) {
    const clock = new FixedSimulationClock();
    const frames = fps * 5;
    for (let i = 0; i < frames; i++) clock.advance(1 / fps);
    assert.ok(Math.abs(clock.time - 5) < 1e-8, `${fps} FPS produced ${clock.time}`);
  }
  const stalled = new FixedSimulationClock();
  stalled.advance(1);
  assert.equal(stalled.frameSteps, MAX_SIMULATION_SUBSTEPS);
  assert.ok(stalled.accumulator < FIXED_SIMULATION_DT);
  stalled.resetAccumulator();
  assert.equal(stalled.frameSteps, 0);
  assert.equal(stalled.accumulator, 0);
});

test("ocean CPU sampler independently inverts steep displaced source positions", () => {
  const seabed = -1.2;
  const level = 0;
  const shoal = Math.max(0.06, Math.min(1, (level - seabed + 0.5) / 5.5));
  for (const [sourceX, sourceZ, time] of [
    [17.3, -22.8, 3.75],
    [-48.2, 7.1, 0.4],
    [3.8, 64.5, 11.2],
    [-103.7, -81.4, 27.9],
  ]) {
    const expected = evaluateTrochoidalWave(sourceX, sourceZ, time, wave(), shoal);
    const worldX = sourceX + expected.dispX;
    const worldZ = sourceZ + expected.dispZ;
    const actual = evaluateOceanSurface(worldX, worldZ, time, seabed, level, wave());
    for (const key of ["dispX", "dispY", "dispZ", "velX", "velY", "velZ", "jacobian"] as const) {
      assert.ok(Math.abs(actual[key] - expected[key]) < 1e-9, `source (${sourceX}, ${sourceZ}) ${key}: ${actual[key]} vs ${expected[key]}`);
    }
  }
});

test("inland and spherical CPU equations match their GLSL terms", () => {
  const x = 12.4;
  const z = -8.1;
  const time = 2.3;
  const inland = evaluateInlandSurface(x, z, time, -3, 0, wave());
  const expectedInland = Math.sin(x * 0.32 + time * 1.4) * 0.045 + Math.cos(z * 0.27 - time * 1.1) * 0.035;
  assert.ok(Math.abs(inland.dispY - expectedInland) < 1e-12);

  const spherical = evaluateSphericalSurface(x, 4.2, z, time, 0.6, wave());
  const expectedSpherical = (Math.sin(x * 0.34 + z * 0.27 - time * 2.1) * 0.16 + Math.cos(4.2 * 0.41 - x * 0.29 + time * 1.7) * 0.11) * 0.6;
  assert.ok(Math.abs(spherical.dispY - expectedSpherical) < 1e-12);
});

test("speedboat stations conserve the integrated hull volume and support the collider mass", () => {
  assert.equal(SPEEDBOAT_HULL_STATIONS.length, 8);
  const stationVolume = SPEEDBOAT_HULL_STATIONS.reduce((sum, station) => sum + station.volumeM3, 0);
  assert.ok(SPEEDBOAT_HULL_VOLUME_M3 > 0);
  assert.ok(Math.abs(stationVolume - SPEEDBOAT_HULL_VOLUME_M3) < 1e-6, `${stationVolume} vs ${SPEEDBOAT_HULL_VOLUME_M3}`);
  assert.ok(SPEEDBOAT_HULL_VOLUME_M3 * 1025 > SPEEDBOAT_HULL_CONTRACT.massKg);
});

class MockBoatBody {
  p = { x: 0, y: 0.2, z: 0 };
  v = { x: 0, y: 0, z: 0 };
  a = { x: 0, y: 0, z: 0 };
  q = { x: 0, y: 0, z: 0, w: 1 };
  isValid() { return true; }
  translation() { return this.p; }
  rotation() { return this.q; }
  linvel() { return this.v; }
  angvel() { return this.a; }
  mass() { return SPEEDBOAT_HULL_CONTRACT.massKg; }
  gravityScale() { return 1; }
  applyImpulse(impulse: { x: number; y: number; z: number }) {
    this.v.x += impulse.x / this.mass();
    this.v.y += impulse.y / this.mass();
    this.v.z += impulse.z / this.mass();
  }
  applyImpulseAtPoint(impulse: { x: number; y: number; z: number }) { this.applyImpulse(impulse); }
  applyTorqueImpulse() {}
  setAngvel(value: { x: number; y: number; z: number }) { this.a = { ...value }; }
  integrate() {
    this.p.x += this.v.x * FIXED_SIMULATION_DT;
    this.p.y += this.v.y * FIXED_SIMULATION_DT;
    this.p.z += this.v.z * FIXED_SIMULATION_DT;
  }
}

function simulate(fps: number): MockBoatBody {
  const body = new MockBoatBody();
  const rapierBody = body as unknown as RapierRigidBody;
  const clock = new FixedSimulationClock();
  const gravity = new THREE.Vector3();
  const gravityField = () => gravity.set(0, -9.81, 0);
  const water = { kind: "planar" as const, levelY: 0, densityKgM3: 1025, seabedAt: () => -20 };
  for (let frame = 0; frame < fps * 5; frame++) {
    clock.advance(1 / fps);
    for (let step = 0; step < clock.frameSteps; step++) {
      body.applyImpulse({ x: 0, y: -9.81 * body.mass() * FIXED_SIMULATION_DT, z: 0 });
      stepWatercraftHydrodynamics(
        rapierBody,
        { throttle: 0.2, steer: 0, boost: false },
        gravityField,
        water,
        clock.stepTime(step),
        FIXED_SIMULATION_DT,
      );
      body.integrate();
    }
  }
  return body;
}

test("boat state is independent of render schedule under identical inputs", () => {
  const reference = simulate(60);
  for (const fps of [10, 30, 120]) {
    const actual = simulate(fps);
    for (const key of ["x", "y", "z"] as const) {
      assert.ok(Math.abs(actual.p[key] - reference.p[key]) < 1e-8, `${fps} FPS position ${key}: ${actual.p[key]} vs ${reference.p[key]}`);
      assert.ok(Math.abs(actual.v[key] - reference.v[key]) < 1e-8, `${fps} FPS velocity ${key}`);
    }
  }
});
