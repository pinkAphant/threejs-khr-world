import * as THREE from "three";
import type { RapierRigidBody } from "@react-three/rapier";
import { SPEEDBOAT_HULL_STATIONS } from "./boatHull";

/**
 * 4-Cascade Analytical Trochoidal / Gerstner Wave Spectrum (SI Metres, Deep-Water Dispersion w = sqrt(g * k)).
 * Shared 1:1 between TypeScript 60Hz Rapier hydrostatics and GLSL Ocean Vertex Shaders (`docs/water.md`).
 */
export interface TrochoidalCascade {
  readonly dirX: number;
  readonly dirZ: number;
  readonly amplitudeM: number;
  readonly wavelengthM: number;
  readonly steepness: number; // Q_i in [0, 1], sum(Q_i) < 1 prevents loop self-intersection
}

export const OCEAN_CASCADES: readonly TrochoidalCascade[] = [
  { dirX: 0.881, dirZ: 0.473, amplitudeM: 0.62, wavelengthM: 44.0, steepness: 0.34 },
  { dirX: -0.412, dirZ: 0.911, amplitudeM: 0.38, wavelengthM: 25.0, steepness: 0.28 },
  { dirX: 0.615, dirZ: -0.788, amplitudeM: 0.21, wavelengthM: 13.5, steepness: 0.22 },
  { dirX: -0.936, dirZ: -0.352, amplitudeM: 0.11, wavelengthM: 6.8, steepness: 0.14 },
];

export type WaterSurfaceSpec =
  | {
      kind: "planar";
      levelY: number;
      densityKgM3: number;
      waveModel?: "ocean" | "inland";
      seabedAt?: (x: number, z: number) => number;
    }
  | {
      kind: "spherical";
      center: THREE.Vector3;
      radiusM: number;
      densityKgM3: number;
      /** Bed altitude relative to the mean ocean radius along a unit radial direction. */
      bedAltitudeAt?: (unitDirection: THREE.Vector3) => number;
    };

export interface WaveSample {
  dispX: number;
  dispY: number;
  dispZ: number;
  velX: number;
  velY: number;
  velZ: number;
  jacobian: number;
}

const G_STD = 9.81;

/**
 * Evaluates 3D Gerstner trochoidal displacement, orbital fluid velocity, and surface Jacobian J
 * at undisturbed horizontal coordinates `(x, z)` and simulation clock `timeSec`.
 */
export function evaluateTrochoidalWave(
  x: number,
  z: number,
  timeSec: number,
  out: WaveSample = { dispX: 0, dispY: 0, dispZ: 0, velX: 0, velY: 0, velZ: 0, jacobian: 1 },
  shoalScale = 1,
): WaveSample {
  let dx = 0;
  let dy = 0;
  let dz = 0;
  let vx = 0;
  let vy = 0;
  let vz = 0;
  let jxx = 1;
  let jzz = 1;
  let jxz = 0;

  for (let i = 0; i < OCEAN_CASCADES.length; i++) {
    const c = OCEAN_CASCADES[i];
    const k = (Math.PI * 2) / c.wavelengthM;
    const omega = Math.sqrt(G_STD * k);
    const phase = k * (c.dirX * x + c.dirZ * z) - omega * timeSec;
    const s = Math.sin(phase);
    const cs = Math.cos(phase);
    const amplitude = c.amplitudeM * shoalScale;
    const qa = c.steepness * amplitude;

    dx -= qa * c.dirX * s;
    dy += amplitude * cs;
    dz -= qa * c.dirZ * s;

    // Orbital particle velocity d(disp)/dt
    vx += qa * c.dirX * omega * cs;
    vy += amplitude * omega * s;
    vz += qa * c.dirZ * omega * cs;

    const qka = qa * k * cs;
    jxx -= qka * c.dirX * c.dirX;
    jzz -= qka * c.dirZ * c.dirZ;
    jxz -= qka * c.dirX * c.dirZ;
  }

  out.dispX = dx;
  out.dispY = dy;
  out.dispZ = dz;
  out.velX = vx;
  out.velY = vy;
  out.velZ = vz;
  out.jacobian = jxx * jzz - jxz * jxz;
  return out;
}

export function evaluateOceanSurface(
  x: number,
  z: number,
  timeSec: number,
  seabedY: number,
  waterLevelY: number,
  out: WaveSample,
): WaveSample {
  const restDepth = waterLevelY - seabedY;
  const shoal = THREE.MathUtils.clamp((restDepth + 0.5) / 5.5, 0.06, 1.0);
  let sourceX = x;
  let sourceZ = z;
  // Solve world = source + horizontalGerstner(source) at the station.
  for (let i = 0; i < 5; i++) {
    evaluateTrochoidalWave(sourceX, sourceZ, timeSec, out, shoal);
    sourceX = x - out.dispX;
    sourceZ = z - out.dispZ;
  }
  return evaluateTrochoidalWave(sourceX, sourceZ, timeSec, out, shoal);
}

