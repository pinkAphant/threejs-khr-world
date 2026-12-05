/**
 * Proximity controller for the two real prismatic leaves in
 * c12_hotel_entrance_auto_6x3.
 *
 * The adapter is structural so Rapier PrismaticImpulseJoint instances can be
 * passed directly. Motor targets are metres along each leaf's authored positive
 * axis. No render transform is moved by this controller.
 */
export type HotelEntrancePhase = "closed" | "opening" | "open" | "closing";

export interface HotelEntranceJoint {
  configureMotorPosition(target: number, stiffness: number, damping: number): void;
  translation?(): number;
}

export interface HotelEntrancePoint {
  x: number;
  y: number;
  z: number;
}

export interface HotelEntranceActor {
  /** Position in the entrance asset's local frame; Z crosses the doorway. */
  position: HotelEntrancePoint;
  /** Optional local velocity, used to open early for a fast approaching player. */
  velocity?: HotelEntrancePoint;
  /** Horizontal actor radius, default 0.35 m. */
  radiusMeters?: number;
}

export interface HotelEntranceControllerOptions {
  joints: {
    left: HotelEntranceJoint;
    right: HotelEntranceJoint;
  };
  /** Authored positive travel of each prismatic joint. */
  travelMeters?: number;
  approachRadiusMeters?: number;
  apertureRadiusMeters?: number;
  approachHalfWidthMeters?: number;
  openHoldSeconds?: number;
  openingSpeedMetersPerSecond?: number;
  closingSpeedMetersPerSecond?: number;
  motorStiffness?: number;
  motorDamping?: number;
  /** Maximum controller integration slice; large frame deltas are subdivided. */
  maxStepSeconds?: number;
  /** Predictive lead beyond the measured remaining opening time. */
  predictiveLeadSeconds?: number;
}

export interface HotelEntranceSnapshot {
  phase: HotelEntrancePhase;
  enabled: boolean;
  leftTravelMeters: number;
  rightTravelMeters: number;
  targetTravelMeters: number;
  fullyOpen: boolean;
  approachOccupied: boolean;
  apertureOccupied: boolean;
  holdSecondsRemaining: number;
}

export const HOTEL_ENTRANCE_JOINT_NAMES = {
  left: "hotel_entry_left",
  right: "hotel_entry_right",
} as const;

const DEFAULTS = {
  travelMeters: 1.15,
  approachRadiusMeters: 3.25,
  apertureRadiusMeters: 0.85,
  approachHalfWidthMeters: 1.55,
  openHoldSeconds: 2,
  openingSpeedMetersPerSecond: 1.4,
  closingSpeedMetersPerSecond: 1.1,
  motorStiffness: 18_000,
  motorDamping: 1_200,
  maxStepSeconds: 1 / 30,
  predictiveLeadSeconds: 0.35,
} as const;

type ResolvedOptions = Required<Omit<HotelEntranceControllerOptions, "joints">>;

function positive(value: number, name: string): number {
  if (!Number.isFinite(value) || value <= 0) throw new RangeError(`${name} must be finite and > 0`);
  return value;
}

function finitePoint(point: HotelEntrancePoint): boolean {
  return Number.isFinite(point.x) && Number.isFinite(point.y) && Number.isFinite(point.z);
}

export class HotelEntranceController {
  private readonly joints: HotelEntranceControllerOptions["joints"];
  private readonly options: ResolvedOptions;
  private phase: HotelEntrancePhase = "closed";
  private enabled = true;
  private manualOpen = false;
  private holdSecondsRemaining = 0;
  private simulatedLeft = 0;
  private simulatedRight = 0;
  private targetTravelMeters = 0;
  private approachOccupied = false;
  private apertureOccupied = false;

  constructor(options: HotelEntranceControllerOptions) {
    if (!options?.joints?.left || !options?.joints?.right) {
      throw new TypeError("Both left and right prismatic entrance joints are required");
    }
    this.joints = options.joints;
    const resolved = { ...DEFAULTS, ...options } as ResolvedOptions;
    for (const key of Object.keys(DEFAULTS) as (keyof typeof DEFAULTS)[]) {
      positive(resolved[key], key);
    }
    if (resolved.apertureRadiusMeters >= resolved.approachRadiusMeters) {
      throw new RangeError("apertureRadiusMeters must be smaller than approachRadiusMeters");
    }
    this.options = resolved;
    this.drive(0);
  }

  /** Manual open is useful for accessibility and reception override. */
  setManualOpen(open: boolean): void {
    this.manualOpen = open;
    if (open) this.holdSecondsRemaining = this.options.openHoldSeconds;
  }

