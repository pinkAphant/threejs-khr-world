import * as THREE from "three";
import {
  ATTACHED_PANEL_INTERACTION_GROUPS,
  assertSceneIdentityWorldScale,
  cloneKhrBundle,
  disposeKhrBundle,
  resolveBodyMassFromColliders,
  type EcctrlWheelTag,
  type KhrAssetBundle,
  type KhrBodySpec,
  type KhrCarConfig,
  type KhrColliderSpec,
  type KhrCurveData,
  type KhrJointDriveSpec,
} from "@khr3/core";
import { sampleSpeedboatHullSection } from "./boatHull";

/* ═══════════════════════════════════════════════════════════════════════════
 * KHR-GT380 — Parametric Mathematical GT-Rally Coupe & @khr3/core Bundle
 * 100% Analytical C1/C2 Station-Rib Lofting · Lathe Radial Tires · Zero Box Primitives
 * Right-Handed SI Units: 1.0 = 1.0 m, +Y Up, +Z Forward, +X Left, Scale = [1, 1, 1]
 * ═══════════════════════════════════════════════════════════════════════════ */

export const MATH_CAR_SPECS = {
  wheelRadiusM: 0.355,
  wheelWidthM: 0.275,
  trackHalfM: 0.845,
  frontAxleZ: 1.34,
  rearAxleZ: -1.34,
  suspensionTravelM: 0.24,
  suspensionSagM: 0.082,
  chassisMassKg: 1300,
  doorMassKg: 20,
  hoodMassKg: 16,
} as const;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

function gaussian(x: number, mu: number, sigma: number): number {
  const d = (x - mu) / sigma;
  return Math.exp(-0.5 * d * d);
}

/* ── Procedural Studio Textures (Zero External Assets / Zero 404s) ────────── */

