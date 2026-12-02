export const SPEEDBOAT_HULL_CONTRACT = {
  zMin: -2.28,
  zMax: 2.68,
  massKg: 1120,
  colliderHalfExtents: [0.98, 0.34, 2.25] as [number, number, number],
  colliderOffset: [0, -0.08, 0] as [number, number, number],
  /** Sealed-deck displacement proxy; drag/planing/thrust are separate empirical models. */
  model: "deep-v-sealed-deck-quadrature-v1" as const,
};

const [hx, hy, hz] = SPEEDBOAT_HULL_CONTRACT.colliderHalfExtents;
const inertiaFactor = SPEEDBOAT_HULL_CONTRACT.massKg / 3;
export const SPEEDBOAT_HULL_PRINCIPAL_INERTIA: [number, number, number] = [
  inertiaFactor * (hy * hy + hz * hz),
  inertiaFactor * (hx * hx + hz * hz),
  inertiaFactor * (hx * hx + hy * hy),
];

function smoothstep(edge0: number, edge1: number, value: number): number {
  const t = Math.max(0, Math.min(1, (value - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

export interface SpeedboatHullSection {
  halfBeam: number;
  keelY: number;
  sheerY: number;
  chineY: number;
}

/** The same section curve used by the visual hull and displacement quadrature. */
export function sampleSpeedboatHullSection(z: number): SpeedboatHullSection {
  const bowTaper = Math.pow(Math.max(0, Math.min(1, (2.68 - z) / 2.25)), 0.72);
  const sternTaper = z < -1.2 ? 1 - 0.08 * ((-1.2 - z) / 1.08) : 1;
  const halfBeam = 1.04 * bowTaper * sternTaper;
  const keelY = -0.44 + 0.78 * Math.pow(smoothstep(0.65, 2.68, z), 1.65);
  const sheerY = 0.36 + 0.24 * smoothstep(0.2, 2.68, z);
  return { halfBeam, keelY, sheerY, chineY: keelY + (sheerY - keelY) * 0.44 };
}

function sectionArea(z: number, verticalSteps: number): number {
  const section = sampleSpeedboatHullSection(z);
  const dy = (section.sheerY - section.keelY) / verticalSteps;
  let area = 0;
  for (let i = 0; i < verticalSteps; i++) {
    const y = section.keelY + (i + 0.5) * dy;
    let halfWidth: number;
    if (y <= section.chineY) {
      const heightT = (y - section.keelY) / Math.max(1e-8, section.chineY - section.keelY);
      const t = Math.pow(Math.max(0, heightT), 1 / 0.92);
      halfWidth = section.halfBeam * 0.88 * t;
    } else {
      const t = (y - section.chineY) / Math.max(1e-8, section.sheerY - section.chineY);
      halfWidth = section.halfBeam * (0.88 + 0.12 * Math.pow(Math.max(0, t), 0.7));
    }
    area += 2 * halfWidth * dy;
  }
  return area;
}

export function integrateSpeedboatHullVolume(zMin = SPEEDBOAT_HULL_CONTRACT.zMin, zMax = SPEEDBOAT_HULL_CONTRACT.zMax, longitudinalSteps = 96, verticalSteps = 40): number {
  const dz = (zMax - zMin) / longitudinalSteps;
  let volume = 0;
  for (let i = 0; i < longitudinalSteps; i++) {
    volume += sectionArea(zMin + (i + 0.5) * dz, verticalSteps) * dz;
  }
  return volume;
}

export interface SpeedboatHullStation {
  x: number;
  y: number;
  z: number;
  volumeM3: number;
  halfHeightM: number;
}

function buildStations(): SpeedboatHullStation[] {
  const zCenters = [1.85, 0.45, -0.95, -2.05];
  const stations: SpeedboatHullStation[] = [];
  for (let i = 0; i < zCenters.length; i++) {
    const z = zCenters[i];
    const upper = i === 0 ? SPEEDBOAT_HULL_CONTRACT.zMax : (zCenters[i - 1] + z) * 0.5;
    const lower = i === zCenters.length - 1 ? SPEEDBOAT_HULL_CONTRACT.zMin : (z + zCenters[i + 1]) * 0.5;
    const halfVolume = integrateSpeedboatHullVolume(lower, upper, 32, 32) * 0.5;
    const section = sampleSpeedboatHullSection(z);
    for (const side of [-1, 1]) {
      stations.push({
        x: side * section.halfBeam * 0.78,
        y: (section.keelY + section.chineY) * 0.5,
        z,
        volumeM3: halfVolume,
        halfHeightM: 0.36,
      });
    }
  }
  const integrated = stations.reduce((sum, station) => sum + station.volumeM3, 0);
  const normalization = SPEEDBOAT_HULL_VOLUME_M3 / integrated;
  for (const station of stations) station.volumeM3 *= normalization;
  return stations;
}

export const SPEEDBOAT_HULL_VOLUME_M3 = integrateSpeedboatHullVolume();
export const SPEEDBOAT_HULL_STATIONS = buildStations();