export function evaluateInlandSurface(x: number, z: number, timeSec: number, seabedY: number, waterLevelY: number, out: WaveSample): WaveSample {
  const depth = Math.max(waterLevelY - seabedY, 0);
  const calm = THREE.MathUtils.clamp(depth / 2.5, 0, 1);
  const phaseX = x * 0.32 + timeSec * 1.4;
  const phaseZ = z * 0.27 - timeSec * 1.1;
  out.dispX = 0;
  out.dispZ = 0;
  out.dispY = (Math.sin(phaseX) * 0.045 + Math.cos(phaseZ) * 0.035) * calm;
  out.velX = 0;
  out.velZ = 0;
  out.velY = (Math.cos(phaseX) * 0.045 * 1.4 + Math.sin(phaseZ) * 0.035 * 1.1) * calm;
  out.jacobian = 1;
  return out;
}

export function evaluateSphericalSurface(localX: number, localY: number, localZ: number, timeSec: number, shoal: number, out: WaveSample): WaveSample {
  const phase1 = localX * 0.34 + localZ * 0.27 - timeSec * 2.1;
  const phase2 = localY * 0.41 - localX * 0.29 + timeSec * 1.7;
  out.dispX = 0;
  out.dispZ = 0;
  out.dispY = (Math.sin(phase1) * 0.16 + Math.cos(phase2) * 0.11) * shoal;
  out.velX = 0;
  out.velZ = 0;
  out.velY = (-Math.cos(phase1) * 0.16 * 2.1 - Math.sin(phase2) * 0.11 * 1.7) * shoal;
  out.jacobian = 1;
  return out;
}

export function evaluateWaveDisplacement(x: number, z: number, timeSec: number): number {
  return evaluateOceanSurface(x, z, timeSec, -100, 0, _waveScratch).dispY;
}

const _waveScratch: WaveSample = {
  dispX: 0,
  dispY: 0,
  dispZ: 0,
  velX: 0,
  velY: 0,
  velZ: 0,
  jacobian: 1,
};
const _pos = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _up = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _right = new THREE.Vector3();
const _stationWorld = new THREE.Vector3();
const _relVel = new THREE.Vector3();
const _force = new THREE.Vector3();
const _torqueArm = new THREE.Vector3();
const _gravTmp = new THREE.Vector3();
const _local = new THREE.Vector3();
const _unit = new THREE.Vector3();

/** Evaluates signed submersion depth (m) along local `-gravityDir` at world `point`. */
export function sampleSubmersionDepth(
  point: THREE.Vector3,
  surface: WaterSurfaceSpec,
  timeSec: number,
  fluidVelOut?: THREE.Vector3,
): number {
  if (surface.kind === "planar") {
    const seabedY = surface.seabedAt?.(point.x, point.z) ?? -100;
    const w = surface.waveModel === "inland"
      ? evaluateInlandSurface(point.x, point.z, timeSec, seabedY, surface.levelY, _waveScratch)
      : evaluateOceanSurface(point.x, point.z, timeSec, seabedY, surface.levelY, _waveScratch);
    if (fluidVelOut) fluidVelOut.set(w.velX, w.velY, w.velZ);
    return surface.levelY + w.dispY - point.y;
  }

  _local.subVectors(point, surface.center);
  const radialDist = _local.length();
  if (radialDist > 1e-8) _unit.copy(_local).multiplyScalar(1 / radialDist);
  else _unit.set(0, 1, 0);
  const bedAltitude = surface.bedAltitudeAt?.(_unit) ?? -20;
  const restDepth = -bedAltitude;
  const shoal = THREE.MathUtils.clamp((restDepth + 0.2) / 2.2, 0.04, 1.0);
  const w = evaluateSphericalSurface(_local.x, _local.y, _local.z, timeSec, shoal, _waveScratch);
  if (fluidVelOut) fluidVelOut.copy(_unit).multiplyScalar(w.velY);
  return surface.radiusM + w.dispY - radialDist;
}

export interface BuoyantProxy {
  body: RapierRigidBody;
  volumeM3: number;
  halfHeightM: number;
}

/**
 * Multi-body Archimedes hydrostatics orthogonal to arbitrary `useCustomGravity` vector fields.
 */