function createCarbonWeaveTexture(): THREE.DataTexture {
  const size = 64;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // 2x2 twill carbon-fiber weave pattern
      const cellX = x & 7;
      const cellY = y & 7;
      const diag = (cellX + cellY) & 7;
      const warp = diag < 4;
      const sheen = warp
        ? 26 + Math.round(18 * Math.sin(((cellX & 3) / 4) * Math.PI))
        : 14 + Math.round(12 * Math.sin(((cellY & 3) / 4) * Math.PI));
      const idx = (y * size + x) * 4;
      data[idx] = sheen;
      data[idx + 1] = sheen + 2;
      data[idx + 2] = sheen + 5;
      data[idx + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(14, 14);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

function createTireTreadTexture(): THREE.DataTexture {
  const w = 128;
  const h = 256;
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    const v = y / h;
    for (let x = 0; x < w; x++) {
      const u = x / w; // across tire profile from inner bead -> tread -> outer bead
      let lum = 28;
      // Central tread crown u in [0.24, 0.76]
      if (u > 0.24 && u < 0.76) {
        const across = (u - 0.5) / 0.26; // [-1, 1]
        const absA = Math.abs(across);
        // 3 circumferential rain channels
        const grooveRain =
          Math.abs(absA - 0.22) < 0.045 || Math.abs(across) < 0.035;
        // Directional chevron V-sipes
        const chevronPhase = (v * 18 - absA * 1.35) % 1;
        const chevronGroove = absA > 0.26 && chevronPhase > 0.78;
        lum = grooveRain || chevronGroove ? 13 : 34;
      } else {
        // Sidewall micro-ribbing
        const rib = Math.sin(v * Math.PI * 48) * 3;
        lum = Math.round(25 + rib);
      }
      const idx = (y * w + x) * 4;
      data[idx] = lum;
      data[idx + 1] = lum;
      data[idx + 2] = lum + 2;
      data[idx + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, w, h, THREE.RGBAFormat);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

function createTeakPlankTexture(): THREE.DataTexture {
  const w = 128;
  const h = 128;
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const plankPos = x % 16;
      const isCaulk = plankPos === 0 || plankPos === 15;
      const grain = Math.sin(y * 0.25 + x * 0.7) * 8;
      const idx = (y * w + x) * 4;
      if (isCaulk) {
        data[idx] = 26;
        data[idx + 1] = 22;
        data[idx + 2] = 19;
      } else {
        data[idx] = clamp(Math.round(148 + grain), 0, 255);
        data[idx + 1] = clamp(Math.round(92 + grain * 0.65), 0, 255);
        data[idx + 2] = clamp(Math.round(46 + grain * 0.4), 0, 255);
      }
      data[idx + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, w, h, THREE.RGBAFormat);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3, 6);
  tex.anisotropy = 8;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

/* ── Parametric Surface Grid Builder ──────────────────────────────────────── */

function buildParametricGridGeometry(
  uSegs: number,
  vSegs: number,
  evalPoint: (u: number, v: number, out: THREE.Vector3) => void,
  flipWinding = false,
): THREE.BufferGeometry {
  const cols = uSegs + 1;
  const rows = vSegs + 1;
  const vertCount = cols * rows;
  const positions = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const tmp = new THREE.Vector3();

  let pIdx = 0;
  let uvIdx = 0;
  for (let j = 0; j < rows; j++) {
    const v = j / vSegs;
    for (let i = 0; i < cols; i++) {
      const u = i / uSegs;
      evalPoint(u, v, tmp);
      positions[pIdx++] = tmp.x;
      positions[pIdx++] = tmp.y;
      positions[pIdx++] = tmp.z;
      uvs[uvIdx++] = u;
      uvs[uvIdx++] = v;
    }
  }

  const indices = new Uint32Array(uSegs * vSegs * 6);
  let k = 0;
  for (let j = 0; j < vSegs; j++) {
    for (let i = 0; i < uSegs; i++) {
      const a = j * cols + i;
      const b = a + 1;
      const c = a + cols;
      const d = c + 1;
      if (flipWinding) {
        indices[k++] = a;
        indices[k++] = b;
        indices[k++] = d;
        indices[k++] = a;
        indices[k++] = d;
        indices[k++] = c;
      } else {
        indices[k++] = a;
        indices[k++] = d;
        indices[k++] = b;
        indices[k++] = a;
        indices[k++] = c;
        indices[k++] = d;
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geo.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  geo.computeVertexNormals();
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

/* ── Analytical Longitudinal Spine Functions for KHR-GT380 Coupe ──────────── */

function evalCarOuterHalfWidth(z: number): number {
  // Base planform taper at front nose and rear Kamm tail
  const noseTaper = 1 - 0.22 * Math.pow(smoothstep(1.38, 2.18, z), 1.85);
  const tailTaper = 1 - 0.14 * Math.pow(smoothstep(-1.42, -2.14, z), 1.55);

  // Widebody parabolic blister flares over front (+1.34) and rear (-1.34) axles
  const frontFlare = 0.088 * gaussian(z, 1.34, 0.36);
  const rearFlare = 0.105 * gaussian(z, -1.34, 0.42);
  // Coke-bottle mid-waist sculpt
  const waistPinch = -0.048 * gaussian(z, 0.02, 0.48);

  return 0.875 * noseTaper * tailTaper + frontFlare + rearFlare + waistPinch;
}

function evalCarBeltlineY(z: number): number {
  // Low shark-nose -> crested front fenders -> rising rear haunch -> Kammback ducktail lip
  let y = 0.77;
  // Drop toward front nose
  if (z > 0.75) {
    const t = smoothstep(0.75, 2.16, z);
    y -= 0.24 * Math.pow(t, 1.35);
  }
  // Front fender crest over front wheel
  y += 0.052 * gaussian(z, 1.34, 0.33);
  // Rear muscular haunch & integrated ducktail spoiler lip at z = -2.04
  y += 0.068 * gaussian(z, -1.32, 0.38);
  y += 0.085 * gaussian(z, -2.02, 0.16);
  return y;
}

function evalCarCrownCenterY(z: number): number {
  // Centerline profile along Z: low splitter -> hood -> windshield -> roof -> fastback -> ducktail
  if (z >= 0.74) {
    // Hood slopes down smoothly from cowl (0.755 at z=0.74) to nose (0.47 at z=2.16)
    const t = clamp((z - 0.74) / (2.16 - 0.74), 0, 1);
    return 0.755 - 0.285 * Math.pow(t, 1.32);
  }
  if (z >= 0.08) {
    // Swept aerodynamic windshield from cowl (z=0.74, y=0.755) to roof header (z=0.08, y=1.275)
    const t = smoothstep(0.74, 0.08, z);
    return 0.755 + 0.52 * Math.pow(t, 0.88);
  }
  if (z >= -0.58) {
    // Double-bubble coupe roof crown
    const dome = 0.018 * Math.cos(((z + 0.25) / 0.35) * Math.PI * 0.5);
    return 1.275 + dome;
  }
  if (z >= -1.86) {
    // Fastback teardrop taper down to rear deck
    const t = smoothstep(-0.58, -1.86, z);
    return 1.275 - 0.455 * Math.pow(t, 1.12);
  }
  // Integrated Kammback ducktail kick at z = -2.04 then crisp fascia drop
  const kick = 0.058 * gaussian(z, -2.02, 0.11);
  return 0.82 + kick - 0.08 * smoothstep(-2.02, -2.14, z);
}

function evalCarFloorY(z: number): number {
  // Flat racing undertray at y=0.155m with front splitter clearance & rear Venturi diffuser upsweep
  let y = 0.155;
  if (z < -1.42) {
    y += 0.21 * Math.pow(smoothstep(-1.42, -2.14, z), 1.35);
  } else if (z > 1.78) {
    y += 0.035 * smoothstep(1.78, 2.18, z);
  }
  return y;
}

function evalWheelArchCutoutY(z: number): number {
  // Circular + flared wheelhouse arch clearance around front (+1.34) and rear (-1.34) axles
  const archR = 0.415;
  const hubY = 0.355;
  const dzF = z - MATH_CAR_SPECS.frontAxleZ;
  if (Math.abs(dzF) < archR) {
    return hubY + Math.sqrt(Math.max(0, archR * archR - dzF * dzF));
  }
  const dzR = z - MATH_CAR_SPECS.rearAxleZ;
  if (Math.abs(dzR) < archR) {
    return hubY + Math.sqrt(Math.max(0, archR * archR - dzR * dzR));
  }
  return -1;
}

/* ── Primary Lofted Monocoque Body Geometry ───────────────────────────────── */

function buildMonocoqueBodyGeometry(): THREE.BufferGeometry {
  // u in [0, 1] sweeps right-to-left cross section from right undertray -> right fender -> roof/center -> left fender -> left undertray
  // v in [0, 1] sweeps rear z=-2.14 to front z=+2.16
  const zMin = -2.14;
  const zMax = 2.16;

  return buildParametricGridGeometry(56, 68, (u, v, out) => {
    const z = zMin + (zMax - zMin) * v;
    const s = u * 2 - 1; // [-1, +1] across car (-1 = right -X, +1 = left +X)
    const side = s >= 0 ? 1 : -1;
    const a = Math.abs(s); // 0 = centerline, 1 = underbody sill edge

    const halfW = evalCarOuterHalfWidth(z);
    const beltY = evalCarBeltlineY(z);
    const centerY = evalCarCrownCenterY(z);
    const floorY = evalCarFloorY(z);
    const archY = evalWheelArchCutoutY(z);

    // Cabin tumblehome width (narrower greenhouse roof)
    const inCabin = smoothstep(0.76, 0.42, z) * smoothstep(-1.78, -1.25, z);
    const roofHalfW = halfW * (0.64 + 0.16 * (1 - inCabin));

    // Door & hood recessed bays so articulated panels sit flush without Z-fighting
    const inDoorZ = smoothstep(-0.56, -0.51, z) * smoothstep(0.61, 0.56, z);
    const inHoodZ = smoothstep(0.75, 0.8, z) * smoothstep(1.96, 1.9, z);

    let xAbs = 0;
    let y = centerY;

    if (a < 0.34) {
      // Zone 1: Centerline to roof rail / hood valley (a in [0, 0.34])
      const t = a / 0.34;
      xAbs = roofHalfW * Math.sin(t * Math.PI * 0.5);

      // Greenhouse window recess or hood bay recess
      const crownDrop = (centerY - beltY) * Math.pow(t, 2.2) * (inCabin > 0.05 ? 0.22 : 0.65);
      y = centerY - crownDrop;

      // Sculpted hood bay recess (articulated hood covers |x| < 0.56, z in [0.76, 1.94])
      if (inHoodZ > 0.01 && xAbs < 0.55) {
        y -= 0.055 * inHoodZ * smoothstep(0.55, 0.44, xAbs);
      }
      // Windshield & rear fastback glass recessed bed so glass sits flush
      const inGlassZ = smoothstep(0.73, 0.66, z) * smoothstep(0.06, 0.14, z) +
        smoothstep(-0.58, -0.66, z) * smoothstep(-1.68, -1.56, z);
      if (inGlassZ > 0.01 && t < 0.88) {
        y -= 0.022 * clamp(inGlassZ, 0, 1) * (1 - t * t);
      }
    } else if (a < 0.62) {
      // Zone 2: Greenhouse pillar / upper fender shoulder (a in [0.34, 0.62])
      const t = (a - 0.34) / 0.28;
      const shoulderStartY =
        centerY - (centerY - beltY) * (inCabin > 0.05 ? 0.22 : 0.65);
      xAbs = THREE.MathUtils.lerp(roofHalfW, halfW * 0.98, smoothstep(0, 1, t));
      y = THREE.MathUtils.lerp(shoulderStartY, beltY, Math.pow(t, 0.82));

      // Frameless coupe side-window & upper door cutout recess
      if (inDoorZ > 0.01) {
        const cut = inDoorZ * Math.sin(t * Math.PI);
        xAbs -= 0.11 * cut;
        y -= 0.04 * cut;
      }
    } else if (a < 0.86) {
      // Zone 3: Outer bodyside / fender blister / door bay (a in [0.62, 0.86])
      const t = (a - 0.62) / 0.24;
      const sillY = Math.max(floorY + 0.02, archY > 0 ? archY : floorY + 0.02);
      // Outward rounded fender curve then tuck into rocker sill
      const bulge = Math.sin(t * Math.PI) * 0.028;
      xAbs = halfW * (0.98 - 0.08 * t * t) + bulge;
      y = THREE.MathUtils.lerp(beltY, sillY, t);

      // Door skin bay recess (articulated doors sit flush at outer skin!)
      if (inDoorZ > 0.01 && t < 0.86) {
        xAbs -= 0.115 * inDoorZ * smoothstep(0.9, 0.65, t);
      } else {
        // NACA rear brake cooling side intake behind door (z in [-1.02, -0.58])
        const intakeZ = smoothstep(-0.56, -0.66, z) * smoothstep(-1.08, -0.88, z);
        const intakeV = gaussian(t, 0.42, 0.2);
        xAbs -= 0.058 * intakeZ * intakeV;
      }
    } else {
      // Zone 4: Rocker under-tuck & wheel-arch return lip to flat racing floorpan (a in [0.86, 1.0])
      const t = (a - 0.86) / 0.14;
      const sillOuterX = halfW * 0.9;
      if (archY > 0) {
        // Tuck inward to form deep 3D wheelhouse arch shroud (x = +-0.56m inner liner)
        xAbs = THREE.MathUtils.lerp(sillOuterX, 0.55, smoothstep(0, 1, t));
        y = THREE.MathUtils.lerp(archY, Math.max(floorY, archY - 0.14), t);
      } else {
        xAbs = THREE.MathUtils.lerp(sillOuterX, 0.48 * (1 - 0.35 * t), t);
        y = THREE.MathUtils.lerp(floorY + 0.02, floorY, t);
      }
    }

    // Front shark-nose intake aperture & rear fascia recess at ends
    if (z > 2.09) {
      const noseCap = smoothstep(2.09, 2.16, z);
      y = THREE.MathUtils.lerp(y, 0.36, noseCap * 0.68);
      xAbs *= 1 - 0.18 * noseCap;
    } else if (z < -2.08) {
      const tailCap = smoothstep(-2.08, -2.14, z);
      y = THREE.MathUtils.lerp(y, 0.54, tailCap * 0.65);
      xAbs *= 1 - 0.1 * tailCap;
    }

    out.set(side * xAbs, y, z);
  }, false);
}

/* ── Articulated Curved Hood Geometry (Local to Hinge [0, 0.755, +0.74]) ─── */

const HOOD_HINGE: [number, number, number] = [0, 0.755, 0.74];

function buildArticulatedHoodGeometry(): THREE.BufferGeometry {
  const zStart = 0.75;
  const zEnd = 1.94;
  return buildParametricGridGeometry(24, 22, (u, v, out) => {
    const z = zStart + (zEnd - zStart) * v;
    const s = u * 2 - 1;
    const halfW = 0.535 * (1 - 0.24 * Math.pow(v, 1.55));
    const x = s * halfW;

    const baseCenterY = evalCarCrownCenterY(z) + 0.006;
    // Power-dome twin aero creases + central Venturi heat-extractor duct
    const absS = Math.abs(s);
    const powerCrease = 0.016 * gaussian(absS, 0.56, 0.16) * Math.sin(v * Math.PI);
    const ventDuct =
      -0.024 *
      smoothstep(0.42, 0.22, absS) *
      smoothstep(0.18, 0.32, v) *
      smoothstep(0.78, 0.62, v);
    const edgeDrop = -0.014 * Math.pow(absS, 3.0);

    const y = baseCenterY + powerCrease + ventDuct + edgeDrop;
    out.set(x - HOOD_HINGE[0], y - HOOD_HINGE[1], z - HOOD_HINGE[2]);
  }, false);
}

/* ── Articulated Curved Coupe Door + Frameless Glass (Local to Front Hinge) ── */

function buildArticulatedDoorSkinGeometry(isLeft: boolean): THREE.BufferGeometry {
  const sign = isLeft ? 1 : -1;
  const hingeX = sign * 0.845;
  const hingeY = 0.54;
  const hingeZ = 0.6;
  const zFront = 0.59;
  const zRear = -0.55;

  return buildParametricGridGeometry(
    18,
    22,
    (u, v, out) => {
      // u in [0, 1]: top beltline -> lower rocker sill
      // v in [0, 1]: front hinge -> rear latch edge
      const z = zFront + (zRear - zFront) * v;
      const halfW = evalCarOuterHalfWidth(z);
      const beltY = evalCarBeltlineY(z) - 0.005;
      const sillY = evalCarFloorY(z) + 0.055;

      const y = THREE.MathUtils.lerp(beltY, sillY, u);
      // Outward sculpted bodyside curvature + crisp lower character line + NACA lead-in scoop
      const bodyCamber = Math.sin(u * Math.PI) * 0.026;
      const scoop =
        -0.032 *
        smoothstep(0.45, 0.98, v) *
        gaussian(u, 0.44, 0.18);
      const x = sign * (halfW * (0.98 - 0.075 * u * u) + bodyCamber + scoop);

      out.set(x - hingeX, y - hingeY, z - hingeZ);
    },
    isLeft,
  );
}

function buildDoorSideWindowGeometry(isLeft: boolean): THREE.BufferGeometry {
  const sign = isLeft ? 1 : -1;
  const hingeX = sign * 0.845;
  const hingeY = 0.54;
  const hingeZ = 0.6;

  return buildParametricGridGeometry(
    14,
    18,
    (u, v, out) => {
      // v in [0, 1]: front A-pillar base (z=+0.56) -> rear B-pillar (z=-0.54)
      // u in [0, 1]: beltline (u=0) -> roof rail (u=1)
      const zBot = THREE.MathUtils.lerp(0.56, -0.54, v);
      const zTop = THREE.MathUtils.lerp(0.06, -0.54, v);
      const z = THREE.MathUtils.lerp(zBot, zTop, u);

      const halfW = evalCarOuterHalfWidth(z);
      const roofHalfW = halfW * 0.65;
      const beltY = evalCarBeltlineY(z) - 0.008;
      const roofY = evalCarCrownCenterY(z) - 0.035;

      const x = sign * THREE.MathUtils.lerp(halfW * 0.96, roofHalfW, Math.pow(u, 0.88));
      const y = THREE.MathUtils.lerp(beltY, roofY, u);
      out.set(x - hingeX, y - hingeY, z - hingeZ);
    },
    !isLeft,
  );
}

/* ── Curved Flush Compound Windshield & Fastback Glass ────────────────────── */

function buildWindshieldGeometry(): THREE.BufferGeometry {
  return buildParametricGridGeometry(24, 16, (u, v, out) => {
    const s = u * 2 - 1; // [-1, 1]
    const zCowl = 0.73 - 0.14 * s * s; // curved wrap-around cowl
    const zRoof = 0.09 - 0.04 * s * s;
    const z = THREE.MathUtils.lerp(zCowl, zRoof, v);

    const wCowl = 0.73;
    const wRoof = 0.56;
    const halfW = THREE.MathUtils.lerp(wCowl, wRoof, v);
    const x = s * halfW;

    const yBase = evalCarCrownCenterY(z) + 0.004;
    const lateralDrop = 0.048 * s * s * (1 - 0.35 * v);
    out.set(x, yBase - lateralDrop, z);
  }, false);
}

function buildRearFastbackGlassGeometry(): THREE.BufferGeometry {
  return buildParametricGridGeometry(20, 16, (u, v, out) => {
    const s = u * 2 - 1;
    const z = THREE.MathUtils.lerp(-0.6, -1.66, v);
    const halfW = THREE.MathUtils.lerp(0.53, 0.38, v);
    const x = s * halfW;
    const y = evalCarCrownCenterY(z) + 0.003 - 0.032 * s * s;
    out.set(x, y, z);
  }, true);
}

/* ── Carbon Aero Splitter, Side Skirts, Venturi Diffuser & Swan-Neck GT Wing ─ */

function buildFrontSplitterGeometry(): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(-0.88, 1.72);
  shape.quadraticCurveTo(-0.92, 2.08, -0.58, 2.21);
  shape.quadraticCurveTo(0, 2.26, 0.58, 2.21);
  shape.quadraticCurveTo(0.92, 2.08, 0.88, 1.72);
  shape.lineTo(0.68, 1.72);
  shape.quadraticCurveTo(0, 1.98, -0.68, 1.72);
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: 0.026,
    bevelEnabled: true,
    bevelThickness: 0.008,
    bevelSize: 0.01,
    bevelSegments: 2,
    curveSegments: 20,
  });
  geo.rotateX(Math.PI * 0.5);
  geo.translate(0, 0.175, 0);
  geo.computeVertexNormals();
  return geo;
}

function buildCambreredGtWingGeometry(): THREE.BufferGeometry {
  // NACA-inspired inverted high-downforce GT3 airfoil profile in (Z, Y) extruded along span X
  const chordShape = new THREE.Shape();
  chordShape.moveTo(0.16, 0.018); // leading edge (+Z)
  chordShape.bezierCurveTo(0.06, 0.028, -0.06, 0.022, -0.16, 0.036); // upper suction/pressure surface + Gurney kick
  chordShape.lineTo(-0.165, 0.022);
  chordShape.bezierCurveTo(-0.05, -0.024, 0.07, -0.028, 0.16, 0.004); // cambered lower suction surface
  chordShape.closePath();

  const span = 1.66;
  const geo = new THREE.ExtrudeGeometry(chordShape, {
    steps: 16,
    depth: span,
    bevelEnabled: true,
    bevelThickness: 0.006,
    bevelSize: 0.005,
    bevelSegments: 2,
    curveSegments: 18,
  });
  // ExtrudeGeometry extrudes along +Z; rotate Y by +90 deg so extrusion spans [-span/2, +span/2] along X,
  // while shape X maps to -Z -> flip so leading edge faces +Z!
  geo.rotateY(Math.PI * 0.5);
  geo.translate(-span * 0.5, 0, 0);

  // Subtle 3D gull-wing / anhedral sweep along X for genuine motorsport aerodynamics
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const nx = x / (span * 0.5);
    const archLift = 0.022 * Math.cos(nx * Math.PI * 0.5);
    const sweepBack = -0.045 * nx * nx;
    pos.setXYZ(i, x, y + archLift, -z + sweepBack);
  }
  geo.computeVertexNormals();
  return geo;
}

function buildWingEndplateGeometry(): THREE.BufferGeometry {
  const s = new THREE.Shape();
  s.moveTo(0.2, -0.07);
  s.quadraticCurveTo(0.22, 0.08, 0.12, 0.11);
  s.lineTo(-0.22, 0.13);
  s.quadraticCurveTo(-0.26, 0.02, -0.21, -0.11);
  s.closePath();
  const g = new THREE.ExtrudeGeometry(s, {
    depth: 0.012,
    bevelEnabled: true,
    bevelThickness: 0.003,
    bevelSize: 0.003,
    bevelSegments: 2,
    curveSegments: 12,
  });
  g.rotateY(Math.PI * 0.5);
  g.translate(-0.006, 0, 0);
  g.computeVertexNormals();
  return g;
}

function buildSwanNeckPylonGeometry(): THREE.BufferGeometry {
  const s = new THREE.Shape();
  s.moveTo(0.08, -0.22);
  s.bezierCurveTo(0.14, -0.08, 0.14, 0.08, 0.04, 0.14);
  s.lineTo(-0.07, 0.13);
  s.bezierCurveTo(0.02, 0.05, 0.01, -0.08, -0.06, -0.22);
  s.closePath();
  const g = new THREE.ExtrudeGeometry(s, {
    depth: 0.014,
    bevelEnabled: true,
    bevelThickness: 0.003,
    bevelSize: 0.003,
    bevelSegments: 1,
    curveSegments: 14,
  });
  g.rotateY(Math.PI * 0.5);
  g.translate(-0.007, 0, 0);
  g.computeVertexNormals();
  return g;
}

/* ── Precision LatheGeometry Radial Tire + 10-Spoke Forged Alloy Wheel ────── */

interface SharedWheelAssets {
  tireGeoLeft: THREE.BufferGeometry;
  tireGeoRight: THREE.BufferGeometry;
  rimBarrelGeoLeft: THREE.BufferGeometry;
  rimBarrelGeoRight: THREE.BufferGeometry;
  spokesGeoLeft: THREE.BufferGeometry;
  spokesGeoRight: THREE.BufferGeometry;
  rotorGeo: THREE.BufferGeometry;
  centerLockGeoLeft: THREE.BufferGeometry;
  centerLockGeoRight: THREE.BufferGeometry;
}

function buildSharedWheelGeometries(): SharedWheelAssets {
  const R = MATH_CAR_SPECS.wheelRadiusM; // 0.355m
  const halfW = MATH_CAR_SPECS.wheelWidthM * 0.5; // 0.1375m
  const rimR = 0.242; // 19-inch alloy rim flange

  // 1. Pneumatic radial tire cross-section revolved via LatheGeometry (axis Y, then baked to X)
  const tirePts: THREE.Vector2[] = [
    new THREE.Vector2(rimR - 0.006, -halfW + 0.016),
    new THREE.Vector2(rimR + 0.008, -halfW + 0.006),
    new THREE.Vector2(rimR + 0.048, -halfW - 0.004), // inner sidewall bulge
    new THREE.Vector2(R - 0.028, -halfW + 0.005),
    new THREE.Vector2(R - 0.007, -halfW + 0.026), // rounded inner shoulder
    new THREE.Vector2(R, -halfW * 0.52),
    new THREE.Vector2(R + 0.002, 0), // slight crown
    new THREE.Vector2(R, halfW * 0.52),
    new THREE.Vector2(R - 0.007, halfW - 0.026), // rounded outer shoulder
    new THREE.Vector2(R - 0.028, halfW - 0.005),
    new THREE.Vector2(rimR + 0.048, halfW + 0.004), // outer sidewall bulge
    new THREE.Vector2(rimR + 0.012, halfW - 0.004), // rim protector lip
    new THREE.Vector2(rimR - 0.006, halfW - 0.014),
  ];

  const baseTire = new THREE.LatheGeometry(tirePts, 40);
  // LatheGeometry revolves around +Y; rotate -PI/2 around Z so +Y maps to +X (outboard on left wheels!)
  const tireGeoLeft = baseTire.clone();
  tireGeoLeft.rotateZ(-Math.PI * 0.5);
  tireGeoLeft.computeVertexNormals();

  const tireGeoRight = baseTire.clone();
  tireGeoRight.rotateZ(Math.PI * 0.5);
  tireGeoRight.computeVertexNormals();
  baseTire.dispose();

  // 2. Concave forged alloy rim barrel + outer lip
  const barrelPts: THREE.Vector2[] = [
    new THREE.Vector2(rimR - 0.018, -halfW + 0.018),
    new THREE.Vector2(rimR - 0.014, halfW - 0.028),
    new THREE.Vector2(rimR + 0.004, halfW - 0.014),
    new THREE.Vector2(rimR + 0.004, halfW - 0.006),
    new THREE.Vector2(rimR - 0.018, halfW - 0.012),
    new THREE.Vector2(rimR - 0.028, halfW - 0.042), // deep stepped lip
    new THREE.Vector2(0.072, halfW - 0.068), // concave hub bowl
    new THREE.Vector2(0.052, halfW - 0.064),
  ];
  const baseBarrel = new THREE.LatheGeometry(barrelPts, 36);
  const rimBarrelGeoLeft = baseBarrel.clone();
  rimBarrelGeoLeft.rotateZ(-Math.PI * 0.5);
  rimBarrelGeoLeft.computeVertexNormals();

  const rimBarrelGeoRight = baseBarrel.clone();
  rimBarrelGeoRight.rotateZ(Math.PI * 0.5);
  rimBarrelGeoRight.computeVertexNormals();
  baseBarrel.dispose();

  // 3. 10-Spoke (5 Twin-Y) Forged Alloy Spokes baked into a single indexed BufferGeometry
  const buildSpokes = (outSign: 1 | -1): THREE.BufferGeometry => {
    const positions: number[] = [];
    const indices: number[] = [];
    const spokePairs = 5;
    const rInner = 0.062;
    const rSplit = 0.125;
    const rOuter = rimR - 0.016;
    const xHub = outSign * (halfW - 0.062);
    const xRim = outSign * (halfW - 0.019);

    const pushBeam = (
      y0: number,
      z0: number,
      x0: number,
      w0: number,
      y1: number,
      z1: number,
      x1: number,
      w1: number,
      thickX: number,
    ) => {
      const dy = y1 - y0;
      const dz = z1 - z0;
      const len = Math.hypot(dy, dz) || 1;
      const py = -dz / len;
      const pz = dy / len;

      const base = positions.length / 3;
      // 8 corners of a tapered 3D CNC alloy strut
      const ring = [
        [x0 + outSign * thickX * 0.5, y0 + py * w0, z0 + pz * w0],
        [x0 + outSign * thickX * 0.5, y0 - py * w0, z0 - pz * w0],
        [x0 - outSign * thickX * 0.5, y0 - py * w0 * 1.15, z0 - pz * w0 * 1.15],
        [x0 - outSign * thickX * 0.5, y0 + py * w0 * 1.15, z0 + pz * w0 * 1.15],
        [x1 + outSign * thickX * 0.42, y1 + py * w1, z1 + pz * w1],
        [x1 + outSign * thickX * 0.42, y1 - py * w1, z1 - pz * w1],
        [x1 - outSign * thickX * 0.42, y1 - py * w1 * 1.15, z1 - pz * w1 * 1.15],
        [x1 - outSign * thickX * 0.42, y1 + py * w1 * 1.15, z1 + pz * w1 * 1.15],
      ];
      for (const c of ring) positions.push(c[0], c[1], c[2]);
      const quads = [
        [0, 1, 5, 4],
        [1, 2, 6, 5],
        [2, 3, 7, 6],
        [3, 0, 4, 7],
      ];
      for (const [a, b, c, d] of quads) {
        if (outSign > 0) {
          indices.push(base + a, base + b, base + c, base + a, base + c, base + d);
        } else {
          indices.push(base + a, base + c, base + b, base + a, base + d, base + c);
        }
      }
    };

    for (let i = 0; i < spokePairs; i++) {
      const baseAng = (i / spokePairs) * Math.PI * 2;
      const y0 = Math.cos(baseAng) * rInner;
      const z0 = Math.sin(baseAng) * rInner;
      const yMid = Math.cos(baseAng) * rSplit;
      const zMid = Math.sin(baseAng) * rSplit;
      const xMid = THREE.MathUtils.lerp(xHub, xRim, 0.36);

      // Stem from center-lock hub to Y-fork
      pushBeam(y0, z0, xHub, 0.017, yMid, zMid, xMid, 0.015, 0.02);

      // Twin Y-branches out to rim lip
      for (const branch of [-1, 1]) {
        const outerAng = baseAng + branch * 0.235;
        const y1 = Math.cos(outerAng) * rOuter;
        const z1 = Math.sin(outerAng) * rOuter;
        pushBeam(yMid, zMid, xMid, 0.012, y1, z1, xRim, 0.0095, 0.017);
      }
    }

    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    g.setIndex(indices);
    g.computeVertexNormals();
    return g;
  };

  const spokesGeoLeft = buildSpokes(1);
  const spokesGeoRight = buildSpokes(-1);

  // 4. Ventilated Steel Brake Rotor Disc
  const rotorGeo = new THREE.CylinderGeometry(0.185, 0.185, 0.024, 32);
  rotorGeo.rotateZ(Math.PI * 0.5);
  rotorGeo.computeVertexNormals();

  // 5. Center-Lock Anodized Hub Nut
  const nutPts = [
    new THREE.Vector2(0, 0.028),
    new THREE.Vector2(0.036, 0.028),
    new THREE.Vector2(0.048, 0.012),
    new THREE.Vector2(0.056, 0),
  ];
  const baseNut = new THREE.LatheGeometry(nutPts, 18);
  const centerLockGeoLeft = baseNut.clone();
  centerLockGeoLeft.rotateZ(-Math.PI * 0.5);
  centerLockGeoLeft.translate(halfW - 0.062, 0, 0);
  centerLockGeoLeft.computeVertexNormals();

  const centerLockGeoRight = baseNut.clone();
  centerLockGeoRight.rotateZ(Math.PI * 0.5);
  centerLockGeoRight.translate(-(halfW - 0.062), 0, 0);
  centerLockGeoRight.computeVertexNormals();
  baseNut.dispose();

  return {
    tireGeoLeft,
    tireGeoRight,
    rimBarrelGeoLeft,
    rimBarrelGeoRight,
    spokesGeoLeft,
    spokesGeoRight,
    rotorGeo,
    centerLockGeoLeft,
    centerLockGeoRight,
  };
}

/* ── Beveled Boat-Tail Underbody Physics Hull (Exact ConvexHull Collider) ── */

function buildChassisColliderVertices(): Float32Array {
  // 24-vertex beveled boat-tail convex hull with y >= 0.22m belly clearance and y = 0.36m nose/tail approach ramps
  // so steep mountain/dune/curb transitions never snag the chassis while keeping low CoM & accurate aero volume!
  const pts: Array<[number, number, number]> = [
    // Belly floor (z in [-1.52, +1.56], y = 0.22m, beveled width +-0.76m)
    [-0.74, 0.22, -1.48],
    [0.74, 0.22, -1.48],
    [-0.76, 0.22, 0.0],
    [0.76, 0.22, 0.0],
    [-0.74, 0.22, 1.52],
    [0.74, 0.22, 1.52],

    // Beveled front approach nose (z = +2.12m, y = 0.38m..0.56m)
    [-0.68, 0.38, 2.1],
    [0.68, 0.38, 2.1],
    [-0.72, 0.56, 2.08],
    [0.72, 0.56, 2.08],

    // Beveled rear diffuser departure ramp (z = -2.08m, y = 0.40m..0.78m)
    [-0.72, 0.4, -2.06],
    [0.72, 0.4, -2.06],
    [-0.78, 0.78, -2.04],
    [0.78, 0.78, -2.04],

    // Mid beltline shoulders (y = 0.78m)
    [-0.86, 0.76, 1.28],
    [0.86, 0.76, 1.28],
    [-0.88, 0.78, -1.28],
    [0.88, 0.78, -1.28],

    // Tumblehome greenhouse roof crown (y = 1.25m)
    [-0.54, 1.24, 0.08],
    [0.54, 1.24, 0.08],
    [-0.52, 1.24, -0.62],
    [0.52, 1.24, -0.62],
  ];

  const out = new Float32Array(pts.length * 3);
  for (let i = 0; i < pts.length; i++) {
    out[i * 3] = pts[i][0];
    out[i * 3 + 1] = pts[i][1];
    out[i * 3 + 2] = pts[i][2];
  }
  return out;
}

/* ── Powertrain & Pacejka-Like Hermite Slip Curves ────────────────────────── */

const ENGINE_TORQUE_CURVE: KhrCurveData = {
  samples: 64,
  points: [
    { x: 0.0, y: 0.68, r_out: 0.45 },
    { x: 0.22, y: 0.86, r_in: 0.35, r_out: 0.32 },
    { x: 0.58, y: 1.0, r_in: 0.0, r_out: 0.0 }, // flat twin-turbo torque plateau at ~4,300 RPM
    { x: 0.94, y: 0.73, r_in: -1.177, w_out: 0 },
    { x: 1.0, y: 0.0, w_in: 0 },
  ],
};

const STEER_ANGLE_CURVE: KhrCurveData = {
  samples: 64,
  points: [
    { x: 0.0, y: 1.0, r_out: 0.0 },
    { x: 0.18, y: 0.96, r_in: -0.15, r_out: -0.35 },
    { x: 0.55, y: 0.56, r_in: -0.45, r_out: -0.32 },
    { x: 1.0, y: 0.34, r_in: -0.15 },
  ],
};

const PACEJKA_LNG_SLIP_CURVE: KhrCurveData = {
  samples: 64,
  points: [
    { x: 0.0, y: 0.0, r_out: 1.48 },
    { x: 0.14, y: 1.0, r_in: 0.0, r_out: 0.0 }, // crisp tarmac/gravel peak traction at 14% slip
    { x: 0.38, y: 0.88, r_in: -0.35, r_out: -0.25 },
    { x: 1.0, y: 0.74, r_in: -0.12 },
  ],
};

const PACEJKA_LAT_SLIP_CURVE: KhrCurveData = {
  samples: 64,
  points: [
    { x: 0.0, y: 0.0, r_out: 1.5 },
    { x: 0.12, y: 1.0, r_in: 0.0, r_out: 0.0 }, // progressive cornering bite with controllable rally slip
    { x: 0.35, y: 0.93, r_in: -0.22, r_out: -0.18 },
    { x: 1.0, y: 0.82, r_in: -0.1 },
  ],
};

export const MATH_CAR_TUNE: KhrCarConfig = {
  engineHorsepower: 540,
  engineMaxRPM: 7600,
  gearRatios: [3.75, 2.52, 1.86, 1.44, 1.15, 0.93],
  finalDriveRatio: 3.48,
  transmissionMode: "auto",
  shiftUpRPM: 6800,
  shiftDownRPM: 2900,
  shiftCooldown: 0.24,
  steerRate: Math.PI * 2.5,
  maxSteerAngle: Math.PI / 5.0,
  reverseTorqueScale: 0.9,
  reverseRPMScale: 0.35,
  engineTorqueCurveData: ENGINE_TORQUE_CURVE,
  steerAngleCurveData: STEER_ANGLE_CURVE,
};

/* ── Template KhrAssetBundle Singleton Builder ────────────────────────────── */

let _cachedCarTemplate: KhrAssetBundle | null = null;

export function createMathCarTemplateBundle(): KhrAssetBundle {
  if (_cachedCarTemplate) return _cachedCarTemplate;

  const scene = new THREE.Group();
  scene.name = "khr_gt380_math_car";

  // Studio PBR Materials (varied roughness & metalness across primary/secondary/accent reads)
  const carbonTex = createCarbonWeaveTexture();
  const tireTex = createTireTreadTexture();

  const paintMat = new THREE.MeshPhysicalMaterial({
    name: "paint_rosso_corsa",
    color: "#d81b32",
    metalness: 0.68,
    roughness: 0.22,
    clearcoat: 1.0,
    clearcoatRoughness: 0.06,
    envMapIntensity: 1.35,
    side: THREE.DoubleSide,
  });

  const carbonMat = new THREE.MeshPhysicalMaterial({
    name: "aero_carbon_twill",
    color: "#ffffff",
    map: carbonTex,
    metalness: 0.32,
    roughness: 0.36,
    clearcoat: 0.85,
    clearcoatRoughness: 0.14,
    side: THREE.DoubleSide,
  });

  const satinTrimMat = new THREE.MeshStandardMaterial({
    name: "satin_chassis_trim",
    color: "#151a22",
    metalness: 0.42,
    roughness: 0.58,
    side: THREE.DoubleSide,
  });

  const interiorAlcantaraMat = new THREE.MeshStandardMaterial({
    name: "cockpit_alcantara",
    color: "#1c222d",
    metalness: 0.08,
    roughness: 0.86,
  });

  const glassMat = new THREE.MeshPhysicalMaterial({
    name: "optical_canopy_glass",
    color: "#0c1929",
    metalness: 0.14,
    roughness: 0.05,
    clearcoat: 1.0,
    clearcoatRoughness: 0.03,
    envMapIntensity: 1.55,
    transparent: true,
    opacity: 0.78,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  const alloyMat = new THREE.MeshPhysicalMaterial({
    name: "forged_champagne_alloy",
    color: "#d4d8df",
    metalness: 0.9,
    roughness: 0.2,
    clearcoat: 0.45,
    envMapIntensity: 1.35,
  });

  const rotorSteelMat = new THREE.MeshStandardMaterial({
    name: "ventilated_brake_steel",
    color: "#94a3b8",
    metalness: 0.88,
    roughness: 0.28,
  });

  const caliperMat = new THREE.MeshPhysicalMaterial({
    name: "brembo_anodized_caliper",
    color: "#ef233c",
    metalness: 0.72,
    roughness: 0.24,
    clearcoat: 0.8,
  });

  const tireMat = new THREE.MeshStandardMaterial({
    name: "radial_tread_rubber",
    color: "#ffffff",
    map: tireTex,
    metalness: 0.06,
    roughness: 0.84,
  });

  const titaniumExhaustMat = new THREE.MeshPhysicalMaterial({
    name: "burnt_titanium_exhaust",
    color: "#cbd5e1",
    metalness: 0.95,
    roughness: 0.16,
    iridescence: 0.45,
    iridescenceIOR: 1.4,
  });

  const headlightMat = new THREE.MeshStandardMaterial({
    name: "led_projector_headlight",
    color: "#f8fafc",
    emissive: "#e0f2fe",
    emissiveIntensity: 2.1,
    roughness: 0.1,
    metalness: 0.2,
  });

  const brakeLightMat = new THREE.MeshStandardMaterial({
    name: "led_crimson_brakelight",
    color: "#ff2a3a",
    emissive: "#ef1d2e",
    emissiveIntensity: 1.05,
    roughness: 0.14,
    metalness: 0.18,
  });

  const reverseLightMat = new THREE.MeshStandardMaterial({
    name: "led_reverse_lamp",
    color: "#e2e8f0",
    emissive: "#f8fafc",
    emissiveIntensity: 0.0,
    roughness: 0.16,
    metalness: 0.2,
  });

  /* ── 1. Root Chassis Group ("chassis") ─────────────────────────────────── */
  const chassisGroup = new THREE.Group();
  chassisGroup.name = "chassis";
  scene.add(chassisGroup);

  // Primary C1 lofted monocoque body shell
  const bodyMesh = new THREE.Mesh(buildMonocoqueBodyGeometry(), paintMat);
  bodyMesh.name = "monocoque_shell";
  bodyMesh.castShadow = true;
  bodyMesh.receiveShadow = true;
  chassisGroup.add(bodyMesh);

  // Flush compound optical glass canopy
  const windshieldMesh = new THREE.Mesh(buildWindshieldGeometry(), glassMat);
  windshieldMesh.name = "glass_windshield";
  windshieldMesh.renderOrder = 2;
  chassisGroup.add(windshieldMesh);

  const rearGlassMesh = new THREE.Mesh(buildRearFastbackGlassGeometry(), glassMat);
  rearGlassMesh.name = "glass_rear_fastback";
  rearGlassMesh.renderOrder = 2;
  chassisGroup.add(rearGlassMesh);

  // Carbon-weave front ground-effect splitter + side rocker skirts + Venturi rear diffuser
  const splitterMesh = new THREE.Mesh(buildFrontSplitterGeometry(), carbonMat);
  splitterMesh.name = "aero_front_splitter";
  splitterMesh.castShadow = true;
  chassisGroup.add(splitterMesh);

  // Sculpted carbon side rocker blades
  for (const side of [-1, 1] as const) {
    const skirtGeo = buildParametricGridGeometry(
      6,
      18,
      (u, v, out) => {
        const z = THREE.MathUtils.lerp(-0.88, 0.88, v);
        const w = evalCarOuterHalfWidth(z);
        const x = side * THREE.MathUtils.lerp(w * 0.88, w * 0.99 + 0.02, u);
        const y = 0.168 + 0.024 * (1 - u) + 0.035 * u * smoothstep(-0.88, -0.7, -Math.abs(z));
        out.set(x, y, z);
      },
      side > 0,
    );
    const skirt = new THREE.Mesh(skirtGeo, carbonMat);
    skirt.name = side > 0 ? "aero_skirt_l" : "aero_skirt_r";
    skirt.castShadow = true;
    chassisGroup.add(skirt);
  }

  // Front grille honeycomb fascia & rear Venturi diffuser strakes
  const grilleGeo = buildParametricGridGeometry(14, 6, (u, v, out) => {
    const s = u * 2 - 1;
    const x = s * 0.62 * (1 - 0.15 * v);
    const y = THREE.MathUtils.lerp(0.21, 0.42, v);
    const z = 2.13 - 0.06 * s * s - 0.03 * (1 - v);
    out.set(x, y, z);
  });
  const grilleMesh = new THREE.Mesh(grilleGeo, satinTrimMat);
  grilleMesh.name = "front_intake_grille";
  chassisGroup.add(grilleMesh);

  const rearFasciaGeo = buildParametricGridGeometry(16, 8, (u, v, out) => {
    const s = u * 2 - 1;
    const x = s * 0.78;
    const y = THREE.MathUtils.lerp(0.32, 0.78, v);
    const z = -2.11 + 0.04 * s * s;
    out.set(x, y, z);
  }, true);
  chassisGroup.add(new THREE.Mesh(rearFasciaGeo, carbonMat));

  // 5 Carbon Venturi Diffuser Strakes under rear bumper
  const strakeShape = new THREE.Shape();
  strakeShape.moveTo(0, 0);
  strakeShape.lineTo(-0.46, 0.15);
  strakeShape.lineTo(-0.48, 0.03);
  strakeShape.lineTo(-0.04, -0.05);
  strakeShape.closePath();
  const strakeGeo = new THREE.ExtrudeGeometry(strakeShape, { depth: 0.012, bevelEnabled: false });
  strakeGeo.rotateY(Math.PI * 0.5);
  strakeGeo.translate(-0.006, 0, 0);
  for (const sx of [-0.58, -0.28, 0, 0.28, 0.58]) {
    const fin = new THREE.Mesh(strakeGeo, carbonMat);
    fin.position.set(sx, 0.23, -1.66);
    chassisGroup.add(fin);
  }

  // Swan-Neck Cambered GT Rear Wing + Endplates
  const wingGroup = new THREE.Group();
  wingGroup.name = "gt_rear_wing_assembly";
  wingGroup.position.set(0, 1.07, -1.94);
  const wingBlade = new THREE.Mesh(buildCambreredGtWingGeometry(), carbonMat);
  wingBlade.castShadow = true;
  wingGroup.add(wingBlade);

  const endplateGeo = buildWingEndplateGeometry();
  for (const sx of [-0.835, 0.835]) {
    const ep = new THREE.Mesh(endplateGeo, carbonMat);
    ep.position.set(sx, 0.02, -0.02);
    ep.castShadow = true;
    wingGroup.add(ep);
  }

  const pylonGeo = buildSwanNeckPylonGeometry();
  for (const sx of [-0.32, 0.32]) {
    const pylon = new THREE.Mesh(pylonGeo, satinTrimMat);
    pylon.position.set(sx, -0.08, 0.04);
    pylon.castShadow = true;
    wingGroup.add(pylon);
  }
  chassisGroup.add(wingGroup);

  // Cockpit Interior Tub (visible through optical glass & when articulated doors swing open!)
  const cockpitGroup = new THREE.Group();
  cockpitGroup.name = "cockpit_interior";
  const floorTubGeo = buildParametricGridGeometry(8, 10, (u, v, out) => {
    const s = u * 2 - 1;
    const z = THREE.MathUtils.lerp(-0.62, 0.68, v);
    const tunnel = 0.14 * gaussian(s, 0, 0.16);
    const sill = 0.22 * Math.pow(Math.abs(s), 4);
    out.set(s * 0.72, 0.24 + tunnel + sill, z);
  }, false);
  cockpitGroup.add(new THREE.Mesh(floorTubGeo, interiorAlcantaraMat));

  // Twin Sculpted Bucket Seats (Lathe/Extrude curved shells, zero BoxGeometry)
  const seatProfile = new THREE.Shape();
  seatProfile.moveTo(-0.22, 0);
  seatProfile.quadraticCurveTo(0.08, -0.04, 0.24, 0.04);
  seatProfile.quadraticCurveTo(0.28, 0.08, 0.24, 0.1);
  seatProfile.quadraticCurveTo(0.04, 0.04, -0.16, 0.08);
  seatProfile.quadraticCurveTo(-0.34, 0.38, -0.28, 0.68);
  seatProfile.quadraticCurveTo(-0.26, 0.74, -0.32, 0.72);
  seatProfile.quadraticCurveTo(-0.42, 0.36, -0.22, 0);
  seatProfile.closePath();
  const bucketSeatGeo = new THREE.ExtrudeGeometry(seatProfile, {
    depth: 0.42,
    bevelEnabled: true,
    bevelThickness: 0.025,
    bevelSize: 0.02,
    bevelSegments: 3,
    curveSegments: 14,
  });
  bucketSeatGeo.rotateY(Math.PI * 0.5);
  bucketSeatGeo.translate(-0.21, 0, 0);
  for (const sx of [-0.34, 0.34]) {
    const seat = new THREE.Mesh(bucketSeatGeo, interiorAlcantaraMat);
    seat.position.set(sx, 0.3, -0.18);
    cockpitGroup.add(seat);
  }

  // Steering Wheel Torus + Column (Left-hand drive at +X = +0.34m)
  const steerRim = new THREE.Mesh(new THREE.TorusGeometry(0.155, 0.018, 12, 28), satinTrimMat);
  steerRim.position.set(0.34, 0.74, 0.32);
  steerRim.rotation.x = -0.34;
  cockpitGroup.add(steerRim);

  // Tubular Chromoly Roll-Cage Main Hoop behind seats
  const cageCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-0.56, 0.34, -0.54),
    new THREE.Vector3(-0.48, 1.14, -0.56),
    new THREE.Vector3(0, 1.19, -0.56),
    new THREE.Vector3(0.48, 1.14, -0.56),
    new THREE.Vector3(0.56, 0.34, -0.54),
  ]);
  cockpitGroup.add(new THREE.Mesh(new THREE.TubeGeometry(cageCurve, 28, 0.022, 10, false), satinTrimMat));

  // Front Twin-Turbo Intercooler & Plenum under articulated hood!
  const plenumCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-0.28, 0.46, 1.48),
    new THREE.Vector3(-0.18, 0.58, 1.24),
    new THREE.Vector3(0, 0.61, 1.12),
    new THREE.Vector3(0.18, 0.58, 1.24),
    new THREE.Vector3(0.28, 0.46, 1.48),
  ]);
  cockpitGroup.add(new THREE.Mesh(new THREE.TubeGeometry(plenumCurve, 24, 0.048, 12, false), alloyMat));
  const intercoolerCore = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 0.66, 20), rotorSteelMat);
  intercoolerCore.rotation.z = Math.PI * 0.5;
  intercoolerCore.position.set(0, 0.35, 1.78);
  cockpitGroup.add(intercoolerCore);
  chassisGroup.add(cockpitGroup);

  // Projector LED Headlight Blades (swept curved ribbons)
  for (const side of [-1, 1] as const) {
    const hlCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(side * 0.48, 0.47, 2.08),
      new THREE.Vector3(side * 0.64, 0.5, 1.99),
      new THREE.Vector3(side * 0.77, 0.55, 1.84),
    ]);
    const hlMesh = new THREE.Mesh(new THREE.TubeGeometry(hlCurve, 16, 0.026, 10, false), headlightMat);
    hlMesh.name = side > 0 ? "light_head_l" : "light_head_r";
    chassisGroup.add(hlMesh);
  }

  // Full-Width Sculpted Crimson LED Tail/Brake Lightbar + Corner Blades + Reverse Lamps (proud of z=-2.14 tail fascia)
  const tailBarCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-0.82, 0.705, -2.05),
    new THREE.Vector3(-0.56, 0.725, -2.142),
    new THREE.Vector3(0, 0.732, -2.156),
    new THREE.Vector3(0.56, 0.725, -2.142),
    new THREE.Vector3(0.82, 0.705, -2.05),
  ]);
  const brakeBarMesh = new THREE.Mesh(
    new THREE.TubeGeometry(tailBarCurve, 36, 0.026, 12, false),
    brakeLightMat,
  );
  brakeBarMesh.name = "light_brake";
  chassisGroup.add(brakeBarMesh);

  // Symmetric Left/Right Sculpted LED Reverse Light Blades mounted cleanly below the crimson tailbar
  for (const side of [-1, 1] as const) {
    const revCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(side * 0.45, 0.672, -2.148),
      new THREE.Vector3(side * 0.60, 0.668, -2.126),
      new THREE.Vector3(side * 0.74, 0.662, -2.082),
    ]);
    const revMesh = new THREE.Mesh(
      new THREE.TubeGeometry(revCurve, 14, 0.015, 10, false),
      reverseLightMat,
    );
    revMesh.name = side > 0 ? "light_reverse_l" : "light_reverse_r";
    chassisGroup.add(revMesh);
  }

  // Inner Satin Wheelhouse Upper Arch Liners (+Y dome above axle, open-ended so nothing hangs below fender)
  const archLinerGeo = new THREE.CylinderGeometry(
    0.385,
    0.385,
    0.3,
    24,
    1,
    true,
    0.16,
    Math.PI - 0.32,
  );
  archLinerGeo.rotateZ(Math.PI * 0.5);
  for (const axZ of [MATH_CAR_SPECS.frontAxleZ, MATH_CAR_SPECS.rearAxleZ]) {
    for (const sx of [-0.77, 0.77]) {
      const liner = new THREE.Mesh(archLinerGeo, satinTrimMat);
      liner.name = "wheel_arch_liner";
      liner.position.set(sx, 0.355, axZ);
      chassisGroup.add(liner);
    }
  }

  // Quad LatheGeometry Burnt-Titanium Exhaust Tips
  const exhaustPts = [
    new THREE.Vector2(0.038, 0),
    new THREE.Vector2(0.048, 0.02),
    new THREE.Vector2(0.048, 0.14),
    new THREE.Vector2(0.043, 0.145),
    new THREE.Vector2(0.041, 0.02),
  ];
  const exhaustTipGeo = new THREE.LatheGeometry(exhaustPts, 24);
  exhaustTipGeo.rotateX(-Math.PI * 0.5);
  for (const ex of [-0.48, -0.36, 0.36, 0.48]) {
    const tip = new THREE.Mesh(exhaustTipGeo, titaniumExhaustMat);
    tip.position.set(ex, 0.31, -2.04);
    chassisGroup.add(tip);
  }

  // Stationary 6-Piston Anodized Brake Calipers mounted on chassis hub uprights (do NOT spin with wheels!)
  const caliperShape = new THREE.Shape();
  caliperShape.absarc(0, 0, 0.202, -0.58, 0.58, false);
  caliperShape.absarc(0, 0, 0.138, 0.52, -0.52, true);
  caliperShape.closePath();
  const caliperGeo = new THREE.ExtrudeGeometry(caliperShape, {
    depth: 0.058,
    bevelEnabled: true,
    bevelThickness: 0.008,
    bevelSize: 0.006,
    bevelSegments: 2,
    curveSegments: 16,
  });
  caliperGeo.rotateY(Math.PI * 0.5);
  caliperGeo.translate(-0.029, 0, 0);

  const wheelSpots: Array<{ x: number; z: number; rearCal: boolean }> = [
    { x: MATH_CAR_SPECS.trackHalfM, z: MATH_CAR_SPECS.frontAxleZ, rearCal: false },
    { x: -MATH_CAR_SPECS.trackHalfM, z: MATH_CAR_SPECS.frontAxleZ, rearCal: false },
    { x: MATH_CAR_SPECS.trackHalfM, z: MATH_CAR_SPECS.rearAxleZ, rearCal: true },
    { x: -MATH_CAR_SPECS.trackHalfM, z: MATH_CAR_SPECS.rearAxleZ, rearCal: true },
  ];
  for (const ws of wheelSpots) {
    const cal = new THREE.Mesh(caliperGeo, caliperMat);
    cal.position.set(ws.x * 0.96, MATH_CAR_SPECS.wheelRadiusM, ws.z);
    // Mount front calipers trailing (-Z of hub) and rear calipers leading (+Z of hub) toward CoM!
    cal.rotation.x = ws.rearCal ? -Math.PI * 0.18 : Math.PI * 0.82;
    chassisGroup.add(cal);
  }

  /* ── 2. Articulated Doors ("door_fl", "door_fr") & Hood ("hood") ────────── */
  const buildDoorNode = (isLeft: boolean): THREE.Group => {
    const sign = isLeft ? 1 : -1;
    const grp = new THREE.Group();
    grp.name = isLeft ? "door_fl" : "door_fr";
    grp.position.set(sign * 0.845, 0.54, 0.6);

    const outerSkin = new THREE.Mesh(buildArticulatedDoorSkinGeometry(isLeft), paintMat);
    outerSkin.castShadow = true;
    outerSkin.receiveShadow = true;
    grp.add(outerSkin);

    const sideWindow = new THREE.Mesh(buildDoorSideWindowGeometry(isLeft), glassMat);
    sideWindow.renderOrder = 2;
    grp.add(sideWindow);

    // Sculpted Aero Wing Mirror on Swept Stalk
    const mirrorStalkCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(sign * 0.01, 0.21, -0.14),
      new THREE.Vector3(sign * 0.09, 0.25, -0.18),
      new THREE.Vector3(sign * 0.14, 0.26, -0.2),
    ]);
    grp.add(new THREE.Mesh(new THREE.TubeGeometry(mirrorStalkCurve, 10, 0.012, 8, false), carbonMat));

    const mirrorPodPts = [
      new THREE.Vector2(0.002, -0.09),
      new THREE.Vector2(0.036, -0.05),
      new THREE.Vector2(0.048, 0.02),
      new THREE.Vector2(0.044, 0.06),
      new THREE.Vector2(0.01, 0.065),
    ];
    const mirrorPodGeo = new THREE.LatheGeometry(mirrorPodPts, 18);
    mirrorPodGeo.rotateX(Math.PI * 0.5);
    const mirrorPod = new THREE.Mesh(mirrorPodGeo, paintMat);
    mirrorPod.position.set(sign * 0.15, 0.265, -0.21);
    mirrorPod.castShadow = true;
    grp.add(mirrorPod);

    scene.add(grp);
    return grp;
  };

  const doorFlObj = buildDoorNode(true);
  const doorFrObj = buildDoorNode(false);

  const hoodObj = new THREE.Group();
  hoodObj.name = "hood";
  hoodObj.position.set(...HOOD_HINGE);
  const hoodMesh = new THREE.Mesh(buildArticulatedHoodGeometry(), paintMat);
  hoodMesh.castShadow = true;
  hoodMesh.receiveShadow = true;
  hoodObj.add(hoodMesh);
  // Carbon heat-extractor louver insert in center of hood
  const hoodVentGeo = buildParametricGridGeometry(8, 6, (u, v, out) => {
    const s = u * 2 - 1;
    const z = THREE.MathUtils.lerp(1.02, 1.56, v);
    const x = s * 0.18 * (1 - 0.15 * v);
    const y = evalCarCrownCenterY(z) - 0.014;
    out.set(x - HOOD_HINGE[0], y - HOOD_HINGE[1], z - HOOD_HINGE[2]);
  }, false);
  hoodObj.add(new THREE.Mesh(hoodVentGeo, carbonMat));
  scene.add(hoodObj);

  /* ── 3. Four Precision Lathe Radial Wheels ("wheel_fl/fr/rl/rr") ────────── */
  const sharedWheels = buildSharedWheelGeometries();
  const buildWheelNode = (
    nodeName: string,
    isLeft: boolean,
    pos: [number, number, number],
  ): THREE.Group => {
    const g = new THREE.Group();
    g.name = nodeName;
    g.position.set(pos[0], pos[1], pos[2]);

    const tire = new THREE.Mesh(
      isLeft ? sharedWheels.tireGeoLeft : sharedWheels.tireGeoRight,
      tireMat,
    );
    tire.castShadow = true;
    tire.receiveShadow = true;
    g.add(tire);

    const barrel = new THREE.Mesh(
      isLeft ? sharedWheels.rimBarrelGeoLeft : sharedWheels.rimBarrelGeoRight,
      alloyMat,
    );
    barrel.castShadow = true;
    g.add(barrel);

    const spokes = new THREE.Mesh(
      isLeft ? sharedWheels.spokesGeoLeft : sharedWheels.spokesGeoRight,
      alloyMat,
    );
    spokes.castShadow = true;
    g.add(spokes);

    const rotor = new THREE.Mesh(sharedWheels.rotorGeo, rotorSteelMat);
    rotor.position.set((isLeft ? -1 : 1) * 0.018, 0, 0);
    g.add(rotor);

    const nut = new THREE.Mesh(
      isLeft ? sharedWheels.centerLockGeoLeft : sharedWheels.centerLockGeoRight,
      caliperMat,
    );
    g.add(nut);

    scene.add(g);
    return g;
  };

  const wPosFL: [number, number, number] = [
    MATH_CAR_SPECS.trackHalfM,
    MATH_CAR_SPECS.wheelRadiusM,
    MATH_CAR_SPECS.frontAxleZ,
  ];
  const wPosFR: [number, number, number] = [
    -MATH_CAR_SPECS.trackHalfM,
    MATH_CAR_SPECS.wheelRadiusM,
    MATH_CAR_SPECS.frontAxleZ,
  ];
  const wPosRL: [number, number, number] = [
    MATH_CAR_SPECS.trackHalfM,
    MATH_CAR_SPECS.wheelRadiusM,
    MATH_CAR_SPECS.rearAxleZ,
  ];
  const wPosRR: [number, number, number] = [
    -MATH_CAR_SPECS.trackHalfM,
    MATH_CAR_SPECS.wheelRadiusM,
    MATH_CAR_SPECS.rearAxleZ,
  ];

  const wheelFlObj = buildWheelNode("wheel_fl", true, wPosFL);
  const wheelFrObj = buildWheelNode("wheel_fr", false, wPosFR);
  const wheelRlObj = buildWheelNode("wheel_rl", true, wPosRL);
  const wheelRrObj = buildWheelNode("wheel_rr", false, wPosRR);

  // Enforce strict @khr3/core [1, 1, 1] unit-scale invariant across every node in bundle.scene!
  scene.updateMatrixWorld(true);
  assertSceneIdentityWorldScale(scene);

  /* ── 4. Exact @khr3/core Jacobi Principal Inertia & Rigid Bodies ────────── */
  const chassisColliders: KhrColliderSpec[] = [
    {
      shape: {
        type: "convexHull",
        vertices: buildChassisColliderVertices(),
        meshNodeName: "chassis",
      },
      localPosition: [0, 0, 0],
      localQuaternion: [0, 0, 0, 1],
      friction: 0.25,
      restitution: 0.08,
    },
  ];
  const explicitChassisCom: [number, number, number] = [0, 0.33, 0.03];
  const chassisMassSolved = resolveBodyMassFromColliders(
    chassisColliders,
    MATH_CAR_SPECS.chassisMassKg,
    explicitChassisCom,
    null,
    "chassis",
  );

  const chassisBody: KhrBodySpec = {
    nodeName: "chassis",
    isKinematic: false,
    hasExplicitMotion: true,
    hasExplicitCom: true,
    mass: MATH_CAR_SPECS.chassisMassKg,
    centerOfMass: chassisMassSolved.centerOfMass,
    inertiaDiagonal: chassisMassSolved.inertiaDiagonal,
    inertiaOrientation: chassisMassSolved.inertiaOrientation,
    localPosition: [0, 0, 0],
    localQuaternion: [0, 0, 0, 1],
    colliders: chassisColliders,
    joint: null,
    object: chassisGroup,
    role: "chassis",
  };

  const makePanelBody = (opts: {
    index: number;
    nodeName: string;
    role: string;
    object: THREE.Object3D;
    mass: number;
    hingePos: [number, number, number];
    axis: [number, number, number];
    limits: [number, number];
    colliderSize: [number, number, number];
    colliderOffset: [number, number, number];
  }): KhrBodySpec => {
    const colliders: KhrColliderSpec[] = [
      {
        shape: { type: "box", size: opts.colliderSize },
        localPosition: opts.colliderOffset,
        localQuaternion: [0, 0, 0, 1],
        friction: 0.45,
        restitution: 0.1,
        collisionGroups: ATTACHED_PANEL_INTERACTION_GROUPS,
      },
    ];
    const solved = resolveBodyMassFromColliders(
      colliders,
      opts.mass,
      null,
      null,
      opts.nodeName,
    );
    const drive: KhrJointDriveSpec = {
      type: "angular",
      mode: "acceleration",
      positionTarget: 0,
      stiffness: 480,
      damping: 38,
    };
    return {
      nodeName: opts.nodeName,
      isKinematic: false,
      hasExplicitMotion: true,
      mass: opts.mass,
      centerOfMass: solved.centerOfMass,
      inertiaDiagonal: solved.inertiaDiagonal,
      inertiaOrientation: solved.inertiaOrientation,
      localPosition: opts.hingePos,
      localQuaternion: [0, 0, 0, 1],
      colliders,
      joint: {
        index: opts.index,
        nodeName: opts.nodeName,
        connectedNodeName: "chassis",
        kind: "revolute",
        axis: opts.axis,
        limits: opts.limits,
        enableCollision: false,
        drive,
        drives: [drive],
        anchor1: opts.hingePos,
        anchor2: [0, 0, 0],
        role: opts.role,
      },
      breakaway: {
        latchImpulseNs: 720,
        breakImpulseNs: 2800,
      },
      object: opts.object,
      role: opts.role,
    };
  };

  // Right-hand rule verified:
  // door_fl (+X side, extends -Z from front hinge): R_y(theta < 0) swings -Z outward to +X!
  // door_fr (-X side, extends -Z from front hinge): R_y(theta > 0) swings -Z outward to -X!
  // hood (extends +Z from cowl hinge): R_x(theta < 0) lifts +Z upward to +Y!
  const doorFlBody = makePanelBody({
    index: 0,
    nodeName: "door_fl",
    role: "door_fl",
    object: doorFlObj,
    mass: MATH_CAR_SPECS.doorMassKg,
    hingePos: [0.845, 0.54, 0.6],
    axis: [0, 1, 0],
    limits: [-1.08, 0],
    colliderSize: [0.11, 0.52, 1.08],
    colliderOffset: [-0.02, 0.02, -0.56],
  });

  const doorFrBody = makePanelBody({
    index: 1,
    nodeName: "door_fr",
    role: "door_fr",
    object: doorFrObj,
    mass: MATH_CAR_SPECS.doorMassKg,
    hingePos: [-0.845, 0.54, 0.6],
    axis: [0, 1, 0],
    limits: [0, 1.08],
    colliderSize: [0.11, 0.52, 1.08],
    colliderOffset: [0.02, 0.02, -0.56],
  });

  const hoodBody = makePanelBody({
    index: 2,
    nodeName: "hood",
    role: "hood",
    object: hoodObj,
    mass: MATH_CAR_SPECS.hoodMassKg,
    hingePos: [...HOOD_HINGE],
    axis: [1, 0, 0],
    limits: [-0.84, 0],
    colliderSize: [0.96, 0.08, 1.12],
    colliderOffset: [0, -0.1, 0.58],
  });

  const bodies: KhrBodySpec[] = [chassisBody, doorFlBody, doorFrBody, hoodBody];

  // Mass-weighted assembly CoM in scene space
  let totalDynamicMass = 0;
  let comX = 0;
  let comY = 0;
  let comZ = 0;
  for (const b of bodies) {
    if (b.isKinematic) continue;
    totalDynamicMass += b.mass;
    comX += (b.localPosition[0] + b.centerOfMass[0]) * b.mass;
    comY += (b.localPosition[1] + b.centerOfMass[1]) * b.mass;
    comZ += (b.localPosition[2] + b.centerOfMass[2]) * b.mass;
  }
  const assemblyCom: [number, number, number] = [
    comX / totalDynamicMass,
    comY / totalDynamicMass,
    comZ / totalDynamicMass,
  ];

  // 4 AWD OMI/Ecctrl Wheel Tags with 38/62 rear-biased torque split & Pacejka Hermite LUTs
  const makeWheelTag = (
    nodeName: string,
    object: THREE.Object3D,
    position: [number, number, number],
    isFront: boolean,
  ): EcctrlWheelTag => ({
    nodeName,
    object,
    position,
    quaternion: [0, 0, 0, 1],
    radius: MATH_CAR_SPECS.wheelRadiusM,
    width: MATH_CAR_SPECS.wheelWidthM,
    steer: isFront,
    drive: true,
    brake: true,
    travel: MATH_CAR_SPECS.suspensionTravelM,
    sag: MATH_CAR_SPECS.suspensionSagM,
    maxSteeringAngle: MATH_CAR_TUNE.maxSteerAngle,
    driveTorqueWeight: isFront ? 0.76 : 1.24, // 38% front / 62% rear AWD torque vectoring
    tireGripFactor: isFront ? 1.98 : 2.12,
    latFrictionEllipseScale: 1.08,
    rollingResistanceCoef: 0.0055,
    lngSlipRatioCurveData: PACEJKA_LNG_SLIP_CURVE,
    latSlipRatioCurveData: PACEJKA_LAT_SLIP_CURVE,
  });

  const wheels: EcctrlWheelTag[] = [
    makeWheelTag("wheel_fl", wheelFlObj, wPosFL, true),
    makeWheelTag("wheel_fr", wheelFrObj, wPosFR, true),
    makeWheelTag("wheel_rl", wheelRlObj, wPosRL, false),
    makeWheelTag("wheel_rr", wheelRrObj, wPosRR, false),
  ];

  _cachedCarTemplate = {
    scene,
    bodies,
    wheels,
    propellers: [],
    sockets: {
      driver_seat: [0.34, 0.56, -0.14],
      passenger_seat: [-0.34, 0.56, -0.14],
      exit_left: [1.45, 0.45, 0.05],
    },
    socketPoses: {
      driver_seat: { name: "driver_seat", position: [0.34, 0.56, -0.14], quaternion: [0, 0, 0, 1], parentPartName: "chassis" },
      passenger_seat: { name: "passenger_seat", position: [-0.34, 0.56, -0.14], quaternion: [0, 0, 0, 1], parentPartName: "chassis" },
      exit_left: { name: "exit_left", position: [1.45, 0.45, 0.05], quaternion: [0, 0, 0, 1], parentPartName: "chassis" },
    },
    totalDynamicMass,
    centerOfMass: assemblyCom,
    tune: MATH_CAR_TUNE,
  };

  return _cachedCarTemplate;
}

