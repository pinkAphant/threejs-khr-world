import {
  closedTargetForLimits,
  openTargetForLimits,
  type JointRuntime,
  type KhrJointDriveSpec,
} from "@khr3/core";

export const ELEVATOR_LIFT_JOINT = "elevator_lift";
export const DEFAULT_ELEVATOR_FLOORS_M = [0, 3, 6] as const;
export const DEFAULT_CAB_DOORS = [
  "lift_cab_door_left_slide",
  "lift_cab_door_right_slide",
] as const;
export const ELEVATOR_MAX_SPEED_MPS = 1;
export const ELEVATOR_MAX_ACCELERATION_MPS2 = 1;

export type ElevatorPhase = "idle" | "opening" | "open" | "closing" | "moving";
export type ElevatorDirection = "up" | "down" | "stopped";

/** The subset of KHR3's real joint runtime used by the interlocks. */
export type ElevatorJoint = Pick<
  JointRuntime,
  "nodeName" | "kind" | "axis" | "limits" | "drive" | "positionTarget" | "detached" | "getCoordinate" | "applyTarget"
>;

export type ElevatorJointResolver = (nodeName: string) => ElevatorJoint | null;

export interface ElevatorControllerOptions {
  floorTargetsM?: readonly number[];
  cabDoorNames?: readonly [string, string];
  landingDoorNames?: readonly (readonly [string, string])[];
  floorToleranceM?: number;
  doorToleranceM?: number;
  dwellSec?: number;
}

export interface ElevatorDoorSnapshot {
  coordinate: number;
  target: number | null;
  closed: boolean;
  open: boolean;
}

export interface ElevatorSnapshot {
  phase: ElevatorPhase;
  direction: ElevatorDirection;
  currentFloor: number | null;
  targetFloor: number | null;
  pendingFloors: number[];
  liftCoordinate: number;
  liftTarget: number | null;
  floorErrorM: number | null;
  doors: Record<string, ElevatorDoorSnapshot>;
}

interface DrivenLeaf {
  joint: ElevatorJoint;
  closedTarget: number;
  openTarget: number;
}

interface DoorPair {
  left: DrivenLeaf;
  right: DrivenLeaf;
}

function defaultLandingNames(floorCount: number): readonly (readonly [string, string])[] {
  return Array.from({ length: floorCount }, (_, floor) => [
    `landing_${floor}_door_left_slide`,
    `landing_${floor}_door_right_slide`,
  ] as const);
}

function positiveOption(value: number | undefined, fallback: number, label: string): number {
  const result = value ?? fallback;
  if (!Number.isFinite(result) || result <= 0) throw new RangeError(`${label} must be finite and > 0`);
  return result;
}

function nonNegativeOption(value: number | undefined, fallback: number, label: string): number {
  const result = value ?? fallback;
  if (!Number.isFinite(result) || result < 0) throw new RangeError(`${label} must be finite and >= 0`);
  return result;
}

/**
 * Joint-driven elevator call logic and door interlocks.
 *
 * This controller never translates the cab mesh. Floor travel and every door
 * command go through JointRuntime.applyTarget; arrival and interlock decisions
 * read the measured Rapier joint coordinate from getCoordinate().
 */
export class ElevatorController {
  readonly floorsM: readonly number[];

  private readonly lift: ElevatorJoint;
  private readonly cabDoors: DoorPair;
  private readonly landingDoors: readonly DoorPair[];
  private readonly floorToleranceM: number;
  private readonly doorToleranceM: number;
  private readonly dwellSec: number;
  private readonly pending = new Set<number>();

  private phase: ElevatorPhase = "idle";
  private currentFloor: number | null;
  private targetFloor: number | null = null;
  private dwellRemaining = 0;
  private motionPosition: number | null = null;
  private motionVelocity = 0;

