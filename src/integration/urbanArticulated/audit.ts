import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as THREE from "three";
import RAPIER from "@dimforge/rapier3d-compat";
import {
  KHR_TRIMESH_FLAGS,
  applyRapierBodyMass,
  buildJointRuntime,
  closedTargetForLimits,
  configureJointDrive,
  createRapierImpulseJoint,
  disposeKhrBundle,
  loadKhrGlb,
  measureJointCoordinate,
  openTargetForLimits,
  planAssembly,
  type JointRuntime,
  type KhrAssetBundle,
  type KhrBodySpec,
  type KhrColliderSpec,
  type KhrJointDriveSpec,
  type KhrJointSpec,
} from "@khr3/core";

export const URBAN_AUDIT_DT_SEC = 1 / 120;
export const URBAN_AUDIT_DELIVERY_RELATIVE = "delivery/urban-khr-audit";
const DELIVERY_QUEUES = [
  "urban-roofs",
  "skyscraper-structure",
  "skyscraper-interiors",
  "chain-hotel-shell",
  "hotel-guest-floors",
] as const;

export interface UrbanQueueEntry {
  id: string;
  out: string;
  joints: string[];
  source: string;
}

export interface UrbanDiscovery {
  cubicWaveRoot: string;
  queueAssetCount: number;
  articulatedAssetCount: number;
  declaredJointCount: number;
  sourceCount: number;
  entries: UrbanQueueEntry[];
  nonArticulatedIds: string[];
}

export interface AuditFailure {
  assetId: string;
  jointName: string | null;
  phase: "discovery" | "load" | "structure" | "assembly" | "open" | "closed" | "cleanup";
  code: string;
  message: string;
  measurements?: Record<string, number | string | boolean | null>;
}

export interface StructureAudit {
  jointName: string;
  bodyName: string | null;
  connectedBodyName: string | null;
  kind: KhrJointSpec["kind"] | null;
  axis: readonly number[] | null;
  limits: readonly [number, number] | null;
  massKg: number | null;
  colliderCount: number;
  connectedColliderCount: number;
  drive: KhrJointDriveSpec | null;
  failures: AuditFailure[];
}

export interface EndpointAudit {
  target: number;
  tolerance: number;
  initialCoordinate: number | null;
  finalCoordinate: number | null;
  closestCoordinate: number | null;
  closestAbsoluteError: number;
  minCoordinate: number | null;
  maxCoordinate: number | null;
  travelFromStart: number;
  reached: boolean;
  stableFrames: number;
  steps: number;
  simulatedSec: number;
  wallMs: number;
}

export interface ResourceAudit {
  geometriesMaterialsTextures: number;
  disposedResources: number;
  bodiesBeforeDispose: number;
  collidersBeforeDispose: number;
  jointsBeforeDispose: number;
  bodiesAfterDispose: number;
  collidersAfterDispose: number;
  jointsAfterDispose: number;
  disposeKhrBundleCalledTwice: boolean;
}

export interface MotionAudit {
  jointName: string;
  kind: KhrJointSpec["kind"] | null;
  openTarget: number | null;
  closedTarget: number | null;
  open: EndpointAudit | null;
  closed: EndpointAudit | null;
  returnToInitialError: number | null;
  limitViolation: number;
  hierarchyRepairs: number;
  resources: ResourceAudit;
  failures: AuditFailure[];
}

export interface UrbanAssetAudit {
  id: string;
  source: string;
  glb: string;
  declaredJointCount: number;
  loadedBodyCount: number;
  loadedJointCount: number;
  loadedColliderCount: number;
  loadMs: number;
  structure: StructureAudit[];
  motion: MotionAudit[];
  structureResources: ResourceAudit;
  wallMs: number;
  failures: AuditFailure[];
}

export interface UrbanAuditReport {
  schemaVersion: 1;
  generatedAt: string;
  scope: {
    kind: "generic-joint-motion";
    playerTraversal: false;
    fullMechanismSequences: false;
    automaticSensorSequences: false;
    notes: string[];
  };
  configuration: {
    timestepSec: number;
    gravityMps2: 0;
    fixedRoots: true;
    stableFramesRequired: number;
    defaultTimeoutSec: number;
    elevatorTimeoutSec: number;
    angularLinearAbsoluteTolerance: number;
    spanToleranceFraction: number;
    nonmovingSpanFraction: number;
    originalLimitsAndDriveGains: true;
    freshLoadAndWorldPerJoint: true;
  };
  discovery: UrbanDiscovery;
  totals: {
    queueAssets: number;
    articulatedAssets: number;
    declaredJoints: number;
    assetPassCount: number;
    assetFailCount: number;
    structuralJointPassCount: number;
    structuralJointFailCount: number;
    motionJointPassCount: number;
    motionJointFailCount: number;
    endpointPassCount: number;
    endpointFailCount: number;
    failureCount: number;
    wallMs: number;
    rapierSteps: number;
    simulatedSec: number;
    resources: number;
    disposedResources: number;
  };
  failures: AuditFailure[];
  assets: UrbanAssetAudit[];
}

export interface UrbanAuditConfig {
  cubicWaveRoot?: string;
  defaultTimeoutSec?: number;
  elevatorTimeoutSec?: number;
  stableFramesRequired?: number;
  jointFilter?: (assetId: string, jointName: string) => boolean;
  onAssetComplete?: (asset: UrbanAssetAudit, completed: number, total: number) => void;
}

