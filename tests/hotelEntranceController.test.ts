import test from "node:test";
import assert from "node:assert/strict";
import {
  HotelEntranceController,
  HOTEL_ENTRANCE_JOINT_NAMES,
  type HotelEntranceActor,
} from "../src/core/hotelEntranceController";

class FakeJoint {
  commands: number[] = [];
  measured: number | undefined;

  configureMotorPosition(target: number): void {
    this.commands.push(target);
  }

  translation(): number | undefined {
    return this.measured;
  }
}

function setup() {
  const left = new FakeJoint();
  const right = new FakeJoint();
  const controller = new HotelEntranceController({ joints: { left, right } });
  return { left, right, controller };
}

function actor(z: number, velocityZ = 0): HotelEntranceActor {
  return { position: { x: 0, y: 1, z }, velocity: { x: 0, y: 0, z: velocityZ } };
}

test("hotel entrance uses the authored joint names and drives both physics leaves", () => {
  assert.deepEqual(HOTEL_ENTRANCE_JOINT_NAMES, {
    left: "hotel_entry_left",
    right: "hotel_entry_right",
  });
  const { left, right, controller } = setup();
  controller.update(1 / 60, [actor(3)]);
  assert.equal(left.commands.at(-1), 1.15);
  assert.equal(right.commands.at(-1), 1.15);
  assert.equal(controller.snapshot().phase, "opening");
});

test("approach sensor fully opens both leaves before an ordinary player reaches the aperture", () => {
  const { controller } = setup();
  let z = 3.2;
  let sawAperture = false;
  for (let i = 0; i < 180; i++) {
    const state = controller.update(1 / 60, [actor(z, -2)]);
    if (z <= 0.85) {
      sawAperture = true;
      assert.equal(state.fullyOpen, true, `door was not open at z=${z}`);
    }
    z -= 2 / 60;
  }
  assert.equal(sawAperture, true);
  assert.equal(controller.snapshot().phase, "open");
});

test("velocity prediction opens early for a fast actor outside the proximity zone", () => {
  const { controller } = setup();
  const state = controller.update(1 / 60, [actor(8, -12)]);
  assert.equal(state.approachOccupied, true);
  assert.equal(state.phase, "opening");
  assert.equal(state.targetTravelMeters, 1.15);
});

test("aperture occupancy holds the door and closing reverses immediately", () => {
  const { controller } = setup();
  controller.update(1, [actor(2)]);
  assert.equal(controller.snapshot().phase, "open");
  controller.update(3.2, []);
  assert.equal(controller.snapshot().phase, "closed");

  controller.update(1, [actor(2)]);
  controller.update(2.1, []);
  assert.equal(controller.snapshot().phase, "closing");
  const reversed = controller.update(1 / 60, [actor(0.1)]);
  assert.equal(reversed.apertureOccupied, true);
  assert.equal(reversed.phase, "opening");
  assert.equal(reversed.targetTravelMeters, 1.15);
});

test("hold timer expires and both leaves close without an actor", () => {
  const { controller } = setup();
  controller.update(1, [actor(2)]);
  controller.update(2.1, []);
  assert.equal(controller.snapshot().phase, "closing");
  const state = controller.update(1.2, []);
  assert.equal(state.phase, "closed");
  assert.equal(state.leftTravelMeters, 0);
  assert.equal(state.rightTravelMeters, 0);
  assert.equal(state.targetTravelMeters, 0);
});

test("manual accessibility override and disabled interlock are explicit", () => {
  const { controller } = setup();
  controller.setManualOpen(true);
  controller.update(1, []);
  assert.equal(controller.snapshot().phase, "open");
  controller.update(3, []);
  assert.equal(controller.snapshot().phase, "open");
  controller.setEnabled(false);
  controller.update(3.2, [actor(0)]);
  assert.equal(controller.snapshot().phase, "closed");
  controller.update(1, [actor(0)]);
  assert.equal(controller.snapshot().phase, "closed");
});

test("large frame deltas are integrated in bounded deterministic slices", () => {
  const a = setup();
  const b = setup();
  a.controller.update(1, [actor(2)]);
  for (let i = 0; i < 60; i++) b.controller.update(1 / 60, [actor(2)]);
  assert.deepEqual(a.controller.snapshot(), b.controller.snapshot());
  assert.throws(() => a.controller.update(Number.NaN), /deltaSeconds/);
});

test("measured joint translations are authoritative for the fully-open state", () => {
  const { left, right, controller } = setup();
  left.measured = 0;
  right.measured = 0;
  controller.update(2, [actor(2)]);
  assert.equal(controller.snapshot().phase, "opening");
  left.measured = 1.15;
  right.measured = 1.15;
  controller.update(1 / 60, [actor(2)]);
  assert.equal(controller.snapshot().phase, "open");
});

test("measured leaves engage within two millimetres without accepting partial travel", () => {
  const { left, right, controller } = setup();
  left.measured = 0;
  right.measured = 0;
  controller.update(2, [actor(2)]);
  left.measured = 1.147;
  right.measured = 1.147;
  controller.update(1 / 60, [actor(2)]);
  assert.equal(controller.snapshot().phase, "opening");
  left.measured = 1.1485;
  right.measured = 1.1485;
  controller.update(1 / 60, [actor(2)]);
  assert.equal(controller.snapshot().phase, "open");
  controller.update(3, []);
  left.measured = 0.0015;
  right.measured = 0.0015;
  controller.update(1 / 60, []);
  assert.equal(controller.snapshot().phase, "closed");
});

test("invalid or incomplete controller configuration fails before driving a joint", () => {
  const { left, right } = setup();
  assert.throws(() => new HotelEntranceController({ joints: { left, right }, travelMeters: 0 }), /travelMeters/);
  assert.throws(() => new HotelEntranceController({
    joints: { left, right },
    apertureRadiusMeters: 4,
    approachRadiusMeters: 3,
  }), /apertureRadiusMeters/);
});