  constructor(resolveJoint: ElevatorJointResolver, options: ElevatorControllerOptions = {}) {
    const floors = [...(options.floorTargetsM ?? DEFAULT_ELEVATOR_FLOORS_M)];
    if (floors.length < 2 || floors.some((v) => !Number.isFinite(v))) {
      throw new RangeError("Elevator requires at least two finite joint floor targets");
    }
    for (let i = 1; i < floors.length; i++) {
      if (floors[i] <= floors[i - 1]) throw new RangeError("Elevator floor targets must be strictly increasing");
    }
    this.floorsM = floors;
    this.floorToleranceM = positiveOption(options.floorToleranceM, 0.035, "floorToleranceM");
    this.doorToleranceM = positiveOption(options.doorToleranceM, 0.015, "doorToleranceM");
    this.dwellSec = nonNegativeOption(options.dwellSec, 1.5, "dwellSec");

    this.lift = this.requireJoint(resolveJoint, ELEVATOR_LIFT_JOINT, true);
    this.assertVerticalLift(this.lift);
    const limits = this.lift.limits!;
    if (floors[0] < limits[0] - 1e-6 || floors[floors.length - 1] > limits[1] + 1e-6) {
      throw new RangeError(`Elevator floor targets ${floors[0]}..${floors[floors.length - 1]} exceed authored limits ${limits[0]}..${limits[1]}`);
    }

    const cabNames = options.cabDoorNames ?? DEFAULT_CAB_DOORS;
    this.cabDoors = this.resolvePair(resolveJoint, cabNames);
    const landingNames = options.landingDoorNames ?? defaultLandingNames(floors.length);
    if (landingNames.length !== floors.length) {
      throw new RangeError("landingDoorNames must contain one pair per floor");
    }
    this.landingDoors = landingNames.map((names) => this.resolvePair(resolveJoint, names));

    this.closeAllDoors();
    const coordinate = this.readLiftCoordinate();
    this.currentFloor = this.floorAt(coordinate);
    const hold = this.currentFloor === null
      ? Math.min(limits[1], Math.max(limits[0], coordinate))
      : this.floorsM[this.currentFloor];
    this.lift.applyTarget(hold);
  }

  call(floor: number): boolean {
    return this.requestFloor(floor);
  }

  selectFloor(floor: number): boolean {
    return this.requestFloor(floor);
  }

  /** Open only the cab doors and the landing where the measured cab coordinate rests. */
  openDoors(floor = this.currentFloor): boolean {
    if (floor === null) return false;
    this.assertFloor(floor);
    if (this.phase === "moving" || this.currentFloor !== floor || !this.atFloor(floor)) return false;
    this.pending.delete(floor);
    this.targetFloor = null;
    this.openAtCurrentFloor();
    return true;
  }

  /** Request closure. Travel remains inhibited until every measured leaf is shut. */
  closeDoors(): boolean {
    if (this.phase === "moving") return false;
    this.closeAllDoors();
    this.phase = "closing";
    return true;
  }

  update(dtSec: number): void {
    if (!Number.isFinite(dtSec) || dtSec < 0) throw new RangeError("Elevator update dt must be finite and >= 0");
    const coordinate = this.readLiftCoordinate();

    if (this.phase === "moving") {
      // A door externally unlatched or driven open wins over the previous ride request.
      if (!this.allDoorsClosed()) {
        if (this.targetFloor !== null) this.pending.add(this.targetFloor);
        this.targetFloor = null;
        this.clearMotionProfile();
        this.lift.applyTarget(coordinate);
        this.closeAllDoors();
        this.phase = "closing";
        return;
      }
      if (this.targetFloor === null) throw new Error("Elevator moving state has no target floor");
      this.advanceMotionProfile(dtSec);
      if (Math.abs(coordinate - this.floorsM[this.targetFloor]) <= this.floorToleranceM) {
        this.currentFloor = this.targetFloor;
        this.targetFloor = null;
        this.clearMotionProfile();
        this.pending.delete(this.currentFloor);
        this.lift.applyTarget(this.floorsM[this.currentFloor]);
        this.openAtCurrentFloor();
      }
      return;
    }

    if (this.phase === "opening") {
      if (this.currentFloor === null) throw new Error("Elevator opening state has no landing");
      if (this.pairOpen(this.cabDoors) && this.pairOpen(this.landingDoors[this.currentFloor])) {
        this.phase = "open";
        this.dwellRemaining = this.dwellSec;
      }
      return;
    }

    if (this.phase === "open") {
      this.dwellRemaining -= dtSec;
      if (this.dwellRemaining <= 0) {
        this.closeAllDoors();
        this.phase = "closing";
      }
      return;
    }

    if (this.phase === "closing") {
      if (!this.allDoorsClosed()) return;
      this.phase = "idle";
    }

    if (this.phase === "idle") {
      this.serviceNextRequest();
      // serviceNextRequest may start travel; advance is a no-op otherwise.
      this.advanceMotionProfile(dtSec);
    } else if (this.phase === "moving") this.advanceMotionProfile(dtSec);
  }

