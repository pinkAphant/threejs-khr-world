import test from "node:test";
import assert from "node:assert/strict";
import {
  ESCALATOR_ANGLE_RAD,
  ESCALATOR_LANDING_M,
  ESCALATOR_LENGTH_M,
  ESCALATOR_PATH_LENGTH_M,
  ESCALATOR_RUN_M,
  ESCALATOR_RISE_M,
  ESCALATOR_SLOPE_LENGTH_M,
  ESCALATOR_STEP_DEPTH_M,
  ESCALATOR_STEP_THICKNESS_M,
  ESCALATOR_WIDTH_M,
  EscalatorController,
  escalatorHorizontalToPathDistance,
  escalatorStepVisualPosition,
  escalatorSupportHeightAt,
  sampleEscalatorPath,
  type Vec3Tuple,
} from "../src/core/escalatorController";

function close(actual: number, expected: number, tolerance = 1e-9): void {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} != ${expected}`);
}

class MockVisual {
  position = {
    value: [0, 0, 0] as Vec3Tuple,
    set: (x: number, y: number, z: number) => {
      this.position.value = [x, y, z];
    },
  };
}

test("exact 30-degree geometry has 6 m slope, 3000sqrt(3) mm run, and equal landings", () => {
  close(ESCALATOR_WIDTH_M, 3);
  close(ESCALATOR_LENGTH_M, 9);
  close(ESCALATOR_RISE_M, 3);
  close(ESCALATOR_SLOPE_LENGTH_M, 6);
  close(ESCALATOR_RUN_M, 3000 * Math.sqrt(3) / 1000);
  close(2 * ESCALATOR_LANDING_M + ESCALATOR_RUN_M, 9);
  close(Math.hypot(ESCALATOR_RUN_M, ESCALATOR_RISE_M), 6);
  close(Math.atan2(ESCALATOR_RISE_M, ESCALATOR_RUN_M), ESCALATOR_ANGLE_RAD);
  close(ESCALATOR_ANGLE_RAD * 180 / Math.PI, 30);
  close(ESCALATOR_PATH_LENGTH_M, 2 * ESCALATOR_LANDING_M + 6);

  const lower = sampleEscalatorPath(0);
  const middle = sampleEscalatorPath(ESCALATOR_LANDING_M + 3);
  const upper = sampleEscalatorPath(ESCALATOR_PATH_LENGTH_M);
  assert.deepEqual(lower.position, [0, 0, 0]);
  assert.equal(middle.segment, "incline");
  close(middle.position[1], 1.5);
  close(middle.position[2], ESCALATOR_LANDING_M + 3 * Math.cos(ESCALATOR_ANGLE_RAD));
  close(upper.position[1], 3);
  close(upper.position[2], 9);
  close(escalatorHorizontalToPathDistance(middle.position[2]), middle.distance);
});

test("step visuals stay synchronized and never sink through ramps or landings", () => {
  const visuals = Array.from({ length: 24 }, () => new MockVisual());
  const controller = new EscalatorController({ stepVisuals: visuals, direction: "up", speedMps: 0.5 });
  controller.update(0.75);

  for (const visual of visuals) {
    const [, y, z] = visual.position.value;
    const bottom = y - ESCALATOR_STEP_THICKNESS_M / 2;
    const highestSupport = Math.max(
      escalatorSupportHeightAt(z - ESCALATOR_STEP_DEPTH_M / 2),
      escalatorSupportHeightAt(z),
      escalatorSupportHeightAt(z + ESCALATOR_STEP_DEPTH_M / 2),
    );
    close(bottom, highestSupport);
    assert.ok(z >= 0 && z <= ESCALATOR_LENGTH_M);
  }

  const phaseUp = controller.snapshot().phaseM;
  close(phaseUp, 0.375);
  controller.setDirection("down");
  controller.update(1.25);
  close(controller.snapshot().phaseM, ESCALATOR_PATH_LENGTH_M - 0.25);
  for (const visual of visuals) {
    const expected = escalatorStepVisualPosition(0);
    assert.equal(visual.position.value.length, expected.length);
  }
});

test("a standing rider rides up and down while remaining supported and bounded", () => {
  const controller = new EscalatorController({ speedMps: 0.5, maxRiderStepM: 0.05 });
  controller.attachRider("player", [0.2, 0, 0.25]);
  controller.attachRider("luggage", [-0.4, 0, 0.25]);
  controller.setDirection("up");
  controller.update(6);

  const player = controller.rider("player")!;
  assert.equal(player.position[0], 0.2);
  close(player.position[1], escalatorSupportHeightAt(player.position[2]));
  assert.ok(player.velocity[1] > 0 && player.velocity[2] > 0);
  assert.equal(controller.rider("luggage")!.position[0], -0.4);

  controller.update(100);
  const top = controller.rider("player")!;
  close(top.distance, ESCALATOR_PATH_LENGTH_M);
  close(top.position[1], 3);
  close(top.position[2], 9);
  assert.equal(top.atUpperEnd, true);
  assert.deepEqual(top.velocity, [0, 0, 0]);

  const supportBeforeReverse = escalatorSupportHeightAt(4.5);
  controller.setDirection("down");
  close(escalatorSupportHeightAt(4.5), supportBeforeReverse);
  controller.update(6);
  const descending = controller.rider("player")!;
  assert.ok(descending.velocity[1] < 0 && descending.velocity[2] < 0);
  close(descending.position[1], escalatorSupportHeightAt(descending.position[2]));

  controller.update(100);
  const bottom = controller.rider("player")!;
  close(bottom.distance, 0);
  close(bottom.position[1], 0);
  close(bottom.position[2], 0);
  assert.equal(bottom.atLowerEnd, true);
  controller.setDirection("up");
  assert.ok(controller.rider("player")!.velocity[2] > 0, "reverse from the lower comb is not stranded");
});

test("visual wrap is separate from rider endpoint clamping", () => {
  const visuals = [new MockVisual(), new MockVisual(), new MockVisual()];
  const controller = new EscalatorController({ stepVisuals: visuals, direction: "up", speedMps: 1 });
  controller.attachRider("player", [0, 3, 8.9]);
  controller.update(20);
  assert.ok(controller.snapshot().phaseM < ESCALATOR_PATH_LENGTH_M);
  assert.equal(controller.rider("player")!.atUpperEnd, true);
  assert.equal(controller.rider("player")!.position[2], 9);
});

test("footprint, support, speed, and time inputs are validated", () => {
  const controller = new EscalatorController();
  assert.throws(() => controller.attachRider("side", [1.51, 0, 0]), /footprint/);
  assert.throws(() => controller.attachRider("air", [0, 1, 0]), /not standing/);
  assert.throws(() => controller.attachRider("beyond", [0, 0, 9.1]), /footprint/);
  assert.throws(() => controller.setSpeed(-0.1), /speed/);
  assert.throws(() => controller.setSpeed(1.1), /speed/);
  assert.throws(() => controller.update(-1), /dt/);
  assert.throws(() => controller.setDirection("sideways" as "up"), /direction/);
  assert.equal(controller.detachRider("missing"), false);
});
