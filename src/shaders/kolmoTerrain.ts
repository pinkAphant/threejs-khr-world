import * as THREE from "three";
import { WATER_LEVEL, LAKE_WATER_LEVEL, OASIS_WATER_LEVEL } from "../core/kolmogorov";

export const SUN_DIRECTION = new THREE.Vector3(-0.66, 0.56, 0.5).normalize();

/**
 * Deterministic fast hash in [0, 1) for crisp procedural 2D canvas textures.
 */
function texHash(x: number, y: number): number {
  let h = (Math.imul(x, 374761393) ^ Math.imul(y, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/**
 * 1024x1024 High-Definition 2-Lane Asphalt Highway + Compacted Gravel Shoulder Bevel Texture.
 * UV X layout matches `buildRoadRibbonGeometry` 5-vertex cross-section:
 * - [0.000 .. 0.115] & [0.885 .. 1.000]: Compacted crushed-stone gravel shoulder skirt
 * - [0.115 .. 0.885]: Crowned asphalt carriageway, reflectorized fog lines, & MUTCD dashed centerline
 */
export function createRoadTexture(maxAnisotropy = 16, markings = true): THREE.CanvasTexture {
  const S = 1024;
  const c = document.createElement("canvas");
  c.width = S;
  c.height = S;
  const ctx = c.getContext("2d")!;
  const img = ctx.createImageData(S, S);
  const data = img.data;

  const asphaltLeft = Math.floor(S * 0.115);
  const asphaltRight = Math.floor(S * 0.885);

  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const idx = (y * S + x) * 4;
      const g1 = texHash(x, y);
      const g2 = texHash(x >> 1, y >> 1);
      const g4 = texHash(x >> 2, y >> 2);

      if (x < asphaltLeft || x > asphaltRight) {
        // Crushed aggregate gravel shoulder transitioning from asphalt edge to earth
        const edgeT =
          x < asphaltLeft
            ? 1 - x / asphaltLeft
            : (x - asphaltRight) / (S - 1 - asphaltRight);
        const pebble = (g1 * 0.55 + g2 * 0.3 + g4 * 0.15 - 0.5) * 48;
        const baseR = 112 + edgeT * 38 + pebble;
        const baseG = 104 + edgeT * 32 + pebble * 0.95;
        const baseB = 92 + edgeT * 20 + pebble * 0.85;
        data[idx] = Math.max(0, Math.min(255, baseR));
        data[idx + 1] = Math.max(0, Math.min(255, baseG));
        data[idx + 2] = Math.max(0, Math.min(255, baseB));
        data[idx + 3] = 255;
      } else {
        // Hot-mix basaltic asphalt with subtle dual wheel-track polish
        const uRoad = (x - asphaltLeft) / (asphaltRight - asphaltLeft);
        const laneWear =
          Math.exp(-Math.pow((uRoad - 0.27) / 0.09, 2)) +
          Math.exp(-Math.pow((uRoad - 0.73) / 0.09, 2));
        const aggregate = (g1 * 0.62 + g2 * 0.28 + g4 * 0.1 - 0.5) * 28;
        const base = 42 + laneWear * 7 + aggregate;
        const specFlecks = g1 > 0.985 ? 28 : 0;
        data[idx] = Math.max(0, Math.min(255, base + specFlecks));
        data[idx + 1] = Math.max(0, Math.min(255, base + 2 + specFlecks));
        data[idx + 2] = Math.max(0, Math.min(255, base + 6 + specFlecks));
        data[idx + 3] = 255;
      }
    }
  }
  ctx.putImageData(img, 0, 0);

  // Subtle asphalt edge seal line
  ctx.fillStyle = "rgba(20, 23, 28, 0.75)";
  ctx.fillRect(asphaltLeft - 3, 0, 6, S);
  ctx.fillRect(asphaltRight - 3, 0, 6, S);

  if (markings) {
    // Crisp reflectorized white shoulder fog lines
    ctx.fillStyle = "#e8eef5";
    ctx.fillRect(asphaltLeft + 24, 0, 16, S);
    ctx.fillRect(asphaltRight - 40, 0, 16, S);

    // Crisp highway double/dashed amber-yellow centerline
    ctx.fillStyle = "#f59e0b";
    for (let y = 28; y < S; y += 256) {
      ctx.fillRect(S / 2 - 8, y, 16, 148);
    }
  }

  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  tex.needsUpdate = true;
  return tex;
}

/**
 * 1024x1024 High-Definition FIA Motorsport Racetrack Asphalt + Serrated Kerbs + Runoff Skirt.
 */
export function createRacetrackTexture(maxAnisotropy = 16): THREE.CanvasTexture {
  const S = 1024;
  const c = document.createElement("canvas");
  c.width = S;
  c.height = S;
  const ctx = c.getContext("2d")!;
  const img = ctx.createImageData(S, S);
  const data = img.data;

  const kerbLeft = Math.floor(S * 0.085);
  const kerbRight = Math.floor(S * 0.915);

  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const idx = (y * S + x) * 4;
      const g1 = texHash(x, y);
      const g2 = texHash(x >> 1, y >> 1);
      if (x < kerbLeft || x > kerbRight) {
        // FIA green/gravel runoff verge
        const grain = (g1 * 0.6 + g2 * 0.4 - 0.5) * 32;
        data[idx] = Math.max(0, Math.min(255, 54 + grain));
        data[idx + 1] = Math.max(0, Math.min(255, 88 + grain));
        data[idx + 2] = Math.max(0, Math.min(255, 52 + grain));
        data[idx + 3] = 255;
      } else {
        const u = (x - kerbLeft) / (kerbRight - kerbLeft);
        const rubberGroove = Math.exp(-Math.pow((u - 0.5) / 0.24, 2));
        const agg = (g1 * 0.65 + g2 * 0.35 - 0.5) * 24;
        const base = 44 - rubberGroove * 11 + agg;
        data[idx] = Math.max(0, Math.min(255, base));
        data[idx + 1] = Math.max(0, Math.min(255, base + 2));
        data[idx + 2] = Math.max(0, Math.min(255, base + 6));
        data[idx + 3] = 255;
      }
    }
  }
  ctx.putImageData(img, 0, 0);

  // Serrated Red/White FIA Kerbs with shadow bevels
  const kerbW = 58;
  for (let y = 0; y < S; y += 64) {
    const isRed = ((y / 64) | 0) % 2 === 0;
    ctx.fillStyle = isRed ? "#dc2626" : "#f1f5f9";
    ctx.fillRect(kerbLeft, y, kerbW, 60);
    ctx.fillRect(kerbRight - kerbW, y, kerbW, 60);
    ctx.fillStyle = "rgba(15, 23, 42, 0.35)";
    ctx.fillRect(kerbLeft, y + 60, kerbW, 4);
    ctx.fillRect(kerbRight - kerbW, y + 60, kerbW, 4);
  }

  // Crisp White Track Limit Lines
  ctx.fillStyle = "#f8fafc";
  ctx.fillRect(kerbLeft + kerbW + 8, 0, 12, S);
  ctx.fillRect(kerbRight - kerbW - 20, 0, 12, S);

  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  tex.needsUpdate = true;
  return tex;
}

/**
 * 512x512 High-Definition Architectural C12 Cladding & Mullion Glazing Texture (`SRGBColorSpace`).
 * UV [0..1]x[0..1] maps cleanly across a 3.0m x 3.0m cyclotomic C12 facade bay.
 */