const emptyResources = (): ResourceAudit => ({
  geometriesMaterialsTextures: 0,
  disposedResources: 0,
  bodiesBeforeDispose: 0,
  collidersBeforeDispose: 0,
  jointsBeforeDispose: 0,
  bodiesAfterDispose: 0,
  collidersAfterDispose: 0,
  jointsAfterDispose: 0,
  disposeKhrBundleCalledTwice: false,
});

const finite = (values: readonly number[]): boolean => values.every(Number.isFinite);
const errorMessage = (error: unknown): string => error instanceof Error ? error.message : String(error);

export function defaultCubicWaveRoot(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../CubicWave");
}

export function discoverUrbanArticulatedAssets(cubicWaveRoot = defaultCubicWaveRoot()): UrbanDiscovery {
  const fragmentDir = path.join(cubicWaveRoot, "sand3d/queue_fragments");
  const sources = [
    ...fs.readdirSync(fragmentDir)
      .filter((name) => /^WO-C12-.*\.json$/.test(name))
      .sort()
      .map((name) => path.join(fragmentDir, name)),
    ...DELIVERY_QUEUES.map((name) => path.join(cubicWaveRoot, "delivery", name, "queue.fragment.json")),
  ];
  const entries: UrbanQueueEntry[] = [];
  const nonArticulatedIds: string[] = [];
  const seen = new Set<string>();
  let queueAssetCount = 0;
  for (const sourcePath of sources) {
    const source = path.relative(cubicWaveRoot, sourcePath).split(path.sep).join("/");
    const raw = JSON.parse(fs.readFileSync(sourcePath, "utf8")) as Array<{
      id?: unknown;
      out?: unknown;
      joints?: unknown;
    }>;
    if (!Array.isArray(raw)) throw new TypeError(`${source} is not a queue array`);
    queueAssetCount += raw.length;
    for (const item of raw) {
      if (typeof item.id !== "string" || typeof item.out !== "string" || !Array.isArray(item.joints)) {
        throw new TypeError(`${source} has an invalid queue entry`);
      }
      if (seen.has(item.id)) throw new Error(`Duplicate urban asset ID ${item.id}`);
      seen.add(item.id);
      const joints = item.joints.filter((name): name is string => typeof name === "string");
      if (joints.length !== item.joints.length) throw new TypeError(`${source}:${item.id} has a non-string joint`);
      if (joints.length === 0) {
        nonArticulatedIds.push(item.id);
        continue;
      }
      entries.push({ id: item.id, out: item.out, joints: [...joints], source });
    }
  }
  return {
    cubicWaveRoot,
    queueAssetCount,
    articulatedAssetCount: entries.length,
    declaredJointCount: entries.reduce((sum, entry) => sum + entry.joints.length, 0),
    sourceCount: sources.length,
    entries,
    nonArticulatedIds,
  };
}

function trackResources(bundle: KhrAssetBundle): { count: number; disposed: () => number } {
  const resources = new Set<THREE.BufferGeometry | THREE.Material | THREE.Texture>();
  bundle.scene.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    resources.add(object.geometry);
    for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
      resources.add(material);
      for (const value of Object.values(material)) {
        if (value instanceof THREE.Texture) resources.add(value);
      }
    }
  });
  const disposed = new Set<unknown>();
  for (const resource of resources) resource.addEventListener("dispose", () => disposed.add(resource));
  return { count: resources.size, disposed: () => disposed.size };
}

function combineRule(rule: KhrColliderSpec["frictionCombine"]): RAPIER.CoefficientCombineRule | undefined {
  if (rule === "average") return RAPIER.CoefficientCombineRule.Average;
  if (rule === "minimum") return RAPIER.CoefficientCombineRule.Min;
  if (rule === "maximum") return RAPIER.CoefficientCombineRule.Max;
  if (rule === "multiply") return RAPIER.CoefficientCombineRule.Multiply;
  return undefined;
}

function createCollider(
  world: RAPIER.World,
  body: RAPIER.RigidBody,
  spec: KhrColliderSpec,
  position: readonly [number, number, number],
  rotation: readonly [number, number, number, number],
): void {
  const shape = spec.shape;
  let desc: RAPIER.ColliderDesc;
  switch (shape.type) {
    case "box":
      desc = RAPIER.ColliderDesc.cuboid(shape.size[0] / 2, shape.size[1] / 2, shape.size[2] / 2);
      break;
    case "sphere":
      desc = RAPIER.ColliderDesc.ball(shape.radius);
      break;
    case "cylinder":
      desc = RAPIER.ColliderDesc.cylinder(shape.height / 2, shape.radiusTop);
      break;
    case "capsule":
      desc = RAPIER.ColliderDesc.capsule(shape.height / 2, shape.radiusTop);
      break;
    case "convexHull": {
      const convex = RAPIER.ColliderDesc.convexHull(shape.vertices);
      if (!convex) throw new Error(`Invalid convex hull ${shape.meshNodeName}`);
      desc = convex;
      break;
    }
    case "trimesh":
      desc = RAPIER.ColliderDesc.trimesh(shape.vertices, shape.indices, KHR_TRIMESH_FLAGS);
      break;
    case "plane":
      desc = RAPIER.ColliderDesc.cuboid(1000, 0.05, 1000);
      break;
    default:
      throw new Error(`Unsupported collider shape: ${(shape as { type: string }).type}`);
  }
  desc
    .setTranslation(...position)
    .setRotation({ x: rotation[0], y: rotation[1], z: rotation[2], w: rotation[3] })
    .setDensity(0);
  if (spec.friction !== undefined) desc.setFriction(spec.friction);
  if (spec.restitution !== undefined) desc.setRestitution(spec.restitution);
  const friction = combineRule(spec.frictionCombine);
  const restitution = combineRule(spec.restitutionCombine);
  if (friction !== undefined) desc.setFrictionCombineRule(friction);
  if (restitution !== undefined) desc.setRestitutionCombineRule(restitution);
  if (spec.collisionGroups !== undefined) {
    desc.setCollisionGroups(spec.collisionGroups);
    desc.setSolverGroups(spec.collisionGroups);
  }
  world.createCollider(desc, body);
}