export interface MathCarInstance {
  bundle: KhrAssetBundle;
  brakeMat: THREE.MeshStandardMaterial | null;
  reverseMat: THREE.MeshStandardMaterial | null;
  dispose: () => void;
}

/** Acquires a mountable clone of the KHR-GT380 bundle with per-instance brake/reverse light materials */
export function acquireMathCarInstance(): MathCarInstance {
  const template = createMathCarTemplateBundle();
  const bundle = cloneKhrBundle(template);

  let brakeMat: THREE.MeshStandardMaterial | null = null;
  let reverseMat: THREE.MeshStandardMaterial | null = null;

  const brakeObj = bundle.scene.getObjectByName("light_brake") as THREE.Mesh | undefined;
  if (brakeObj && brakeObj.material instanceof THREE.MeshStandardMaterial) {
    brakeMat = brakeObj.material.clone();
    brakeObj.material = brakeMat;
  }

  const revObjL = bundle.scene.getObjectByName("light_reverse_l") as THREE.Mesh | undefined;
  const revObjR = bundle.scene.getObjectByName("light_reverse_r") as THREE.Mesh | undefined;
  if (revObjL && revObjL.material instanceof THREE.MeshStandardMaterial) {
    reverseMat = revObjL.material.clone();
    revObjL.material = reverseMat;
    if (revObjR) revObjR.material = reverseMat;
  }

  return {
    bundle,
    brakeMat,
    reverseMat,
    dispose: () => {
      brakeMat?.dispose();
      reverseMat?.dispose();
      disposeKhrBundle(bundle);
    },
  };
}

