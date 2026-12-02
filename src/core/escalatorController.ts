export const ESCALATOR_WIDTH_M = 3;
export const ESCALATOR_LENGTH_M = 9;
export const ESCALATOR_RISE_M = 3;
export const ESCALATOR_SLOPE_LENGTH_M = 6;
export const ESCALATOR_ANGLE_RAD = Math.PI / 6;
export const ESCALATOR_RUN_M = 3 * Math.sqrt(3);
export const ESCALATOR_LANDING_M = (ESCALATOR_LENGTH_M - ESCALATOR_RUN_M) / 2;
export const ESCALATOR_PATH_LENGTH_M = 2 * ESCALATOR_LANDING_M + ESCALATOR_SLOPE_LENGTH_M;
export const ESCALATOR_STEP_THICKNESS_M = 0.02;
export const ESCALATOR_STEP_DEPTH_M = 0.3;

export type EscalatorDirection = "up" | "down" | "stopped";
export type EscalatorSegment = "lower" | "incline" | "upper";
export type Vec3Tuple = [number, number, number];

export interface EscalatorPathSample {
  distance: number;
  segment: EscalatorSegment;
  position: Vec3Tuple;
  tangent: Vec3Tuple;
}

export interface EscalatorStepVisual {
  position: {
    set: (x: number, y: number, z: number) => unknown;
  };
}

export interface EscalatorControllerOptions {
  speedMps?: number;
  maxSpeedMps?: number;
  maxRiderStepM?: number;
  stepVisuals?: readonly EscalatorStepVisual[];
  direction?: EscalatorDirection;
}

export interface EscalatorRiderSnapshot {
  id: string;
  distance: number;
  position: Vec3Tuple;
  velocity: Vec3Tuple;
  supported: true;
  atLowerEnd: boolean;
  atUpperEnd: boolean;
}

export interface EscalatorSnapshot {
  direction: EscalatorDirection;
  speedMps: number;
  phaseM: number;
  riders: EscalatorRiderSnapshot[];
}

interface Rider {
  id: string;
  distance: number;
  x: number;
}

function clamp(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value));
}

function wrap(value: number, length: number): number {
  return ((value % length) + length) % length;
}

function finite(value: number, label: string): number {
  if (!Number.isFinite(value)) throw new RangeError(`${label} must be finite`);
  return value;
}

/** Height of the continuous trimesh support surface, normalized to 0 and 3 m. */
export function escalatorSupportHeightAt(horizontalM: number): number {
  const z = clamp(finite(horizontalM, "horizontalM"), 0, ESCALATOR_LENGTH_M);
  if (z <= ESCALATOR_LANDING_M) return 0;
  if (z >= ESCALATOR_LANDING_M + ESCALATOR_RUN_M) return ESCALATOR_RISE_M;
  return (z - ESCALATOR_LANDING_M) * ESCALATOR_RISE_M / ESCALATOR_RUN_M;
}

export function escalatorHorizontalToPathDistance(horizontalM: number): number {
  const z = clamp(finite(horizontalM, "horizontalM"), 0, ESCALATOR_LENGTH_M);
  if (z <= ESCALATOR_LANDING_M) return z;
  if (z <= ESCALATOR_LANDING_M + ESCALATOR_RUN_M) {
    return ESCALATOR_LANDING_M + (z - ESCALATOR_LANDING_M) / Math.cos(ESCALATOR_ANGLE_RAD);
  }
  return ESCALATOR_LANDING_M + ESCALATOR_SLOPE_LENGTH_M + z - ESCALATOR_LANDING_M - ESCALATOR_RUN_M;
}

