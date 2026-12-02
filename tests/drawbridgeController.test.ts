import test from "node:test";
import assert from "node:assert/strict";
import { DrawbridgeController, type DrawbridgeJoint } from "../src/core/drawbridgeController";

class MockJoint implements DrawbridgeJoint {
  detached = false;
  readonly targets: number[] = [];
  constructor(public coordinate: number) {}
  applyTarget(target: number): void {
    this.targets.push(target);
  }
  getCoordinate(): number {
    return this.coordinate;
  }
}

function rig() {
  const south = new MockJoint(0);
  const north = new MockJoint(0);
  const southLock = new MockJoint(0.2);
  const northLock = new MockJoint(0.2);
  const barrier = new MockJoint(Math.PI / 2);
  const controller = new DrawbridgeController({
    leaves: {
      south: { joint: south, openTargetRad: Math.PI * 5 / 12, lock: southLock },
      north: { joint: north, openTargetRad: Math.PI * 5 / 12, lock: northLock },
    },
    laneBarrier: barrier,
    lockStableTimeS: 0.2,
  });
  return { controller, south, north, southLock, northLock, barrier };
}

function closeInitially(r: ReturnType<typeof rig>) {
  r.controller.update(0.1); // closing -> locking
  r.controller.update(0.1); // stable 0.1
  r.controller.update(0.1); // stable 0.2 -> opening-barrier
  const releasing = r.controller.update(0.1); // barrier already open -> closed
  assert.equal(releasing.state, "closed");
  assert.equal(releasing.locked, true);
  assert.equal(releasing.trafficBlocked, false);
}

test("closed proof requires seated leaves, engaged bolts, and a physically open lane barrier", () => {
  const r = rig();
  const initial = r.controller.getSnapshot();
  assert.equal(initial.deckTraversable, false);
  assert.equal(initial.trafficBlocked, true);
  closeInitially(r);
  assert.deepEqual(r.south.targets, [0]);
  assert.deepEqual(r.north.targets, [0]);
  assert.deepEqual(r.southLock.targets, [0, 0.2]);
  assert.equal(r.barrier.targets.at(-1), Math.PI / 2);
});

test("opening closes traffic and withdraws both bolts before commanding either leaf", () => {
  const r = rig();
  closeInitially(r);
  r.controller.requestOpen();
  let s = r.controller.update(0.1);
  assert.equal(s.state, "closing-barrier");
  assert.equal(r.barrier.targets.at(-1), 0);
  assert.equal(r.south.targets.at(-1), 0);
  assert.equal(r.south.targets.includes(Math.PI * 5 / 12), false);

  r.barrier.coordinate = 0;
  r.controller.update(0.1); // barrier is closed but still settling
  s = r.controller.update(0.1);
  assert.equal(s.state, "unlocking");
  s = r.controller.update(0.1);
  assert.equal(r.southLock.targets.at(-1), 0);
  r.southLock.coordinate = 0;
  r.northLock.coordinate = 0;
  s = r.controller.update(0.1);
  assert.equal(s.state, "opening");
  s = r.controller.update(0.1);
  assert.equal(r.south.targets.at(-1), Math.PI * 5 / 12);
  assert.equal(r.north.targets.at(-1), Math.PI * 5 / 12);
  assert.equal(s.trafficBlocked, true);
  assert.equal(s.deckTraversable, false);

  r.south.coordinate = Math.PI * 5 / 12;
  r.north.coordinate = Math.PI * 5 / 12;
  s = r.controller.update(0.1);
  assert.equal(s.state, "open");
  assert.equal(r.barrier.targets.at(-1), 0);
});

test("a stalled leaf cannot engage locks or release traffic", () => {
  const r = rig();
  closeInitially(r);
  r.controller.requestOpen();
  r.controller.update(0.1);
  r.southLock.coordinate = 0;
  r.northLock.coordinate = 0;
  r.controller.update(0.1);
  r.controller.update(0.1);
  r.south.coordinate = Math.PI * 5 / 12;
  r.north.coordinate = Math.PI * 5 / 12;
  r.controller.update(0.1);
  r.barrier.coordinate = 0;

  r.controller.requestClosed();
  r.south.coordinate = 0;
  r.north.coordinate = 0.4;
  for (let i = 0; i < 8; i++) {
    const s = r.controller.update(0.1);
    assert.equal(s.state, "closing");
    assert.equal(s.locked, false);
    assert.equal(s.trafficBlocked, true);
  }
  assert.equal(r.southLock.targets.at(-1), 0);
  assert.equal(r.northLock.targets.at(-1), 0);
});

test("locking waits for coordinate stability before opening the barrier", () => {
  const r = rig();
  r.barrier.coordinate = 0;
  r.controller.update(0.1); // locking
  r.south.coordinate = 0.02; // outside seating tolerance
  let s = r.controller.update(0.1);
  assert.equal(s.state, "locking");
  r.south.coordinate = 0;
  s = r.controller.update(0.1);
  assert.equal(s.state, "locking");
  r.southLock.coordinate = 0.01; // bolt has not engaged
  s = r.controller.update(0.1);
  assert.equal(s.state, "locking");
  assert.equal(r.barrier.targets.at(-1), 0);
  r.southLock.coordinate = 0.2;
  r.controller.update(0.1);
  r.controller.update(0.1);
  s = r.controller.update(0.1);
  assert.equal(s.state, "opening-barrier");
  assert.equal(s.locked, true);
  assert.equal(s.trafficBlocked, true); // barrier coordinate is still closed
});

test("an opening request can be reversed without releasing the deck", () => {
  const r = rig();
  closeInitially(r);
  r.controller.requestOpen();
  r.controller.update(0.1);
  r.controller.requestClosed();
  r.south.coordinate = 0.7;
  r.north.coordinate = 0.8;
  const s = r.controller.update(0.1);
  assert.equal(s.state, "closing");
  assert.equal(s.deckTraversable, false);
  assert.equal(s.trafficBlocked, true);
  assert.equal(r.barrier.targets.at(-1), 0);
});

test("detached physics fails closed and invalid configuration or time is rejected", () => {
  const r = rig();
  r.north.detached = true;
  const s = r.controller.update(0.1);
  assert.equal(s.state, "fault");
  assert.equal(s.trafficBlocked, true);
  assert.equal(s.deckTraversable, false);
  assert.match(s.fault ?? "", /north/);
  assert.throws(() => r.controller.update(0), /delta/);
  assert.throws(() => new DrawbridgeController({ leaves: {}, laneBarrier: new MockJoint(0) }), /at least one/);
  assert.throws(() => new DrawbridgeController({
    leaves: { bad: { joint: new MockJoint(0), openTargetRad: 0, lock: new MockJoint(0) } },
    laneBarrier: new MockJoint(0),
  }), /invalid open target/);
});
