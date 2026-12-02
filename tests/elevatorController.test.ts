import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import {
  DEFAULT_CAB_DOORS,
  DEFAULT_ELEVATOR_FLOORS_M,
  ELEVATOR_LIFT_JOINT,
  ElevatorController,
  type ElevatorJoint,
} from "../src/core/elevatorController";

class MockJoint implements ElevatorJoint {
  readonly axis = new THREE.Vector3(0, 1, 0);
  readonly drive = { type: "linear" as const, mode: "force" as const, stiffness: 1000, damping: 50 };
  readonly targets: number[] = [];
  detached = false;
  positionTarget: number | null = 0;
  coordinate = 0;

  constructor(
    readonly nodeName: string,
    readonly limits: [number, number],
    readonly kind: "prismatic" | "revolute" | "fixed" = "prismatic",
  ) {}

  getCoordinate(): number {
    return this.coordinate;
  }

  applyTarget(target: number): void {
    this.positionTarget = target;
    this.targets.push(target);
  }
}

interface Rig {
  controller: ElevatorController;
  joints: Map<string, MockJoint>;
  lift: MockJoint;
}

function landingNames(floor: number): string[] {
  return [`landing_${floor}_door_left_slide`, `landing_${floor}_door_right_slide`];
}

function makeRig(): Rig {
  const joints = new Map<string, MockJoint>();
  const lift = new MockJoint(ELEVATOR_LIFT_JOINT, [0, 6]);
  joints.set(lift.nodeName, lift);
  const doorNames = [
    ...DEFAULT_CAB_DOORS,
    ...DEFAULT_ELEVATOR_FLOORS_M.flatMap((_, floor) => landingNames(floor)),
  ];
  for (const name of doorNames) {
    const left = name.includes("left");
    joints.set(name, new MockJoint(name, left ? [-0.6, 0] : [0, 0.6]));
  }
  const controller = new ElevatorController((name) => joints.get(name) ?? null);
  return { controller, joints, lift };
}

function settleDoors(rig: Rig): void {
  for (const [name, joint] of rig.joints) {
    if (name !== ELEVATOR_LIFT_JOINT) joint.coordinate = joint.positionTarget ?? 0;
  }
}

function arrive(rig: Rig, floor: number): void {
  rig.lift.coordinate = DEFAULT_ELEVATOR_FLOORS_M[floor];
  rig.controller.update(0);
  settleDoors(rig);
  rig.controller.update(0);
}

test("three-storey rides use real motor targets and measured joint arrivals", () => {
  const rig = makeRig();
  const { controller, lift } = rig;

  assert.equal(controller.selectFloor(2), true);
  assert.equal(lift.positionTarget, 6);
  assert.equal(controller.snapshot().phase, "moving");
  assert.equal(controller.snapshot().direction, "up");
  assert.equal(controller.selectFloor(2), false, "repeated floor buttons do not re-drive the joint");
  const driveCount = lift.targets.length;
  controller.call(2);
  assert.equal(lift.targets.length, driveCount);

  arrive(rig, 2);
  const top = controller.snapshot();
  assert.equal(top.phase, "open");
  assert.equal(top.currentFloor, 2);
  assert.equal(top.floorErrorM, 0);
  assert.equal(top.liftCoordinate, 6);
  assert.equal(top.liftTarget, 6);
  assert.equal(top.doors[DEFAULT_CAB_DOORS[0]].open, true);
  assert.equal(top.doors[landingNames(2)[0]].open, true);
  assert.equal(top.doors[landingNames(0)[0]].closed, true);
  assert.equal(top.doors[landingNames(1)[0]].closed, true);

  controller.update(2);
  settleDoors(rig);
  controller.update(0);
  assert.equal(controller.snapshot().phase, "idle");
  controller.call(0);
  assert.equal(lift.positionTarget, 0);
  assert.equal(controller.snapshot().direction, "down");
  arrive(rig, 0);
  assert.equal(controller.snapshot().currentFloor, 0);
  assert.equal(controller.snapshot().floorErrorM, 0);
  assert.ok(lift.targets.includes(6) && lift.targets.includes(0));
});

test("direction changes while moving retarget the physical lift without animation state", () => {
  const rig = makeRig();
  rig.controller.call(2);
  rig.lift.coordinate = 2.2;
  rig.controller.call(0);
  assert.equal(rig.lift.positionTarget, 0);
  assert.equal(rig.controller.snapshot().direction, "down");
  rig.controller.call(1);
  assert.equal(rig.lift.positionTarget, 3);
  assert.equal(rig.controller.snapshot().direction, "up");
  arrive(rig, 1);
  assert.equal(rig.controller.snapshot().currentFloor, 1);
  assert.equal(rig.controller.snapshot().liftTarget, 3);
});

test("open doors block travel and only the corresponding landing may open", () => {
  const rig = makeRig();
  const { controller, lift } = rig;
  assert.equal(controller.openDoors(0), true);
  settleDoors(rig);
  controller.update(0);
  assert.equal(controller.snapshot().phase, "open");
  assert.equal(controller.openDoors(1), false);

  controller.call(2);
  assert.equal(controller.snapshot().phase, "closing");
  assert.equal(lift.positionTarget, 0, "lift cannot be driven while a leaf is open");
  controller.update(0.25);
  assert.equal(lift.positionTarget, 0);
  assert.equal(controller.snapshot().phase, "closing");

  settleDoors(rig);
  controller.update(0);
  assert.equal(controller.snapshot().phase, "moving");
  assert.equal(lift.positionTarget, 6);
});

test("an unexpected open leaf during travel holds the lift and rearms the request", () => {
  const rig = makeRig();
  rig.controller.call(2);
  rig.lift.coordinate = 3.4;
  const cabLeft = rig.joints.get(DEFAULT_CAB_DOORS[0])!;
  cabLeft.coordinate = -0.6;
  cabLeft.positionTarget = -0.6;

  rig.controller.update(1 / 60);
  assert.equal(rig.lift.positionTarget, 3.4, "hold the measured coordinate, not a mesh animation pose");
  assert.equal(rig.controller.snapshot().phase, "closing");
  assert.equal(rig.controller.snapshot().targetFloor, null);
  assert.ok(rig.controller.snapshot().pendingFloors.includes(2));

  settleDoors(rig);
  rig.controller.update(0);
  assert.equal(rig.controller.snapshot().phase, "moving");
  assert.equal(rig.lift.positionTarget, 6);
});

test("door targets follow authored left/right limits and joint contracts are validated", () => {
  const rig = makeRig();
  rig.controller.openDoors(0);
  assert.equal(rig.joints.get(DEFAULT_CAB_DOORS[0])!.positionTarget, -0.6);
  assert.equal(rig.joints.get(DEFAULT_CAB_DOORS[1])!.positionTarget, 0.6);
  assert.throws(() => rig.controller.call(3), /Unknown elevator floor/);

  const incomplete = new Map(rig.joints);
  incomplete.delete(landingNames(1)[0]);
  assert.throws(
    () => new ElevatorController((name) => incomplete.get(name) ?? null),
    /missing required joint/,
  );

  const shortLift = new Map(rig.joints);
  shortLift.set(ELEVATOR_LIFT_JOINT, new MockJoint(ELEVATOR_LIFT_JOINT, [0, 3]));
  assert.throws(
    () => new ElevatorController((name) => shortLift.get(name) ?? null),
    /exceed authored limits/,
  );
});
