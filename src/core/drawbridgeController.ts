import type { JointRuntime } from "@khr3/core";

/** The live KHR joint surface used by the controller; no animation or visual transforms. */
export type DrawbridgeJoint = Pick<JointRuntime, "applyTarget" | "getCoordinate" | "detached">;

export interface DrawbridgeLeafBinding {
  joint: DrawbridgeJoint;
  /** Signed revolute target in radians. Closed is always zero. */
  openTargetRad: number;
  lock: DrawbridgeJoint;
  unlockedTargetM?: number;
  lockedTargetM?: number;
}

export interface DrawbridgeControllerOptions {
  /** Normally south/north. At least one independently measured leaf is required. */
  leaves: Readonly<Record<string, DrawbridgeLeafBinding>>;
  laneBarrier: DrawbridgeJoint;
  barrierOpenTargetRad?: number;
  coordinateTolerance?: number;
  lockToleranceM?: number;
  lockStableTimeS?: number;
  maxStableAngularRate?: number;
  maxStableLinearRate?: number;
}

export type DrawbridgeState =
  | "closing-barrier"
  | "unlocking"
  | "opening"
  | "open"
  | "closing"
  | "locking"
  | "opening-barrier"
  | "closed"
  | "fault";

export interface DrawbridgeSnapshot {
  state: DrawbridgeState;
  requested: "open" | "closed";
  locked: boolean;
  deckTraversable: boolean;
  trafficBlocked: boolean;
  leaves: Record<string, number>;
  locks: Record<string, number>;
  laneBarrier: number;
  fault: string | null;
}

const DEFAULTS = {
  barrierOpenTargetRad: Math.PI / 2,
  coordinateTolerance: 0.015,
  lockToleranceM: 0.008,
  lockStableTimeS: 0.25,
  maxStableAngularRate: 0.08,
  maxStableLinearRate: 0.08,
} as const;

/**
 * Fail-closed sequencer for physical bascule, locking-bolt, and lane-barrier joints.
 * Position targets go through JointRuntime.applyTarget, so Rapier remains the owner
 * of motion and collision. Coordinates, not timers or preview animations, prove state.
 */
export class DrawbridgeController {
  private readonly leaves: Readonly<Record<string, DrawbridgeLeafBinding>>;
  private readonly laneBarrier: DrawbridgeJoint;
  private readonly barrierOpenTargetRad: number;
  private readonly coordinateTolerance: number;
  private readonly lockToleranceM: number;
  private readonly lockStableTimeS: number;
  private readonly maxStableAngularRate: number;
  private readonly maxStableLinearRate: number;
  private readonly names: string[];
  private readonly commanded = new Map<DrawbridgeJoint, number>();
  private readonly previousLeaves: Record<string, number | undefined> = {};
  private readonly previousLocks: Record<string, number | undefined> = {};
  private previousBarrier: number | undefined;
  private requested: "open" | "closed" = "closed";
  private state: DrawbridgeState = "closing";
  private locked = false;
  private stableForS = 0;
  private fault: string | null = null;

  constructor(options: DrawbridgeControllerOptions) {
    this.leaves = options.leaves;
    this.laneBarrier = options.laneBarrier;
    this.barrierOpenTargetRad = options.barrierOpenTargetRad ?? DEFAULTS.barrierOpenTargetRad;
    this.coordinateTolerance = options.coordinateTolerance ?? DEFAULTS.coordinateTolerance;
    this.lockToleranceM = options.lockToleranceM ?? DEFAULTS.lockToleranceM;
    this.lockStableTimeS = options.lockStableTimeS ?? DEFAULTS.lockStableTimeS;
    this.maxStableAngularRate = options.maxStableAngularRate ?? DEFAULTS.maxStableAngularRate;
    this.maxStableLinearRate = options.maxStableLinearRate ?? DEFAULTS.maxStableLinearRate;
    this.names = Object.keys(this.leaves).sort();
    if (this.names.length === 0) throw new Error("Drawbridge requires at least one leaf");
    for (const name of this.names) {
      const leaf = this.leaves[name];
      if (!Number.isFinite(leaf.openTargetRad) || Math.abs(leaf.openTargetRad) < 0.05 || Math.abs(leaf.openTargetRad) > Math.PI * 0.95) {
        throw new Error(`Leaf ${name} has an invalid open target`);
      }
      const unlocked = leaf.unlockedTargetM ?? 0;
      const locked = leaf.lockedTargetM ?? 0.2;
      if (!Number.isFinite(unlocked) || !Number.isFinite(locked) || Math.abs(unlocked - locked) < 0.01) {
        throw new Error(`Leaf ${name} has invalid lock targets`);
      }
    }
    if (!Number.isFinite(this.barrierOpenTargetRad) || Math.abs(this.barrierOpenTargetRad) < 0.05) {
      throw new Error("Lane barrier has an invalid open target");
    }
    for (const value of [this.coordinateTolerance, this.lockToleranceM, this.lockStableTimeS, this.maxStableAngularRate, this.maxStableLinearRate]) {
      if (!Number.isFinite(value) || value <= 0) throw new Error("Drawbridge tolerances and stability settings must be positive");
    }
  }