export function createC12FacadeTexture(maxAnisotropy = 16): THREE.CanvasTexture {
  const S = 512;
  const c = document.createElement("canvas");
  c.width = S;
  c.height = S;
  const ctx = c.getContext("2d")!;
  const img = ctx.createImageData(S, S);
  const data = img.data;

  // Fine honed limestone / architectural precast concrete grain
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const idx = (y * S + x) * 4;
      const g1 = texHash(x, y);
      const g2 = texHash(x >> 2, y >> 2);
      const grain = (g1 * 0.55 + g2 * 0.45 - 0.5) * 18;
      // Subtle horizontal formwork / ashlar courses
      const courseJoint = y % 64 < 2 || x % 128 < 2 ? -14 : 0;
      const spandrelBand = y < 44 || y > S - 36 ? -10 : 0;
      const v = 228 + grain + courseJoint + spandrelBand;
      data[idx] = Math.max(0, Math.min(255, v + 2));
      data[idx + 1] = Math.max(0, Math.min(255, v));
      data[idx + 2] = Math.max(0, Math.min(255, v - 4));
      data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  // Subtle cornice shadow at top of storey module
  const topGrad = ctx.createLinearGradient(0, 0, 0, 56);
  topGrad.addColorStop(0, "rgba(15, 23, 42, 0.32)");
  topGrad.addColorStop(1, "rgba(15, 23, 42, 0.0)");
  ctx.fillStyle = topGrad;
  ctx.fillRect(0, 0, S, 56);

  // Twin recessed architectural casement windows with dark bronze-anodized mullions & sky reflection
  const winY = 108;
  const winH = 252;
  const panes = [
    { x: 66, w: 164 },
    { x: 282, w: 164 },
  ];

  for (const p of panes) {
    // Deep recessed stone reveal shadow
    ctx.fillStyle = "#475569";
    ctx.fillRect(p.x - 8, winY - 8, p.w + 16, winH + 16);

    // Anodized architectural frame
    ctx.fillStyle = "#1e293b";
    ctx.fillRect(p.x, winY, p.w, winH);

    // Low-E insulated architectural glass with sky/horizon reflection gradient
    const glassGrad = ctx.createLinearGradient(p.x, winY, p.x + p.w * 0.35, winY + winH);
    glassGrad.addColorStop(0, "#1e3a5f");
    glassGrad.addColorStop(0.42, "#3b6b9c");
    glassGrad.addColorStop(0.78, "#233952");
    glassGrad.addColorStop(1, "#162436");
    ctx.fillStyle = glassGrad;
    ctx.fillRect(p.x + 10, winY + 10, p.w - 20, winH - 20);

    // Crisp transom & vertical mullion bar
    ctx.fillStyle = "#1e293b";
    ctx.fillRect(p.x + p.w * 0.5 - 4, winY + 8, 8, winH - 16);
    ctx.fillRect(p.x + 8, winY + 76, p.w - 16, 7);

    // Projected stone window sill + drop shadow
    ctx.fillStyle = "#cbd5e1";
    ctx.fillRect(p.x - 12, winY + winH + 4, p.w + 24, 12);
    ctx.fillStyle = "rgba(15, 23, 42, 0.28)";
    ctx.fillRect(p.x - 10, winY + winH + 16, p.w + 20, 8);
  }

  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  tex.needsUpdate = true;
  return tex;
}

/**
 * 512x512 High-Definition Architectural Plaza Paver & Sidewalk Texture (`SRGBColorSpace`) for C12 `Street` & `Roof`.
 */
export function createC12PaverTexture(maxAnisotropy = 16): THREE.CanvasTexture {
  const S = 512;
  const c = document.createElement("canvas");
  c.width = S;
  c.height = S;
  const ctx = c.getContext("2d")!;
  const img = ctx.createImageData(S, S);
  const data = img.data;

  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const idx = (y * S + x) * 4;
      const cellX = (x / 64) | 0;
      const cellY = (y / 64) | 0;
      const tileTone = (texHash(cellX, cellY) - 0.5) * 16;
      const grain = (texHash(x, y) - 0.5) * 20;
      const joint = x % 64 < 3 || y % 64 < 3 ? -32 : 0;
      const border = x < 14 || x > S - 15 || y < 14 || y > S - 15 ? 14 : 0;
      const base = 168 + tileTone + grain + joint + border;
      data[idx] = Math.max(0, Math.min(255, base + 3));
      data[idx + 1] = Math.max(0, Math.min(255, base + 1));
      data[idx + 2] = Math.max(0, Math.min(255, base - 3));
      data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  tex.needsUpdate = true;
  return tex;
}

const GLSL_QUINTIC_NOISE_DERIV = /* glsl */ `
  vec2 hash2(vec2 p) {
    p = vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)));
    return -1.0 + 2.0 * fract(sin(p) * 43758.5453123);
  }

  // Quintic C2 2D Gradient Noise returning vec3(value, d/dx, d/dz)
  vec3 noised2(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);

    vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    vec2 du = 30.0 * f * f * (f * (f - 2.0) + 1.0);

    vec2 ga = hash2(i + vec2(0.0, 0.0));
    vec2 gb = hash2(i + vec2(1.0, 0.0));
    vec2 gc = hash2(i + vec2(0.0, 1.0));
    vec2 gd = hash2(i + vec2(1.0, 1.0));

    float va = dot(ga, f - vec2(0.0, 0.0));
    float vb = dot(gb, f - vec2(1.0, 0.0));
    float vc = dot(gc, f - vec2(0.0, 1.0));
    float vd = dot(gd, f - vec2(1.0, 1.0));

    return vec3(
      va + u.x * (vb - va) + u.y * (vc - va) + u.x * u.y * (va - vb - vc + vd),
      ga + u.x * (gb - ga) + u.y * (gc - ga) + u.x * u.y * (ga - gb - gc + gd) +
        du * (u.yx * (va - vb - vc + vd) + vec2(vb, vc) - va)
    );
  }

  const mat2 OCT_ROT = mat2(0.8, -0.6, 0.6, 0.8);
  const mat2 OCT_ROT_T = mat2(0.8, 0.6, -0.6, 0.8);

  // 4-Octave Rotated Analytical Derivative fBM with IQ Pseudo-Erosion
  vec3 fbmd4(vec2 x) {
    float v = 0.0;
    vec2 d = vec2(0.0);
    float a = 0.5;
    mat2 m = mat2(1.0, 0.0, 0.0, 1.0);
    for (int i = 0; i < 4; i++) {
      vec3 n = noised2(x);
      vec2 wd = m * n.yz;
      d += wd * a;
      float er = 1.0 / (1.0 + 0.42 * dot(d, d));
      v += a * n.x * er;
      a *= 0.5;
      x = OCT_ROT * x * 2.03;
      m = 2.03 * m * OCT_ROT_T;
    }
    return vec3(v, d);
  }
`;

/**
 * High-Resolution Nyquist-Filtered Analytical Geological Terrain Shader:
 * - Screen-space derivative (`fwidth`) Nyquist band-limiting keeps rock, gravel, sand ripples,
 *   and alpine ridges razor-sharp at ALL camera distances with zero vaseline blur!
 * - Zero black blurry `vRoad` trench stains: road shoulders blend cleanly into natural compacted aggregate.
 */
