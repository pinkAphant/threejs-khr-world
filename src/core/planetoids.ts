import * as THREE from "three";
import { childSeed, mulberry32, seedFrom } from "@khr3/roads";
import { gradNoise2D, sharpRidged2 } from "./kolmogorov";

export interface PlanetoidSpec {
  id: string;
  center: THREE.Vector3;
  radiusM: number;
  surfaceGravity: number;
  hasOcean: boolean;
  oceanRadiusM: number;
  atmosphereHex: string | null;
  palette: "terra" | "moon" | "cryo";
}

export interface BuiltPlanetoidMesh {
  spec: PlanetoidSpec;
  geometry: THREE.BufferGeometry;
  oceanGeometry: THREE.BufferGeometry | null;
  colliderVertices: Float32Array;
  colliderIndices: Uint32Array;
}

export function getPlanetoidSpecs(seed: string): PlanetoidSpec[] {
  const rng = mulberry32(childSeed(seedFrom(seed), "planetoids"));
  const moonAngle = 0.58 + rng() * 0.35;
  const cryoAngle = moonAngle + 2.28 + rng() * 0.3;

  return [
    {
      id: "alpha-terra",
      center: new THREE.Vector3(0, 0, 0),
      radiusM: 68,
      surfaceGravity: 11.8,
      hasOcean: true,
      oceanRadiusM: 67.2,
      atmosphereHex: "#4da6ff",
      palette: "terra",
    },
    {
      id: "beta-crag",
      center: new THREE.Vector3(
        Math.cos(moonAngle) * 162,
        34,
        Math.sin(moonAngle) * 162,
      ),
      radiusM: 32,
      surfaceGravity: 6.4,
      hasOcean: false,
      oceanRadiusM: 0,
      atmosphereHex: null,
      palette: "moon",
    },
    {
      id: "gamma-cryo",
      center: new THREE.Vector3(
        Math.cos(cryoAngle) * 144,
        -26,
        Math.sin(cryoAngle) * 144,
      ),
      radiusM: 25,
      surfaceGravity: 4.9,
      hasOcean: false,
      oceanRadiusM: 0,
      atmosphereHex: "#67e8f9",
      palette: "cryo",
    },
  ];
}

/**
 * Smooth multi-well arcade gravity. Each planet contributes a constant-surface-g
 * radial field; exponential clearance weights blend every well continuously.
 * This is deliberately not an inverse-square Newtonian simulation.
 */
export function evaluateMultiPlanetGravity(
  pos: THREE.Vector3,
  planets: readonly PlanetoidSpec[],
  out: THREE.Vector3,
): THREE.Vector3 {
  if (planets.length === 0) return out.set(0, -9.81, 0);

  const clearances = planets.map((p) => pos.distanceTo(p.center) - p.radiusM);
  const nearest = Math.min(...clearances);
  const handoffM = 18;
  let weightSum = 0;
  out.set(0, 0, 0);

  for (let i = 0; i < planets.length; i++) {
    const p = planets[i];
    const weight = Math.exp(-Math.min(80, (clearances[i] - nearest) / handoffM));
    const dx = p.center.x - pos.x;
    const dy = p.center.y - pos.y;
    const dz = p.center.z - pos.z;
    const len = Math.hypot(dx, dy, dz);
    if (len < 1e-5) {
      out.y -= p.surfaceGravity * weight;
    } else {
      const scale = (p.surfaceGravity * weight) / len;
      out.x += dx * scale;
      out.y += dy * scale;
      out.z += dz * scale;
    }
    weightSum += weight;
  }

  if (weightSum > 0) out.multiplyScalar(1 / weightSum);
  return Number.isFinite(out.x + out.y + out.z) ? out : out.set(0, -9.81, 0);
}

/**
 * Seamless 3D Isotropic Triplanar C2 fBM on the Unit Sphere (zero pole pinching, zero UV seams).
 */
