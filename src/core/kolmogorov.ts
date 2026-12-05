import * as THREE from "three";
import {
  childSeed,
  fbm2,
  mulberry32,
  roadFromPoints,
  ROAD_CARRIAGEWAY_Y_OFFSET,
  roadRibbonSegmentCount,
  seedFrom,
  SHOULDER_K,
  transposeHeightfield,
  type Road,
  type V3,
} from "@khr3/roads";
import {
  buildFootprint,
  instanceBatches,
  latticePose,
  planSettlement,
  poseFromJSON,
  poseToFloat,
  SIDE_METRES,
  type Building,
  type InstanceBatch,
  type PlacedPiece,
  type RoadLike,
} from "@khr3/c12";
import type { MapOp, MapTopology, ZoneCode } from "../types/protocol";
import { instantiateHouseRecipe, instantiateHouseRecipeAtPose } from "./houseRecipes";

export const CHUNK_SIZE = 320;
export const CHUNK_SEGMENTS = 128;
export const CHUNK_VERTS = CHUNK_SEGMENTS + 1;

export const ISLAND_DIAMETER = 4500;
export const ISLAND_CHUNK_SIZE = 1400; // 4x4 grid = 5,600m span enclosing the 4,500m island + shelf
export const ISLAND_CHUNK_SEGMENTS = 192; // 193x193x16 = 595,984 verts (~1.18M smooth analytical tris)

export const WATER_LEVEL = 0.0;
export const LAKE_WATER_LEVEL = 76.0;
export const OASIS_WATER_LEVEL = 16.5;

export const C12_ROAD_HALF_WIDTH = SIDE_METRES; // 3.0m -> 6.0m 2-lane C12 road
export const TRACK_HALF_WIDTH = 6.0; // 12.0m FIA Grand Prix circuit

export type IslandFocusId = "overview" | "mountain" | "snow" | "lake" | "desert" | "oasis";

export const ISLAND_CAMERA_PRESETS: Record<
  IslandFocusId,
  { label: string; pos: [number, number, number]; target: [number, number, number] }
> = {
  overview: {
    label: "Overview",
    pos: [2380, 1420, 2860],
    target: [-60, 125, -80],
  },
  mountain: {
    label: "Mountain",
    pos: [640, 580, 480],
    target: [-340, 340, -690],
  },
  snow: {
    label: "Snow Peak",
    pos: [-1120, 740, -1480],
    target: [-320, 430, -690],
  },
  lake: {
    label: "Lake",
    pos: [-1560, 295, 980],
    target: [-860, 82, 330],
  },
  desert: {
    label: "Desert",
    pos: [1780, 310, 1320],
    target: [860, 36, 500],
  },
  oasis: {
    label: "Oasis",
    pos: [1220, 172, 865],
    target: [920, 16, 540],
  },
};

const SEED_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function sanitizeSeed(raw: string): string {
  return raw
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 8);
}