export function createFlatTerrainMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uSunDir: { value: SUN_DIRECTION.clone() },
      uWaterLevel: { value: WATER_LEVEL },
      uLakeLevel: { value: LAKE_WATER_LEVEL },
      uOasisLevel: { value: OASIS_WATER_LEVEL },
      uFogColor: { value: new THREE.Color("#bdd6ec") },
      uFogNear: { value: 3200.0 },
      uFogFar: { value: 11800.0 },
      uBrushPos: { value: new THREE.Vector3(0, -9999, 0) },
      uBrushRadius: { value: 24.0 },
      uBrushActive: { value: 0.0 },
      uC12GridActive: { value: 0.0 },
      uAridBlend: { value: 0.0 },
    },
    vertexShader: /* glsl */ `
      attribute float aRoad;
      attribute vec4 aBiome;

      varying vec3 vWorldPos;
      varying vec3 vNormal;
      varying float vRoad;
      varying vec4 vBiome;

      void main() {
        vRoad = aRoad;
        vBiome = aBiome;
        vNormal = normalize(mat3(modelMatrix) * normal);
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSunDir;
      uniform float uWaterLevel;
      uniform float uLakeLevel;
      uniform float uOasisLevel;
      uniform vec3 uFogColor;
      uniform float uFogNear;
      uniform float uFogFar;
      uniform vec3 uBrushPos;
      uniform float uBrushRadius;
      uniform float uBrushActive;
      uniform float uC12GridActive;
      uniform float uAridBlend;

      varying vec3 vWorldPos;
      varying vec3 vNormal;
      varying float vRoad;
      varying vec4 vBiome;

      ${GLSL_QUINTIC_NOISE_DERIV}

      void main() {
        vec3 macroN = normalize(vNormal);
        float camDist = length(cameraPosition - vWorldPos);

        float desertW = clamp(vBiome.x, 0.0, 1.0);
        float oasisW = clamp(vBiome.y, 0.0, 1.0);
        float lakeW = clamp(vBiome.z, 0.0, 1.0);
        float snowW = clamp(vBiome.w, 0.0, 1.0);

        // True Screen-Space Derivative Nyquist Band-Limiting (zero vaseline blur at mid-range, zero moire at horizon!)
        vec2 fw = fwidth(vWorldPos.xz);
        float pxSize = max(max(fw.x, fw.y), 1e-3);
        float wMeso  = 1.0 / (1.0 + pxSize * 0.055);
        float wFine  = 1.0 / (1.0 + pxSize * 0.28);
        float wGrain = 1.0 / (1.0 + pxSize * 1.35);

        vec3 nMacro = fbmd4(vWorldPos.xz * 0.011);
        vec3 nMeso  = fbmd4(vWorldPos.xz * 0.082 + 13.7);
        vec3 nFine  = fbmd4(vWorldPos.xz * 0.44 - 7.3);
        vec3 nGrain = noised2(vWorldPos.xz * 2.15 + 3.1);

        float macroSlope = 1.0 - clamp(macroN.y, 0.0, 1.0);

        // Fractured granite crags & desert canyon sandstone ledges (domain-warped, never sinusoidal zebra stripes)
        vec3 nCrag = fbmd4(vec2(
          vWorldPos.x * 0.024 + vWorldPos.z * 0.019 + nMacro.x * 1.7,
          vWorldPos.y * 0.052 + nMeso.x * 0.9
        ));
        float rockFoliation = clamp(nCrag.x * 0.85 + nFine.x * 0.38 * wFine + 0.5, 0.0, 1.0);

        // Crisp aeolian wind-blown sand ripples (Nyquist band-limited)
        float windCoord = vWorldPos.x * 0.81 + vWorldPos.z * 0.59;
        float rippleFreq = 2.6;
        float wRipple = 1.0 / (1.0 + pxSize * rippleFreq * 0.85);
        float ripplePhase = windCoord * rippleFreq + nMeso.x * 3.8 + nFine.x * 1.2;
        float sandRippleGrad = cos(ripplePhase) * rippleFreq * desertW * (1.0 - oasisW) * wRipple * 0.032;

        // Multi-octave crisp surface normal perturbation
        float cliffAmp = smoothstep(0.16, 0.50, macroSlope);
        vec2 detailGrad =
          nMacro.yz * (0.14 + cliffAmp * 0.28) +
          nMeso.yz  * (0.15 + cliffAmp * 0.28) * wMeso +
          nCrag.yz  * cliffAmp * 0.24 * wMeso +
          nFine.yz  * (0.11 + cliffAmp * 0.16) * wFine +
          nGrain.yz * 0.075 * wGrain +
          vec2(0.81, 0.59) * sandRippleGrad;

        vec3 N = normalize(vec3(
          macroN.x - detailGrad.x,
          macroN.y,
          macroN.z - detailGrad.y
        ));

        float h = vWorldPos.y;
        float relOcean = h - uWaterLevel;
        float slope = 1.0 - clamp(N.y, 0.0, 1.0);
        float microTex = (nFine.x * 0.65 * wFine + nGrain.x * 0.35 * wGrain);

        // ── Rich Natural Geological & Botanical Palettes ──
        vec3 coralShoalSand = vec3(0.76, 0.69, 0.52);
        vec3 coastalBeachSand = mix(vec3(0.84, 0.77, 0.60), vec3(0.76, 0.68, 0.51), clamp(nMeso.x * 0.5 + microTex * 0.25 + 0.5, 0.0, 1.0));

        // Crisp multi-tone island meadows, sun-kissed ridge grass, & sub-alpine heath
        float lushVar = clamp(nMacro.x * 0.52 + nMeso.x * 0.34 + microTex * 0.24 + 0.5, 0.0, 1.0);
        float ridgeDry = smoothstep(0.08, 0.26, macroSlope) * clamp(nMacro.x + 0.35, 0.0, 1.0);
        vec3 coastalMeadow = mix(vec3(0.16, 0.36, 0.15), vec3(0.32, 0.49, 0.20), lushVar);
        coastalMeadow = mix(coastalMeadow, vec3(0.43, 0.48, 0.24), ridgeDry * 0.55);
        vec3 highlandMeadow = mix(vec3(0.22, 0.39, 0.18), vec3(0.41, 0.46, 0.24), lushVar);
        vec3 alpineTundra = mix(vec3(0.33, 0.36, 0.25), vec3(0.46, 0.43, 0.32), lushVar);

        // Island Sahara/Namib golden erg vs Highway Mojave/Colorado Plateau terracotta-ochre desert
        vec3 islandDuneGold = vec3(0.87, 0.71, 0.46);
        vec3 islandDuneAmber = vec3(0.75, 0.53, 0.32);
        vec3 mojaveScrubSand = mix(vec3(0.76, 0.61, 0.43), vec3(0.62, 0.47, 0.33), lushVar);
        mojaveScrubSand = mix(mojaveScrubSand, vec3(0.42, 0.44, 0.28), smoothstep(0.58, 0.85, nFine.x * 0.5 + 0.5) * 0.32 * wFine);

        float slipShade = smoothstep(-0.22, 0.45, dot(N.xz, vec2(0.81, 0.59)));
        vec3 ergSandCol = mix(islandDuneGold, islandDuneAmber, clamp(slipShade * 0.58 + microTex * 0.22 + 0.15, 0.0, 1.0));
        vec3 desertSandCol = mix(ergSandCol, mojaveScrubSand, uAridBlend * 0.85);

        float aridFactor = clamp(max(desertW, uAridBlend), 0.0, 1.0);
        float strataBand = 0.5 + 0.5 * sin(vWorldPos.y * 0.38 + nMacro.x * 2.8 + nMeso.x * 0.9 * wMeso);
        float sandstoneTone = clamp(rockFoliation * 0.62 + strataBand * 0.38, 0.0, 1.0);
        vec3 desertSandstone = mix(vec3(0.58, 0.27, 0.16), vec3(0.83, 0.50, 0.30), sandstoneTone);

        // Fractured alpine granite cliffs & talus scree
        vec3 darkGranite = vec3(0.23, 0.25, 0.28);
        vec3 warmGranite = vec3(0.44, 0.43, 0.40);
        vec3 graniteCol = mix(darkGranite, warmGranite, rockFoliation);
        vec3 cliffCol = mix(graniteCol, desertSandstone, aridFactor * 0.92);
        vec3 screeCol = mix(vec3(0.38, 0.40, 0.40), vec3(0.68, 0.42, 0.26), aridFactor * 0.90);

        // Artesian Oasis botanical meadow (strictly on gentle walkable banks) & travertine sand shore
        vec3 oasisLush = mix(vec3(0.13, 0.40, 0.19), vec3(0.25, 0.50, 0.23), lushVar);
        vec3 oasisShoreSand = vec3(0.79, 0.70, 0.50);

        // Highland Lake glacial shingle & mossy alpine shore
        vec3 lakeShingle = mix(vec3(0.46, 0.47, 0.44), vec3(0.59, 0.56, 0.50), clamp(nMeso.x * 0.5 + microTex * 0.3 + 0.5, 0.0, 1.0));

        // Alpine Snowpack & Glacial Cerulean Crevasse Ice
        vec3 pureSnow = vec3(0.93, 0.96, 0.99);
        vec3 glacierIce = vec3(0.60, 0.77, 0.91);

        // 1. Base Elevation Progression
        vec3 col = coastalMeadow;
        col = mix(col, highlandMeadow, smoothstep(32.0, 115.0, relOcean));
        col = mix(col, alpineTundra, smoothstep(125.0, 230.0, relOcean));

        float beachBand = 1.0 - smoothstep(1.8, 9.5 + nMacro.x * 3.5, relOcean);
        float beachFlat = 1.0 - smoothstep(0.18, 0.34, macroSlope);
        col = mix(col, coastalBeachSand, beachBand * beachFlat * (1.0 - uAridBlend));
        col = mix(col, coralShoalSand, (1.0 - smoothstep(-3.5, 0.4, relOcean)) * (1.0 - uAridBlend));

        // 2. Desert / Mojave Basin Blend
        col = mix(col, desertSandCol, smoothstep(0.05, 0.75, desertW));

        // 3. Artesian Oasis Fertile Sanctuary & Sandy Spring Beach
        if (oasisW > 0.01) {
          float relOasis = h - uOasisLevel;
          float springBedBlend = 1.0 - smoothstep(-0.3, 2.4, relOasis);
          float gentleBank = 1.0 - smoothstep(0.18, 0.34, macroSlope);
          vec3 oasisBankCol = mix(desertSandCol, oasisLush, gentleBank);
          vec3 oasisSurface = mix(oasisBankCol, oasisShoreSand, springBedBlend);
          col = mix(col, oasisSurface, smoothstep(0.05, 0.62, oasisW));
        }

        // 4. Perched Highland Lake Shingle & Sub-Alpine Meadow Blend
        if (lakeW > 0.01) {
          float relLake = h - uLakeLevel;
          float shingleBand = 1.0 - smoothstep(-1.0, 5.2, relLake);
          vec3 lakeSurface = mix(mix(coastalMeadow, highlandMeadow, 0.4), lakeShingle, shingleBand);
          col = mix(col, lakeSurface, smoothstep(0.08, 0.65, lakeW));
        }

        // 5. Talus Scree & Sheer Fractured Cliffs (Slope-Driven)
        float screeBlend = smoothstep(0.20, 0.35, slope);
        float cliffBlend = smoothstep(0.33, 0.52, slope);
        col = mix(col, screeCol, screeBlend * 0.76);
        col = mix(col, cliffCol, cliffBlend);

        // 6. High-Altitude Snowy Section (sheer dark granite horns pierce cleanly through!)
        if (snowW > 0.005) {
          float snowRetention = snowW + nMacro.x * 0.16 + nMeso.x * 0.09 - macroSlope * 1.24;
          float snowCover = smoothstep(0.16, 0.52, snowRetention);
          float iceTint = smoothstep(0.20, 0.44, macroSlope) * (0.5 - 0.5 * nMeso.x);
          vec3 snowSurface = mix(pureSnow, glacierIce, clamp(iceTint * 0.58, 0.0, 0.58));
          col = mix(col, snowSurface, snowCover);
        } else {
          snowW = 0.0;
        }

        // 7. Capillary Wet Shoreline Darkening & Gloss
        float wetOcean = (1.0 - uAridBlend) * (1.0 - smoothstep(-0.3, 2.1, abs(relOcean - 0.35)));
        float wetLake = lakeW * (1.0 - smoothstep(-0.2, 1.8, abs((h - uLakeLevel) - 0.3)));
        float wetOasis = oasisW * (1.0 - smoothstep(-0.2, 1.4, abs((h - uOasisLevel) - 0.25)));
        float wetness = clamp(max(wetOcean, max(wetLake, wetOasis)), 0.0, 1.0);
        col *= mix(1.0, 0.62, wetness);

        // 8. Natural Compacted Gravel Road Verge (ZERO black blurry trench stain!)
        if (vRoad > 0.25) {
          vec3 vergeGravel = mix(vec3(0.54, 0.50, 0.43), vec3(0.62, 0.54, 0.42), desertW) + microTex * 0.07;
          col = mix(col, vergeGravel, smoothstep(0.35, 0.92, vRoad) * 0.68);
        }

        // ── Physically Grounded Sunlight + Sky Hemisphere + Bounce + Microfacet Specular ──
        vec3 V = normalize(cameraPosition - vWorldPos);
        float ndl = max(dot(N, uSunDir), 0.0);
        float wrapScatter = max(dot(N, uSunDir) * 0.75 + 0.25, 0.0) * (snowW * 0.18 + desertW * 0.08);
        float cavityAo = clamp(0.84 + 0.16 * (nMeso.x * 0.55 + nFine.x * 0.35 * wFine + 0.5), 0.70, 1.05);

        vec3 sunIrradiance = vec3(1.06, 0.97, 0.86) * (ndl + wrapScatter);
        vec3 skyIrradiance = mix(vec3(0.16, 0.20, 0.27), vec3(0.32, 0.43, 0.56), N.y * 0.5 + 0.5) * cavityAo;
        vec3 bounceLight = mix(vec3(0.04, 0.05, 0.04), vec3(0.11, 0.08, 0.05), desertW) * max(-N.y * 0.5 + 0.5, 0.0);

        vec3 H = normalize(uSunDir + V);
        float specPow = mix(28.0, 96.0, wetness);
        float specStrength = wetness * 0.42 + snowW * 0.16 + desertW * 0.05;
        float spec = pow(max(dot(N, H), 0.0), specPow) * specStrength * ndl;

        vec3 lit = col * (skyIrradiance + sunIrradiance + bounceLight) + vec3(1.0, 0.97, 0.90) * spec;

        // Interactive C12 lattice & sculpt brush overlays
        if (uC12GridActive > 0.5) {
          float distToCursor = length(vWorldPos.xz - uBrushPos.xz);
          if (distToCursor < 54.0) {
            vec2 g = abs(fract(vWorldPos.xz / 3.0 - 0.5) - 0.5) / fwidth(vWorldPos.xz / 3.0);
            float line = 1.0 - min(min(g.x, g.y), 1.0);
            float fade = 1.0 - clamp(distToCursor / 54.0, 0.0, 1.0);
            lit = mix(lit, vec3(0.22, 0.78, 0.98), line * fade * 0.55);
          }
        }

        if (uBrushActive > 0.5) {
          float bd = length(vWorldPos.xz - uBrushPos.xz);
          float ring = 1.0 - smoothstep(0.0, 1.2, abs(bd - uBrushRadius));
          lit = mix(lit, vec3(0.98, 0.68, 0.12), ring * 0.92);
        }

        float fogF = clamp((camDist - uFogNear) / (uFogFar - uFogNear), 0.0, 1.0);
        lit = mix(lit, uFogColor, fogF * fogF);

        gl_FragColor = vec4(lit, 1.0);
      }
    `,
  });
}