  /** Disabled doors close and remain closed until re-enabled. */
  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) this.manualOpen = false;
  }

  /** Reset state without changing or animating the GLB scene graph. */
  reset(): void {
    this.phase = "closed";
    this.manualOpen = false;
    this.holdSecondsRemaining = 0;
    this.simulatedLeft = 0;
    this.simulatedRight = 0;
    this.targetTravelMeters = 0;
    this.approachOccupied = false;
    this.apertureOccupied = false;
    this.drive(0);
  }

  update(deltaSeconds: number, actors: Iterable<HotelEntranceActor> = []): HotelEntranceSnapshot {
    if (!Number.isFinite(deltaSeconds) || deltaSeconds < 0) {
      throw new RangeError("deltaSeconds must be finite and >= 0");
    }
    const actorList = [...actors];
    for (const actor of actorList) {
      if (!finitePoint(actor.position) || (actor.velocity && !finitePoint(actor.velocity))) {
        throw new TypeError("Actor position and velocity must contain finite coordinates");
      }
    }
    let remaining = deltaSeconds;
    do {
      const step = Math.min(remaining, this.options.maxStepSeconds);
      this.step(step, actorList);
      remaining -= step;
    } while (remaining > 1e-12);
    return this.snapshot();
  }

  snapshot(): HotelEntranceSnapshot {
    const leftTravelMeters = this.readTravel("left");
    const rightTravelMeters = this.readTravel("right");
    return {
      phase: this.phase,
      enabled: this.enabled,
      leftTravelMeters,
      rightTravelMeters,
      targetTravelMeters: this.targetTravelMeters,
      fullyOpen: this.phase === "open",
      approachOccupied: this.approachOccupied,
      apertureOccupied: this.apertureOccupied,
      holdSecondsRemaining: this.holdSecondsRemaining,
    };
  }

  private step(dt: number, actors: HotelEntranceActor[]): void {
    this.apertureOccupied = actors.some((actor) => this.inAperture(actor));
    const immediateApproach = actors.some((actor) => this.inApproach(actor));
    const predictiveApproach = actors.some((actor) => this.requiresPredictiveOpen(actor));
    this.approachOccupied = immediateApproach || predictiveApproach;
    const requested = this.enabled && (this.manualOpen || this.apertureOccupied || this.approachOccupied);
    // Real motors settle with small position errors; two millimetres is the
    // mechanical engagement band, while partial leaf travel remains blocked.
    const engagementRatio = 0.002 / this.options.travelMeters;

    switch (this.phase) {
      case "closed":
        if (requested) this.phase = "opening";
        break;
      case "opening":
        if (this.progress(1, dt) >= 1 - engagementRatio) {
          this.phase = "open";
          this.holdSecondsRemaining = this.options.openHoldSeconds;
        }
        break;
      case "open":
        if (requested) {
          this.holdSecondsRemaining = this.options.openHoldSeconds;
        } else {
          this.holdSecondsRemaining = Math.max(0, this.holdSecondsRemaining - dt);
          if (this.holdSecondsRemaining === 0) this.phase = "closing";
        }
        break;
      case "closing":
        if (requested) {
          // A person in the aperture always reverses a closing leaf.
          this.phase = "opening";
        } else if (this.progress(-1, dt) <= engagementRatio) {
          this.phase = "closed";
        }
        break;
    }

    const shouldOpen = this.phase === "opening" || this.phase === "open";
    this.targetTravelMeters = shouldOpen ? this.options.travelMeters : 0;
    this.drive(this.targetTravelMeters);
  }

  private progress(direction: 1 | -1, dt: number): number {
    const speed = direction > 0
      ? this.options.openingSpeedMetersPerSecond
      : this.options.closingSpeedMetersPerSecond;
    const next = this.simulatedLeft + direction * speed * dt;
    this.simulatedLeft = Math.max(0, Math.min(this.options.travelMeters, next));
    this.simulatedRight = this.simulatedLeft;
    const measuredLeft = this.joints.left.translation?.();
    const measuredRight = this.joints.right.translation?.();
    const left = measuredLeft === undefined ? this.simulatedLeft : Math.abs(measuredLeft);
    const right = measuredRight === undefined ? this.simulatedRight : Math.abs(measuredRight);
    return Math.min(left, right) / this.options.travelMeters;
  }

  private drive(target: number): void {
    const { motorStiffness, motorDamping } = this.options;
    this.joints.left.configureMotorPosition(target, motorStiffness, motorDamping);
    this.joints.right.configureMotorPosition(target, motorStiffness, motorDamping);
  }

  private readTravel(side: "left" | "right"): number {
    const measured = this.joints[side].translation?.();
    const value = measured === undefined
      ? (side === "left" ? this.simulatedLeft : this.simulatedRight)
      : Math.abs(measured);
    return Math.max(0, Math.min(this.options.travelMeters, value));
  }

  private inApproach(actor: HotelEntranceActor): boolean {
    const radius = actor.radiusMeters ?? 0.35;
    return Math.abs(actor.position.z) <= this.options.approachRadiusMeters + radius
      && Math.abs(actor.position.x) <= this.options.approachHalfWidthMeters + radius;
  }

  private inAperture(actor: HotelEntranceActor): boolean {
    const radius = actor.radiusMeters ?? 0.35;
    return Math.abs(actor.position.z) <= this.options.apertureRadiusMeters + radius
      && Math.abs(actor.position.x) <= this.options.approachHalfWidthMeters + radius;
  }

  private requiresPredictiveOpen(actor: HotelEntranceActor): boolean {
    if (!actor.velocity || Math.abs(actor.position.x) > this.options.approachHalfWidthMeters) return false;
    const z = actor.position.z;
    const vz = actor.velocity.z;
    if (Math.abs(z) <= this.options.approachRadiusMeters || Math.sign(vz) === Math.sign(z) || vz === 0) {
      return false;
    }
    const remainingOpenSeconds = Math.max(0, this.options.travelMeters - this.readTravel("left"))
      / this.options.openingSpeedMetersPerSecond;
    const secondsToAperture = Math.max(0, Math.abs(z) - this.options.apertureRadiusMeters) / Math.abs(vz);
    return secondsToAperture <= remainingOpenSeconds + this.options.predictiveLeadSeconds;
  }
}

export function createHotelEntranceController(
  options: HotelEntranceControllerOptions,
): HotelEntranceController {
  return new HotelEntranceController(options);
}