export function randomSeed(): string {
  let out = "";
  const buf = new Uint32Array(8);
  crypto.getRandomValues(buf);
  for (let i = 0; i < 8; i++) out += SEED_ALPHABET[buf[i] % SEED_ALPHABET.length];
  return out;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/* ── C2 Quintic Gradient Noise + Analytical Derivatives (Zero Grid Creases) ── */
const GRAD_X = new Float64Array(32);
const GRAD_Z = new Float64Array(32);
for (let i = 0; i < 32; i++) {
  const a = (i / 32) * Math.PI * 2;
  GRAD_X[i] = Math.cos(a);
  GRAD_Z[i] = Math.sin(a);
}

function hashGrid(seed: number, ix: number, iz: number): number {
  let h = (seed ^ Math.imul(ix, 374761393) ^ Math.imul(iz, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return (h ^ (h >>> 16)) & 31;
}

interface GradSample {
  v: number;
  dx: number;
  dz: number;
}

const _gScratch: GradSample = { v: 0, dx: 0, dz: 0 };

/**
 * Evaluates 2D Quintic Hermite (C2 continuous) gradient noise in [-1, 1]
 * together with exact analytical partial derivatives (dv/dx, dv/dz).
 */
export function gradNoise2D(seed: number, x: number, z: number, out: GradSample = _gScratch): GradSample {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;

  const ux = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const uz = fz * fz * fz * (fz * (fz * 6 - 15) + 10);
  const dux = 30 * fx * fx * (fx * (fx - 2) + 1);
  const duz = 30 * fz * fz * (fz * (fz - 2) + 1);

  const g00 = hashGrid(seed, ix, iz);
  const g10 = hashGrid(seed, ix + 1, iz);
  const g01 = hashGrid(seed, ix, iz + 1);
  const g11 = hashGrid(seed, ix + 1, iz + 1);

  const gx00 = GRAD_X[g00], gz00 = GRAD_Z[g00];
  const gx10 = GRAD_X[g10], gz10 = GRAD_Z[g10];
  const gx01 = GRAD_X[g01], gz01 = GRAD_Z[g01];
  const gx11 = GRAD_X[g11], gz11 = GRAD_Z[g11];

  const va = gx00 * fx + gz00 * fz;
  const vb = gx10 * (fx - 1) + gz10 * fz;
  const vc = gx01 * fx + gz01 * (fz - 1);
  const vd = gx11 * (fx - 1) + gz11 * (fz - 1);

  const k0 = va;
  const k1 = vb - va;
  const k2 = vc - va;
  const k4 = va - vb - vc + vd;

  const val = k0 + k1 * ux + k2 * uz + k4 * ux * uz;

  const igx = gx00 + (gx10 - gx00) * ux + (gx01 - gx00) * uz + (gx00 - gx10 - gx01 + gx11) * ux * uz;
  const igz = gz00 + (gz10 - gz00) * ux + (gz01 - gz00) * uz + (gz00 - gz10 - gz01 + gz11) * ux * uz;

  out.v = val * 1.4142;
  out.dx = (igx + dux * (k1 + k4 * uz)) * 1.4142;
  out.dz = (igz + duz * (k2 + k4 * ux)) * 1.4142;
  return out;
}

/** Rotated-octave C2 fBM with zero axis-aligned grid artifacts. */
function fbmC2(seed: number, x: number, z: number, octaves = 4, gain = 0.5): number {
  let sum = 0;
  let norm = 0;
  let amp = 1;
  let px = x;
  let pz = z;
  for (let i = 0; i < octaves; i++) {
    const n = gradNoise2D(seed + i * 1319, px, pz, _gScratch).v;
    sum += n * amp;
    norm += amp;
    amp *= gain;
    const rx = (0.8 * px - 0.6 * pz) * 2.02;
    const rz = (0.6 * px + 0.8 * pz) * 2.02;
    px = rx;
    pz = rz;
  }
  return sum / (norm || 1);
}

/**
 * Inigo Quilez Analytical-Derivative Pseudo-Erosion + Ridged Multifractal Mountain Evaluator.
 */
function erodedAlpineMassif(seed: number, x: number, z: number, wavelength: number, octaves = 6): number {
  let sum = 0;
  let norm = 0;
  let amp = 1.0;
  let dxAcc = 0;
  let dzAcc = 0;
  let px = x / wavelength;
  let pz = z / wavelength;
  let m00 = 1, m01 = 0, m10 = 0, m11 = 1;

  for (let i = 0; i < octaves; i++) {
    const g = gradNoise2D(seed + i * 1997, px, pz, _gScratch);
    const wx = m00 * g.dx + m10 * g.dz;
    const wz = m01 * g.dx + m11 * g.dz;
    dxAcc += wx * (0.45 + 0.55 * amp);
    dzAcc += wz * (0.45 + 0.55 * amp);

    const gradMag2 = dxAcc * dxAcc + dzAcc * dzAcc;
    const erosion = i === 0 ? 1.0 : 1.0 / (1.0 + 0.34 * gradMag2);

    const ridge = 1.0 - Math.sqrt(g.v * g.v + 0.01);
    const sculpted = (ridge * (0.62 + 0.38 * ridge) * 0.76 + (g.v * 0.5 + 0.5) * 0.24) * erosion;

    sum += sculpted * amp;
    norm += amp;
    amp *= 0.52;

    const rx = (0.8 * px - 0.6 * pz) * 2.04;
    const rz = (0.6 * px + 0.8 * pz) * 2.04;
    px = rx;
    pz = rz;

    const nm00 = 0.8 * m00 - 0.6 * m10;
    const nm01 = 0.8 * m01 - 0.6 * m11;
    const nm10 = 0.6 * m00 + 0.8 * m10;
    const nm11 = 0.6 * m01 + 0.8 * m11;
    m00 = nm00;
    m01 = nm01;
    m10 = nm10;
    m11 = nm11;
  }

  return sum / (norm || 1);
}

/** Rotated C2 Ridged Multifractal in [0, 1] (zero lattice creases). */
export function sharpRidged2(seed: number, x: number, z: number, wavelength: number, octaves = 4): number {
  let sum = 0;
  let norm = 0;
  let amp = 1;
  let weight = 1;
  let px = x / wavelength;
  let pz = z / wavelength;
  for (let i = 0; i < octaves; i++) {
    const v = gradNoise2D(seed + i * 1013, px, pz, _gScratch).v;
    const n = 1 - Math.sqrt(v * v + 0.008);
    const crisp = n * n * weight;
    weight = Math.min(1, Math.max(0.18, crisp * 1.8));
    sum += crisp * amp;
    norm += amp;
    amp *= 0.5;
    const rx = (0.8 * px - 0.6 * pz) * 2.05;
    const rz = (0.6 * px + 0.8 * pz) * 2.05;
    px = rx;
    pz = rz;
  }
  return sum / (norm || 1);
}

export interface RoadNode2D {
  x: number;
  z: number;
}

export interface RoadSamplePoint {
  x: number;
  y: number;
  z: number;
  tx: number;
  tz: number;
}

export interface ZonePlacement {
  id: string;
  code: ZoneCode;
  x: number;
  y: number;
  z: number;
  rot: number;
  r: number;
}

export interface ClutterInstance {
  x: number;
  y: number;
  z: number;
  scale: number;
  rotY: number;
  tint: number;
}

export interface InlandWaterBody {
  id: string;
  centerX: number;
  centerZ: number;
  spanX: number;
  spanZ: number;
  rx: number;
  rz: number;
  levelY: number;
  segments: number;
  style: "lake" | "oasis";
}

export interface TerrainChunkBuilt {
  key: string;
  cx: number;
  cz: number;
  size: number;
  segments: number;
  centerX: number;
  centerZ: number;
  /** Row-major `(segments + 1)^2` heights for `createHeightfieldGeometry(..., "row-major")` */
  heights: Float32Array;
  /** Column-major `(segments + 1)^2` heights for `@khr3/core` `<KhrHeightfield>` */
  rapierHeights: Float32Array;
  /** Seamless cross-chunk central-difference normals `(segments + 1)^2 * 3` */
  normals: Float32Array;
  roadMask: Float32Array;
  /** Per-vertex hydrological & geological splat weights `[desert, oasis, lake, snow]` */
  biomeData: Float32Array;
}

export interface CausewaySpan {
  startZ: number;
  endZ: number;
  deckY: number;
  halfWidth: number;
}

export interface BuiltRoadNetwork {
  id: string;
  samples: RoadSamplePoint[];
  halfWidth: number;
  closed: boolean;
  kind: "primary" | "crossroad" | "street" | "user";
}

export interface BuiltWorld {
  chunks: TerrainChunkBuilt[];
  worldSpanX: number;
  worldSpanZ: number;
  inlandWaters: InlandWaterBody[];
  road: RoadLike | null;
  roadSamples: RoadSamplePoint[];
  secondaryRoadSamples: RoadSamplePoint[];
  roadNetworks: BuiltRoadNetwork[];
  roadHalfWidth: number;
  roadClosed: boolean;
  roadNodes: RoadNode2D[];
  causeway: CausewaySpan | null;
  portalPose: { pos: [number, number, number]; rotY: number } | null;
  boatSpawn: { pos: [number, number, number]; rotY: number } | null;
  spawnPoint: [number, number, number];
  zones: ZonePlacement[];
  c12Pieces: PlacedPiece[];
  c12Batches: InstanceBatch[];
  trees: ClutterInstance[];
  boulders: ClutterInstance[];
  sampleSeabedOrGround: (x: number, z: number) => number;
}

interface IslandEvalOut {
  h: number;
  desert: number;
  oasis: number;
  lake: number;
  snow: number;
}

const _islandOut: IslandEvalOut = { h: 0, desert: 0, oasis: 0, lake: 0, snow: 0 };

/**
 * Evaluates the 4,500-meter-wide geological island with:
 * 1. Towering Eroded Alpine Mountain Massif (`(-340, -690)`, ~610m summit)
 * 2. High-Altitude Glacier & Snowy Alpine Section (`> 275m` + northern cirques)
 * 3. Perched Highland Glacial Lake (`(-880, +360)`, ~920m x 760m, water at +76.0m, 100% rim-sealed)
 * 4. Rain-Shadow Golden Sand Dune Desert (`(+860, +520)`, ~2,200m wide barchan & star-dune erg)
 * 5. Recessed Artesian Desert Oasis (`(+920, +540)`, ~330m turquoise spring lagoon at +16.5m + verdant meadow ring)
 */
function evaluateIslandGeology(seedInt: number, x: number, z: number, out: IslandEvalOut): IslandEvalOut {
  const sCont = childSeed(seedInt, "continent");
  const sRidge = childSeed(seedInt, "ridge");
  const sDetail = childSeed(seedInt, "detail");

  const r = Math.hypot(x, z);
  const theta = Math.atan2(z, x);

  const coastMacro = fbmC2(sCont, x * 0.00062 + 2.4, z * 0.00062 - 1.9, 4, 0.52) * 255.0;
  const coastBays = fbmC2(sCont + 97, Math.cos(theta) * 2.1, Math.sin(theta) * 2.1, 3, 0.5) * 145.0;

  const coveAngleDiff = Math.atan2(Math.sin(theta - 1.42), Math.cos(theta - 1.42));
  const seCoveIndent = Math.exp(-(coveAngleDiff * coveAngleDiff) / 0.045) * 290.0;

  const coastR = 2235.0 + coastMacro + coastBays - seCoveIndent;
  const distInland = coastR - r;

  if (distInland <= 0) {
    const offDist = -distInland;
    const lagoonShelf = smoothstep(0, 180, offDist) * 8.5;
    const abyssDrop = smoothstep(110, 680, offDist) * 36.0;
    const seaBedRipples = fbmC2(sDetail, x * 0.004, z * 0.004, 3) * 1.4;
    out.h = -0.35 - lagoonShelf - abyssDrop + seaBedRipples;
    out.desert = 0;
    out.oasis = 0;
    out.lake = 0;
    out.snow = 0;
    return out;
  }

  const beachEase = smoothstep(0, 135, distInland);
  const inlandEase = smoothstep(55, 620, distInland);
  const rollingHills = fbmC2(sCont + 307, x * 0.00085, z * 0.00085, 4, 0.5) * 26.0;
  const foothillRidges = erodedAlpineMassif(sRidge + 503, x - 210, z + 140, 490, 5);
  const valleyCarve = fbmC2(sDetail + 59, x * 0.0019, z * 0.0019, 3, 0.5);

  let h =
    0.4 +
    distInland * 0.016 * (1.0 - inlandEase * 0.52) +
    beachEase * 12.5 +
    inlandEase * (22.0 + rollingHills + Math.pow(foothillRidges, 1.35) * 86.0) +
    beachEase * valleyCarve * 7.5;

  // 1 & 2. Great Northern Alpine Mountain Massif + Snowy Section
  const zSpine = -690.0 + 0.00021 * (x + 340.0) * (x + 340.0);
  const dxM = (x + 340.0) / 1420.0;
  const dzM = (z - zSpine) / 1020.0;
  const mtnRad2 = dxM * dxM * 0.76 + dzM * dzM;
  const mtnEnv = Math.max(0, 1.0 - mtnRad2);
  const mtnMask = mtnEnv * mtnEnv * (3.0 - 2.0 * mtnEnv) * smoothstep(40, 420, distInland);

  if (mtnMask > 0.0005) {
    const eroded = erodedAlpineMassif(sRidge, x + 420, z - 280, 560, 6);
    const hornPeak = Math.exp(-((x + 340) * (x + 340) + (z + 690) * (z + 690)) / (470 * 470));
    const secondaryPeak = Math.exp(-((x - 280) * (x - 280) + (z + 780) * (z + 780)) / (410 * 410));
    const westSpur = Math.exp(-((x + 980) * (x + 980) + (z + 390) * (z + 390)) / (450 * 450));
    const massifHeight =
      mtnMask * (Math.pow(eroded, 1.15) * 510.0 + 105.0) +
      (hornPeak * 235.0 + secondaryPeak * 170.0 + westSpur * 135.0) *
        (0.52 + 0.62 * eroded) *
        smoothstep(60, 400, distInland);
    h += massifHeight;
  }

  // 4. Rain-Shadow Golden Barchanoid & Star-Dune Erg
  const desertWarp1 = fbmC2(sCont + 419, x * 0.00095, z * 0.00095, 4) * 0.32;
  const desertWarp2 = fbmC2(sDetail + 461, x * 0.0024, z * 0.0024, 3) * 0.12;
  const dDesert = Math.hypot((x - 980.0) / 1460.0, (z - 640.0) / 1320.0) + desertWarp1 + desertWarp2;
  const desertMask =
    (1.0 - smoothstep(0.54, 1.08, dDesert)) *
    smoothstep(0, 95, distInland) *
    (1.0 - smoothstep(165.0, 290.0, h));

  if (desertMask > 0.001) {
    const wx = x + fbmC2(sRidge + 701, x * 0.0018, z * 0.0018, 3) * 165.0;
    const wz = z + fbmC2(sRidge + 733, x * 0.0018 + 9.2, z * 0.0018 - 4.7, 3) * 165.0;

    const u1 = wx * 0.81 + wz * 0.59;
    const v1 = -wx * 0.59 + wz * 0.81;
    const ph1 = (u1 / 210.0) * Math.PI * 2 + Math.sin(v1 * 0.0042) * 1.65;
    const s1 = Math.sin(ph1 - 0.52 * Math.sin(ph1));
    const barchan1 = 1.0 - Math.pow(Math.abs(s1), 0.78);

    const u2 = wx * 0.42 - wz * 0.91;
    const v2 = wx * 0.91 + wz * 0.42;
    const ph2 = (u2 / 148.0) * Math.PI * 2 + Math.cos(v2 * 0.0051) * 1.4;
    const barchan2 = 1.0 - Math.pow(Math.abs(Math.sin(ph2 - 0.35 * Math.sin(ph2))), 0.85);

    const macroDraa = fbmC2(sCont + 787, x * 0.0013, z * 0.0013, 3) * 11.0;
    const coastDuneTaper = smoothstep(8, 180, distInland);
    const ergTarget =
      4.5 +
      coastDuneTaper * (21.5 + barchan1 * 24.0 + barchan2 * 11.5 + macroDraa);
    h = h + (ergTarget - h) * (desertMask * 0.90);
  }

  // 5. Recessed Interdune Artesian Oasis (`(+920, +540)`, Water Level +16.5m)
  let oasisMask = 0;
  const dxO = (x - 920.0) / 170.0;
  const dzO = (z - 540.0) / 150.0;
  const rawROasis = Math.hypot(dxO, dzO);
  if (rawROasis < 2.35) {
    const oasisTheta = Math.atan2(dzO, dxO);
    const oasisLobe = 0.07 * Math.cos(2 * oasisTheta + 0.5) + 0.04 * Math.sin(3 * oasisTheta - 0.8);
    const oasisWarp = fbmC2(sDetail + 911, x * 0.0048, z * 0.0048, 3) * 0.11 + oasisLobe;
    const rOasis = rawROasis + oasisWarp;

    if (rOasis < 2.05) {
      const rimTarget = Math.max(h, 28.0 + fbmC2(sDetail + 947, x * 0.006, z * 0.006, 2) * 2.4);
      const rimSupport = smoothstep(2.05, 1.42, rOasis);
      h = h + (rimTarget - h) * rimSupport;

      if (rOasis < 1.28) {
        const shoreBlend = smoothstep(1.28, 0.86, rOasis);
        const bowlNorm = Math.min(1, rOasis / 0.94);
        const springBed =
          15.8 -
          8.8 * Math.pow(Math.max(0, 1.0 - bowlNorm * bowlNorm), 0.76) +
          fbmC2(sDetail + 977, x * 0.015, z * 0.015, 2) * 0.42;
        h = h + (springBed - h) * shoreBlend;
      }

      oasisMask = (1.0 - smoothstep(0.88, 1.30, rOasis)) * smoothstep(0.48, 0.92, rOasis + 0.22);
    }
  }

  // 3. Perched Highland Glacial Cirque Lake (`(-880, +360)`, Water Level +76.0m)
  let lakeMask = 0;
  const dxL = (x + 880.0) / 470.0;
  const dzL = (z - 360.0) / 390.0;
  const rawRLake = Math.hypot(dxL, dzL);
  if (rawRLake < 2.25) {
    const lakeTheta = Math.atan2(dzL, dxL);
    const bayMod =
      (1.0 - smoothstep(0.85, 1.22, rawRLake)) *
      (0.09 * Math.cos(2 * lakeTheta - 0.7) + 0.06 * Math.sin(3 * lakeTheta + 1.2));
    const lakeWarp = fbmC2(sCont + 613, x * 0.0022, z * 0.0022, 3) * 0.12 + bayMod;
    const rLake = rawRLake + lakeWarp;

    if (rLake < 1.95) {
      const moraineBench = 89.5 + fbmC2(sDetail + 641, x * 0.0042, z * 0.0042, 3) * 4.2;

      if (h > moraineBench) {
        const valleyGrade = smoothstep(1.95, 1.18, rLake);
        const headwallTarget = moraineBench + (h - moraineBench) * 0.14;
        h = h + (headwallTarget - h) * valleyGrade;
      } else {
        const rimRaise = smoothstep(1.72, 1.26, rLake);
        h = h + (moraineBench - h) * rimRaise;
      }

      if (rLake < 1.16) {
        const shoreBlend = smoothstep(1.16, 0.90, rLake);
        const tarnNorm = Math.min(1, rLake / 0.95);
        const tarnFloor =
          74.2 -
          29.0 * Math.pow(Math.max(0, 1.0 - tarnNorm * tarnNorm), 0.80) +
          fbmC2(sDetail + 677, x * 0.0085, z * 0.0085, 3) * 1.45;
        h = h + (tarnFloor - h) * shoreBlend;
      }

      lakeMask = 1.0 - smoothstep(0.90, 1.28, rLake);
    }
  }

  const northCoolBias = smoothstep(-250, -950, z) * 48.0;
  const snowNoise = fbmC2(sDetail + 1201, x * 0.0035, z * 0.0035, 3) * 28.0;
  const effectiveAlt = h + northCoolBias + snowNoise;
  const snowMask = smoothstep(275.0, 395.0, effectiveAlt) * (1.0 - desertMask);

  out.h = h;
  out.desert = desertMask * (1.0 - oasisMask * 0.85);
  out.oasis = oasisMask;
  out.lake = lakeMask;
  out.snow = snowMask;
  return out;
}

/**
 * Evaluates natural Mojave / Colorado Plateau basin floor elevation at `(x, z)`.
 * Shared by both `evaluateWildLand` and `evaluateInfiniteHighwayY` so the highway
 * rides naturally on the desert topography with ZERO artificial carved ditch!
 */
function evaluateDesertBasinFloor(seedInt: number, x: number, z: number): number {
  const sCont = childSeed(seedInt, "continent");
  return (
    11.0 +
    fbmC2(sCont, x * 0.00085, z * 0.00085, 4, 0.48) * 7.2 +
    fbmC2(sCont + 71, x * 0.0028, z * 0.0028, 3, 0.45) * 1.7
  );
}

export interface HighwayBiomeSample {
  /** 0 = temperate grassland, 1 = arid dunes / red-rock badlands. */
  arid: number;
  /** 0 = lowland, 1 = alpine conifer / snow country. */
  alpine: number;
}

/** Infinite, low-frequency climate bands shared by geometry and vertex splat data. */
export function evaluateHighwayBiome(seedInt: number, x: number, z: number): HighwayBiomeSample {
  const climate = fbmC2(
    childSeed(seedInt, "infinite-climate"),
    x * 0.00019 + 7.1,
    z * 0.00019 - 3.8,
    4,
    0.53,
  );
  const drift = Math.sin(z * 0.00037) * 0.16;
  return {
    arid: smoothstep(-0.28, 0.34, climate + drift + 0.12),
    alpine: smoothstep(0.12, 0.58, -climate - drift * 0.5),
  };
}

/** Deterministic endless highway X(z) & terrain-conformed Y(z) for `highway` ("The Long Drive"). */
export function evaluateInfiniteHighwayX(seedInt: number, z: number): number {
  const sX = childSeed(seedInt, "hwy-x");
  return (
    fbm2(sX, 0, z, { wavelength: 1080, octaves: 3, gain: 0.46, lacunarity: 2 }) * 118 +
    Math.sin(z * 0.0036) * 28
  );
}

export function evaluateInfiniteHighwayY(seedInt: number, z: number): number {
  // 3-tap longitudinal low-pass filter of the natural basin + compacted roadbed crown.
  const zM = z - 42;
  const zP = z + 42;
  const yM = evaluateDesertBasinFloor(seedInt, evaluateInfiniteHighwayX(seedInt, zM), zM);
  const y0 = evaluateDesertBasinFloor(seedInt, evaluateInfiniteHighwayX(seedInt, z), z);
  const yP = evaluateDesertBasinFloor(seedInt, evaluateInfiniteHighwayX(seedInt, zP), zP);
  return 0.25 * yM + 0.5 * y0 + 0.25 * yP + 0.42;
}

export const CROSSROAD_SPACING = 1536;

/** Cross roads are independent X-parameterized splines, constrained to the main road at dx=0. */
export function evaluateInfiniteCrossroadZ(seedInt: number, crossZ: number, x: number): number {
  const intersectionX = evaluateInfiniteHighwayX(seedInt, crossZ);
  const dx = x - intersectionX;
  const gate = smoothstep(24, 120, Math.abs(dx));
  const bend =
    fbm2(childSeed(seedInt, `cross-z-${crossZ}`), x, crossZ, {
      wavelength: 720,
      octaves: 3,
      gain: 0.46,
      lacunarity: 2,
    }) * 46 +
    Math.sin(x * 0.004) * 16;
  return crossZ + bend * gate;
}

export function evaluateInfiniteCrossroadY(seedInt: number, crossZ: number, x: number): number {
  const intersectionX = evaluateInfiniteHighwayX(seedInt, crossZ);
  const intersectionY = evaluateInfiniteHighwayY(seedInt, crossZ);
  const intersectionGround = evaluateDesertBasinFloor(seedInt, intersectionX, crossZ);
  const sample = (sx: number) => {
    const sz = evaluateInfiniteCrossroadZ(seedInt, crossZ, sx);
    return evaluateDesertBasinFloor(seedInt, sx, sz) - intersectionGround;
  };
  const filteredDelta = (sx: number) => 0.25 * sample(sx - 42) + 0.5 * sample(sx) + 0.25 * sample(sx + 42);
  const apronBlend = smoothstep(12, 48, Math.abs(x - intersectionX));
  return intersectionY + (filteredDelta(x) - filteredDelta(intersectionX)) * apronBlend;
}

export function createCrossroadWindowRoad(
  seedInt: number,
  crossZ: number,
  xMin = -CHUNK_SIZE,
  xMax = CHUNK_SIZE,
  step = 3.5,
): Road {
  const intersectionX = evaluateInfiniteHighwayX(seedInt, crossZ);
  const xs: number[] = [];
  for (let x = Math.floor(xMin / 32) * 32; x <= xMax; x += 32) xs.push(x);
  xs.push(intersectionX);
  xs.sort((a, b) => a - b);
  const unique = xs.filter((x, i) => i === 0 || Math.abs(x - xs[i - 1]) > 1e-6);
  const pts: V3[] = unique.map((x) => [
    x,
    evaluateInfiniteCrossroadY(seedInt, crossZ, x),
    evaluateInfiniteCrossroadZ(seedInt, crossZ, x),
  ]);
  return roadFromPoints(pts, C12_ROAD_HALF_WIDTH, step);
}

/**
 * Evaluates geological height at `(x, z)` in SI metres (`WATER_LEVEL = 0`).
 */
export function evaluateWildLand(seedInt: number, mode: MapTopology, x: number, z: number): number {
  if (mode === "island") {
    return evaluateIslandGeology(seedInt, x, z, _islandOut).h;
  }

  const sCont = childSeed(seedInt, "continent");
  const sRidge = childSeed(seedInt, "ridge");
  const sDetail = childSeed(seedInt, "detail");

  if (mode === "highway") {
    const basin = evaluateDesertBasinFloor(seedInt, x, z);
    const hwyX = evaluateInfiniteHighwayX(seedInt, z);
    const corridorDist = Math.abs(x - hwyX);
    const biome = evaluateHighwayBiome(seedInt, x, z);

    // A drivable alluvial valley transitions endlessly between prairie, erg,
    // terraced badlands, and high alpine country without chunk-dependent seams.
    if (corridorDist <= 96) {
      const meadowRoll = fbmC2(sCont + 811, x * 0.0011, z * 0.0011, 3) * 12;
      return basin + meadowRoll * biome.alpine * (1 - biome.arid);
    }

    const mesaRise = smoothstep(96, 285, corridorDist);
    const eroded = erodedAlpineMassif(sRidge, x + 180, z - 90, 380, 5);
    const rawBench = eroded * 4.2;
    const benchIdx = Math.floor(rawBench);
    const benchFrac = rawBench - benchIdx;
    const terraced = (benchIdx + smoothstep(0.18, 0.78, benchFrac)) / 4.2;
    const talus = fbmC2(sDetail, x * 0.0085, z * 0.0085, 3) * 3.8;
    const badlands = terraced * 128 + talus;
    const alpine = Math.pow(eroded, 1.28) * 205 + talus * 1.8;
    const relief = badlands * biome.arid + alpine * biome.alpine + badlands * 0.42 * (1 - biome.arid) * (1 - biome.alpine);
    return basin + mesaRise * relief;
  }

  if (mode === "racetrack") {
    const r = Math.hypot(x, z);
    const theta = Math.atan2(z, x);
    const coastWarp = fbmC2(sCont, Math.cos(theta) * 1.4, Math.sin(theta) * 1.4, 3) * 38;
    const coastR = 408 + coastWarp;
    if (r > coastR) {
      const offDist = r - coastR;
      const shoalDrop = smoothstep(0, 48, offDist) * 4.2;
      const deepDrop = smoothstep(32, 165, offDist) * 20.0;
      return -0.28 - shoalDrop - deepDrop;
    }
    const valley = 9.2 + fbmC2(sCont, x * 0.0026, z * 0.0026, 4) * 5.0;
    const rim = smoothstep(285, 368, r);
    const coastFade = smoothstep(0, 56, coastR - r);
    const alpine = Math.pow(erodedAlpineMassif(sRidge, x, z, 280, 5), 1.35) * 68.0;
    return (valley + rim * alpine) * coastFade + 0.35 * (1 - coastFade);
  }

  // `c12`: SimCity Cyclotomic Coastal Island centered at (-160, -160)
  const dx = x + 160;
  const dz = z + 160;
  const r = Math.hypot(dx, dz);
  const theta = Math.atan2(dz, dx);
  const coastWarp = fbmC2(sCont, Math.cos(theta) * 1.2, Math.sin(theta) * 1.2, 3) * 30;
  const coastR = 268 + coastWarp;
  if (r > coastR) {
    const offDist = r - coastR;
    const shoalDrop = smoothstep(0, 38, offDist) * 3.8;
    const deepDrop = smoothstep(24, 135, offDist) * 19.0;
    return -0.28 - shoalDrop - deepDrop;
  }
  const coastEase = smoothstep(0, 46, coastR - r);
  const backdrop =
    dz < -85
      ? Math.pow(smoothstep(-85, -235, dz), 1.25) * Math.pow(erodedAlpineMassif(sRidge, x, z, 240, 5), 1.4) * 58
      : 0;
  return (
    0.35 +
    coastEase *
      (5.8 +
        fbm2(sCont, x, z, { wavelength: 420, octaves: 2, gain: 0.45, lacunarity: 2 }) * 1.8 +
        backdrop)
  );
}

/** Pluggable `RoadLike` adapter over any endless `(z) => (x, y)` highway curve over `[zMin, zMax]`. */
export function createHighwayWindowRoad(
  seedInt: number,
  zMin: number,
  zMax: number,
  step = 3.5,
): Road {
  const pts: V3[] = [];
  const zStart = Math.floor(zMin / 32) * 32;
  const zEnd = Math.ceil(zMax / 32) * 32;
  for (let z = zStart; z <= zEnd; z += 32) {
    pts.push([evaluateInfiniteHighwayX(seedInt, z), evaluateInfiniteHighwayY(seedInt, z), z]);
  }
  return roadFromPoints(pts, C12_ROAD_HALF_WIDTH, step);
}

/** Builds a smooth C1 closed `Road` loop using `@khr3/roads` `roadFromPoints` directly. */
export function closedRoadFromPoints(points: readonly V3[], halfWidth: number, step = 3.0): Road {
  const first = points[0];
  const last = points[points.length - 1];
  const alreadyClosed = first && last && Math.hypot(first[0] - last[0], first[1] - last[1], first[2] - last[2]) < 1e-9;
  return roadFromPoints(alreadyClosed ? points : [...points, first], halfWidth, step);
}

export function generateDefaultRoadNodes(seedInt: number, mode: MapTopology): RoadNode2D[] {
  const rng = mulberry32(childSeed(seedInt, `nodes-${mode}`));

  if (mode === "island") {
    const nodes: RoadNode2D[] = [];
    const count = 28;
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2;
      const radius = 1580 + Math.sin(a * 3 + 0.4) * 95 + Math.cos(a * 5 - 0.8) * 48 + (rng() - 0.5) * 62;
      nodes.push({ x: Math.cos(a) * radius, z: Math.sin(a) * radius * 0.96 });
    }
    return nodes;
  }

  if (mode === "racetrack") {
    const count = 12;
    const nodes: RoadNode2D[] = [];
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2;
      const sectorWave = i % 3 === 0 ? 1.16 : i % 3 === 1 ? 0.74 : 0.96;
      const rad = (242 + (rng() - 0.5) * 40) * sectorWave;
      nodes.push({ x: Math.cos(a) * rad, z: Math.sin(a) * rad * 0.86 });
    }
    return nodes;
  }

  if (mode === "c12") {
    return [
      { x: -160, z: -285 },
      { x: -160, z: -180 },
      { x: -160, z: -75 },
      { x: -160, z: 36 },
    ];
  }

  return [];
}

interface IndexedRoadEntry {
  samples: RoadSamplePoint[];
  halfWidth: number;
  closed: boolean;
}

/**
 * Exact Continuous Segment-Projected Multi-Road Spatial Index (matching `@khr3/roads` `makeTerrain`):
 * Projects `(x, z)` continuously onto adjacent road segments `[best - 1, best]` & `[best, best + 1]`
 * with a `96m` spatial cell so roadbeds and slope shoulders have ZERO scalloped discrete-sample ripples!
 */
function buildMultiRoadSpatialIndex(
  roads: ReadonlyArray<{ road: RoadLike; closed: boolean }>,
  step = 3.0,
) {
  const cell = 96;
  const grid = new Map<string, Array<{ rIdx: number; sIdx: number }>>();
  const entries: IndexedRoadEntry[] = [];

  for (let rIdx = 0; rIdx < roads.length; rIdx++) {
    const { road, closed } = roads[rIdx];
    const samples: RoadSamplePoint[] = [];
    for (let s = 0; s <= road.length + 1e-6; s += step) {
      const smp = road.at(Math.min(s, road.length));
      const item: RoadSamplePoint = {
        x: smp.pos[0],
        y: smp.pos[1],
        z: smp.pos[2],
        tx: smp.tangent[0],
        tz: smp.tangent[2],
      };
      const sIdx = samples.length;
      samples.push(item);

      const k = `${Math.floor(item.x / cell)},${Math.floor(item.z / cell)}`;
      let bucket = grid.get(k);
      if (!bucket) {
        bucket = [];
        grid.set(k, bucket);
      }
      bucket.push({ rIdx, sIdx });
      if (s >= road.length) break;
    }
    entries.push({ samples, halfWidth: road.halfWidth, closed });
  }

  const bestPerRoad = new Int32Array(entries.length);
  const bestD2PerRoad = new Float64Array(entries.length);

  const nearest = (
    x: number,
    z: number,
  ): { dist: number; y: number; halfWidth: number } | null => {
    if (entries.length === 0) return null;
    bestPerRoad.fill(-1);
    bestD2PerRoad.fill(Infinity);

    const cx = Math.floor(x / cell);
    const cz = Math.floor(z / cell);

    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const bucket = grid.get(`${cx + dx},${cz + dz}`);
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) {
          const ref = bucket[i];
          const p = entries[ref.rIdx].samples[ref.sIdx];
          const d2 = (p.x - x) * (p.x - x) + (p.z - z) * (p.z - z);
          if (d2 < bestD2PerRoad[ref.rIdx]) {
            bestD2PerRoad[ref.rIdx] = d2;
            bestPerRoad[ref.rIdx] = ref.sIdx;
          }
        }
      }
    }

    let globalDist = Infinity;
    let globalY = 0;
    let globalHw = C12_ROAD_HALF_WIDTH;

    for (let rIdx = 0; rIdx < entries.length; rIdx++) {
      const best = bestPerRoad[rIdx];
      if (best < 0) continue;
      const entry = entries[rIdx];
      const smps = entry.samples;
      const n = smps.length;

      let rDist = Math.sqrt(bestD2PerRoad[rIdx]);
      let rY = smps[best].y;

      for (let k = -1; k <= 0; k++) {
        let j0 = best + k;
        let j1 = j0 + 1;
        if (entry.closed && n > 2) {
          j0 = ((j0 % n) + n) % n;
          j1 = ((j1 % n) + n) % n;
        } else if (j0 < 0 || j1 >= n) {
          continue;
        }
        const a = smps[j0];
        const b = smps[j1];
        const ax = b.x - a.x;
        const az = b.z - a.z;
        const len2 = ax * ax + az * az;
        if (len2 < 1e-6) continue;
        const t = Math.max(0, Math.min(1, ((x - a.x) * ax + (z - a.z) * az) / len2));
        const px = a.x + ax * t;
        const pz = a.z + az * t;
        const d = Math.hypot(x - px, z - pz);
        if (d < rDist) {
          rDist = d;
          rY = a.y + (b.y - a.y) * t;
        }
      }

      if (rDist < globalDist) {
        globalDist = rDist;
        globalY = rY;
        globalHw = entry.halfWidth;
      }
    }

    if (globalDist === Infinity) return null;
    return { dist: globalDist, y: globalY, halfWidth: globalHw };
  };

  return { entries, nearest };
}