/* ═══════════════════════════════════════════════════════════════════════════
 * Parametric C1 Lofted Deep-V Offshore Speedboat (Zero BoxGeometry / FlatShading)
 * ═══════════════════════════════════════════════════════════════════════════ */

export function buildParametricSpeedboatGroup(): {
  group: THREE.Group;
  dispose: () => void;
} {
  const group = new THREE.Group();
  const disposables: Array<{ dispose: () => void }> = [];

  const teakTex = createTeakPlankTexture();
  disposables.push(teakTex);

  const hullGelcoatMat = new THREE.MeshPhysicalMaterial({
    color: "#f8fafc",
    metalness: 0.14,
    roughness: 0.18,
    clearcoat: 1.0,
    clearcoatRoughness: 0.06,
    side: THREE.DoubleSide,
  });
  const stripeMat = new THREE.MeshPhysicalMaterial({
    color: "#0284c7",
    metalness: 0.55,
    roughness: 0.24,
    clearcoat: 0.9,
    side: THREE.DoubleSide,
  });
  const teakMat = new THREE.MeshStandardMaterial({
    color: "#ffffff",
    map: teakTex,
    roughness: 0.68,
    metalness: 0.05,
  });
  const acrylicMat = new THREE.MeshPhysicalMaterial({
    color: "#0b192c",
    metalness: 0.15,
    roughness: 0.06,
    clearcoat: 1.0,
    transparent: true,
    opacity: 0.76,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const stainlessMat = new THREE.MeshStandardMaterial({
    color: "#e2e8f0",
    metalness: 0.92,
    roughness: 0.18,
  });
  const cowlingMat = new THREE.MeshPhysicalMaterial({
    color: "#0f172a",
    metalness: 0.65,
    roughness: 0.22,
    clearcoat: 0.95,
  });
  disposables.push(hullGelcoatMat, stripeMat, teakMat, acrylicMat, stainlessMat, cowlingMat);

  // 1. Station-rib lofted 22-deg deadrise Deep-V offshore hull (z in [-2.28, +2.68])
  const hullGeo = buildParametricGridGeometry(36, 40, (u, v, out) => {
    const z = THREE.MathUtils.lerp(-2.28, 2.68, v);
    const s = u * 2 - 1; // [-1, 1] keel=0 -> chine -> sheer gunwale
    const side = s >= 0 ? 1 : -1;
    const a = Math.abs(s);

    const { halfBeam, keelY, sheerY, chineY } = sampleSpeedboatHullSection(z);

    let xAbs = 0;
    let y = keelY;
    if (a < 0.56) {
      // Deep-V deadrise bottom with lifting strake step
      const t = a / 0.56;
      xAbs = halfBeam * 0.88 * t;
      const strakeStep = -0.022 * smoothstep(0.45, 0.55, t);
      y = THREE.MathUtils.lerp(keelY, chineY, Math.pow(t, 0.92)) + strakeStep;
    } else {
      // Flared Carolina topsides from chine to gunwale sheer
      const t = (a - 0.56) / 0.44;
      xAbs = THREE.MathUtils.lerp(halfBeam * 0.88, halfBeam, Math.pow(t, 0.7));
      y = THREE.MathUtils.lerp(chineY, sheerY, t);
    }
    out.set(side * xAbs, y, z);
  }, true);
  disposables.push(hullGeo);
  const hullMesh = new THREE.Mesh(hullGeo, hullGelcoatMat);
  hullMesh.castShadow = true;
  hullMesh.receiveShadow = true;
  group.add(hullMesh);

  // 2. Foredeck + Gunwale Coaming + Recessed Teak Cockpit Sole
  const foredeckGeo = buildParametricGridGeometry(20, 18, (u, v, out) => {
    const z = THREE.MathUtils.lerp(0.62, 2.66, v);
    const s = u * 2 - 1;
    const bowTaper = Math.pow(clamp((2.68 - z) / 2.25, 0, 1), 0.72);
    const halfBeam = 1.03 * bowTaper;
    const sheerY = 0.36 + 0.24 * smoothstep(0.2, 2.68, z);
    const crown = 0.085 * (1 - s * s) * Math.sin(v * Math.PI * 0.85);
    out.set(s * halfBeam, sheerY + crown, z);
  }, false);
  disposables.push(foredeckGeo);
  group.add(new THREE.Mesh(foredeckGeo, hullGelcoatMat));

  // Ocean-blue hull accent band along topsides
  const stripeGeo = buildParametricGridGeometry(2, 32, (u, v, out) => {
    const z = THREE.MathUtils.lerp(-2.26, 2.45, v);
    const bowTaper = Math.pow(clamp((2.68 - z) / 2.25, 0, 1), 0.72);
    const sternTaper = z < -1.2 ? 1 - 0.08 * ((-1.2 - z) / 1.08) : 1;
    const halfBeam = 1.045 * bowTaper * sternTaper;
    const sheerY = 0.36 + 0.24 * smoothstep(0.2, 2.68, z);
    out.set(halfBeam * 0.96, sheerY - 0.06 - u * 0.12, z);
  }, true);
  const stripeGeoR = stripeGeo.clone();
  stripeGeoR.scale(-1, 1, 1); // Wait: keep Object3D scale = 1, bake mirror into BufferGeometry!
  // Recompute normals after mirroring BufferGeometry vertices
  const idxArr = stripeGeoR.index!;
  for (let i = 0; i < idxArr.count; i += 3) {
    const b = idxArr.getX(i + 1);
    const c = idxArr.getX(i + 2);
    idxArr.setX(i + 1, c);
    idxArr.setX(i + 2, b);
  }
  stripeGeoR.computeVertexNormals();
  disposables.push(stripeGeo, stripeGeoR);
  group.add(new THREE.Mesh(stripeGeo, stripeMat));
  group.add(new THREE.Mesh(stripeGeoR, stripeMat));

  // Recessed Teak Cockpit Sole + Closed Stern Transom Bulkhead + Offshore Bolster Seats
  const soleGeo = buildParametricGridGeometry(12, 16, (u, v, out) => {
    const s = u * 2 - 1;
    const z = THREE.MathUtils.lerp(-2.26, 0.64, v);
    out.set(s * 0.86, 0.14, z);
  }, false);
  disposables.push(soleGeo);
  const soleMesh = new THREE.Mesh(soleGeo, teakMat);
  soleMesh.receiveShadow = true;
  group.add(soleMesh);

  // Closed Stern Transom Cap at z = -2.28 matching Deep-V deadrise & gunwales
  const transomGeo = buildParametricGridGeometry(18, 6, (u, v, out) => {
    const s = u * 2 - 1;
    const side = s >= 0 ? 1 : -1;
    const a = Math.abs(s);
    const halfBeam = 1.04 * (1 - 0.08);
    const keelY = -0.44;
    const sheerY = 0.36;
    const chineY = THREE.MathUtils.lerp(keelY, sheerY, 0.44);
    let xAbs = 0;
    let botY = keelY;
    if (a < 0.56) {
      const t = a / 0.56;
      xAbs = halfBeam * 0.88 * t;
      botY = THREE.MathUtils.lerp(keelY, chineY, Math.pow(t, 0.92));
    } else {
      const t = (a - 0.56) / 0.44;
      xAbs = THREE.MathUtils.lerp(halfBeam * 0.88, halfBeam, Math.pow(t, 0.7));
      botY = THREE.MathUtils.lerp(chineY, sheerY, t);
    }
    const y = THREE.MathUtils.lerp(botY, sheerY, v);
    out.set(side * xAbs, y, -2.28);
  }, true);
  disposables.push(transomGeo);
  group.add(new THREE.Mesh(transomGeo, hullGelcoatMat));

  // Twin Offshore Helm Bolster Seats
  const marineSeatGeo = new THREE.CapsuleGeometry(0.19, 0.34, 8, 16);
  disposables.push(marineSeatGeo);
  for (const sx of [-0.42, 0.42]) {
    const seat = new THREE.Mesh(marineSeatGeo, cowlingMat);
    seat.position.set(sx, 0.42, -0.25);
    group.add(seat);
  }

  // 3. Swept Wrap-Around Curved Acrylic Windscreen
  const screenGeo = buildParametricGridGeometry(22, 8, (u, v, out) => {
    const s = u * 2 - 1;
    const wrapZ = 0.66 - 0.68 * Math.pow(Math.abs(s), 1.85);
    const z = wrapZ - v * 0.28 * (1 - 0.45 * Math.abs(s));
    const x = s * THREE.MathUtils.lerp(0.88, 0.78, v);
    const y = THREE.MathUtils.lerp(0.39, 0.78 - 0.14 * s * s, v);
    out.set(x, y, z);
  });
  disposables.push(screenGeo);
  const screenMesh = new THREE.Mesh(screenGeo, acrylicMat);
  screenMesh.renderOrder = 2;
  group.add(screenMesh);

  // 4. Swept Stainless Tubular Radar Arch (TubeGeometry)
  const archCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-0.92, 0.36, -0.95),
    new THREE.Vector3(-0.84, 1.12, -1.18),
    new THREE.Vector3(0, 1.18, -1.24),
    new THREE.Vector3(0.84, 1.12, -1.18),
    new THREE.Vector3(0.92, 0.36, -0.95),
  ]);
  const archGeo = new THREE.TubeGeometry(archCurve, 32, 0.036, 12, false);
  disposables.push(archGeo);
  group.add(new THREE.Mesh(archGeo, stainlessMat));

  // 5. Sculpted Outboard V8 Cowling + Submerged Torpedo Gearcase
  const cowlPts = [
    new THREE.Vector2(0.01, -0.34),
    new THREE.Vector2(0.18, -0.28),
    new THREE.Vector2(0.24, 0.08),
    new THREE.Vector2(0.21, 0.34),
    new THREE.Vector2(0.02, 0.38),
  ];
  const cowlGeo = new THREE.LatheGeometry(cowlPts, 24);
  cowlGeo.scale(0.88, 1, 1.28);
  cowlGeo.computeVertexNormals();
  const torpedoGeo = new THREE.LatheGeometry(
    [
      new THREE.Vector2(0.005, -0.24),
      new THREE.Vector2(0.068, -0.06),
      new THREE.Vector2(0.072, 0.14),
      new THREE.Vector2(0.01, 0.22),
    ],
    18,
  );
  torpedoGeo.rotateX(Math.PI * 0.5);
  disposables.push(cowlGeo, torpedoGeo);

  const outboard = new THREE.Mesh(cowlGeo, cowlingMat);
  outboard.position.set(0, 0.42, -2.44);
  outboard.castShadow = true;
  group.add(outboard);

  const torpedo = new THREE.Mesh(torpedoGeo, stainlessMat);
  torpedo.position.set(0, -0.24, -2.46);
  group.add(torpedo);

  return {
    group,
    dispose: () => {
      for (const d of disposables) d.dispose();
    },
  };
}