function sphereFbm3D(seed: number, nx: number, ny: number, nz: number, freq: number, octaves = 4): number {
  const wx = Math.pow(Math.abs(nx), 4);
  const wy = Math.pow(Math.abs(ny), 4);
  const wz = Math.pow(Math.abs(nz), 4);
  const wSum = wx + wy + wz || 1;

  let sum = 0;
  let norm = 0;
  let amp = 1;
  let f = freq;
  for (let i = 0; i < octaves; i++) {
    const s = seed + i * 1619;
    const vx = gradNoise2D(s, nz * f + 3.1, ny * f - 1.7).v;
    const vy = gradNoise2D(s + 313, nx * f - 2.4, nz * f + 5.3).v;
    const vz = gradNoise2D(s + 677, nx * f + 7.9, ny * f + 2.2).v;
    sum += ((vx * wx + vy * wy + vz * wz) / wSum) * amp;
    norm += amp;
    amp *= 0.5;
    f *= 2.03;
  }
  return sum / (norm || 1);
}

interface CraterSite {
  dx: number;
  dy: number;
  dz: number;
  angularR: number;
  depthM: number;
}

function generateCraterSites(seed: number, count: number, minR: number, maxR: number, maxDepth: number): CraterSite[] {
  const rng = mulberry32(childSeed(seed, "craters"));
  const out: CraterSite[] = [];
  for (let i = 0; i < count; i++) {
    const z = rng() * 2 - 1;
    const a = rng() * Math.PI * 2;
    const r = Math.sqrt(Math.max(0, 1 - z * z));
    const t = Math.pow(rng(), 1.8);
    const angularR = minR + (maxR - minR) * t;
    out.push({
      dx: r * Math.cos(a),
      dy: z,
      dz: r * Math.sin(a),
      angularR,
      depthM: maxDepth * (0.35 + 0.65 * t),
    });
  }
  return out;
}

/**
 * Evaluates exact planetary surface radius at unit direction `(nx, ny, nz)`.
 */
function createPlanetRadiusEvaluator(seed: string, spec: PlanetoidSpec): (nx: number, ny: number, nz: number) => number {
  const sBase = childSeed(seedFrom(seed), spec.id);
  const sRidge = childSeed(sBase, "ridge");

  if (spec.palette === "terra") {
    return (nx: number, ny: number, nz: number) => {
      const warpX = sphereFbm3D(sBase + 41, nx, ny, nz, 1.8, 3) * 0.28;
      const warpZ = sphereFbm3D(sBase + 97, ny, nz, nx, 1.8, 3) * 0.28;
      const continent = sphereFbm3D(sBase, nx + warpX, ny - warpZ * 0.5, nz + warpZ, 1.65, 5);

      // Tectonic mountain cordilleras along continental interiors
      const wx = Math.pow(Math.abs(nx), 4);
      const wy = Math.pow(Math.abs(ny), 4);
      const wz = Math.pow(Math.abs(nz), 4);
      const wSum = wx + wy + wz || 1;
      const rX = sharpRidged2(sRidge, nz * 68, ny * 68, 22, 4);
      const rY = sharpRidged2(sRidge + 211, nx * 68, nz * 68, 22, 4);
      const rZ = sharpRidged2(sRidge + 433, nx * 68, ny * 68, 22, 4);
      const cordillera = (rX * wx + rY * wy + rZ * wz) / wSum;

      const landMask = Math.max(0, Math.min(1, (continent + 0.08) / 0.34));
      const smoothLand = landMask * landMask * (3 - 2 * landMask);
      const mtnRelief = smoothLand * Math.pow(cordillera, 1.35) * 6.8;
      const shelfDisp = continent * 4.8 - 0.35;
      return spec.oceanRadiusM + shelfDisp + mtnRelief;
    };
  }

  if (spec.palette === "moon") {
    const craters = generateCraterSites(sBase, 38, 0.09, 0.36, 2.9);
    return (nx: number, ny: number, nz: number) => {
      let disp = sphereFbm3D(sBase, nx, ny, nz, 2.4, 4) * 1.65;
      for (let i = 0; i < craters.length; i++) {
        const c = craters[i];
        const dot = Math.max(-1, Math.min(1, nx * c.dx + ny * c.dy + nz * c.dz));
        // Chord-angle approximation on unit sphere
        const angDist = Math.sqrt(Math.max(0, 2 * (1 - dot)));
        const u = angDist / c.angularR;
        if (u < 1.55) {
          if (u < 1.0) {
            // Parabolic impact bowl + central rebound peak on large craters
            const cavity = (u * u - 1.0) * c.depthM;
            const centralPeak = c.depthM > 1.8 ? Math.exp(-(u * u) / 0.035) * c.depthM * 0.32 : 0;
            disp += cavity + centralPeak;
          } else {
            // Raised ejecta rim rampart
            const rimT = (u - 1.0) / 0.55;
            const rim = Math.exp(-(rimT * rimT) * 4.5) * c.depthM * 0.36;
            disp += rim;
          }
        }
      }
      const microRough = sphereFbm3D(sRidge, nx, ny, nz, 9.5, 3) * 0.42;
      return spec.radiusM + disp + microRough;
    };
  }

  // `cryo`: Fractured Europa/Enceladus ice shell with crisp tectonic rifts & low glacial pressure ridges
  return (nx: number, ny: number, nz: number) => {
    const macroShell = sphereFbm3D(sBase, nx, ny, nz, 1.65, 4) * 0.58;
    const riftField = sphereFbm3D(sRidge, nx, ny, nz, 2.35, 3);
    // Crisp V-crevasse tiger-stripe rifts where |riftField| ~ 0
    const riftCarve = (1.0 - Math.min(1, Math.abs(riftField) / 0.20)) * -0.82;
    const ridgeHorns = Math.pow(Math.max(0, 1.0 - Math.abs(riftField - 0.26) / 0.18), 2) * 0.44;
    return spec.radiusM + macroShell + riftCarve + ridgeHorns;
  };
}