interface LotPadOBB {
  cx: number;
  cz: number;
  ux: number;
  uz: number;
  vx: number;
  vz: number;
  hw: number;
  hd: number;
  groundY: number;
  reach: number;
}

/**
 * Spatial OBB Index for automatic level lot-pad grading under every `@khr3/c12` `Building` and `Street` tile.
 * Guarantees 0 floating foundations and 0 hills clipping into C12 storefronts!
 */
function buildLotPadSpatialIndex(pads: readonly LotPadOBB[]) {
  const cell = 48;
  const grid = new Map<string, LotPadOBB[]>();

  for (let i = 0; i < pads.length; i++) {
    const p = pads[i];
    const x0 = Math.floor((p.cx - p.reach) / cell);
    const x1 = Math.floor((p.cx + p.reach) / cell);
    const z0 = Math.floor((p.cz - p.reach) / cell);
    const z1 = Math.floor((p.cz + p.reach) / cell);
    for (let gx = x0; gx <= x1; gx++) {
      for (let gz = z0; gz <= z1; gz++) {
        const k = `${gx},${gz}`;
        let b = grid.get(k);
        if (!b) {
          b = [];
          grid.set(k, b);
        }
        b.push(p);
      }
    }
  }

  return (x: number, z: number, wildH: number, maxSlopeTan: number): number => {
    const bucket = grid.get(`${Math.floor(x / cell)},${Math.floor(z / cell)}`);
    if (!bucket) return wildH;

    let h = wildH;
    let bestWeight = 0;
    let weightedTarget = wildH;

    for (let i = 0; i < bucket.length; i++) {
      const p = bucket[i];
      const dx = x - p.cx;
      const dz = z - p.cz;
      if (dx * dx + dz * dz > p.reach * p.reach) continue;

      const ox = Math.max(0, Math.abs(dx * p.ux + dz * p.uz) - p.hw);
      const oz = Math.max(0, Math.abs(dx * p.vx + dz * p.vz) - p.hd);
      const distOut = Math.hypot(ox, oz);

      if (distOut <= 0) {
        return p.groundY;
      }

      const shoulder = Math.max(6.5, (SHOULDER_K * Math.abs(wildH - p.groundY)) / maxSlopeTan);
      if (distOut < shoulder) {
        const w = 1 - smoothstep(0, 1, distOut / shoulder);
        if (w > bestWeight) {
          bestWeight = w;
          weightedTarget = p.groundY;
        }
      }
    }

    if (bestWeight > 0) {
      h = wildH + (weightedTarget - wildH) * bestWeight;
    }
    return h;
  };
}