  requestOpen(): void {
    if (this.state === "fault") return;
    this.requested = "open";
    this.locked = false;
    this.stableForS = 0;
    if (this.state !== "open" && this.state !== "opening" && this.state !== "unlocking" && this.state !== "closing-barrier") {
      this.state = "closing-barrier";
    }
  }

  requestClosed(): void {
    if (this.state === "fault") return;
    this.requested = "closed";
    this.locked = false;
    this.stableForS = 0;
    if (this.state !== "closed" && this.state !== "opening-barrier" && this.state !== "locking" && this.state !== "closing") {
      this.state = "closing";
    }
  }

  toggle(): void {
    if (this.requested === "closed") this.requestOpen();
    else this.requestClosed();
  }

  private command(joint: DrawbridgeJoint, target: number): void {
    if (this.commanded.get(joint) === target) return;
    joint.applyTarget(target);
    this.commanded.set(joint, target);
  }

  private commandLocks(target: "locked" | "unlocked"): void {
    for (const name of this.names) {
      const leaf = this.leaves[name];
      this.command(leaf.lock, target === "locked" ? leaf.lockedTargetM ?? 0.2 : leaf.unlockedTargetM ?? 0);
    }
  }

  private commandLeaves(target: "open" | "closed"): void {
    for (const name of this.names) this.command(this.leaves[name].joint, target === "open" ? this.leaves[name].openTargetRad : 0);
  }

  private near(value: number, target: number, tolerance = this.coordinateTolerance): boolean {
    return Math.abs(value - target) <= tolerance;
  }