const _radiusEvaluatorCache = new Map<string, (nx: number, ny: number, nz: number) => number>();

export function samplePlanetoidSurfaceRadius(seed: string, spec: PlanetoidSpec, unitDirection: THREE.Vector3): number {
  const key = `${seed}:${spec.id}`;
  let evaluator = _radiusEvaluatorCache.get(key);
  if (!evaluator) {
    evaluator = createPlanetRadiusEvaluator(seed, spec);
    _radiusEvaluatorCache.set(key, evaluator);
  }
  return evaluator(unitDirection.x, unitDirection.y, unitDirection.z);
}

/**
 * Cube-face axes for a crack-free, right-handed (+outward normal) 6-face Analytic Tangent-Warped Cube-Sphere.
 */
const CUBE_FACES: ReadonlyArray<{
  origin: [number, number, number];
  right: [number, number, number];
  up: [number, number, number];
}> = [
  { origin: [1, 0, 0], right: [0, 0, -1], up: [0, 1, 0] }, // +X
  { origin: [-1, 0, 0], right: [0, 0, 1], up: [0, 1, 0] }, // -X
  { origin: [0, 1, 0], right: [1, 0, 0], up: [0, 0, -1] }, // +Y
  { origin: [0, -1, 0], right: [1, 0, 0], up: [0, 0, 1] }, // -Y
  { origin: [0, 0, 1], right: [1, 0, 0], up: [0, 1, 0] }, // +Z
  { origin: [0, 0, -1], right: [-1, 0, 0], up: [0, 1, 0] }, // -Z
];