function attachJointedBodies(bundle: KhrAssetBundle): number {
  bundle.scene.updateMatrixWorld(true);
  const byName = new Map(bundle.bodies.map((body) => [body.nodeName, body]));
  const visited = new Set<string>();
  let repairs = 0;
  const attach = (body: KhrBodySpec): void => {
    if (visited.has(body.nodeName)) return;
    visited.add(body.nodeName);
    if (!body.joint) return;
    const parent = byName.get(body.joint.connectedNodeName);
    if (!parent) return;
    attach(parent);
    if (body.object.parent !== parent.object) {
      parent.object.attach(body.object);
      repairs++;
    }
  };
  for (const body of bundle.bodies) attach(body);
  bundle.scene.updateMatrixWorld(true);
  return repairs;
}

interface LiveJoint {
  kind: KhrJointSpec["kind"];
  limits: [number, number] | null;
  drive: KhrJointDriveSpec | null;
  rapierJoint: RAPIER.ImpulseJoint;
  parentBody: RAPIER.RigidBody;
  childBody: RAPIER.RigidBody;
  axisParent: [number, number, number];
  anchorParent: [number, number, number];
  coordinate: () => number;
}

class IndependentUrbanAssembly {
  readonly bodies = new Map<string, RAPIER.RigidBody>();
  readonly joints = new Map<string, LiveJoint>();
  private disposed = false;

  constructor(private readonly world: RAPIER.World, bundle: KhrAssetBundle) {
    try {
      const plans = planAssembly(bundle);
      for (const plan of plans) {
        const rootPosition = new THREE.Vector3(...plan.spec.localPosition);
        const rootRotation = new THREE.Quaternion(...plan.spec.localQuaternion).normalize();
        const rootDesc = plan.spec.isKinematic
          ? RAPIER.RigidBodyDesc.kinematicPositionBased()
          : RAPIER.RigidBodyDesc.fixed();
        rootDesc
          .setTranslation(rootPosition.x, rootPosition.y, rootPosition.z)
          .setRotation({ x: rootRotation.x, y: rootRotation.y, z: rootRotation.z, w: rootRotation.w })
          .setCanSleep(false);
        const rootBody = world.createRigidBody(rootDesc);
        this.bodies.set(plan.spec.nodeName, rootBody);
        for (const collider of plan.colliders) {
          createCollider(world, rootBody, collider.spec, collider.position, collider.quaternion);
        }
        if (plan.lumpedMass) applyRapierBodyMass(rootBody, plan.lumpedMass, world);

        for (const part of plan.parts) {
          const parent = part.parent ? this.bodies.get(part.parent.spec.nodeName) : rootBody;
          if (!parent) throw new Error(`Missing parent body ${part.spec.joint?.connectedNodeName ?? "unknown"}`);
          const position = new THREE.Vector3(...part.restRelRootPos).applyQuaternion(rootRotation).add(rootPosition);
          const desc = part.spec.isKinematic ? RAPIER.RigidBodyDesc.kinematicPositionBased() : RAPIER.RigidBodyDesc.dynamic();
          desc
            .setTranslation(position.x, position.y, position.z)
            .setRotation({ x: rootRotation.x, y: rootRotation.y, z: rootRotation.z, w: rootRotation.w })
            .setCanSleep(false);
          if (part.spec.gravityFactor !== undefined) desc.setGravityScale(part.spec.gravityFactor);
          const child = world.createRigidBody(desc);
          this.bodies.set(part.spec.nodeName, child);
          for (const collider of part.colliders) {
            createCollider(world, child, collider.spec, collider.position, collider.quaternion);
          }
          if (part.lumpedMass) applyRapierBodyMass(child, part.lumpedMass, world);
          const rapierJoint = createRapierImpulseJoint(
            RAPIER,
            world,
            parent,
            child,
            part.joint,
            part.restRelParentPos,
            [0, 0, 0],
            part.axisParent,
            part.axisChild,
            part.restRelParentQuat,
          );
          const drive = matchingDrive(part.joint);
          // Build the public runtime to verify that this live Rapier joint resolves. Coordinate
          // measurement below is independent of target assignment and never invokes the closed latch.
          const runtime: JointRuntime = buildJointRuntime({
            rapier: RAPIER,
            world,
            nodeName: part.spec.nodeName,
            role: part.joint.role,
            kind: part.joint.kind,
            object: part.spec.object,
            axisParent: part.axisParent,
            anchorParent: part.restRelParentPos,
            limits: part.joint.limits,
            drive,
            breakaway: part.spec.breakaway,
            rapierJoint,
            parentBody: parent,
            childBody: child,
          });
          const unit = rapierJoint as RAPIER.UnitImpulseJoint;
          if (part.joint.limits) unit.setLimits(part.joint.limits[0], part.joint.limits[1]);
          this.joints.set(part.spec.nodeName, {
            kind: part.joint.kind,
            limits: part.joint.limits,
            drive,
            rapierJoint,
            parentBody: parent,
            childBody: child,
            axisParent: part.axisParent,
            anchorParent: part.restRelParentPos,
            coordinate: () => measureJointCoordinate(
              parent,
              child,
              part.joint.kind,
              part.axisParent,
              part.restRelParentPos,
            ),
          });
          if (runtime.nodeName !== part.spec.nodeName) throw new Error(`Joint runtime mismatch for ${part.spec.nodeName}`);
        }
      }
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const body of this.bodies.values()) {
      if (body.isValid()) this.world.removeRigidBody(body);
    }
    this.joints.clear();
    this.bodies.clear();
  }
}