function appendBuildingPad(pads: LotPadOBB[], b: Building) {
  const f = poseToFloat(b.pose);
  const c = Math.cos(f.yaw);
  const s = Math.sin(f.yaw);
  const hw = b.width * SIDE_METRES * 0.5 + 1.1;
  const hd = b.depth * SIDE_METRES * 0.5 + 1.1;
  pads.push({
    cx: f.position[0],
    cz: f.position[2],
    ux: c,
    uz: -s,
    vx: s,
    vz: c,
    hw,
    hd,
    groundY: f.position[1],
    reach: Math.hypot(hw, hd) + 22,
  });
}

function appendStreetPad(pads: LotPadOBB[], st: PlacedPiece) {
  const f = poseToFloat(st.pose);
  const c = Math.cos(f.yaw);
  const s = Math.sin(f.yaw);
  const hw = SIDE_METRES * 0.5 + 0.65;
  const hd = SIDE_METRES * 0.5 + 0.65;
  pads.push({
    cx: f.position[0],
    cz: f.position[2],
    ux: c,
    uz: -s,
    vx: s,
    vz: c,
    hw,
    hd,
    groundY: f.position[1],
    reach: Math.hypot(hw, hd) + 16,
  });
}

interface SurfaceSample {
  h: number;
  roadMask: number;
  desert: number;
  oasis: number;
  lake: number;
  snow: number;
}