export function sampleEscalatorPath(distanceM: number): EscalatorPathSample {
  const s = clamp(finite(distanceM, "distanceM"), 0, ESCALATOR_PATH_LENGTH_M);
  if (s <= ESCALATOR_LANDING_M) {
    return { distance: s, segment: "lower", position: [0, 0, s], tangent: [0, 0, 1] };
  }
  if (s <= ESCALATOR_LANDING_M + ESCALATOR_SLOPE_LENGTH_M) {
    const slopeDistance = s - ESCALATOR_LANDING_M;
    return {
      distance: s,
      segment: "incline",
      position: [
        0,
        slopeDistance * Math.sin(ESCALATOR_ANGLE_RAD),
        ESCALATOR_LANDING_M + slopeDistance * Math.cos(ESCALATOR_ANGLE_RAD),
      ],
      tangent: [0, Math.sin(ESCALATOR_ANGLE_RAD), Math.cos(ESCALATOR_ANGLE_RAD)],
    };
  }
  return {
    distance: s,
    segment: "upper",
    position: [0, ESCALATOR_RISE_M, ESCALATOR_LANDING_M + ESCALATOR_RUN_M + s - ESCALATOR_LANDING_M - ESCALATOR_SLOPE_LENGTH_M],
    tangent: [0, 0, 1],
  };
}

/**
 * Horizontal tread pose. The bottom is lifted over the highest deck point under
 * its footprint, preventing visual treads from sinking into either landing.
 */
export function escalatorStepVisualPosition(
  distanceM: number,
  stepDepthM = ESCALATOR_STEP_DEPTH_M,
): Vec3Tuple {
  if (!(stepDepthM > 0) || !Number.isFinite(stepDepthM)) throw new RangeError("stepDepthM must be finite and > 0");
  const sample = sampleEscalatorPath(distanceM);
  const z = sample.position[2];
  const highestSupport = Math.max(
    escalatorSupportHeightAt(z - stepDepthM / 2),
    escalatorSupportHeightAt(z),
    escalatorSupportHeightAt(z + stepDepthM / 2),
  );
  return [0, highestSupport + ESCALATOR_STEP_THICKNESS_M / 2, z];
}

/**
 * Bounded rideable conveyor plus a synchronized pool of presentation-only treads.
 * Rider distance never wraps; visual tread distance does. Support and velocity
 * are analytic and independent of travel direction, so reversal changes no collider.
 */
export class EscalatorController {
  private readonly riders = new Map<string, Rider>();
  private stepVisuals: readonly EscalatorStepVisual[];
  private maxSpeedMps: number;
  private maxRiderStepM: number;
  private speedMps: number;
  private direction: EscalatorDirection;
  private phaseM = 0;

  constructor(options: EscalatorControllerOptions = {}) {
    this.maxSpeedMps = options.maxSpeedMps ?? 1;
    if (!Number.isFinite(this.maxSpeedMps) || this.maxSpeedMps <= 0) {
      throw new RangeError("maxSpeedMps must be finite and > 0");
    }
    this.maxRiderStepM = options.maxRiderStepM ?? 0.1;
    if (!Number.isFinite(this.maxRiderStepM) || this.maxRiderStepM <= 0) {
      throw new RangeError("maxRiderStepM must be finite and > 0");
    }
    this.speedMps = 0;
    this.setSpeed(options.speedMps ?? 0.5);
    this.direction = "stopped";
    this.stepVisuals = options.stepVisuals ?? [];
    this.setDirection(options.direction ?? "stopped");
    this.updateStepVisuals();
  }

  setDirection(direction: EscalatorDirection): void {
    if (direction !== "up" && direction !== "down" && direction !== "stopped") {
      throw new RangeError(`Unknown escalator direction ${direction}`);
    }
    this.direction = direction;
  }

  setSpeed(speedMps: number): void {
    finite(speedMps, "speedMps");
    if (speedMps < 0 || speedMps > this.maxSpeedMps) {
      throw new RangeError(`Escalator speed must be in 0..${this.maxSpeedMps} m/s`);
    }
    this.speedMps = speedMps;
  }

  setStepVisuals(visuals: readonly EscalatorStepVisual[]): void {
    this.stepVisuals = visuals;
    this.updateStepVisuals();
  }