function matchingDrive(joint: KhrJointSpec): KhrJointDriveSpec | null {
  const expected = joint.kind === "revolute" ? "angular" : "linear";
  return joint.drives.find((drive) => drive.type === undefined || drive.type === expected) ?? joint.drive;
}

function failure(
  assetId: string,
  jointName: string | null,
  phase: AuditFailure["phase"],
  code: string,
  message: string,
  measurements?: AuditFailure["measurements"],
): AuditFailure {
  return { assetId, jointName, phase, code, message, ...(measurements ? { measurements } : {}) };
}

function validateDrive(drive: KhrJointDriveSpec): string | null {
  if (drive.mode !== "force" && drive.mode !== "acceleration") return `invalid mode ${String(drive.mode)}`;
  for (const key of ["positionTarget", "velocityTarget", "stiffness", "damping", "maxForce"] as const) {
    const value = drive[key];
    if (value !== undefined && !Number.isFinite(value)) return `${key} is not finite`;
  }
  if (drive.stiffness !== undefined && drive.stiffness < 0) return "negative stiffness";
  if (drive.damping !== undefined && drive.damping < 0) return "negative damping";
  if (drive.maxForce !== undefined && drive.maxForce < 0) return "negative maxForce";
  return null;
}

function inspectStructure(entry: UrbanQueueEntry, bundle: KhrAssetBundle): StructureAudit[] {
  const byName = new Map(bundle.bodies.map((body) => [body.nodeName, body]));
  const declared = new Set<string>();
  return entry.joints.map((jointName): StructureAudit => {
    const failures: AuditFailure[] = [];
    const add = (code: string, message: string, measurements?: AuditFailure["measurements"]): void => {
      failures.push(failure(entry.id, jointName, "structure", code, message, measurements));
    };
    if (declared.has(jointName)) add("duplicate_declaration", "Joint is declared more than once");
    declared.add(jointName);
    const body = byName.get(jointName);
    if (!body) {
      add("unresolved_joint", `No KHR body named ${jointName}`);
      return {
        jointName,
        bodyName: null,
        connectedBodyName: null,
        kind: null,
        axis: null,
        limits: null,
        massKg: null,
        colliderCount: 0,
        connectedColliderCount: 0,
        drive: null,
        failures,
      };
    }
    if (body.object.name !== jointName || bundle.scene.getObjectByName(jointName) !== body.object) {
      add("unresolved_scene_body", `KHR body ${jointName} does not resolve to its named scene object`);
    }
    if (!finite(body.localPosition) || !finite(body.localQuaternion)) add("nonfinite_transform", "Body transform is not finite");
    if (Math.abs(Math.hypot(...body.localQuaternion) - 1) > 1e-5) add("nonunit_transform", "Body quaternion is not normalized");
    if (!finite(body.centerOfMass) || !finite(body.inertiaDiagonal) || !finite(body.inertiaOrientation)) {
      add("nonfinite_mass_properties", "Center of mass or inertia is not finite");
    }
    if (!Number.isFinite(body.mass) || (!body.isKinematic && body.mass <= 0) || body.mass < 0) {
      add("invalid_mass", `Invalid body mass ${body.mass}`, { massKg: body.mass });
    }
    if (body.colliders.length === 0) add("missing_collider", `Joint body ${jointName} has no collider`);
    for (const collider of body.colliders) {
      if (!finite(collider.localPosition) || !finite(collider.localQuaternion)) {
        add("nonfinite_collider_transform", "Collider transform is not finite");
      }
    }
    const joint = body.joint;
    if (!joint) {
      add("missing_khr_joint", `Body ${jointName} has no KHR joint`);
    } else {
      if (joint.kind !== "revolute" && joint.kind !== "prismatic") {
        add("unsupported_declared_kind", `Declared joint resolves to ${joint.kind}, not revolute/prismatic`);
      }
      if (!finite(joint.axis) || Math.abs(Math.hypot(...joint.axis) - 1) > 1e-6) {
        add("invalid_axis", `Axis is not finite and normalized: ${joint.axis.join(",")}`);
      }
      if (!joint.limits || !finite(joint.limits) || joint.limits[0] >= joint.limits[1]) {
        add("invalid_limits", `Invalid limits ${JSON.stringify(joint.limits)}`);
      }
      const parent = byName.get(joint.connectedNodeName);
      if (!parent) {
        add("unresolved_connected_body", `Connected body ${joint.connectedNodeName} is missing`);
      } else {
        if (parent.colliders.length === 0) add("missing_connected_collider", `Connected body ${parent.nodeName} has no collider`);
        if (!finite(parent.localPosition) || !finite(parent.localQuaternion)) {
          add("nonfinite_connected_transform", `Connected body ${parent.nodeName} has a nonfinite transform`);
        }
      }
      if (joint.drives.length === 0) add("missing_drive", "Joint has no authored drives");
      for (const drive of joint.drives) {
        const problem = validateDrive(drive);
        if (problem) add("invalid_drive", problem);
      }
      const active = matchingDrive(joint);
      if (!active) {
        add("missing_matching_drive", `No ${joint.kind} drive resolves`);
      } else if (!(active.stiffness !== undefined && active.stiffness > 0)) {
        add("no_position_drive", "Matching drive has no positive position stiffness");
      }
    }
    const parent = joint ? byName.get(joint.connectedNodeName) : undefined;
    return {
      jointName,
      bodyName: body.nodeName,
      connectedBodyName: joint?.connectedNodeName ?? null,
      kind: joint?.kind ?? null,
      axis: joint?.axis ?? null,
      limits: joint?.limits ?? null,
      massKg: body.mass,
      colliderCount: body.colliders.length,
      connectedColliderCount: parent?.colliders.length ?? 0,
      drive: joint ? matchingDrive(joint) : null,
      failures,
    };
  });
}