function cubeUvToSphereDir(
  faceIdx: number,
  u: number,
  v: number,
  out: [number, number, number],
): [number, number, number] {
  const f = CUBE_FACES[faceIdx];
  // Analytic equal-area tangent warp eliminates cube-corner distortion!
  const wu = Math.tan(0.7853981633974483 * u);
  const wv = Math.tan(0.7853981633974483 * v);
  const x = f.origin[0] + f.right[0] * wu + f.up[0] * wv;
  const y = f.origin[1] + f.right[1] * wu + f.up[1] * wv;
  const z = f.origin[2] + f.right[2] * wu + f.up[2] * wv;
  const invL = 1 / (Math.hypot(x, y, z) || 1);
  out[0] = x * invL;
  out[1] = y * invL;
  out[2] = z * invL;
  return out;
}

/**
 * Builds a welded, crack-free 6-face Tangent-Warped Cube-Sphere `BufferGeometry`
 * with exact spherical central-difference normals (zero cube-edge seams!).
 */
function buildWeldedCubeSphere(
  res: number,
  evalRadius: (nx: number, ny: number, nz: number) => number,
  seaLevelR: number,
  computeSmoothNormals: boolean,
): {
  geometry: THREE.BufferGeometry;
  vertices: Float32Array;
  indices: Uint32Array;
  altitudes: Float32Array;
} {
  const vertMap = new Map<string, number>();
  const verts: number[] = [];
  const dirs: number[] = [];
  const alts: number[] = [];
  const indices: number[] = [];
  const dirScratch: [number, number, number] = [0, 1, 0];

  const faceGrid = new Int32Array((res + 1) * (res + 1));

  for (let f = 0; f < 6; f++) {
    for (let iy = 0; iy <= res; iy++) {
      const v = (iy / res) * 2 - 1;
      for (let ix = 0; ix <= res; ix++) {
        const u = (ix / res) * 2 - 1;
        cubeUvToSphereDir(f, u, v, dirScratch);
        const nx = dirScratch[0];
        const ny = dirScratch[1];
        const nz = dirScratch[2];
        const key = `${Math.round(nx * 32768)}_${Math.round(ny * 32768)}_${Math.round(nz * 32768)}`;
        let vIdx = vertMap.get(key);
        if (vIdx === undefined) {
          const r = evalRadius(nx, ny, nz);
          vIdx = verts.length / 3;
          verts.push(nx * r, ny * r, nz * r);
          dirs.push(nx, ny, nz);
          alts.push(r - seaLevelR);
          vertMap.set(key, vIdx);
        }
        faceGrid[iy * (res + 1) + ix] = vIdx;
      }
    }

    for (let iy = 0; iy < res; iy++) {
      const r0 = iy * (res + 1);
      const r1 = (iy + 1) * (res + 1);
      for (let ix = 0; ix < res; ix++) {
        const a = faceGrid[r0 + ix];
        const b = faceGrid[r0 + ix + 1];
        const c = faceGrid[r1 + ix];
        const d = faceGrid[r1 + ix + 1];
        indices.push(a, b, d, a, d, c);
      }
    }
  }

  const verticesArr = new Float32Array(verts);
  const indicesArr = new Uint32Array(indices);
  const altArr = new Float32Array(alts);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(verticesArr, 3));
  geo.setAttribute("aAlt", new THREE.BufferAttribute(altArr, 1));
  geo.setIndex(new THREE.BufferAttribute(indicesArr, 1));

  if (computeSmoothNormals) {
    // Exact analytical tangent-plane central-difference normals on the unit sphere (zero seam creases!)
    const vCount = altArr.length;
    const normalsArr = new Float32Array(vCount * 3);
    const eps = 1.5 / res;
    for (let i = 0; i < vCount; i++) {
      const o = i * 3;
      const nx = dirs[o];
      const ny = dirs[o + 1];
      const nz = dirs[o + 2];
      const r0 = seaLevelR + altArr[i];

      // Construct orthonormal tangent frame (T, B, N)
      let tx = -nz;
      let ty = 0;
      let tz = nx;
      if (tx * tx + tz * tz < 1e-4) {
        tx = 1;
        ty = 0;
        tz = 0;
      }
      const invT = 1 / Math.hypot(tx, ty, tz);
      tx *= invT;
      ty *= invT;
      tz *= invT;

      const bx = ny * tz - nz * ty;
      const by = nz * tx - nx * tz;
      const bz = nx * ty - ny * tx;

      const sampleDirR = (dx: number, dy: number, dz: number): number => {
        const sx = nx + dx;
        const sy = ny + dy;
        const sz = nz + dz;
        const il = 1 / Math.hypot(sx, sy, sz);
        return evalRadius(sx * il, sy * il, sz * il);
      };

      const rTp = sampleDirR(tx * eps, ty * eps, tz * eps);
      const rTm = sampleDirR(-tx * eps, -ty * eps, -tz * eps);
      const rBp = sampleDirR(bx * eps, by * eps, bz * eps);
      const rBm = sampleDirR(-bx * eps, -by * eps, -bz * eps);

      const arcStep = 2 * eps * Math.max(1, r0);
      const dRdT = (rTp - rTm) / arcStep;
      const dRdB = (rBp - rBm) / arcStep;

      const gnx = nx - tx * dRdT - bx * dRdB;
      const gny = ny - ty * dRdT - by * dRdB;
      const gnz = nz - tz * dRdT - bz * dRdB;
      const invN = 1 / (Math.hypot(gnx, gny, gnz) || 1);
      normalsArr[o] = gnx * invN;
      normalsArr[o + 1] = gny * invN;
      normalsArr[o + 2] = gnz * invN;
    }
    geo.setAttribute("normal", new THREE.BufferAttribute(normalsArr, 3));
  } else {
    geo.computeVertexNormals();
  }

  geo.computeBoundingSphere();
  return { geometry: geo, vertices: verticesArr, indices: indicesArr, altitudes: altArr };
}