  update(deltaSeconds: number): DrawbridgeSnapshot {
    if (!Number.isFinite(deltaSeconds) || deltaSeconds <= 0 || deltaSeconds > 1) {
      throw new Error("Drawbridge update delta must be in (0, 1] seconds");
    }
    const sample = this.readCoordinates();
    if (this.state === "fault") {
      this.command(this.laneBarrier, 0);
      return this.snapshot(sample);
    }
    const detached = this.names.find((name) => this.leaves[name].joint.detached || this.leaves[name].lock.detached);
    if (detached || this.laneBarrier.detached) {
      this.state = "fault";
      this.locked = false;
      this.fault = detached ? `Detached joint on ${detached}` : "Detached lane barrier joint";
      this.command(this.laneBarrier, 0);
      return this.snapshot(sample);
    }

    const barrierRate = this.rate(sample.laneBarrier, this.previousBarrier, deltaSeconds);
    const leafRates = Object.fromEntries(this.names.map((name) => [name, this.rate(sample.leaves[name], this.previousLeaves[name], deltaSeconds)]));
    const lockRates = Object.fromEntries(this.names.map((name) => [name, this.rate(sample.locks[name], this.previousLocks[name], deltaSeconds)]));
    const barrierClosed = this.near(sample.laneBarrier, 0) && barrierRate <= this.maxStableAngularRate;
    const barrierOpen = this.near(sample.laneBarrier, this.barrierOpenTargetRad) && barrierRate <= this.maxStableAngularRate;
    const leavesSeated = this.names.every((name) => this.near(sample.leaves[name], 0));
    const leavesOpen = this.names.every((name) => this.near(sample.leaves[name], this.leaves[name].openTargetRad));
    const locksUnlocked = this.names.every((name) => this.near(sample.locks[name], this.leaves[name].unlockedTargetM ?? 0, this.lockToleranceM));
    const locksEngaged = this.names.every((name) => this.near(sample.locks[name], this.leaves[name].lockedTargetM ?? 0.2, this.lockToleranceM));
    const stable = this.names.every((name) => leafRates[name] <= this.maxStableAngularRate && lockRates[name] <= this.maxStableLinearRate);

    switch (this.state) {
      case "closing-barrier":
        this.locked = false;
        this.command(this.laneBarrier, 0);
        this.commandLeaves("closed");
        if (barrierClosed) this.state = "unlocking";
        break;
      case "unlocking":
        this.command(this.laneBarrier, 0);
        this.commandLeaves("closed");
        this.commandLocks("unlocked");
        if (locksUnlocked) this.state = "opening";
        break;
      case "opening":
        this.command(this.laneBarrier, 0);
        this.commandLocks("unlocked");
        this.commandLeaves("open");
        if (leavesOpen) this.state = "open";
        break;
      case "open":
        this.command(this.laneBarrier, 0);
        this.commandLocks("unlocked");
        this.commandLeaves("open");
        break;
      case "closing":
        this.locked = false;
        this.stableForS = 0;
        this.command(this.laneBarrier, 0);
        this.commandLocks("unlocked");
        this.commandLeaves("closed");
        if (leavesSeated) this.state = "locking";
        break;
      case "locking": {
        this.command(this.laneBarrier, 0);
        this.commandLeaves("closed");
        this.commandLocks("locked");
        if (leavesSeated && locksEngaged && stable) this.stableForS += deltaSeconds;
        else this.stableForS = 0;
        if (this.stableForS + 1e-9 >= this.lockStableTimeS) {
          this.locked = true;
          this.state = "opening-barrier";
        }
        break;
      }
      case "opening-barrier":
        this.commandLeaves("closed");
        this.commandLocks("locked");
        this.command(this.laneBarrier, this.barrierOpenTargetRad);
        if (barrierOpen && leavesSeated && locksEngaged) this.state = "closed";
        break;
      case "closed":
        this.commandLeaves("closed");
        this.commandLocks("locked");
        this.command(this.laneBarrier, this.barrierOpenTargetRad);
        this.locked = leavesSeated && locksEngaged;
        if (!this.locked) {
          this.state = "closing";
          this.command(this.laneBarrier, 0);
        }
        break;
    }

    this.previousBarrier = sample.laneBarrier;
    for (const name of this.names) {
      this.previousLeaves[name] = sample.leaves[name];
      this.previousLocks[name] = sample.locks[name];
    }
    return this.snapshot(sample);
  }

  getSnapshot(): DrawbridgeSnapshot {
    return this.snapshot(this.readCoordinates());
  }

  private rate(current: number, previous: number | undefined, dt: number): number {
    return previous === undefined ? 0 : Math.abs(current - previous) / dt;
  }

  private readCoordinates(): { leaves: Record<string, number>; locks: Record<string, number>; laneBarrier: number } {
    const leaves: Record<string, number> = {};
    const locks: Record<string, number> = {};
    for (const name of this.names) {
      leaves[name] = this.leaves[name].joint.getCoordinate();
      locks[name] = this.leaves[name].lock.getCoordinate();
      if (!Number.isFinite(leaves[name]) || !Number.isFinite(locks[name])) throw new Error(`Non-finite drawbridge coordinate on ${name}`);
    }
    const laneBarrier = this.laneBarrier.getCoordinate();
    if (!Number.isFinite(laneBarrier)) throw new Error("Non-finite lane barrier coordinate");
    return { leaves, locks, laneBarrier };
  }

  private snapshot(sample: { leaves: Record<string, number>; locks: Record<string, number>; laneBarrier: number }): DrawbridgeSnapshot {
    const seated = this.names.every((name) => this.near(sample.leaves[name], 0));
    const engaged = this.names.every((name) => this.near(sample.locks[name], this.leaves[name].lockedTargetM ?? 0.2, this.lockToleranceM));
    const physicallyLocked = this.locked && seated && engaged;
    const trafficBlocked = !(physicallyLocked && this.near(sample.laneBarrier, this.barrierOpenTargetRad));
    return {
      state: this.state,
      requested: this.requested,
      locked: physicallyLocked,
      deckTraversable: physicallyLocked,
      trafficBlocked,
      leaves: { ...sample.leaves },
      locks: { ...sample.locks },
      laneBarrier: sample.laneBarrier,
      fault: this.fault,
    };
  }
}