/* ═══════════════════════════════════════════════════════════════════════════
 * Smooth Articulated Explorer Suit (Zero BoxGeometry / Zero FlatShading)
 * ═══════════════════════════════════════════════════════════════════════════ */

export function buildExplorerSuitGroup(suitColor: string): {
  group: THREE.Group;
  dispose: () => void;
} {
  const group = new THREE.Group();
  group.position.set(0, -0.55, 0);
  const disposables: Array<{ dispose: () => void }> = [];

  const suitMat = new THREE.MeshPhysicalMaterial({
    color: suitColor,
    roughness: 0.42,
    metalness: 0.22,
    clearcoat: 0.35,
  });
  const armorMat = new THREE.MeshStandardMaterial({
    color: "#334155",
    roughness: 0.34,
    metalness: 0.62,
  });
  const helmetMat = new THREE.MeshPhysicalMaterial({
    color: "#f8fafc",
    roughness: 0.18,
    metalness: 0.25,
    clearcoat: 1.0,
    clearcoatRoughness: 0.05,
  });
  const visorMat = new THREE.MeshPhysicalMaterial({
    color: "#0c1929",
    roughness: 0.06,
    metalness: 0.88,
    clearcoat: 1.0,
  });
  disposables.push(suitMat, armorMat, helmetMat, visorMat);

  // Contoured torso Lathe
  const torsoPts = [
    new THREE.Vector2(0.02, 0.34),
    new THREE.Vector2(0.21, 0.4),
    new THREE.Vector2(0.24, 0.66),
    new THREE.Vector2(0.27, 0.94),
    new THREE.Vector2(0.16, 1.06),
    new THREE.Vector2(0.02, 1.08),
  ];
  const torsoGeo = new THREE.LatheGeometry(torsoPts, 24);
  torsoGeo.scale(1.06, 1, 0.82);
  torsoGeo.computeVertexNormals();
  disposables.push(torsoGeo);
  const torso = new THREE.Mesh(torsoGeo, suitMat);
  torso.castShadow = true;
  group.add(torso);

  // Smooth Helmet + Curved Wrap Visor
  const headGeo = new THREE.SphereGeometry(0.215, 28, 22);
  const visorGeo = new THREE.SphereGeometry(
    0.222,
    24,
    16,
    -Math.PI * 0.36,
    Math.PI * 0.72,
    Math.PI * 0.28,
    Math.PI * 0.36,
  );
  visorGeo.rotateY(Math.PI * 0.5);
  disposables.push(headGeo, visorGeo);

  const helmet = new THREE.Mesh(headGeo, helmetMat);
  helmet.position.set(0, 1.25, 0);
  helmet.castShadow = true;
  group.add(helmet);

  const visor = new THREE.Mesh(visorGeo, visorMat);
  visor.position.set(0, 1.25, 0.01);
  group.add(visor);

  // Twin Cylindrical Jetpack Thrusters
  const packCylGeo = new THREE.CapsuleGeometry(0.075, 0.26, 10, 18);
  disposables.push(packCylGeo);
  for (const sx of [-0.095, 0.095]) {
    const pod = new THREE.Mesh(packCylGeo, armorMat);
    pod.position.set(sx, 0.8, -0.22);
    pod.castShadow = true;
    group.add(pod);
  }

  // Articulated Legs & Contoured Boots
  const legGeo = new THREE.CapsuleGeometry(0.078, 0.24, 10, 16);
  const bootGeo = new THREE.CapsuleGeometry(0.082, 0.11, 10, 16);
  bootGeo.rotateX(Math.PI * 0.5);
  disposables.push(legGeo, bootGeo);
  for (const sx of [-0.115, 0.115]) {
    const leg = new THREE.Mesh(legGeo, suitMat);
    leg.position.set(sx, 0.24, 0);
    leg.castShadow = true;
    group.add(leg);

    const boot = new THREE.Mesh(bootGeo, armorMat);
    boot.position.set(sx, 0.085, 0.045);
    boot.castShadow = true;
    group.add(boot);
  }

  return {
    group,
    dispose: () => {
      for (const d of disposables) d.dispose();
    },
  };
}