/**
 * Smooth Analytical Trochoidal + Capillary Ripple Ocean Shader with Beer-Lambert Bathymetry.
 */
export function createOceanWaterMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: {
      uTime: { value: 0 },
      uWaterLevel: { value: WATER_LEVEL },
      uSunDir: { value: SUN_DIRECTION.clone() },
      uFogColor: { value: new THREE.Color("#bdd6ec") },
      uFogNear: { value: 3200.0 },
      uFogFar: { value: 11800.0 },
    },
    vertexShader: /* glsl */ `
      attribute float aSeabedY;
      uniform float uTime;
      uniform float uWaterLevel;

      varying vec3 vWorldPos;
      varying vec3 vWaveNormal;
      varying float vSeabedY;
      varying float vJacobian;

      void addTrochoid(
        vec2 x0,
        vec2 dir,
        float amp,
        float wl,
        float steep,
        float shoalScale,
        inout vec3 disp,
        inout vec3 dPdx,
        inout vec3 dPdz,
        inout float jxx,
        inout float jzz,
        inout float jxz
      ) {
        float a = amp * shoalScale;
        float k = 6.28318530718 / wl;
        float omega = sqrt(9.81 * k);
        float phase = k * dot(dir, x0) - omega * uTime;
        float s = sin(phase);
        float c = cos(phase);
        float qa = steep * a;

        disp.x -= qa * dir.x * s;
        disp.y += a * c;
        disp.z -= qa * dir.y * s;

        float qka = qa * k * c;
        float kaS = k * a * s;

        dPdx.x -= qka * dir.x * dir.x;
        dPdx.y -= kaS * dir.x;
        dPdx.z -= qka * dir.x * dir.y;

        dPdz.x -= qka * dir.x * dir.y;
        dPdz.y -= kaS * dir.y;
        dPdz.z -= qka * dir.y * dir.y;

        jxx -= qka * dir.x * dir.x;
        jzz -= qka * dir.y * dir.y;
        jxz -= qka * dir.x * dir.y;
      }

      void main() {
        vSeabedY = aSeabedY;
        vec4 baseWp = modelMatrix * vec4(position, 1.0);
        vec2 x0 = baseWp.xz;

        float restDepth = uWaterLevel - aSeabedY;
        float shoal = clamp((restDepth + 0.5) / 5.5, 0.06, 1.0);

        vec3 disp = vec3(0.0);
        vec3 dPdx = vec3(1.0, 0.0, 0.0);
        vec3 dPdz = vec3(0.0, 0.0, 1.0);
        float jxx = 1.0;
        float jzz = 1.0;
        float jxz = 0.0;

        addTrochoid(x0, vec2(0.881, 0.473), 0.62, 44.0, 0.34, shoal, disp, dPdx, dPdz, jxx, jzz, jxz);
        addTrochoid(x0, vec2(-0.412, 0.911), 0.38, 25.0, 0.28, shoal, disp, dPdx, dPdz, jxx, jzz, jxz);
        addTrochoid(x0, vec2(0.615, -0.788), 0.21, 13.5, 0.22, shoal, disp, dPdx, dPdz, jxx, jzz, jxz);
        addTrochoid(x0, vec2(-0.936, -0.352), 0.11, 6.8, 0.14, shoal, disp, dPdx, dPdz, jxx, jzz, jxz);

        vec4 displacedWp = vec4(baseWp.xyz + disp, 1.0);
        vWorldPos = displacedWp.xyz;
        vWaveNormal = normalize(cross(dPdz, dPdx));
        vJacobian = jxx * jzz - jxz * jxz;

        gl_Position = projectionMatrix * viewMatrix * displacedWp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uSunDir;
      uniform vec3 uFogColor;
      uniform float uFogNear;
      uniform float uFogFar;

      varying vec3 vWorldPos;
      varying vec3 vWaveNormal;
      varying float vSeabedY;
      varying float vJacobian;

      ${GLSL_QUINTIC_NOISE_DERIV}

      void main() {
        float depth = vWorldPos.y - vSeabedY;
        if (depth < -0.05) discard;
        float d = max(depth, 0.0);

        float camDist = length(cameraPosition - vWorldPos);
        vec2 fw = fwidth(vWorldPos.xz);
        float pxSize = max(max(fw.x, fw.y), 1e-3);
        float rippleFade = 1.0 / (1.0 + pxSize * 0.25);

        vec3 r1 = noised2(vWorldPos.xz * 0.26 + vec2(uTime * 0.42, -uTime * 0.31));
        vec3 r2 = noised2(vWorldPos.xz * 0.78 - vec2(uTime * 0.55, uTime * 0.48));
        vec2 capGrad = (r1.yz * 0.045 + r2.yz * 0.028) * rippleFade;

        vec3 baseN = normalize(vWaveNormal);
        vec3 N = normalize(vec3(baseN.x - capGrad.x, baseN.y, baseN.z - capGrad.y));
        vec3 V = normalize(cameraPosition - vWorldPos);

        vec3 sigma = vec3(0.32, 0.072, 0.028);
        vec3 transmittance = exp(-sigma * d);

        vec3 shallowSand = vec3(0.80, 0.74, 0.56);
        vec3 deepBed = vec3(0.03, 0.08, 0.16);
        vec3 seabedCol = mix(shallowSand, deepBed, smoothstep(0.0, 22.0, d));

        vec3 scatterShallow = vec3(0.05, 0.54, 0.62);
        vec3 scatterDeep = vec3(0.014, 0.11, 0.26);
        vec3 inScatter = mix(scatterShallow, scatterDeep, smoothstep(0.0, 28.0, d)) * (1.0 - transmittance);

        vec3 refractedBody = seabedCol * transmittance + inScatter;

        float cosTheta = clamp(dot(N, V), 0.0, 1.0);
        float fresnel = 0.02 + 0.98 * pow(1.0 - cosTheta, 5.0);

        vec3 R = reflect(-V, N);
        vec3 skyZenith = vec3(0.24, 0.49, 0.80);
        vec3 skyRefl = mix(uFogColor, skyZenith, clamp(R.y * 1.35, 0.0, 1.0));

        vec3 H = normalize(uSunDir + V);
        float spec = pow(max(dot(N, H), 0.0), 220.0) * 2.2 + pow(max(dot(N, H), 0.0), 36.0) * 0.18;

        vec3 col = mix(refractedBody, skyRefl, clamp(fresnel * 0.86, 0.0, 0.90)) + vec3(1.0, 0.96, 0.86) * spec;

        float foamNoise = r1.x * 0.5 + 0.5;
        float surfWave = 0.5 + 0.5 * sin(d * 4.2 - uTime * 2.6 + r1.x * 2.2);
        float shoreBand = (1.0 - smoothstep(0.0, 2.2, d)) * smoothstep(0.42, 0.88, surfWave + (1.0 - d * 0.45) * 0.55);
        float crestFoam = smoothstep(0.82, 0.64, vJacobian) * smoothstep(0.3, 0.75, foamNoise);
        float foam = clamp(max(shoreBand * 0.78, crestFoam * 0.85), 0.0, 1.0);

        col = mix(col, vec3(0.95, 0.98, 1.0), foam);

        float alpha = clamp(1.0 - transmittance.g * 0.62 + fresnel * 0.45 + foam * 0.85, 0.34, 0.98);
        alpha *= smoothstep(0.0, 0.22, d + 0.05);

        float fogF = clamp((camDist - uFogNear) / (uFogFar - uFogNear), 0.0, 1.0);
        float horizonMelt = smoothstep(9500.0, 14000.0, length(vWorldPos.xz));
        col = mix(col, uFogColor, clamp(max(fogF * fogF, horizonMelt), 0.0, 1.0));
        alpha = mix(alpha, 1.0, horizonMelt);

        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
}

/**
 * Dedicated Perched Inland Water Shader for the Highland Glacial Lake (+76.0m)
 * and Artesian Desert Oasis Lagoon (+16.5m).
 */
export function createInlandWaterMaterial(style: "lake" | "oasis"): THREE.ShaderMaterial {
  const isOasis = style === "oasis";
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: {
      uTime: { value: 0 },
      uSunDir: { value: SUN_DIRECTION.clone() },
      uFogColor: { value: new THREE.Color("#bdd6ec") },
      uFogNear: { value: 3200.0 },
      uFogFar: { value: 11800.0 },
      uShallowScatter: {
        value: isOasis ? new THREE.Color(0.06, 0.68, 0.62) : new THREE.Color(0.04, 0.48, 0.58),
      },
      uDeepScatter: {
        value: isOasis ? new THREE.Color(0.02, 0.32, 0.36) : new THREE.Color(0.015, 0.14, 0.28),
      },
    },
    vertexShader: /* glsl */ `
      attribute float aSeabedY;
      attribute float aBasinR;
      uniform float uTime;

      varying vec3 vWorldPos;
      varying float vSeabedY;
      varying float vBasinR;

      void main() {
        vSeabedY = aSeabedY;
        vBasinR = aBasinR;
        vec4 wp = modelMatrix * vec4(position, 1.0);

        float depthEst = max(wp.y - aSeabedY, 0.0);
        float calm = clamp(depthEst / 2.5, 0.0, 1.0);
        wp.y += (sin(wp.x * 0.32 + uTime * 1.4) * 0.045 + cos(wp.z * 0.27 - uTime * 1.1) * 0.035) * calm;

        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uSunDir;
      uniform vec3 uFogColor;
      uniform float uFogNear;
      uniform float uFogFar;
      uniform vec3 uShallowScatter;
      uniform vec3 uDeepScatter;

      varying vec3 vWorldPos;
      varying float vSeabedY;
      varying float vBasinR;

      ${GLSL_QUINTIC_NOISE_DERIV}

      void main() {
        float depth = vWorldPos.y - vSeabedY;
        if (depth < -0.02 || vBasinR > 1.16) discard;
        float d = max(depth, 0.0);

        float camDist = length(cameraPosition - vWorldPos);
        vec2 fw = fwidth(vWorldPos.xz);
        float rippleFade = 1.0 / (1.0 + max(fw.x, fw.y) * 0.35);

        vec3 r1 = noised2(vWorldPos.xz * 0.38 + vec2(uTime * 0.34, uTime * 0.26));
        vec3 r2 = noised2(vWorldPos.xz * 1.05 - vec2(uTime * 0.45, -uTime * 0.38));
        vec2 capGrad = (r1.yz * 0.038 + r2.yz * 0.022) * rippleFade;
        vec3 N = normalize(vec3(-capGrad.x, 1.0, -capGrad.y));
        vec3 V = normalize(cameraPosition - vWorldPos);

        vec3 sigma = vec3(0.36, 0.085, 0.042);
        vec3 transmittance = exp(-sigma * d);

        vec3 shallowBed = vec3(0.72, 0.67, 0.52);
        vec3 deepBed = vec3(0.03, 0.10, 0.16);
        vec3 bedCol = mix(shallowBed, deepBed, smoothstep(0.0, 14.0, d));

        vec3 inScatter = mix(uShallowScatter, uDeepScatter, smoothstep(0.0, 18.0, d)) * (1.0 - transmittance);
        vec3 bodyCol = bedCol * transmittance + inScatter;

        float cosTheta = clamp(dot(N, V), 0.0, 1.0);
        float fresnel = 0.02 + 0.98 * pow(1.0 - cosTheta, 5.0);

        vec3 R = reflect(-V, N);
        vec3 skyRefl = mix(uFogColor, vec3(0.25, 0.50, 0.82), clamp(R.y * 1.35, 0.0, 1.0));

        vec3 H = normalize(uSunDir + V);
        float spec = pow(max(dot(N, H), 0.0), 260.0) * 2.0 + pow(max(dot(N, H), 0.0), 42.0) * 0.14;

        vec3 col = mix(bodyCol, skyRefl, clamp(fresnel * 0.85, 0.0, 0.88)) + vec3(1.0, 0.97, 0.88) * spec;

        float shoreRipple = (1.0 - smoothstep(0.0, 0.85, d)) * smoothstep(0.35, 0.85, 0.5 + 0.5 * sin(d * 8.0 - uTime * 2.1 + r1.x * 2.0));
        col = mix(col, vec3(0.92, 0.97, 0.99), shoreRipple * 0.48);

        float alpha = clamp(1.0 - transmittance.g * 0.58 + fresnel * 0.48 + shoreRipple * 0.4, 0.36, 0.97);
        alpha *= smoothstep(0.0, 0.18, d + 0.02);

        float fogF = clamp((camDist - uFogNear) / (uFogFar - uFogNear), 0.0, 1.0);
        col = mix(col, uFogColor, fogF * fogF);

        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
}

/**
 * High-Resolution Triplanar Analytical-Derivative Planetary Surface Shader
 * for Cube-Sphere Worlds (`terra`, `moon`, `cryo`) — Zero Pole Pinching, Zero Vertex-Color Mush!
 */
export function createPlanetSurfaceMaterial(palette: "terra" | "moon" | "cryo"): THREE.ShaderMaterial {
  const paletteId = palette === "terra" ? 0 : palette === "moon" ? 1 : 2;
  const atmoTint =
    palette === "terra"
      ? new THREE.Color("#4ea3ff")
      : palette === "cryo"
        ? new THREE.Color("#7dd3fc")
        : new THREE.Color("#94a3b8");

  return new THREE.ShaderMaterial({
    uniforms: {
      uSunDir: { value: SUN_DIRECTION.clone() },
      uPaletteId: { value: paletteId },
      uAtmoColor: { value: atmoTint },
      uAtmoStrength: { value: palette === "moon" ? 0.08 : 0.42 },
    },
    vertexShader: /* glsl */ `
      attribute float aAlt;

      varying vec3 vLocalPos;
      varying vec3 vWorldPos;
      varying vec3 vNormal;
      varying vec3 vSphereDir;
      varying float vAlt;

      void main() {
        vLocalPos = position;
        vAlt = aAlt;
        vSphereDir = normalize(mat3(modelMatrix) * normalize(position));
        vNormal = normalize(mat3(modelMatrix) * normal);
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSunDir;
      uniform int uPaletteId;
      uniform vec3 uAtmoColor;
      uniform float uAtmoStrength;

      varying vec3 vLocalPos;
      varying vec3 vWorldPos;
      varying vec3 vNormal;
      varying vec3 vSphereDir;
      varying float vAlt;

      ${GLSL_QUINTIC_NOISE_DERIV}

      // Seamless Triplanar Analytical-Derivative fBM on Curved Worlds
      vec4 triplanarFbmd(vec3 p, vec3 w, float scale) {
        vec3 nx = fbmd4(p.zy * scale);
        vec3 ny = fbmd4(p.xz * scale + 17.3);
        vec3 nz = fbmd4(p.xy * scale - 9.1);
        float val = nx.x * w.x + ny.x * w.y + nz.x * w.z;
        vec3 grad =
          vec3(0.0, nx.z, nx.y) * w.x +
          vec3(ny.y, 0.0, ny.z) * w.y +
          vec3(nz.y, nz.z, 0.0) * w.z;
        return vec4(val, grad);
      }

      void main() {
        vec3 macroN = normalize(vNormal);
        vec3 upDir = normalize(vSphereDir);

        vec3 blend = pow(abs(upDir), vec3(4.0));
        blend /= max(blend.x + blend.y + blend.z, 1e-4);

        float fw = max(length(fwidth(vLocalPos)), 1e-3);
        float wMeso = 1.0 / (1.0 + fw * 0.35);
        float wFine = 1.0 / (1.0 + fw * 1.65);

        vec4 tMeso = triplanarFbmd(vLocalPos, blend, 0.16);
        vec4 tFine = triplanarFbmd(vLocalPos, blend, 0.85);

        float slope = 1.0 - clamp(dot(macroN, upDir), 0.0, 1.0);
        float cliffAmp = smoothstep(0.14, 0.45, slope);

        vec3 gradPerturb =
          tMeso.yzw * (0.16 + cliffAmp * 0.28) * wMeso +
          tFine.yzw * (0.12 + cliffAmp * 0.18) * wFine;
        // Project gradient onto local tangent plane
        gradPerturb -= macroN * dot(gradPerturb, macroN);
        vec3 N = normalize(macroN - gradPerturb);

        float lat = abs(upDir.y);
        float texVar = clamp(tMeso.x * 0.55 + tFine.x * 0.35 * wFine + 0.5, 0.0, 1.0);
        vec3 col = vec3(0.5);
        float specMask = 0.04;

        if (uPaletteId == 0) {
          // Alpha-Terra: Coral shoals -> golden beaches -> emerald continents -> desert belts -> granite cordilleras -> polar & alpine ice caps
          vec3 abyssBed = vec3(0.06, 0.16, 0.24);
          vec3 shoalSand = vec3(0.78, 0.71, 0.53);
          vec3 beachSand = vec3(0.85, 0.78, 0.60);
          vec3 lushBiome = mix(vec3(0.14, 0.38, 0.16), vec3(0.31, 0.50, 0.21), texVar);
          vec3 savannaCol = mix(vec3(0.68, 0.55, 0.33), vec3(0.52, 0.46, 0.25), texVar);
          vec3 rockCliff = mix(vec3(0.24, 0.26, 0.29), vec3(0.45, 0.42, 0.38), texVar);
          vec3 snowCap = vec3(0.94, 0.97, 1.0);

          float aridBelt = (1.0 - smoothstep(0.12, 0.42, abs(lat - 0.22))) * smoothstep(-0.1, 0.35, tMeso.x);
          vec3 landVeg = mix(lushBiome, savannaCol, aridBelt * 0.82);

          col = mix(abyssBed, shoalSand, smoothstep(-3.2, -0.2, vAlt));
          col = mix(col, beachSand, smoothstep(-0.25, 0.35, vAlt));
          col = mix(col, landVeg, smoothstep(0.45, 1.45, vAlt));
          col = mix(col, rockCliff, smoothstep(0.24, 0.48, slope));

          float polarSnow = smoothstep(0.72, 0.88, lat + tMeso.x * 0.12) * smoothstep(0.1, 0.6, vAlt);
          float alpineSnow = smoothstep(4.2, 6.2, vAlt + tMeso.x * 0.9) * (1.0 - smoothstep(0.36, 0.58, slope));
          float snowAmt = clamp(max(polarSnow, alpineSnow), 0.0, 1.0);
          col = mix(col, snowCap, snowAmt);

          // Wet capillary shoreline darkening
          float wetShore = 1.0 - smoothstep(0.0, 0.55, abs(vAlt - 0.12));
          col *= mix(1.0, 0.65, wetShore);
          specMask = wetShore * 0.45 + snowAmt * 0.18;
        } else if (uPaletteId == 1) {
          // Beta-Crag Moon: Basaltic maria basins, anorthositic regolith highlands, & bright crater ejecta rays
          vec3 darkMaria = vec3(0.19, 0.20, 0.23);
          vec3 regolith = mix(vec3(0.42, 0.41, 0.40), vec3(0.58, 0.56, 0.53), texVar);
          vec3 brightEjecta = vec3(0.74, 0.72, 0.68);
          col = mix(darkMaria, regolith, smoothstep(-1.4, 0.8, vAlt + tMeso.x * 0.6));
          col = mix(col, brightEjecta, smoothstep(1.8, 3.6, vAlt) * 0.72);
          col = mix(col, vec3(0.28, 0.27, 0.29), smoothstep(0.32, 0.55, slope) * 0.65);
          specMask = 0.05;
        } else {
          // Gamma-Cryo Europa/Enceladus World: Deep cerulean tectonic tiger-stripe rifts & crystalline nitrogen ice
          vec3 crevasseBlue = vec3(0.08, 0.34, 0.62);
          vec3 glacialCyan = mix(vec3(0.52, 0.78, 0.93), vec3(0.76, 0.90, 0.98), texVar);
          vec3 frostRidge = vec3(0.94, 0.98, 1.0);
          col = mix(crevasseBlue, glacialCyan, smoothstep(-0.72, 0.12, vAlt));
          col = mix(col, frostRidge, smoothstep(0.18, 0.82, vAlt));
          col = mix(col, crevasseBlue, smoothstep(0.28, 0.52, slope) * 0.62);
          specMask = 0.34;
        }

        vec3 V = normalize(cameraPosition - vWorldPos);
        float ndl = max(dot(N, uSunDir), 0.0);
        float sunSphere = dot(upDir, uSunDir);
        float dayTerm = smoothstep(-0.16, 0.18, sunSphere);

        vec3 sunLight = vec3(1.12, 1.02, 0.90) * ndl;
        vec3 atmoScatter = uAtmoColor * (0.06 + 0.22 * max(sunSphere * 0.5 + 0.5, 0.0)) * (0.35 + uAtmoStrength);
        vec3 H = normalize(uSunDir + V);
        float spec = pow(max(dot(N, H), 0.0), 48.0) * specMask * ndl;

        vec3 lit = col * (sunLight + atmoScatter) + vec3(1.0, 0.98, 0.92) * spec;

        // Planetary Rayleigh limb aerial perspective on day side
        float rim = 1.0 - clamp(dot(upDir, V), 0.0, 1.0);
        float limbGlow = pow(rim, 3.2) * uAtmoStrength * (0.25 + 0.75 * dayTerm);
        lit = mix(lit, uAtmoColor * 1.15, clamp(limbGlow, 0.0, 0.72));

        gl_FragColor = vec4(lit, 1.0);
      }
    `,
  });
}

/**
 * Outer Rayleigh/Mie Planetary Atmosphere Scattering Shell (`BackSide`, Additive).
 */
export function createPlanetAtmosphereMaterial(colorHex = "#4da6ff"): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.BackSide,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uSunDir: { value: SUN_DIRECTION.clone() },
      uColor: { value: new THREE.Color(colorHex) },
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorldPos;
      varying vec3 vSphereNormal;

      void main() {
        vSphereNormal = normalize(mat3(modelMatrix) * normalize(position));
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSunDir;
      uniform vec3 uColor;

      varying vec3 vWorldPos;
      varying vec3 vSphereNormal;

      void main() {
        vec3 N = normalize(vSphereNormal);
        vec3 V = normalize(cameraPosition - vWorldPos);
        // On BackSide sphere (1.135 R), mu = -dot(N, V) is 0.0 at outer edge and ~0.47 at planet limb (1.0 R)
        float mu = clamp(-dot(N, V), 0.0, 1.0);
        float density = pow(smoothstep(0.02, 0.48, mu), 2.2) * 0.92;

        float sunPhase = dot(N, uSunDir);
        float dayLit = smoothstep(-0.35, 0.35, sunPhase);
        vec3 sunsetTint = mix(vec3(1.0, 0.52, 0.24), uColor, smoothstep(-0.15, 0.30, sunPhase));

        vec3 scatter = sunsetTint * density * (0.08 + 0.92 * dayLit);
        gl_FragColor = vec4(scatter, clamp(density, 0.0, 1.0));
      }
    `,
  });
}

/**
 * High-Resolution Cube-Sphere Beer-Lambert Equipotential Ocean Shell (`aBedAlt` exact shoreline!).
 */
export function createSphericalWaterMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      uTime: { value: 0 },
      uSunDir: { value: SUN_DIRECTION.clone() },
    },
    vertexShader: /* glsl */ `
      attribute float aBedAlt;
      uniform float uTime;

      varying vec3 vLocalPos;
      varying vec3 vWorldPos;
      varying vec3 vSphereDir;
      varying float vDepth;
      varying float vCrest;

      void main() {
        vec3 radial = normalize(position);
        float restDepth = -aBedAlt;
        float shoal = clamp((restDepth + 0.2) / 2.2, 0.04, 1.0);

        float w1 = sin(position.x * 0.34 + position.z * 0.27 - uTime * 2.1) * 0.16;
        float w2 = cos(position.y * 0.41 - position.x * 0.29 + uTime * 1.7) * 0.11;
        float disp = (w1 + w2) * shoal;

        vCrest = disp;
        vDepth = restDepth + disp;
        vec3 p = position + radial * disp;
        vLocalPos = p;
        vSphereDir = normalize(mat3(modelMatrix) * radial);
        vec4 wp = modelMatrix * vec4(p, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uSunDir;

      varying vec3 vLocalPos;
      varying vec3 vWorldPos;
      varying vec3 vSphereDir;
      varying float vDepth;
      varying float vCrest;

      ${GLSL_QUINTIC_NOISE_DERIV}

      void main() {
        if (vDepth < -0.02) discard;
        float d = max(vDepth, 0.0);

        vec3 up = normalize(vSphereDir);
        vec3 blend = pow(abs(up), vec3(4.0));
        blend /= max(blend.x + blend.y + blend.z, 1e-4);

        vec3 rX = noised2(vLocalPos.zy * 0.85 + vec2(uTime * 0.45, -uTime * 0.35));
        vec3 rY = noised2(vLocalPos.xz * 0.85 + vec2(-uTime * 0.38, uTime * 0.42));
        vec3 rZ = noised2(vLocalPos.xy * 0.85 + vec2(uTime * 0.31, uTime * 0.49));
        vec3 grad =
          vec3(0.0, rX.z, rX.y) * blend.x +
          vec3(rY.y, 0.0, rY.z) * blend.y +
          vec3(rZ.y, rZ.z, 0.0) * blend.z;
        grad -= up * dot(grad, up);
        vec3 N = normalize(up - grad * 0.075);

        vec3 V = normalize(cameraPosition - vWorldPos);
        float cosTheta = clamp(dot(N, V), 0.0, 1.0);
        float fresnel = 0.03 + 0.97 * pow(1.0 - cosTheta, 5.0);

        // Beer-Lambert turquoise coral reefs -> deep orbital sapphire ocean
        vec3 sigma = vec3(0.55, 0.14, 0.055);
        vec3 trans = exp(-sigma * d);
        vec3 shallowCol = vec3(0.08, 0.62, 0.70);
        vec3 deepCol = vec3(0.015, 0.10, 0.26);
        vec3 body = mix(vec3(0.76, 0.70, 0.52) * trans, vec3(0.0), smoothstep(0.0, 4.5, d)) +
                    mix(shallowCol, deepCol, smoothstep(0.0, 5.5, d)) * (1.0 - trans);

        float dayLit = smoothstep(-0.22, 0.25, dot(up, uSunDir));
        vec3 skyRefl = vec3(0.38, 0.68, 0.96) * (0.18 + 0.82 * dayLit);
        vec3 H = normalize(uSunDir + V);
        float spec = pow(max(dot(N, H), 0.0), 180.0) * 2.1 * dayLit;

        float surfWave = 0.5 + 0.5 * sin(d * 9.0 - uTime * 2.5 + rY.x * 2.2);
        float shoreFoam = (1.0 - smoothstep(0.0, 0.55, d)) * smoothstep(0.42, 0.85, surfWave + (1.0 - d) * 0.4);

        vec3 col = mix(body * (0.16 + 0.92 * dayLit), skyRefl, clamp(fresnel * 0.82, 0.0, 0.88)) + vec3(1.0, 0.97, 0.88) * spec;
        col = mix(col, vec3(0.94, 0.98, 1.0) * (0.25 + 0.75 * dayLit), shoreFoam * 0.75);

        float alpha = clamp(1.0 - trans.g * 0.55 + fresnel * 0.45 + shoreFoam * 0.6, 0.42, 0.98);
        alpha *= smoothstep(0.0, 0.08, d + 0.02);

        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
}