  snapshot(): ElevatorSnapshot {
    const coordinate = this.readLiftCoordinate();
    const targetCoordinate = this.targetFloor === null ? null : this.floorsM[this.targetFloor];
    const doors: Record<string, ElevatorDoorSnapshot> = {};
    for (const pair of [this.cabDoors, ...this.landingDoors]) {
      for (const leaf of [pair.left, pair.right]) {
        doors[leaf.joint.nodeName] = {
          coordinate: leaf.joint.getCoordinate(),
          target: leaf.joint.positionTarget,
          closed: this.leafClosed(leaf),
          open: this.leafOpen(leaf),
        };
      }
    }
    return {
      phase: this.phase,
      direction: this.phase !== "moving" || targetCoordinate === null
        ? "stopped"
        : targetCoordinate > coordinate
          ? "up"
          : targetCoordinate < coordinate ? "down" : "stopped",
      currentFloor: this.currentFloor,
      targetFloor: this.targetFloor,
      pendingFloors: [...this.pending].sort((a, b) => a - b),
      liftCoordinate: coordinate,
      liftTarget: this.lift.positionTarget,
      floorErrorM: this.currentFloor === null ? null : coordinate - this.floorsM[this.currentFloor],
      doors,
    };
  }

  private requestFloor(floor: number): boolean {
    this.assertFloor(floor);
    if (this.phase === "moving") {
      if (floor === this.targetFloor) return false;
      this.pending.add(floor);
      if (this.allDoorsClosed()) {
        if (this.targetFloor !== null && this.targetFloor !== floor) this.pending.add(this.targetFloor);
        this.targetFloor = floor;
        this.pending.delete(floor);
        this.currentFloor = null;
        this.resetMotionProfile();
        this.lift.applyTarget(this.floorsM[floor]);
      }
      return true;
    }

    if (floor === this.currentFloor && this.atFloor(floor)) {
      this.pending.delete(floor);
      if (this.phase === "opening" || this.phase === "open") {
        this.dwellRemaining = this.dwellSec;
        return false;
      }
      this.openAtCurrentFloor();
      return true;
    }

    const changed = !this.pending.has(floor);
    this.pending.add(floor);
    if (this.phase === "opening" || this.phase === "open") {
      this.closeAllDoors();
      this.phase = "closing";
    } else if (this.phase === "idle") {
      this.serviceNextRequest();
    }
    return changed;
  }

  private serviceNextRequest(): void {
    const next = this.nextRequest();
    if (next === null) return;
    if (next === this.currentFloor && this.atFloor(next)) {
      this.pending.delete(next);
      this.openAtCurrentFloor();
      return;
    }
    if (!this.allDoorsClosed()) {
      this.closeAllDoors();
      this.phase = "closing";
      return;
    }
    this.startMoving(next);
  }

  private nextRequest(): number | null {
    if (this.pending.size === 0) return null;
    const coordinate = this.readLiftCoordinate();
    return [...this.pending].sort((a, b) => {
      const distance = Math.abs(this.floorsM[a] - coordinate) - Math.abs(this.floorsM[b] - coordinate);
      return distance || a - b;
    })[0];
  }

  private startMoving(floor: number): void {
    if (!this.allDoorsClosed()) throw new Error("Elevator travel interlock: doors are not measured closed");
    this.pending.delete(floor);
    this.currentFloor = null;
    this.targetFloor = floor;
    this.phase = "moving";
    this.resetMotionProfile();
    this.lift.applyTarget(this.floorsM[floor]);
  }

  private resetMotionProfile(): void {
    this.motionPosition = this.readLiftCoordinate();
    this.motionVelocity = 0;
  }

  private clearMotionProfile(): void {
    this.motionPosition = null;
    this.motionVelocity = 0;
  }

  private advanceMotionProfile(dtSec: number): void {
    if (this.targetFloor === null || dtSec <= 0) return;
    if (this.motionPosition === null) this.resetMotionProfile();
    const destination = this.floorsM[this.targetFloor];
    const remaining = destination - this.motionPosition!;
    if (remaining === 0 && this.motionVelocity === 0) {
      this.lift.applyTarget(destination);
      return;
    }
    const direction = Math.sign(remaining) || Math.sign(this.motionVelocity);
    const brakingSpeed = Math.sqrt(2 * ELEVATOR_MAX_ACCELERATION_MPS2 * Math.abs(remaining));
    const desiredVelocity = direction * Math.min(ELEVATOR_MAX_SPEED_MPS, brakingSpeed);
    const velocityDelta = desiredVelocity - this.motionVelocity;
    const maxVelocityDelta = ELEVATOR_MAX_ACCELERATION_MPS2 * dtSec;
    this.motionVelocity += Math.max(-maxVelocityDelta, Math.min(maxVelocityDelta, velocityDelta));
    let next = this.motionPosition! + this.motionVelocity * dtSec;
    if (this.motionVelocity * direction > 0 && (destination - next) * direction <= 0) {
      next = destination;
      this.motionVelocity = 0;
    }
    const limits = this.lift.limits!;
    this.motionPosition = Math.min(limits[1], Math.max(limits[0], next));
    this.lift.applyTarget(this.motionPosition);
  }