const _surfScratch: SurfaceSample = {
  h: 0,
  roadMask: 0,
  desert: 0,
  oasis: 0,
  lake: 0,
  snow: 0,
};

/**
 * Deterministic Multi-Chunk Kolmogorov World Evaluator.
 * Cohesively unifies `@khr3/roads` continuous segment grading + `@khr3/c12` `planSettlement` lot-pad grading.
 */
export function buildKolmogorovWorld(
  rawSeed: string,
  mode: MapTopology,
  ops: readonly MapOp[],
  activeChunkZ = 0,
  customRoad?: RoadLike,
  previous?: BuiltWorld,
  deferChunks = false,
): BuiltWorld {
  const seed = sanitizeSeed(rawSeed) || "K7M9P2QR";
  const seedInt = seedFrom(seed);

  const roadHalfWidth = mode === "racetrack" ? TRACK_HALF_WIDTH : C12_ROAD_HALF_WIDTH;
  const roadClosed = mode === "racetrack" || mode === "island";
  const roadNodes = generateDefaultRoadNodes(seedInt, mode);

  for (const op of ops) {
    if (op.t === "road" && op.i >= 0 && op.i < roadNodes.length) {
      roadNodes[op.i] = { x: op.x, z: op.z };
    }
  }

  const roadSpecs: Array<{
    id: string;
    road: RoadLike;
    closed: boolean;
    kind: BuiltRoadNetwork["kind"];
  }> = [];
  let primaryRoad: RoadLike | null = customRoad ?? null;
  let secondaryRoad: RoadLike | null = null;

  if (!primaryRoad) {
    if (mode === "highway") {
      const zMin = (activeChunkZ - 2) * CHUNK_SIZE;
      const zMax = (activeChunkZ + 5) * CHUNK_SIZE;
      primaryRoad = createHighwayWindowRoad(seedInt, zMin, zMax, 3.5);
    } else if (roadNodes.length >= 2) {
      let heights = roadNodes.map((pt) => {
        const rawY = evaluateWildLand(seedInt, mode, pt.x, pt.z);
        if (mode === "c12") return 6.4;
        if (mode === "racetrack") return Math.max(7.5, Math.min(22.0, rawY));
        return rawY + 0.42;
      });
      if (mode === "island") {
        // Smooth civil grades without detaching the road from the island topography.
        for (let pass = 0; pass < 3; pass++) {
          heights = heights.map((y, i) => {
            const prev = heights[(i + heights.length - 1) % heights.length];
            const next = heights[(i + 1) % heights.length];
            return prev * 0.25 + y * 0.5 + next * 0.25;
          });
        }
      }
      const pts3d: V3[] = roadNodes.map((pt, i) => [pt.x, heights[i], pt.z]);
      primaryRoad = roadClosed
        ? closedRoadFromPoints(pts3d, roadHalfWidth, 3.0)
        : roadFromPoints(pts3d, roadHalfWidth, 3.0);
    }
  }
  if (primaryRoad) roadSpecs.push({ id: "primary", road: primaryRoad, closed: roadClosed, kind: "primary" });

  if (mode === "highway") {
    const zMin = (activeChunkZ - 2) * CHUNK_SIZE;
    const zMax = (activeChunkZ + 5) * CHUNK_SIZE;
    const first = Math.floor(zMin / CROSSROAD_SPACING) - 1;
    const last = Math.ceil(zMax / CROSSROAD_SPACING) + 1;
    for (let k = first; k <= last; k++) {
      const crossZ = k * CROSSROAD_SPACING;
      const road = createCrossroadWindowRoad(seedInt, crossZ);
      roadSpecs.push({ id: `crossroad-${k}`, road, closed: false, kind: "crossroad" });
    }
  }

  if (mode === "c12") {
    secondaryRoad = roadFromPoints(
      [
        [-304, 6.4, -140],
        [-160, 6.4, -140],
        [-16, 6.4, -140],
      ],
      C12_ROAD_HALF_WIDTH,
      3.0,
    );
    roadSpecs.push({ id: "cross-town", road: secondaryRoad, closed: false, kind: "street" });
  }

  for (const op of ops) {
    if (op.t !== "spline" || op.points.length < 2 || op.points.length > 128) continue;
    if (!op.points.every((p) => Number.isFinite(p.x) && Number.isFinite(p.z))) continue;
    const points: V3[] = op.points.map((p) => [
      p.x,
      evaluateWildLand(seedInt, mode, p.x, p.z) + 0.42,
      p.z,
    ]);
    const halfWidth = Math.max(2, Math.min(12, op.halfWidth));
    const road = op.closed
      ? closedRoadFromPoints(points, halfWidth, 3.0)
      : roadFromPoints(points, halfWidth, 3.0);
    roadSpecs.push({ id: op.id, road, closed: op.closed, kind: "user" });
  }

  const roadIndex = roadSpecs.length > 0 ? buildMultiRoadSpatialIndex(roadSpecs, 3.0) : null;
  const roadNetworks: BuiltRoadNetwork[] = roadSpecs.map((spec, i) => ({
    id: spec.id,
    samples: roadIndex?.entries[i]?.samples ?? [],
    halfWidth: spec.road.halfWidth,
    closed: spec.closed,
    kind: spec.kind,
  }));

  // 2. Plan `@khr3/c12` settlements BEFORE terrain sampling so every building & plaza pad is graded flush!
  const c12Pieces: PlacedPiece[] = [];
  const zones: ZonePlacement[] = [];
  const lotPads: LotPadOBB[] = [];

  if (mode === "c12" && primaryRoad) {
    const mainCity = planSettlement(primaryRoad, "city_small", seedInt, { setback: 2.5 });
    c12Pieces.push(...mainCity.pieces);
    for (const b of mainCity.buildings) appendBuildingPad(lotPads, b);
    for (const st of mainCity.streets) appendStreetPad(lotPads, st);

    if (secondaryRoad) {
      const crossTown = planSettlement(secondaryRoad, "town", childSeed(seedInt, "cross"), {
        setback: 3.0,
      });
      c12Pieces.push(...crossTown.pieces);
      for (const b of crossTown.buildings) appendBuildingPad(lotPads, b);
      for (const st of crossTown.streets) appendStreetPad(lotPads, st);
    }
  } else if (mode === "highway") {
    // Chunk-local deterministic roadside C12 villages (100% invariant across sliding `activeChunkZ` windows!)
    for (let cz = activeChunkZ - 2; cz <= activeChunkZ + 4; cz++) {
      if (((cz % 2) + 2) % 2 === 0) {
        const localRoad = createHighwayWindowRoad(
          seedInt,
          cz * CHUNK_SIZE + 32,
          (cz + 1) * CHUNK_SIZE - 32,
          3.5,
        );
        const village = planSettlement(
          localRoad,
          "village",
          childSeed(seedInt, `hwy-vil-${cz}`),
          { setback: 2.5 },
        );
        for (const b of village.buildings) appendBuildingPad(lotPads, b);
        for (const st of village.streets) appendStreetPad(lotPads, st);
        if (cz >= activeChunkZ - 1 && cz <= activeChunkZ + 3) {
          c12Pieces.push(...village.pieces);
        }
      }
    }
  }

  const sculptOps = ops.filter((o): o is Extract<MapOp, { t: "sculpt" }> => o.t === "sculpt");
  const zoneOps = ops.filter((o): o is Extract<MapOp, { t: "zone" }> => o.t === "zone");
  const houseOps = ops.filter((o): o is Extract<MapOp, { t: "house" }> => o.t === "house");
  const genericZoneOps = zoneOps.filter((op) => op.code !== "C12" && op.code !== "C12_TRI" && op.code !== "CUSTOM_GLB");

  // User C12 structures participate in pad grading before any terrain vertex is sampled.
  for (const zo of zoneOps) {
    if (zo.code !== "C12" && zo.code !== "C12_TRI") continue;
    const groundY = evaluateWildLand(seedInt, mode, zo.x, zo.z);
    const pose = zo.pose
      ? poseFromJSON(zo.pose)
      : latticePose(
          Math.round(zo.x * 4),
          Math.round(zo.z * 4),
          (((zo.yawStep ?? 0) % 12) + 12) % 12,
          Math.round(groundY * 4),
        );
    if (zo.code === "C12_TRI") {
      const triangle: PlacedPiece = { id: `${zo.id}:triangle`, kind: "FoundationTriangle", pose };
      c12Pieces.push(triangle);
      appendStreetPad(lotPads, triangle);
    } else {
      const building = buildFootprint(zo.id, pose, zo.w ?? 3, zo.dCells ?? 3, zo.storeys ?? 3);
      c12Pieces.push(...building.pieces);
      appendBuildingPad(lotPads, building);
    }
  }
  for (const op of houseOps) {
    const pieces = op.rootPose
      ? instantiateHouseRecipeAtPose(op.recipe, poseFromJSON(op.rootPose))
      : instantiateHouseRecipe(op.recipe, {
          xSteps: op.xSteps,
          ySteps: op.ySteps,
          zSteps: op.zSteps,
          yaw: op.yawStep,
        });
    c12Pieces.push(...pieces);
    for (const piece of pieces) {
      if (piece.kind === "FoundationSquare" || piece.kind === "FoundationTriangle") {
        appendStreetPad(lotPads, piece);
      }
    }
  }

  const verge = mode === "racetrack" ? 1.8 : 1.1;
  const maxSlopeTan = Math.tan(0.58);
  const gradeLotPads = buildLotPadSpatialIndex(lotPads);

  const evaluateSurfaceInto = (x: number, z: number, out: SurfaceSample): SurfaceSample => {
    let h = 0;
    let desert = 0;
    let oasis = 0;
    let lake = 0;
    let snow = 0;

    if (mode === "island") {
      evaluateIslandGeology(seedInt, x, z, _islandOut);
      h = _islandOut.h;
      desert = _islandOut.desert;
      oasis = _islandOut.oasis;
      lake = _islandOut.lake;
      snow = _islandOut.snow;
    } else {
      h = evaluateWildLand(seedInt, mode, x, z);
      if (mode === "highway") {
        const biome = evaluateHighwayBiome(seedInt, x, z);
        desert = biome.arid;
        snow = biome.alpine * smoothstep(58, 165, h);
      }
    }

    if (lotPads.length > 0) {
      h = gradeLotPads(x, z, h, maxSlopeTan);
    }

    let roadMask = 0;
    if (roadIndex) {
      const nr = roadIndex.nearest(x, z);
      if (nr) {
        const flatHalf = nr.halfWidth + verge;
        if (nr.dist <= flatHalf) {
          h = nr.y;
          roadMask = 1.0;
        } else {
          const shoulder = Math.max(7.5, (SHOULDER_K * Math.abs(h - nr.y)) / maxSlopeTan);
          if (nr.dist < flatHalf + shoulder) {
            const t = smoothstep(0, 1, (nr.dist - flatHalf) / shoulder);
            h = nr.y + (h - nr.y) * t;
          }
          // Tight gravel shoulder mask only right under the road bevel skirt (ZERO wide smudge!)
          if (nr.dist < flatHalf + 2.4) {
            roadMask = 1.0 - (nr.dist - flatHalf) / 2.4;
          }
        }
      }
    }

    for (let i = 0; i < sculptOps.length; i++) {
      const sc = sculptOps[i];
      const d = Math.hypot(x - sc.x, z - sc.z);
      if (d < sc.r) {
        const w = smoothstep(1, 0, d / sc.r);
        h += sc.d * w;
      }
    }

    for (let i = 0; i < genericZoneOps.length; i++) {
      const zo = genericZoneOps[i];
      const d = Math.hypot(x - zo.x, z - zo.z);
      if (d < zo.r + 6) {
        const targetY = Math.max(2.5, evaluateWildLand(seedInt, mode, zo.x, zo.z));
        const w = d <= zo.r ? 1 : smoothstep(6, 0, d - zo.r);
        h = h + (targetY - h) * w;
      }
    }

    out.h = h;
    out.roadMask = roadMask;
    out.desert = desert;
    out.oasis = oasis;
    out.lake = lake;
    out.snow = snow;
    return out;
  };

  // Non-C12 stamps use their final graded surface height.
  for (const zo of genericZoneOps) {
    const groundY = evaluateSurfaceInto(zo.x, zo.z, _surfScratch).h;
    zones.push({
      id: zo.id,
      code: zo.code,
      x: zo.x,
      y: groundY,
      z: zo.z,
      rot: zo.rot,
      r: zo.r,
    });
  }

  // 3. Determine active chunk grid and per-chunk resolution
  const chunkCoords: Array<[number, number]> = [];
  const chunkSize = mode === "island" ? ISLAND_CHUNK_SIZE : CHUNK_SIZE;
  const chunkSegs = mode === "island" ? ISLAND_CHUNK_SEGMENTS : CHUNK_SEGMENTS;
  const chunkVerts = chunkSegs + 1;
  let worldSpanX = 1280;
  let worldSpanZ = 1280;

  if (mode === "island") {
    worldSpanX = ISLAND_CHUNK_SIZE * 4;
    worldSpanZ = ISLAND_CHUNK_SIZE * 4;
    for (let cz = -2; cz < 2; cz++) {
      for (let cx = -2; cx < 2; cx++) chunkCoords.push([cx, cz]);
    }
  } else if (mode === "highway") {
    worldSpanX = 640;
    worldSpanZ = 1600;
    for (let cz = activeChunkZ - 1; cz <= activeChunkZ + 3; cz++) {
      chunkCoords.push([-1, cz], [0, cz]);
    }
  } else if (mode === "racetrack") {
    worldSpanX = 960;
    worldSpanZ = 960;
    for (let cz = -1; cz <= 1; cz++) {
      for (let cx = -1; cx <= 1; cx++) chunkCoords.push([cx, cz]);
    }
  } else {
    worldSpanX = 960;
    worldSpanZ = 960;
    for (let cz = -2; cz <= 0; cz++) {
      for (let cx = -2; cx <= 0; cx++) chunkCoords.push([cx, cz]);
    }
  }

  const padStride = chunkVerts + 2;
  const paddedH = new Float32Array(padStride * padStride);
  const stepM = chunkSize / chunkSegs;
  const twoStepM = stepM * 2;
  const previousByKey = mode === "highway" && previous
    ? new Map(previous.chunks.map((chunk) => [chunk.key, chunk]))
    : null;

  const chunks: TerrainChunkBuilt[] = deferChunks ? [] : chunkCoords.map(([cx, cz]) => {
    const reusable = previousByKey?.get(`${cx}_${cz}`);
    if (reusable && reusable.size === chunkSize && reusable.segments === chunkSegs) return reusable;
    const originX = cx * chunkSize;
    const originZ = cz * chunkSize;
    const total = chunkVerts * chunkVerts;
    const heights = new Float32Array(total);
    const normals = new Float32Array(total * 3);
    const roadMask = new Float32Array(total);
    const biomeData = new Float32Array(total * 4);

    for (let pi = 0; pi < padStride; pi++) {
      const z = originZ + (pi - 1) * stepM;
      const pRow = pi * padStride;
      const inRow = pi >= 1 && pi <= chunkVerts;
      const vi = pi - 1;

      for (let pj = 0; pj < padStride; pj++) {
        const x = originX + (pj - 1) * stepM;
        evaluateSurfaceInto(x, z, _surfScratch);
        paddedH[pRow + pj] = _surfScratch.h;

        if (inRow && pj >= 1 && pj <= chunkVerts) {
          const vj = pj - 1;
          const idx = vi * chunkVerts + vj;
          heights[idx] = _surfScratch.h;
          roadMask[idx] = _surfScratch.roadMask;
          const bOff = idx * 4;
          biomeData[bOff] = _surfScratch.desert;
          biomeData[bOff + 1] = _surfScratch.oasis;
          biomeData[bOff + 2] = _surfScratch.lake;
          biomeData[bOff + 3] = _surfScratch.snow;
        }
      }
    }

    for (let i = 0; i < chunkVerts; i++) {
      const pi = i + 1;
      const pRow = pi * padStride;
      const vRow = i * chunkVerts;
      for (let j = 0; j < chunkVerts; j++) {
        const pj = j + 1;
        const hL = paddedH[pRow + (pj - 1)];
        const hR = paddedH[pRow + (pj + 1)];
        const hD = paddedH[(pi - 1) * padStride + pj];
        const hU = paddedH[(pi + 1) * padStride + pj];

        const dhdx = (hR - hL) / twoStepM;
        const dhdz = (hU - hD) / twoStepM;
        const invLen = 1 / Math.hypot(dhdx, 1, dhdz);

        const nOff = (vRow + j) * 3;
        normals[nOff] = -dhdx * invLen;
        normals[nOff + 1] = invLen;
        normals[nOff + 2] = -dhdz * invLen;
      }
    }

    return {
      key: `${cx}_${cz}`,
      cx,
      cz,
      size: chunkSize,
      segments: chunkSegs,
      centerX: originX + chunkSize * 0.5,
      centerZ: originZ + chunkSize * 0.5,
      heights,
      rapierHeights: transposeHeightfield(heights, chunkSegs),
      normals,
      roadMask,
      biomeData,
    };
  });

  // 4. Inland Hydrological Basins (Alpine Lake + Artesian Desert Oasis) & Boat Berth
  const inlandWaters: InlandWaterBody[] =
    mode === "island"
      ? [
          {
            id: "alpine-lake",
            centerX: -880,
            centerZ: 360,
            spanX: 1120,
            spanZ: 940,
            rx: 470,
            rz: 390,
            levelY: LAKE_WATER_LEVEL,
            segments: 136,
            style: "lake",
          },
          {
            id: "desert-oasis",
            centerX: 920,
            centerZ: 540,
            spanX: 430,
            spanZ: 380,
            rx: 170,
            rz: 150,
            levelY: OASIS_WATER_LEVEL,
            segments: 96,
            style: "oasis",
          },
        ]
      : [];

  const boatSpawn: { pos: [number, number, number]; rotY: number } | null =
    mode === "island"
      ? { pos: [320, WATER_LEVEL + 0.55, 2240], rotY: 0.25 }
      : mode === "c12"
        ? { pos: [-160, WATER_LEVEL + 0.55, 138], rotY: 0 }
        : mode === "racetrack"
          ? { pos: [0, WATER_LEVEL + 0.55, 445], rotY: 0 }
          : null;

  // 5. Spawn Point
  let spawnPoint: [number, number, number] = [0, 8, 0];
  if (mode === "island" && primaryRoad) {
    const s = primaryRoad.at(24);
    spawnPoint = [s.pos[0], s.pos[1] + 1.8, s.pos[2]];
  } else if (mode === "island") {
    const spX = 680;
    const spZ = 420;
    const spY = evaluateSurfaceInto(spX, spZ, _surfScratch).h;
    spawnPoint = [spX, spY + 1.8, spZ];
  } else if (mode === "highway") {
    const z0 = activeChunkZ * CHUNK_SIZE + 28;
    spawnPoint = [
      evaluateInfiniteHighwayX(seedInt, z0),
      evaluateInfiniteHighwayY(seedInt, z0) + 1.8,
      z0,
    ];
  } else if (primaryRoad) {
    const s = primaryRoad.at(24);
    spawnPoint = [s.pos[0], s.pos[1] + 1.8, s.pos[2]];
  }

  return {
    chunks,
    worldSpanX,
    worldSpanZ,
    inlandWaters,
    road: primaryRoad,
    roadSamples: roadIndex?.entries[0]?.samples ?? [],
    secondaryRoadSamples: roadIndex?.entries[1]?.samples ?? [],
    roadNetworks,
    roadHalfWidth,
    roadClosed,
    roadNodes,
    causeway: null,
    portalPose: null,
    boatSpawn,
    spawnPoint,
    zones,
    c12Pieces,
    c12Batches: instanceBatches(c12Pieces),
    trees: [],
    boulders: [],
    sampleSeabedOrGround: (x, z) => evaluateSurfaceInto(x, z, _surfScratch).h,
  };
}

