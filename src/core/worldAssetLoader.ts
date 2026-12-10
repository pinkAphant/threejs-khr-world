import { compileKolmogorovCarBundle, parseKolmogorovGene } from "@pinkaphant/kolmo/cars";
import {
  ASSET_DOCUMENT_SCHEMA_ID,
  ASSET_MANIFEST_SCHEMA_ID,
  AssetDocumentSchema,
  type AssetDocument,
  type AssetManifest,
} from "@pinkaphant/kolmo/authoring";
import { loadAssetDocumentGlbBundle, loadVaultManifestGlbBundle } from "@pinkaphant/kolmo/vault";
import * as THREE from "three";
import {
  assertSceneIdentityWorldScale,
  cloneKhrBundle,
  disposeKhrBundle,
  loadKhrGlb,
  resolveBodyMassFromColliders,
  type EcctrlPropellerTag,
  type KhrAssetBundle,
  type KhrBodySpec,
  type KhrColliderSpec,
  type KhrDroneConfig,
} from "@khr3/core";

export const UNIVERSAL_WORLD_ACCEPT = ".glb";

export async function compileWorldAssetFileToGlb(
  file: File,
): Promise<{ glb: Uint8Array; name: string }> {
  const lower = file.name.toLowerCase();
  if (!lower.endsWith(".glb")) {
    throw new Error(`Unsupported file "${file.name}" — expected .glb`);
  }
  return { glb: new Uint8Array(await file.arrayBuffer()), name: file.name };
}

export type ImportedWorldAssetKind = "vehicle" | "assembly";

export interface LoadedWorldKhrAsset {
  id: string;
  name: string;
  kind: ImportedWorldAssetKind;
  bundle: KhrAssetBundle;
  sizeM: [number, number, number];
  document?: AssetDocument;
  manifestUrl?: string;
  dispose: () => void;
}

export const sceneAssetKey = (document: AssetDocument): string =>
  `${document.manifest.id}@${document.manifest.revision}`;

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