async function loadBundle(entry: UrbanQueueEntry, cubicWaveRoot: string): Promise<KhrAssetBundle> {
  return loadKhrGlb(fs.readFileSync(path.join(cubicWaveRoot, "out_sand3d", `${entry.id}.glb`)));
}

export async function inspectUrbanAsset(
  entry: UrbanQueueEntry,
  cubicWaveRoot = defaultCubicWaveRoot(),
): Promise<Pick<UrbanAssetAudit, "id" | "source" | "glb" | "declaredJointCount" | "loadedBodyCount" | "loadedJointCount" | "loadedColliderCount" | "loadMs" | "structure" | "structureResources" | "failures">> {
  const started = performance.now();
  const resources = emptyResources();
  let bundle: KhrAssetBundle | null = null;
  let tracker: ReturnType<typeof trackResources> | null = null;
  try {
    bundle = await loadBundle(entry, cubicWaveRoot);
    tracker = trackResources(bundle);
    resources.geometriesMaterialsTextures = tracker.count;
    const structure = inspectStructure(entry, bundle);
    disposeKhrBundle(bundle);
    disposeKhrBundle(bundle);
    resources.disposedResources = tracker.disposed();
    resources.disposeKhrBundleCalledTwice = true;
    if (resources.disposedResources !== resources.geometriesMaterialsTextures) {
      structure.push({
        jointName: "<asset>",
        bodyName: null,
        connectedBodyName: null,
        kind: null,
        axis: null,
        limits: null,
        massKg: null,
        colliderCount: 0,
        connectedColliderCount: 0,
        drive: null,
        failures: [failure(entry.id, null, "cleanup", "resource_leak", "Structure load did not dispose every resource", {
          resources: resources.geometriesMaterialsTextures,
          disposed: resources.disposedResources,
        })],
      });
    }
    return {
      id: entry.id,
      source: entry.source,
      glb: `out_sand3d/${entry.id}.glb`,
      declaredJointCount: entry.joints.length,
      loadedBodyCount: bundle.bodies.length,
      loadedJointCount: bundle.bodies.filter((body) => body.joint).length,
      loadedColliderCount: bundle.bodies.reduce((sum, body) => sum + body.colliders.length, 0),
      loadMs: performance.now() - started,
      structure,
      structureResources: resources,
      failures: structure.flatMap((joint) => joint.failures),
    };
  } catch (error) {
    const loadFailure = failure(entry.id, null, "load", "load_or_structure_exception", errorMessage(error));
    return {
      id: entry.id,
      source: entry.source,
      glb: `out_sand3d/${entry.id}.glb`,
      declaredJointCount: entry.joints.length,
      loadedBodyCount: bundle?.bodies.length ?? 0,
      loadedJointCount: bundle?.bodies.filter((body) => body.joint).length ?? 0,
      loadedColliderCount: bundle?.bodies.reduce((sum, body) => sum + body.colliders.length, 0) ?? 0,
      loadMs: performance.now() - started,
      structure: entry.joints.map((jointName) => ({
        jointName,
        bodyName: null,
        connectedBodyName: null,
        kind: null,
        axis: null,
        limits: null,
        massKg: null,
        colliderCount: 0,
        connectedColliderCount: 0,
        drive: null,
        failures: [loadFailure],
      })),
      structureResources: resources,
      failures: [loadFailure],
    };
  } finally {
    if (bundle && !resources.disposeKhrBundleCalledTwice) {
      disposeKhrBundle(bundle);
      if (tracker) resources.disposedResources = tracker.disposed();
    }
  }
}