/**
 * Builds 5-vertex Crowned + Beveled Gravel-Skirt 3D Road Ribbon `BufferGeometry`.
 * - Carriageway uses `ROAD_CARRIAGEWAY_Y_OFFSET`, exactly matching the collision roadbed.
 * - Outer gravel/verge bevel skirts slope cleanly down to `-0.16m` into the graded terrain pad,
 *   eliminating floating ribbon edges AND eliminating any need for blurry vertex-painted trenches!
 */
export function buildRoadRibbonGeometry(
  samples: ReadonlyArray<RoadSamplePoint>,
  halfWidth: number,
  closed: boolean,
): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  if (samples.length < 2) return geo;

  const count = samples.length;
  const vertsPerRow = 5;
  const positions = new Float32Array(count * vertsPerRow * 3);
  const uvs = new Float32Array(count * vertsPerRow * 2);
  const indices: number[] = [];

  const isTrack = halfWidth > 4.5;
  const skirt = halfWidth * (isTrack ? 0.24 : 0.38);
  const uEdgeL = isTrack ? 0.085 : 0.115;
  const uEdgeR = 1.0 - uEdgeL;

  const latOffsets = [halfWidth + skirt, halfWidth, 0, -halfWidth, -(halfWidth + skirt)];
  const yOffsets = [-0.16, ROAD_CARRIAGEWAY_Y_OFFSET, ROAD_CARRIAGEWAY_Y_OFFSET, ROAD_CARRIAGEWAY_Y_OFFSET, -0.16];
  const uCoords = [0.0, uEdgeL, 0.5, uEdgeR, 1.0];

  let arc = 0;
  for (let i = 0; i < count; i++) {
    const cur = samples[i];
    if (i > 0) {
      const prev = samples[i - 1];
      arc += Math.hypot(cur.x - prev.x, cur.z - prev.z);
    }
    const lx = cur.tz;
    const lz = -cur.tx;
    const vCoord = arc / (halfWidth * 2.2);

    for (let k = 0; k < vertsPerRow; k++) {
      const vIdx = (i * vertsPerRow + k) * 3;
      const lat = latOffsets[k];
      positions[vIdx] = cur.x + lx * lat;
      positions[vIdx + 1] = cur.y + yOffsets[k];
      positions[vIdx + 2] = cur.z + lz * lat;

      const uIdx = (i * vertsPerRow + k) * 2;
      uvs[uIdx] = uCoords[k];
      uvs[uIdx + 1] = vCoord;
    }
  }

  const duplicateEndpoint = closed && Math.hypot(samples[0].x - samples[count - 1].x, samples[0].z - samples[count - 1].z) < 1e-9;
  const segs = roadRibbonSegmentCount(count, closed, duplicateEndpoint);
  for (let i = 0; i < segs; i++) {
    const row0 = i * vertsPerRow;
    const row1 = ((i + 1) % count) * vertsPerRow;
    for (let k = 0; k < vertsPerRow - 1; k++) {
      const a = row0 + k;
      const b = a + 1;
      const c = row1 + k;
      const d = c + 1;
      indices.push(a, b, c, b, d, c);
    }
  }

  geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geo.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return geo;
}