  private openAtCurrentFloor(): void {
    if (this.currentFloor === null || !this.atFloor(this.currentFloor)) {
      throw new Error("Elevator door interlock: cab is not at a declared landing");
    }
    for (let i = 0; i < this.landingDoors.length; i++) {
      this.setPairTarget(this.landingDoors[i], i === this.currentFloor);
    }
    this.setPairTarget(this.cabDoors, true);
    this.phase = "opening";
    this.dwellRemaining = this.dwellSec;
  }

  private closeAllDoors(): void {
    this.setPairTarget(this.cabDoors, false);
    for (const pair of this.landingDoors) this.setPairTarget(pair, false);
  }

  private setPairTarget(pair: DoorPair, open: boolean): void {
    for (const leaf of [pair.left, pair.right]) {
      const target = open ? leaf.openTarget : leaf.closedTarget;
      if (leaf.joint.positionTarget !== target) leaf.joint.applyTarget(target);
    }
  }

  private allDoorsClosed(): boolean {
    return [this.cabDoors, ...this.landingDoors].every((pair) => this.pairClosed(pair));
  }

  private pairClosed(pair: DoorPair): boolean {
    return this.leafClosed(pair.left) && this.leafClosed(pair.right);
  }

  private pairOpen(pair: DoorPair): boolean {
    return this.leafOpen(pair.left) && this.leafOpen(pair.right);
  }

  private leafClosed(leaf: DrivenLeaf): boolean {
    return leaf.joint.positionTarget === leaf.closedTarget
      && Math.abs(leaf.joint.getCoordinate() - leaf.closedTarget) <= this.doorToleranceM;
  }

  private leafOpen(leaf: DrivenLeaf): boolean {
    return leaf.joint.positionTarget === leaf.openTarget
      && Math.abs(leaf.joint.getCoordinate() - leaf.openTarget) <= this.doorToleranceM;
  }

  private floorAt(coordinate: number): number | null {
    for (let i = 0; i < this.floorsM.length; i++) {
      if (Math.abs(coordinate - this.floorsM[i]) <= this.floorToleranceM) return i;
    }
    return null;
  }

  private atFloor(floor: number): boolean {
    return Math.abs(this.readLiftCoordinate() - this.floorsM[floor]) <= this.floorToleranceM;
  }

  private readLiftCoordinate(): number {
    const coordinate = this.lift.getCoordinate();
    if (!Number.isFinite(coordinate)) throw new Error("Elevator lift returned a non-finite joint coordinate");
    return coordinate;
  }

  private resolvePair(resolveJoint: ElevatorJointResolver, names: readonly [string, string]): DoorPair {
    return {
      left: this.resolveLeaf(resolveJoint, names[0]),
      right: this.resolveLeaf(resolveJoint, names[1]),
    };
  }

  private resolveLeaf(resolveJoint: ElevatorJointResolver, name: string): DrivenLeaf {
    const joint = this.requireJoint(resolveJoint, name, false);
    const limits = joint.limits!;
    return {
      joint,
      closedTarget: closedTargetForLimits(limits),
      openTarget: openTargetForLimits(limits),
    };
  }

  private requireJoint(resolveJoint: ElevatorJointResolver, name: string, vertical: boolean): ElevatorJoint {
    const joint = resolveJoint(name);
    if (!joint) throw new Error(`Elevator is missing required joint ${name}`);
    if (joint.detached || joint.kind !== "prismatic" || !joint.limits) {
      throw new Error(`Elevator joint ${name} must be attached and prismatic with authored limits`);
    }
    const drive: KhrJointDriveSpec | null = joint.drive;
    if (!drive || drive.stiffness === undefined || drive.stiffness <= 0) {
      throw new Error(`Elevator joint ${name} has no driven position motor`);
    }
    if (vertical && Math.abs(joint.axis.y) < 0.999) {
      throw new Error(`Elevator lift axis must be vertical, received ${joint.axis.toArray().join(",")}`);
    }
    return joint;
  }

  private assertVerticalLift(joint: ElevatorJoint): void {
    if (joint.nodeName !== ELEVATOR_LIFT_JOINT) throw new Error(`Unexpected lift joint ${joint.nodeName}`);
  }

  private assertFloor(floor: number): void {
    if (!Number.isInteger(floor) || floor < 0 || floor >= this.floorsM.length) {
      throw new RangeError(`Unknown elevator floor ${floor}; expected 0..${this.floorsM.length - 1}`);
    }
  }
}