function blankEndpoint(target: number, tolerance: number): EndpointAudit {
  return {
    target,
    tolerance,
    initialCoordinate: null,
    finalCoordinate: null,
    closestCoordinate: null,
    closestAbsoluteError: Number.POSITIVE_INFINITY,
    minCoordinate: null,
    maxCoordinate: null,
    travelFromStart: 0,
    reached: false,
    stableFrames: 0,
    steps: 0,
    simulatedSec: 0,
    wallMs: 0,
  };
}

function runEndpoint(
  world: RAPIER.World,
  joint: LiveJoint,
  target: number,
  timeoutSec: number,
  stableFramesRequired: number,
): EndpointAudit {
  const span = joint.limits ? joint.limits[1] - joint.limits[0] : Math.max(1, Math.abs(target));
  const tolerance = Math.max(0.01, span * 0.03);
  const result = blankEndpoint(target, tolerance);
  const started = performance.now();
  if (!joint.drive || joint.kind === "fixed") return result;
  configureJointDrive(RAPIER, joint.rapierJoint, joint.kind, joint.drive, target);
  joint.parentBody.wakeUp();
  joint.childBody.wakeUp();
  const initial = joint.coordinate();
  result.initialCoordinate = initial;
  result.finalCoordinate = initial;
  result.closestCoordinate = initial;
  result.minCoordinate = initial;
  result.maxCoordinate = initial;
  result.closestAbsoluteError = Math.abs(initial - target);
  const maxSteps = Math.ceil(timeoutSec / URBAN_AUDIT_DT_SEC);
  for (let step = 0; step < maxSteps; step++) {
    world.step();
    result.steps++;
    const coordinate = joint.coordinate();
    if (!Number.isFinite(coordinate)) {
      result.finalCoordinate = coordinate;
      break;
    }
    result.finalCoordinate = coordinate;
    result.minCoordinate = Math.min(result.minCoordinate ?? coordinate, coordinate);
    result.maxCoordinate = Math.max(result.maxCoordinate ?? coordinate, coordinate);
    const error = Math.abs(coordinate - target);
    if (error < result.closestAbsoluteError) {
      result.closestAbsoluteError = error;
      result.closestCoordinate = coordinate;
    }
    if (error <= tolerance) result.stableFrames++;
    else result.stableFrames = 0;
    if (result.stableFrames >= stableFramesRequired) {
      result.reached = true;
      break;
    }
  }
  result.travelFromStart = result.closestCoordinate === null || !Number.isFinite(initial)
    ? 0
    : Math.abs(result.closestCoordinate - initial);
  result.simulatedSec = result.steps * URBAN_AUDIT_DT_SEC;
  result.wallMs = performance.now() - started;
  return result;
}