async function sha256Digest(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", copy.buffer);
  return `sha256:${Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

function assertVehicleCapabilities(manifest: AssetManifest): void {
  const capabilities = new Set(manifest.capabilities);
  if (manifest.kind === "vehicle.land" && !capabilities.has("drivable")) {
    throw new Error(`Vehicle ${manifest.id}@${manifest.revision} lacks required drivable capability`);
  }
  if (manifest.kind === "vehicle.water" && (!capabilities.has("drivable") || !capabilities.has("buoyant"))) {
    throw new Error(`Water vehicle ${manifest.id}@${manifest.revision} requires drivable and buoyant capabilities`);
  }
  if (manifest.kind === "vehicle.air" && !capabilities.has("flyable")) {
    throw new Error(`Air vehicle ${manifest.id}@${manifest.revision} lacks required flyable capability`);
  }
  if (manifest.kind === "character" || manifest.kind.startsWith("handheld.")) {
    throw new Error(`Unsupported World manifest kind: ${manifest.kind}`);
  }
}

async function createEmbeddedDocument(name: string, bytes: Uint8Array, bundle: KhrAssetBundle): Promise<AssetDocument> {
  const digest = await sha256Digest(bytes);
  const id = `raw.${digest.slice(7, 23)}`;
  const isLand = bundle.wheels.length > 0;
  const isAir = bundle.propellers.length > 0 && !isLand;
  const kind = isLand ? "vehicle.land" : isAir ? "vehicle.air" : "prop";
  return {
    schema: ASSET_DOCUMENT_SCHEMA_ID,
    schemaVersion: 1,
    manifest: {
      schema: ASSET_MANIFEST_SCHEMA_ID,
      schemaVersion: 1,
      id,
      revision: 1,
      name: name.replace(/\.glb$/i, "") || "Imported GLB",
      kind,
      capabilities: isLand ? ["drivable"] : isAir ? ["flyable"] : [],
      maker: { id: "world.raw-import", version: "1.0.0" },
      compiler: { id: "world.raw-glb", version: "1.0.0" },
      engine: { name: "@pinkaphant/kolmo", minVersion: "0.25.9" },
      source: { recipe: { embeddedGlbBase64: bytesToBase64(bytes) }, blobs: [] },
      artifacts: {
        glb: { uri: `embedded:${id}`, digest, byteLength: bytes.byteLength, mediaType: "model/gltf-binary" },
      },
      validation: { status: "passed", issues: [] },
    },
  };
}

function embeddedBytes(document: AssetDocument): Uint8Array | null {
  if (!document.manifest.artifacts.glb.uri.startsWith("embedded:")) return null;
  const encoded = document.manifest.source.recipe.embeddedGlbBase64;
  if (typeof encoded !== "string") throw new Error(`Embedded asset ${document.manifest.id} lacks GLB bytes`);
  return base64ToBytes(encoded);
}

export async function loadManifestWorldKhrAsset(keyOrUrl: string): Promise<LoadedWorldKhrAsset> {
  const loaded = await loadVaultManifestGlbBundle(keyOrUrl);
  try {
    assertVehicleCapabilities(loaded.manifest);
    const document: AssetDocument = {
      schema: ASSET_DOCUMENT_SCHEMA_ID,
      schemaVersion: 1,
      manifest: {
        ...loaded.manifest,
        artifacts: { glb: { ...loaded.manifest.artifacts.glb, uri: loaded.artifactUrl } },
      },
    };
    return describeWorldBundle(loaded.manifest.name ?? loaded.manifest.id, loaded.bundle, disposeKhrBundle, document, loaded.url);
  } catch (error) {
    disposeKhrBundle(loaded.bundle);
    throw error;
  }
}

export async function loadWorldAssetDocument(documentInput: AssetDocument): Promise<LoadedWorldKhrAsset> {
  const document = AssetDocumentSchema.parse(documentInput);
  assertVehicleCapabilities(document.manifest);
  const embedded = embeddedBytes(document);
  if (embedded) {
    const expected = document.manifest.artifacts.glb;
    if (embedded.byteLength !== expected.byteLength || (await sha256Digest(embedded)) !== expected.digest) {
      throw new Error(`Embedded GLB digest or byte length mismatch for ${document.manifest.id}`);
    }
    const bundle = await loadKhrGlb(new Uint8Array(embedded).buffer);
    return describeWorldBundle(document.manifest.name ?? document.manifest.id, bundle, disposeKhrBundle, document);
  }
  const loaded = await loadAssetDocumentGlbBundle(document, { manifestUrl: undefined });
  return describeWorldBundle(
    document.manifest.name ?? document.manifest.id,
    loaded.bundle,
    disposeKhrBundle,
    document,
    loaded.url,
  );
}

export async function loadCustomWorldKhrAsset(file: File): Promise<LoadedWorldKhrAsset> {
  const { glb, name } = await compileWorldAssetFileToGlb(file);
  const bundle = await loadKhrGlb(glb);
  try {
    const document = await createEmbeddedDocument(name, glb, bundle);
    return describeWorldBundle(name, bundle, disposeKhrBundle, document);
  } catch (error) {
    disposeKhrBundle(bundle);
    throw error;
  }
}

export interface WorldCarPreset {
  id: string;
  label: string;
  gene: string;
}

export const WORLD_CAR_PRESETS: readonly WorldCarPreset[] = [
  { id: "pickup", label: "Pickup", gene: "0" },
  { id: "sedan", label: "Sedan", gene: "5" },
  { id: "rally", label: "Rally Aero", gene: "K" },
  { id: "baja", label: "Baja Crawler", gene: "e" },
];

export async function buildGarageWorldVehicle(presetId: string): Promise<LoadedWorldKhrAsset> {
  const preset = WORLD_CAR_PRESETS.find((p) => p.id === presetId) ?? WORLD_CAR_PRESETS[0]!;
  const gene = parseKolmogorovGene(preset.gene) ?? 0;
  const bundle = compileKolmogorovCarBundle(gene);
  return describeWorldBundle(preset.label, bundle, disposeKhrBundle);
}

function describeWorldBundle(
  name: string,
  bundle: KhrAssetBundle,
  dispose: (bundle: KhrAssetBundle) => void,
  document?: AssetDocument,
  manifestUrl?: string,
): LoadedWorldKhrAsset {
  bundle.scene.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(bundle.scene);
  const sz = new THREE.Vector3(2, 2, 2);
  if (!box.isEmpty()) box.getSize(sz);
  const isVehicle = document?.manifest.kind.startsWith("vehicle.") ?? (bundle.wheels.length > 0 || bundle.propellers.length > 0);
  let disposed = false;
  return {
    id: document ? sceneAssetKey(document) : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    name: name.replace(/\.glb$/i, ""),
    kind: isVehicle ? "vehicle" : "assembly",
    bundle,
    sizeM: [
      Number(sz.x.toFixed(2)),
      Number(sz.y.toFixed(2)),
      Number(sz.z.toFixed(2)),
    ],
    ...(document ? { document } : {}),
    ...(manifestUrl ? { manifestUrl } : {}),
    dispose: () => {
      if (disposed) return;
      disposed = true;
      dispose(bundle);
    },
  };
}

/* ═══════════════════════════════════════════════════════════════════════════
 * KHR-VTOL4 — Built-in Parametric Tilt-Quad Exploration Gunship / Air-Taxi
 * Mounts directly on `<KhrVehicle>` with 4 counter-rotating `<ThrustPropeller>`s +
 * aft cruise booster so you can fly over the 4.5km island, highway, or between planets!
 * ═══════════════════════════════════════════════════════════════════════════ */

export const WORLD_VTOL_DRONE_TUNE: KhrDroneConfig = {
  controlMode: "VELOCITY",
  maxYawRate: 2.6,
  maxHorizSpeed: 48,
  maxVertSpeed: 18,
  maxTiltAngle: 0.68,
  airDragFactor: 0.16,
  TILT_P: 16,
  TILT_D: 3.2,
  YAW_VEL_P: 4.8,
  HORIZ_VEL_P: 1.4,
  VERT_VEL_P: 2.6,
};

let _cachedVtolTemplate: KhrAssetBundle | null = null;

function buildRotorAssembly(name: string, radius: number, hubMat: THREE.Material, bladeMat: THREE.Material): THREE.Group {
  const g = new THREE.Group();
  g.name = name;

  const hubGeo = new THREE.CylinderGeometry(radius * 0.12, radius * 0.15, 0.08, 12).toNonIndexed();
  hubGeo.computeVertexNormals();
  const hub = new THREE.Mesh(hubGeo, hubMat);
  hub.name = `${name}_hub`;
  g.add(hub);

  const bladeGeo = new THREE.BoxGeometry(0.09, 0.016, radius * 0.92).toNonIndexed();
  bladeGeo.computeVertexNormals();
  for (let i = 0; i < 4; i++) {
    const arm = new THREE.Group();
    arm.rotation.y = (i * Math.PI) / 2;
    const b = new THREE.Mesh(bladeGeo, bladeMat);
    b.position.set(0, 0, radius * 0.48);
    b.rotation.z = 0.14;
    b.castShadow = true;
    arm.add(b);
    g.add(arm);
  }
  return g;
}

export function createWorldVtolTemplateBundle(): KhrAssetBundle {
  if (_cachedVtolTemplate) return _cachedVtolTemplate;

  const scene = new THREE.Group();
  scene.name = "KHR_VTOL4_Explorer";

  const chassisObj = new THREE.Group();
  chassisObj.name = "chassis";
  scene.add(chassisObj);

  const hullMat = new THREE.MeshPhysicalMaterial({
    color: "#e2e8f0",
    metalness: 0.35,
    roughness: 0.26,
    clearcoat: 0.85,
  });
  const trimMat = new THREE.MeshStandardMaterial({
    color: "#1e293b",
    metalness: 0.55,
    roughness: 0.38,
  });
  const canopyMat = new THREE.MeshPhysicalMaterial({
    color: "#0ea5e9",
    metalness: 0.2,
    roughness: 0.08,
    clearcoat: 1.0,
    transparent: true,
    opacity: 0.62,
  });
  const rotorMat = new THREE.MeshStandardMaterial({
    color: "#f8fafc",
    metalness: 0.45,
    roughness: 0.3,
  });
  const accentMat = new THREE.MeshStandardMaterial({
    color: "#f59e0b",
    emissive: "#d97706",
    emissiveIntensity: 0.45,
    metalness: 0.5,
    roughness: 0.32,
  });

  // Faceted fuselage pod
  const hullGeo = new THREE.CylinderGeometry(0.56, 0.72, 2.95, 8);
  hullGeo.rotateX(Math.PI / 2);
  hullGeo.scale(1.12, 0.72, 1.0);
  const hullNonIdx = hullGeo.toNonIndexed();
  hullGeo.dispose();
  hullNonIdx.computeVertexNormals();
  const hull = new THREE.Mesh(hullNonIdx, hullMat);
  hull.position.set(0, 0.62, 0.05);
  hull.castShadow = true;
  hull.receiveShadow = true;
  chassisObj.add(hull);

  // Forward cockpit canopy dome
  const canopyGeo = new THREE.SphereGeometry(0.58, 16, 12);
  canopyGeo.scale(0.95, 0.62, 1.45);
  const canopy = new THREE.Mesh(canopyGeo, canopyMat);
  canopy.position.set(0, 0.82, 0.58);
  chassisObj.add(canopy);

  // Landing skids
  const skidGeo = new THREE.CylinderGeometry(0.04, 0.04, 2.4, 8);
  skidGeo.rotateX(Math.PI / 2);
  const strutGeo = new THREE.BoxGeometry(0.06, 0.44, 0.08);
  for (const sx of [-0.78, 0.78]) {
    const skid = new THREE.Mesh(skidGeo, trimMat);
    skid.position.set(sx, 0.08, 0.05);
    skid.castShadow = true;
    chassisObj.add(skid);
    for (const sz of [-0.65, 0.72]) {
      const st = new THREE.Mesh(strutGeo, trimMat);
      st.position.set(sx * 0.82, 0.32, sz);
      st.rotation.z = sx > 0 ? -0.32 : 0.32;
      chassisObj.add(st);
    }
  }

  // Twin V-tail fins
  const finGeo = new THREE.BoxGeometry(0.06, 0.68, 0.52).toNonIndexed();
  finGeo.computeVertexNormals();
  for (const sx of [-0.42, 0.42]) {
    const fin = new THREE.Mesh(finGeo, accentMat);
    fin.position.set(sx, 0.96, -1.28);
    fin.rotation.set(-0.24, 0, sx > 0 ? -0.34 : 0.34);
    chassisObj.add(fin);
  }

  // 4 Outrigger Rotor Booms + Counter-Rotating <ThrustPropeller> Rotors
  const armX = 1.48;
  const armZ = 1.32;
  const rotorY = 0.88;
  const corners: Array<{ name: string; x: number; z: number; invTorque: boolean }> = [
    { name: "rotor_fl", x: armX, z: armZ, invTorque: true },
    { name: "rotor_fr", x: -armX, z: armZ, invTorque: false },
    { name: "rotor_rl", x: armX, z: -armZ, invTorque: false },
    { name: "rotor_rr", x: -armX, z: -armZ, invTorque: true },
  ];

  const propellers: EcctrlPropellerTag[] = [];
  const boomGeo = new THREE.BoxGeometry(0.11, 0.09, Math.hypot(armX, armZ));
  for (const c of corners) {
    const boom = new THREE.Mesh(boomGeo, trimMat);
    boom.position.set(c.x * 0.5, 0.72, c.z * 0.5);
    boom.rotation.y = Math.atan2(c.x, c.z);
    boom.castShadow = true;
    chassisObj.add(boom);

    const shroudGeo = new THREE.TorusGeometry(0.82, 0.045, 8, 24);
    shroudGeo.rotateX(Math.PI / 2);
    const shroud = new THREE.Mesh(shroudGeo, trimMat);
    shroud.position.set(c.x, rotorY, c.z);
    chassisObj.add(shroud);

    const rotorObj = buildRotorAssembly(c.name, 0.76, accentMat, rotorMat);
    rotorObj.position.set(c.x, rotorY, c.z);
    chassisObj.add(rotorObj);

    propellers.push({
      nodeName: c.name,
      object: rotorObj,
      position: [c.x, rotorY, c.z],
      quaternion: [0, 0, 0, 1],
      maxThrust: 2800,
      torqueRatio: 0.55,
      invertThrust: false,
      invertTorque: c.invTorque,
      spinVisual: true,
      boostMultiplier: 1.85,
      idleSpin: 0.16,
    });
  }

  // Aft Pusher Cruise Booster (`+Z` forward thrust on W / Shift!)
  const bellObj = new THREE.Group();
  bellObj.name = "aft_cruise_bell";
  bellObj.position.set(0, 0.62, -1.52);
  bellObj.rotation.set(Math.PI / 2, 0, 0);
  const bellMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.24, 0.36, 12), accentMat);
  bellMesh.position.set(0, -0.14, 0);
  bellObj.add(bellMesh);
  chassisObj.add(bellObj);

  const qPusher = new THREE.Quaternion().setFromEuler(new THREE.Euler(Math.PI / 2, 0, 0));
  propellers.push({
    nodeName: "aft_cruise_bell",
    object: bellObj,
    position: [0, 0.62, -1.52],
    quaternion: [qPusher.x, qPusher.y, qPusher.z, qPusher.w],
    maxThrust: 3400,
    torqueRatio: 0,
    invertThrust: false,
    invertTorque: false,
    spinVisual: false,
    boostMultiplier: 1.9,
  });

  assertSceneIdentityWorldScale(scene);

  const colliders: KhrColliderSpec[] = [
    {
      shape: { type: "box", size: [1.65, 0.88, 2.9] },
      localPosition: [0, 0.54, 0.02],
      localQuaternion: [0, 0, 0, 1],
      friction: 0.55,
      restitution: 0.1,
    },
    {
      shape: { type: "box", size: [3.2, 0.18, 2.9] },
      localPosition: [0, 0.84, 0],
      localQuaternion: [0, 0, 0, 1],
      friction: 0.4,
      restitution: 0.1,
    },
  ];

  const massKg = 360;
  const solved = resolveBodyMassFromColliders(colliders, massKg, [0, 0.58, 0], null, "chassis");

  const chassisBody: KhrBodySpec = {
    nodeName: "chassis",
    isKinematic: false,
    hasExplicitMotion: true,
    mass: massKg,
    centerOfMass: solved.centerOfMass,
    inertiaDiagonal: solved.inertiaDiagonal,
    inertiaOrientation: solved.inertiaOrientation,
    localPosition: [0, 0, 0],
    localQuaternion: [0, 0, 0, 1],
    colliders,
    joint: null,
    object: chassisObj,
    role: "chassis",
  };

  _cachedVtolTemplate = {
    scene,
    bodies: [chassisBody],
    wheels: [],
    propellers,
    sockets: {
      pilot_seat: [0, 0.62, 0.35],
      exit_left: [1.6, 0.4, 0.2],
    },
    socketPoses: {
      pilot_seat: { name: "pilot_seat", position: [0, 0.62, 0.35], quaternion: [0, 0, 0, 1], parentPartName: "chassis" },
      exit_left: { name: "exit_left", position: [1.6, 0.4, 0.2], quaternion: [0, 0, 0, 1], parentPartName: "chassis" },
    },
    totalDynamicMass: massKg,
    centerOfMass: solved.centerOfMass,
    droneTune: WORLD_VTOL_DRONE_TUNE,
  };
  return _cachedVtolTemplate;
}

export function acquireWorldVtolInstance(): { bundle: KhrAssetBundle; dispose: () => void } {
  const bundle = cloneKhrBundle(createWorldVtolTemplateBundle());
  return {
    bundle,
    dispose: () => disposeKhrBundle(bundle),
  };
}