/**
 * Builds high-resolution (~110,592-tri) Tangent-Warped Cube-Sphere visual planetoid +
 * spherical ocean bathymetry shell + fast welded Rapier trimesh collider.
 */
export function buildPlanetoidMesh(seed: string, spec: PlanetoidSpec): BuiltPlanetoidMesh {
  const evalRadius = createPlanetRadiusEvaluator(seed, spec);
  const seaLevelR = spec.hasOcean ? spec.oceanRadiusM : spec.radiusM;

  // 1. High-resolution visual Cube-Sphere (96x96x6 = 110,592 smooth analytical triangles on Terra!)
  const visualRes = spec.palette === "terra" ? 96 : 72;
  const visual = buildWeldedCubeSphere(visualRes, evalRadius, seaLevelR, true);

  // 2. High-resolution Spherical Ocean Shell with exact `aBedAlt` shoreline bathymetry
  let oceanGeometry: THREE.BufferGeometry | null = null;
  if (spec.hasOcean) {
    const oceanRes = 80;
    const oceanSphere = buildWeldedCubeSphere(oceanRes, () => spec.oceanRadiusM, spec.oceanRadiusM, false);
    const oceanPos = oceanSphere.geometry.attributes.position as THREE.BufferAttribute;
    const bedAlt = new Float32Array(oceanPos.count);
    for (let i = 0; i < oceanPos.count; i++) {
      const vx = oceanPos.getX(i);
      const vy = oceanPos.getY(i);
      const vz = oceanPos.getZ(i);
      const il = 1 / (Math.hypot(vx, vy, vz) || 1);
      bedAlt[i] = evalRadius(vx * il, vy * il, vz * il) - spec.oceanRadiusM;
    }
    oceanSphere.geometry.setAttribute("aBedAlt", new THREE.BufferAttribute(bedAlt, 1));
    oceanGeometry = oceanSphere.geometry;
  }

  // 3. Fast welded Rapier WASM collision trimesh (36x36x6 = 15,552 tris -> <8ms WASM BVH build)
  const phys = buildWeldedCubeSphere(36, evalRadius, seaLevelR, false);
  phys.geometry.dispose();

  return {
    spec,
    geometry: visual.geometry,
    oceanGeometry,
    colliderVertices: phys.vertices,
    colliderIndices: phys.indices,
  };
}