export async function auditUrbanJointMotion(
  entry: UrbanQueueEntry,
  jointName: string,
  options: Pick<UrbanAuditConfig, "cubicWaveRoot" | "defaultTimeoutSec" | "elevatorTimeoutSec" | "stableFramesRequired"> = {},
): Promise<MotionAudit> {
  const cubicWaveRoot = options.cubicWaveRoot ?? defaultCubicWaveRoot();
  const stableFramesRequired = options.stableFramesRequired ?? 30;
  const timeoutSec = entry.id.startsWith("c12_elevator_")
    ? options.elevatorTimeoutSec ?? 90
    : options.defaultTimeoutSec ?? 30;
  const resources = emptyResources();
  const result: MotionAudit = {
    jointName,
    kind: null,
    openTarget: null,
    closedTarget: null,
    open: null,
    closed: null,
    returnToInitialError: null,
    limitViolation: 0,
    hierarchyRepairs: 0,
    resources,
    failures: [],
  };
  let bundle: KhrAssetBundle | null = null;
  let tracker: ReturnType<typeof trackResources> | null = null;
  let world: RAPIER.World | null = null;
  let assembly: IndependentUrbanAssembly | null = null;
  let bundleDisposed = false;
  try {
    bundle = await loadBundle(entry, cubicWaveRoot);
    tracker = trackResources(bundle);
    resources.geometriesMaterialsTextures = tracker.count;
    result.hierarchyRepairs = attachJointedBodies(bundle);
    world = new RAPIER.World({ x: 0, y: 0, z: 0 });
    world.timestep = URBAN_AUDIT_DT_SEC;
    assembly = new IndependentUrbanAssembly(world, bundle);
    const joint = assembly.joints.get(jointName);
    if (!joint) {
      result.failures.push(failure(entry.id, jointName, "assembly", "unresolved_live_joint", "No live Rapier joint resolves"));
    } else {
      result.kind = joint.kind;
      if (joint.kind === "fixed" || !joint.limits || !joint.drive || !(joint.drive.stiffness !== undefined && joint.drive.stiffness > 0)) {
        result.failures.push(failure(entry.id, jointName, "assembly", "motion_prerequisite", "Joint lacks a movable kind, finite limits, or a position drive"));
      } else {
        result.openTarget = openTargetForLimits(joint.limits);
        result.closedTarget = closedTargetForLimits(joint.limits);
        const open = runEndpoint(world, joint, result.openTarget, timeoutSec, stableFramesRequired);
        result.open = open;
        const span = joint.limits[1] - joint.limits[0];
        const nonmovingEpsilon = Math.max(1e-4, span * 0.02);
        if (!Number.isFinite(open.finalCoordinate ?? Number.NaN)) {
          result.failures.push(failure(entry.id, jointName, "open", "nonfinite_coordinate", "Open coordinate became nonfinite"));
        }
        if (open.travelFromStart < nonmovingEpsilon) {
          result.failures.push(failure(entry.id, jointName, "open", "nonmoving_joint", "Joint did not move measurably toward open", {
            travel: open.travelFromStart,
            minimumTravel: nonmovingEpsilon,
          }));
        }
        if (!open.reached) {
          result.failures.push(failure(entry.id, jointName, "open", "open_target_not_reached", "Open target was not held for the required stable frames", {
            target: open.target,
            finalCoordinate: open.finalCoordinate ?? Number.NaN,
            closestCoordinate: open.closestCoordinate ?? Number.NaN,
            closestAbsoluteError: open.closestAbsoluteError,
            tolerance: open.tolerance,
            steps: open.steps,
          }));
        }
        const closed = runEndpoint(world, joint, result.closedTarget, timeoutSec, stableFramesRequired);
        result.closed = closed;
        if (!Number.isFinite(closed.finalCoordinate ?? Number.NaN)) {
          result.failures.push(failure(entry.id, jointName, "closed", "nonfinite_coordinate", "Closed coordinate became nonfinite"));
        }
        if (closed.travelFromStart < nonmovingEpsilon && open.travelFromStart >= nonmovingEpsilon) {
          result.failures.push(failure(entry.id, jointName, "closed", "nonmoving_return", "Joint did not move measurably toward closed", {
            travel: closed.travelFromStart,
            minimumTravel: nonmovingEpsilon,
          }));
        }
        if (!closed.reached) {
          result.failures.push(failure(entry.id, jointName, "closed", "closed_target_not_reached", "Closed target was not held for the required stable frames", {
            target: closed.target,
            finalCoordinate: closed.finalCoordinate ?? Number.NaN,
            closestCoordinate: closed.closestCoordinate ?? Number.NaN,
            closestAbsoluteError: closed.closestAbsoluteError,
            tolerance: closed.tolerance,
            steps: closed.steps,
          }));
        }
        if (open.initialCoordinate !== null && closed.finalCoordinate !== null) {
          result.returnToInitialError = Math.abs(closed.finalCoordinate - open.initialCoordinate);
        }
        const coordinates = [open.minCoordinate, open.maxCoordinate, closed.minCoordinate, closed.maxCoordinate]
          .filter((value): value is number => value !== null && Number.isFinite(value));
        for (const coordinate of coordinates) {
          result.limitViolation = Math.max(
            result.limitViolation,
            joint.limits[0] - coordinate,
            coordinate - joint.limits[1],
            0,
          );
        }
        if (result.limitViolation > 0.01) {
          result.failures.push(failure(entry.id, jointName, "closed", "limit_violation", "Measured coordinate exceeded authored limits", {
            limitViolation: result.limitViolation,
            lower: joint.limits[0],
            upper: joint.limits[1],
          }));
        }
      }
    }
  } catch (error) {
    result.failures.push(failure(entry.id, jointName, "assembly", "motion_exception", errorMessage(error)));
  } finally {
    if (world) {
      resources.bodiesBeforeDispose = world.bodies.len();
      resources.collidersBeforeDispose = world.colliders.len();
      resources.jointsBeforeDispose = world.impulseJoints.len();
      try {
        assembly?.dispose();
        resources.bodiesAfterDispose = world.bodies.len();
        resources.collidersAfterDispose = world.colliders.len();
        resources.jointsAfterDispose = world.impulseJoints.len();
        if (resources.bodiesAfterDispose !== 0 || resources.collidersAfterDispose !== 0 || resources.jointsAfterDispose !== 0) {
          result.failures.push(failure(entry.id, jointName, "cleanup", "rapier_resource_leak", "Rapier counts did not return to zero", {
            bodies: resources.bodiesAfterDispose,
            colliders: resources.collidersAfterDispose,
            joints: resources.jointsAfterDispose,
          }));
        }
      } catch (error) {
        result.failures.push(failure(entry.id, jointName, "cleanup", "rapier_dispose_exception", errorMessage(error)));
      }
    }
    if (bundle) {
      try {
        disposeKhrBundle(bundle);
        disposeKhrBundle(bundle);
        bundleDisposed = true;
        resources.disposeKhrBundleCalledTwice = true;
        resources.disposedResources = tracker?.disposed() ?? 0;
        if (resources.disposedResources !== resources.geometriesMaterialsTextures) {
          result.failures.push(failure(entry.id, jointName, "cleanup", "resource_leak", "Motion load did not dispose every resource", {
            resources: resources.geometriesMaterialsTextures,
            disposed: resources.disposedResources,
          }));
        }
      } catch (error) {
        result.failures.push(failure(entry.id, jointName, "cleanup", "bundle_dispose_exception", errorMessage(error)));
      }
    }
    world?.free();
    if (bundle && !bundleDisposed) disposeKhrBundle(bundle);
  }
  return result;
}