  attachRider(id: string, position: readonly [number, number, number], supportToleranceM = 0.35): EscalatorRiderSnapshot {
    if (!id) throw new RangeError("Escalator rider id must not be empty");
    if (position.length !== 3 || position.some((v) => !Number.isFinite(v))) {
      throw new RangeError("Escalator rider position must contain three finite coordinates");
    }
    const [x, y, z] = position;
    if (Math.abs(x) > ESCALATOR_WIDTH_M / 2 || z < 0 || z > ESCALATOR_LENGTH_M) {
      throw new RangeError("Rider is outside the exact 3 m × 9 m escalator footprint");
    }
    if (Math.abs(y - escalatorSupportHeightAt(z)) > supportToleranceM) {
      throw new RangeError("Rider is not standing on the escalator support surface");
    }
    const distance = escalatorHorizontalToPathDistance(z);
    this.riders.set(id, { id, distance, x });
    return this.requireRiderSnapshot(id);
  }

  detachRider(id: string): boolean {
    return this.riders.delete(id);
  }

  rider(id: string): EscalatorRiderSnapshot | null {
    return this.riders.has(id) ? this.requireRiderSnapshot(id) : null;
  }

  update(dtSec: number): void {
    finite(dtSec, "dtSec");
    if (dtSec < 0) throw new RangeError("Escalator update dt must be >= 0");
    if (dtSec === 0 || this.direction === "stopped" || this.speedMps === 0) {
      this.updateStepVisuals();
      return;
    }
    const signedSpeed = this.direction === "up" ? this.speedMps : -this.speedMps;
    const substeps = Math.max(1, Math.ceil(Math.abs(signedSpeed * dtSec) / this.maxRiderStepM));
    const stepDistance = signedSpeed * dtSec / substeps;
    for (let i = 0; i < substeps; i++) {
      this.phaseM = wrap(this.phaseM + stepDistance, ESCALATOR_PATH_LENGTH_M);
      for (const rider of this.riders.values()) {
        rider.distance = clamp(rider.distance + stepDistance, 0, ESCALATOR_PATH_LENGTH_M);
      }
    }
    this.updateStepVisuals();
  }

  snapshot(): EscalatorSnapshot {
    return {
      direction: this.direction,
      speedMps: this.speedMps,
      phaseM: this.phaseM,
      riders: [...this.riders.values()].map((rider) => this.snapshotRider(rider)),
    };
  }

  private updateStepVisuals(): void {
    const count = this.stepVisuals.length;
    for (let i = 0; i < count; i++) {
      const distance = wrap(this.phaseM + i * ESCALATOR_PATH_LENGTH_M / count, ESCALATOR_PATH_LENGTH_M);
      const [x, y, z] = escalatorStepVisualPosition(distance);
      this.stepVisuals[i].position.set(x, y, z);
    }
  }

  private requireRiderSnapshot(id: string): EscalatorRiderSnapshot {
    const rider = this.riders.get(id);
    if (!rider) throw new Error(`Unknown escalator rider ${id}`);
    return this.snapshotRider(rider);
  }

  private snapshotRider(rider: Rider): EscalatorRiderSnapshot {
    const sample = sampleEscalatorPath(rider.distance);
    const atLowerEnd = rider.distance <= 1e-9;
    const atUpperEnd = rider.distance >= ESCALATOR_PATH_LENGTH_M - 1e-9;
    const movingOutward = (atLowerEnd && this.direction === "down") || (atUpperEnd && this.direction === "up");
    const sign = this.direction === "up" ? 1 : this.direction === "down" ? -1 : 0;
    const speed = movingOutward ? 0 : this.speedMps * sign;
    return {
      id: rider.id,
      distance: rider.distance,
      position: [rider.x, sample.position[1], sample.position[2]],
      velocity: [0, sample.tangent[1] * speed, sample.tangent[2] * speed],
      supported: true,
      atLowerEnd,
      atUpperEnd,
    };
  }
}