export function stepCustomGravityBuoyancy(
  proxies: readonly BuoyantProxy[],
  gravityField: (pos: THREE.Vector3) => THREE.Vector3,
  surface: WaterSurfaceSpec,
  timeSec: number,
  dt: number,
): void {
  if (dt <= 0) return;

  for (let i = 0; i < proxies.length; i++) {
    const { body, volumeM3, halfHeightM } = proxies[i];
    if (!body.isValid()) continue;

    const t = body.translation();
    _pos.set(t.x, t.y, t.z);
    const depth = sampleSubmersionDepth(_pos, surface, timeSec, _relVel);
    const subFrac = THREE.MathUtils.clamp((depth + halfHeightM) / (2 * halfHeightM), 0, 1);
    if (subFrac <= 0) continue;

    const gVec = _gravTmp.copy(gravityField(_pos));
    const gMag = gVec.length();
    if (gMag < 1e-4) continue;
    _up.copy(gVec).multiplyScalar(-1 / gMag);

    const mass = Math.max(body.mass(), 1);
    const maxAccel = gMag * 3.0; // Added-mass clamping prevents solver bounce
    const rawBuoyForce = surface.densityKgM3 * (volumeM3 * subFrac) * gMag;
    const clampedBuoy = Math.min(rawBuoyForce, mass * maxAccel);

    const lv = body.linvel();
    const relVx = lv.x - _relVel.x;
    const relVy = lv.y - _relVel.y;
    const relVz = lv.z - _relVel.z;
    const dragK = surface.densityKgM3 * 0.42 * subFrac;

    const fx = _up.x * clampedBuoy - relVx * dragK;
    const fy = _up.y * clampedBuoy - relVy * dragK;
    const fz = _up.z * clampedBuoy - relVz * dragK;
    body.applyImpulse({ x: fx * dt, y: fy * dt, z: fz * dt }, true);

    const av = body.angvel();
    const angDamp = Math.exp(-3.6 * subFrac * dt);
    body.setAngvel({ x: av.x * angDamp, y: av.y * angDamp, z: av.z * angDamp }, true);
  }
}

/** Eight longitudinal/port-starboard stations quadratured from the actual deep-V section curve. */
const HULL_STATIONS = SPEEDBOAT_HULL_STATIONS;

export interface WatercraftControlInput {
  throttle: number; // [-1, 1]
  steer: number; // [-1, 1] (+1 turns left, -1 turns right)
  boost: boolean;
}

export const watercraftTelemetrySink = {
  bodyMassKg: 0,
  gravityScale: 1,
  gravityMagnitude: 0,
  buoyancyN: 0,
  slamN: 0,
  averageSubmersion: 0,
};

/**
 * 60Hz Naval Hydrodynamics for drivable V-hull Watercraft (`docs/boats.md`):
 * - 8-station sub-volume Archimedes buoyancy + hydrostatic pitch/roll righting moments
 * - Wave-slamming vertical damping
 * - Anisotropic keel & chine lateral resistance (carves turns cleanly without sideways drift)
 * - Submersion-gated stern outboard propeller thrust & rudder yaw vectoring (`[0, 1]` prop disk submersion)
 */