export async function runUrbanArticulatedAudit(config: UrbanAuditConfig = {}): Promise<UrbanAuditReport> {
  const started = performance.now();
  const cubicWaveRoot = config.cubicWaveRoot ?? defaultCubicWaveRoot();
  const discovery = discoverUrbanArticulatedAssets(cubicWaveRoot);
  const assets: UrbanAssetAudit[] = [];
  let completed = 0;
  for (const entry of discovery.entries) {
    const assetStarted = performance.now();
    const inspection = await inspectUrbanAsset(entry, cubicWaveRoot);
    const structureByName = new Map(inspection.structure.map((joint) => [joint.jointName, joint]));
    const motion: MotionAudit[] = [];
    for (const jointName of entry.joints) {
      if (config.jointFilter && !config.jointFilter(entry.id, jointName)) continue;
      const structure = structureByName.get(jointName);
      if (structure && structure.failures.length > 0) {
        motion.push({
          jointName,
          kind: structure.kind,
          openTarget: null,
          closedTarget: null,
          open: null,
          closed: null,
          returnToInitialError: null,
          limitViolation: 0,
          hierarchyRepairs: 0,
          resources: emptyResources(),
          failures: [failure(entry.id, jointName, "assembly", "structure_prerequisite", "Motion skipped because structural validation failed")],
        });
      } else {
        motion.push(await auditUrbanJointMotion(entry, jointName, config));
      }
    }
    const asset: UrbanAssetAudit = {
      ...inspection,
      motion,
      wallMs: performance.now() - assetStarted,
      failures: [...inspection.failures, ...motion.flatMap((joint) => joint.failures)],
    };
    assets.push(asset);
    completed++;
    config.onAssetComplete?.(asset, completed, discovery.entries.length);
  }
  const failures = assets.flatMap((asset) => asset.failures);
  const endpoints = assets.flatMap((asset) => asset.motion.flatMap((joint) => [joint.open, joint.closed]));
  const resources = assets.reduce((sum, asset) => sum + asset.structureResources.geometriesMaterialsTextures
    + asset.motion.reduce((inner, joint) => inner + joint.resources.geometriesMaterialsTextures, 0), 0);
  const disposedResources = assets.reduce((sum, asset) => sum + asset.structureResources.disposedResources
    + asset.motion.reduce((inner, joint) => inner + joint.resources.disposedResources, 0), 0);
  const escalatorIds = discovery.nonArticulatedIds.filter((id) => id.includes("escalator"));
  return {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    scope: {
      kind: "generic-joint-motion",
      playerTraversal: false,
      fullMechanismSequences: false,
      automaticSensorSequences: false,
      notes: [
        "Each declared revolute/prismatic joint is driven independently to authored open and closed targets with real Rapier stepping.",
        "No player traversal, elevator floor-call sequence, drawbridge interlock sequence, entrance proximity sensor sequence, or escalator ride is asserted.",
        escalatorIds.length > 0
          ? `Escalator queue entries declare no joints and therefore have no generic joint-motion cases: ${escalatorIds.join(", ")}.`
          : "No escalator queue entries were discovered.",
      ],
    },
    configuration: {
      timestepSec: URBAN_AUDIT_DT_SEC,
      gravityMps2: 0,
      fixedRoots: true,
      stableFramesRequired: config.stableFramesRequired ?? 30,
      defaultTimeoutSec: config.defaultTimeoutSec ?? 30,
      elevatorTimeoutSec: config.elevatorTimeoutSec ?? 90,
      angularLinearAbsoluteTolerance: 0.01,
      spanToleranceFraction: 0.03,
      nonmovingSpanFraction: 0.02,
      originalLimitsAndDriveGains: true,
      freshLoadAndWorldPerJoint: true,
    },
    discovery,
    totals: {
      queueAssets: discovery.queueAssetCount,
      articulatedAssets: discovery.articulatedAssetCount,
      declaredJoints: discovery.declaredJointCount,
      assetPassCount: assets.filter((asset) => asset.failures.length === 0).length,
      assetFailCount: assets.filter((asset) => asset.failures.length > 0).length,
      structuralJointPassCount: assets.reduce((sum, asset) => sum + asset.structure.filter((joint) => joint.failures.length === 0 && joint.jointName !== "<asset>").length, 0),
      structuralJointFailCount: assets.reduce((sum, asset) => sum + asset.structure.filter((joint) => joint.failures.length > 0 && joint.jointName !== "<asset>").length, 0),
      motionJointPassCount: assets.reduce((sum, asset) => sum + asset.motion.filter((joint) => joint.failures.length === 0).length, 0),
      motionJointFailCount: assets.reduce((sum, asset) => sum + asset.motion.filter((joint) => joint.failures.length > 0).length, 0),
      endpointPassCount: endpoints.filter((endpoint) => endpoint?.reached).length,
      endpointFailCount: endpoints.filter((endpoint) => endpoint && !endpoint.reached).length,
      failureCount: failures.length,
      wallMs: performance.now() - started,
      rapierSteps: endpoints.reduce((sum, endpoint) => sum + (endpoint?.steps ?? 0), 0),
      simulatedSec: endpoints.reduce((sum, endpoint) => sum + (endpoint?.simulatedSec ?? 0), 0),
      resources,
      disposedResources,
    },
    failures,
    assets,
  };
}