export function stepWatercraftHydrodynamics(
  body: RapierRigidBody,
  input: WatercraftControlInput,
  gravityField: (pos: THREE.Vector3) => THREE.Vector3,
  surface: WaterSurfaceSpec,
  timeSec: number,
  dt: number,
): void {
  if (!body.isValid() || dt <= 0) return;

  const tr = body.translation();
  const rot = body.rotation();
  _pos.set(tr.x, tr.y, tr.z);
  _quat.set(rot.x, rot.y, rot.z, rot.w);

  const gVec = _gravTmp.copy(gravityField(_pos));
  const gMag = gVec.length();
  if (gMag < 1e-4) return;
  _up.copy(gVec).multiplyScalar(-1 / gMag);
  watercraftTelemetrySink.bodyMassKg = body.mass();
  watercraftTelemetrySink.gravityScale = body.gravityScale();
  watercraftTelemetrySink.gravityMagnitude = gMag;
  watercraftTelemetrySink.buoyancyN = 0;
  watercraftTelemetrySink.slamN = 0;
  watercraftTelemetrySink.averageSubmersion = 0;

  _fwd.set(0, 0, 1).applyQuaternion(_quat);
  _right.set(1, 0, 0).applyQuaternion(_quat);

  const lv = body.linvel();
  const av = body.angvel();

  let submergedSum = 0;

  for (let i = 0; i < HULL_STATIONS.length; i++) {
    const station = HULL_STATIONS[i];
    _stationWorld.set(station.x, station.y, station.z).applyQuaternion(_quat).add(_pos);
    const depth = sampleSubmersionDepth(_stationWorld, surface, timeSec, _relVel);
    const frac = THREE.MathUtils.clamp((depth + station.halfHeightM) / (2 * station.halfHeightM), 0, 1);
    if (frac <= 0) continue;

    submergedSum += frac;
    const buoyMag = surface.densityKgM3 * station.volumeM3 * frac * gMag;
    watercraftTelemetrySink.buoyancyN += buoyMag;

    // Point velocity v + w x r relative to orbital wave velocity
    _torqueArm.subVectors(_stationWorld, _pos);
    const vx = lv.x + (av.y * _torqueArm.z - av.z * _torqueArm.y) - _relVel.x;
    const vy = lv.y + (av.z * _torqueArm.x - av.x * _torqueArm.z) - _relVel.y;
    const vz = lv.z + (av.x * _torqueArm.y - av.y * _torqueArm.x) - _relVel.z;

    const vertSpeed = vx * _up.x + vy * _up.y + vz * _up.z;
    const slamDamp = vertSpeed < 0 ? -vertSpeed * 520 * frac : -vertSpeed * 260 * frac;
    watercraftTelemetrySink.slamN += slamDamp;

    _force.copy(_up).multiplyScalar((buoyMag + slamDamp) * dt);
    body.applyImpulseAtPoint(
      { x: _force.x, y: _force.y, z: _force.z },
      { x: _stationWorld.x, y: _stationWorld.y, z: _stationWorld.z },
      true,
    );
  }

  const avgSub = submergedSum / HULL_STATIONS.length;
  watercraftTelemetrySink.averageSubmersion = avgSub;
  if (avgSub > 0.01) {
    // Anisotropic hull keel lateral drag vs low longitudinal skin drag
    const fwdSpeed = lv.x * _fwd.x + lv.y * _fwd.y + lv.z * _fwd.z;
    const latSpeed = lv.x * _right.x + lv.y * _right.y + lv.z * _right.z;

    const keelImpulse = -latSpeed * (2150 + Math.abs(latSpeed) * 480) * avgSub * dt;
    const skinImpulse = -fwdSpeed * (68 + Math.abs(fwdSpeed) * 14.5) * avgSub * dt;

    _force
      .copy(_right)
      .multiplyScalar(keelImpulse)
      .addScaledVector(_fwd, skinImpulse);
    body.applyImpulse({ x: _force.x, y: _force.y, z: _force.z }, true);

    // Hydrodynamic planing bow-lift at speed
    if (fwdSpeed > 4.0) {
      const planingLift = Math.min(fwdSpeed * 95, 2200) * avgSub * dt;
      body.applyImpulse(
        { x: _up.x * planingLift, y: _up.y * planingLift, z: _up.z * planingLift },
        true,
      );
    }
  }

  // Submersion-gated stern outboard propeller & vectored rudder at [0, -0.34, -2.25]
  _stationWorld.set(0, -0.34, -2.25).applyQuaternion(_quat).add(_pos);
  const propDepth = sampleSubmersionDepth(_stationWorld, surface, timeSec);
  const propSubmersion = THREE.MathUtils.clamp((propDepth + 0.22) / 0.44, 0, 1);

  if (propSubmersion > 0.02) {
    const thrustForce =
      input.throttle * (input.boost ? 14800 : 9800) * propSubmersion * dt;
    const steerAngle = input.steer * 0.42; // Outboard gimbal vectoring angle
    const cosS = Math.cos(steerAngle);
    const sinS = Math.sin(steerAngle);

    // Thrust vector rotated in hull horizontal plane -> drives boat forward AND yaws stern
    _force
      .copy(_fwd)
      .multiplyScalar(thrustForce * cosS)
      .addScaledVector(_right, -thrustForce * sinS);

    body.applyImpulseAtPoint(
      { x: _force.x, y: _force.y, z: _force.z },
      { x: _stationWorld.x, y: _stationWorld.y, z: _stationWorld.z },
      true,
    );

    // Flow-driven rudder torque even while coasting off-throttle
    const fwdSpeed = lv.x * _fwd.x + lv.y * _fwd.y + lv.z * _fwd.z;
    if (Math.abs(input.steer) > 0.01 && Math.abs(fwdSpeed) > 0.8) {
      const rudderTorque =
        input.steer * Math.sign(fwdSpeed) * Math.min(Math.abs(fwdSpeed) * 420, 4800) * propSubmersion * dt;
      body.applyTorqueImpulse(
        { x: _up.x * rudderTorque, y: _up.y * rudderTorque, z: _up.z * rudderTorque },
        true,
      );
    }
  }

  // Roll/yaw water damping
  const damp = Math.exp(-(0.8 + avgSub * 3.4) * dt);
  body.setAngvel({ x: av.x * damp, y: av.y * damp, z: av.z * damp }, true);
}
