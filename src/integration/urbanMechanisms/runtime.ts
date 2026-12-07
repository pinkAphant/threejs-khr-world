import * as THREE from "three";
import RAPIER from "@dimforge/rapier3d-compat";
import {
  applyRapierBodyMass,
  buildJointRuntime,
  createRapierImpulseJoint,
  planAssembly,
  type JointRuntime,
  type KhrAssetBundle,
  type KhrColliderSpec,
} from "@khr3/core";
import type { EscalatorController } from "../../core/escalatorController";

export type Vec3 = readonly [number, number, number];

export interface HeadlessKhrAssemblyOptions {
  rapier: typeof RAPIER;
  world: RAPIER.World;
  bundle: KhrAssetBundle;
  fixedRoot?: boolean;
  position?: Vec3;
}

function quaternion(tuple: readonly [number, number, number, number]): RAPIER.Quaternion {
  return { x: tuple[0], y: tuple[1], z: tuple[2], w: tuple[3] };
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
): RAPIER.Collider {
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
      if (!convex) throw new Error(`Invalid convex hull collider ${shape.meshNodeName}`);
      desc = convex;
      break;
    }
    case "trimesh":
      desc = RAPIER.ColliderDesc.trimesh(shape.vertices, shape.indices, 144);
      break;
    case "plane":
      desc = RAPIER.ColliderDesc.cuboid(1000, 0.05, 1000);
      break;
    default:
      throw new Error(`Unsupported collider shape: ${(shape as { type: string }).type}`);
  }
  desc
    .setTranslation(...position)
    .setRotation(quaternion(rotation))
    .setDensity(0);
  if (spec.friction !== undefined) desc.setFriction(spec.friction);
  if (spec.restitution !== undefined) desc.setRestitution(spec.restitution);
  const frictionRule = combineRule(spec.frictionCombine);
  const restitutionRule = combineRule(spec.restitutionCombine);
  if (frictionRule !== undefined) desc.setFrictionCombineRule(frictionRule);
  if (restitutionRule !== undefined) desc.setRestitutionCombineRule(restitutionRule);
  if (spec.collisionGroups !== undefined) {
    desc.setCollisionGroups(spec.collisionGroups);
    desc.setSolverGroups(spec.collisionGroups);
  }
  return world.createCollider(desc, body);
}

/**
 * Repairs presentation hierarchy without changing authored physics transforms.
 * Sand3D exports jointed siblings, while KhrAssembly requires child bodies to be
 * scene descendants. attach() preserves every world matrix. Cab button geometry
 * was merged into the right wall by the exporter, so named hit/visible meshes are
 * restored at the declared control positions on that moving wall.
 */
export const ELEVATOR_ASSEMBLY_COLLISION_GROUPS = 0x0004fffb;

export function prepareUrbanMechanismBundle(bundle: KhrAssetBundle): KhrAssetBundle {
  bundle.scene.updateMatrixWorld(true);
  const byName = new Map(bundle.bodies.map((body) => [body.nodeName, body]));
  if (byName.has("elevator_lift")) {
    for (const body of bundle.bodies) {
      for (const collider of body.colliders) collider.collisionGroups = ELEVATOR_ASSEMBLY_COLLISION_GROUPS;
    }
  }

  // Preserve authored motors while accounting for the inertia actually attached
  // to each joint. The source damping is only a lower bound; severe underdamping
  // otherwise launches riders and drives the 24 t bascule through its stops.
  // A damping ratio of 1.5 keeps the real leaf inside both limits at 120 Hz.
  for (const body of bundle.bodies) {
    const joint = body.joint;
    if (!joint) continue;
    let effectiveInertia = body.mass;
    if (body.nodeName === "elevator_lift") {
      effectiveInertia = 0;
      const moving = new Set<string>([body.nodeName]);
      let changed = true;
      while (changed) {
        changed = false;
        for (const candidate of bundle.bodies) {
          if (candidate.joint && moving.has(candidate.joint.connectedNodeName) && !moving.has(candidate.nodeName)) {
            moving.add(candidate.nodeName);
            changed = true;
          }
        }
      }
      for (const name of moving) effectiveInertia += byName.get(name)!.mass;
    } else if (joint.kind === "revolute") {
      effectiveInertia = joint.axis.reduce((sum, axis, index) => sum + axis * axis * body.inertiaDiagonal[index], 0);
      const centerNormSq = body.centerOfMass.reduce((sum, value) => sum + value * value, 0);
      const centerAlongAxis = joint.axis.reduce((sum, axis, index) => sum + axis * body.centerOfMass[index], 0);
      const gravityLeverArm = Math.sqrt(Math.max(0, centerNormSq - centerAlongAxis * centerAlongAxis));
      if (gravityLeverArm > 0) {
        // The exported 180 N·m/rad placeholder cannot lift these SI-mass mechanisms.
        // Keep worst-case static sag below 0.005 rad, inside the controller tolerance.
        const gravityStiffness = body.mass * 9.81 * gravityLeverArm / 0.005;
        for (const drive of new Set([joint.drive, ...joint.drives])) {
          if (drive) drive.stiffness = Math.max(drive.stiffness ?? 0, gravityStiffness);
        }
      }
    }
    const drives = new Set([joint.drive, ...joint.drives]);
    for (const drive of drives) {
      if (!drive?.stiffness || drive.stiffness <= 0 || !(effectiveInertia > 0)) continue;
      drive.damping = Math.max(drive.damping ?? 0, 3 * Math.sqrt(drive.stiffness * effectiveInertia));
    }
  }

  const visited = new Set<string>();
  const attachBody = (nodeName: string): void => {
    if (visited.has(nodeName)) return;
    visited.add(nodeName);
    const body = byName.get(nodeName);
    if (!body?.joint) return;
    const parent = byName.get(body.joint.connectedNodeName);
    if (!parent) throw new Error(`Missing scene parent ${body.joint.connectedNodeName}`);
    attachBody(parent.nodeName);
    if (body.object.parent !== parent.object) parent.object.attach(body.object);
  };
  for (const body of bundle.bodies) attachBody(body.nodeName);
  bundle.scene.updateMatrixWorld(true);

  const rightWall = bundle.scene.getObjectByName("lift_cab_right_lock");
  if (rightWall && !bundle.scene.getObjectByName("cab_floor_0")) {
    const bounds = new THREE.Box3().setFromObject(rightWall);
    if (!bounds.isEmpty()) {
      const geometry = new THREE.BoxGeometry(0.035, 0.09, 0.09);
      const material = new THREE.MeshStandardMaterial({
        color: "#f8c44f",
        emissive: "#d97706",
        emissiveIntensity: 0.8,
        roughness: 0.35,
      });
      for (let floor = 0; floor < 3; floor++) {
        const button = new THREE.Mesh(geometry, material);
        button.name = `cab_floor_${floor}`;
        button.position.set(bounds.min.x - 0.025, bounds.min.y + 1.05 + floor * 0.16, bounds.max.z - 0.3);
        rightWall.attach(button);
      }
    }
  }
  bundle.scene.updateMatrixWorld(true);
  return bundle;
}

/**
 * Headless counterpart of KhrAssembly. It uses KHR3's own assembly planner,
 * joint factory, coordinate measurement, and drive configuration with real Rapier.
 * Browser scenes should use KhrAssembly; this class exists for deterministic proof.
 */
export class HeadlessKhrAssembly {
  readonly bodies = new Map<string, RAPIER.RigidBody>();
  readonly joints = new Map<string, JointRuntime>();
  private readonly world: RAPIER.World;
  private disposed = false;

  constructor(options: HeadlessKhrAssemblyOptions) {
    const { rapier, world, bundle, fixedRoot = false } = options;
    const offset = new THREE.Vector3(...(options.position ?? [0, 0, 0]));
    this.world = world;
    prepareUrbanMechanismBundle(bundle);
    const plans = planAssembly(bundle);
    for (const plan of plans) {
      const rootPosition = new THREE.Vector3(...plan.spec.localPosition).add(offset);
      const rootRotation = new THREE.Quaternion(...plan.spec.localQuaternion).normalize();
      const rootDesc = plan.spec.isKinematic
        ? fixedRoot ? RAPIER.RigidBodyDesc.fixed() : RAPIER.RigidBodyDesc.kinematicPositionBased()
        : RAPIER.RigidBodyDesc.dynamic();
      rootDesc
        .setTranslation(rootPosition.x, rootPosition.y, rootPosition.z)
        .setRotation(quaternion(plan.spec.localQuaternion))
        .setCanSleep(false);
      if (plan.spec.gravityFactor !== undefined) rootDesc.setGravityScale(plan.spec.gravityFactor);
      const rootBody = world.createRigidBody(rootDesc);
      this.bodies.set(plan.spec.nodeName, rootBody);
      for (const collider of plan.colliders) {
        createCollider(world, rootBody, collider.spec, collider.position, collider.quaternion);
      }
      if (plan.lumpedMass) applyRapierBodyMass(rootBody, plan.lumpedMass, world);

      for (const part of plan.parts) {
        const parent = part.parent
          ? this.bodies.get(part.parent.spec.nodeName)
          : rootBody;
        if (!parent) throw new Error(`Missing parent body for ${part.spec.nodeName}`);
        const partPosition = new THREE.Vector3(...part.restRelRootPos)
          .applyQuaternion(rootRotation)
          .add(rootPosition);
        const desc = part.spec.isKinematic
          ? RAPIER.RigidBodyDesc.kinematicPositionBased()
          : RAPIER.RigidBodyDesc.dynamic();
        desc
          .setTranslation(partPosition.x, partPosition.y, partPosition.z)
          .setRotation(quaternion(part.restRelRootQuat))
          .setCanSleep(false);
        if (part.spec.gravityFactor !== undefined) desc.setGravityScale(part.spec.gravityFactor);
        const body = world.createRigidBody(desc);
        this.bodies.set(part.spec.nodeName, body);
        for (const collider of part.colliders) {
          createCollider(world, body, collider.spec, collider.position, collider.quaternion);
        }
        if (part.lumpedMass) applyRapierBodyMass(body, part.lumpedMass, world);

        const rapierJoint = createRapierImpulseJoint(
          rapier,
          world,
          parent,
          body,
          part.joint,
          part.restRelParentPos,
          [0, 0, 0],
          part.axisParent,
          part.axisChild,
          part.restRelParentQuat,
        );
        const runtime = buildJointRuntime({
          rapier,
          world,
          nodeName: part.spec.nodeName,
          role: part.joint.role,
          kind: part.joint.kind,
          object: part.spec.object,
          axisParent: part.axisParent,
          anchorParent: part.restRelParentPos,
          limits: part.joint.limits,
          drive: part.joint.drive,
          breakaway: part.spec.breakaway,
          rapierJoint,
          parentBody: parent,
          childBody: body,
        });
        this.joints.set(part.spec.nodeName, runtime);
      }
    }
  }

  body(nodeName: string): RAPIER.RigidBody | null {
    return this.bodies.get(nodeName) ?? null;
  }

  joint(nodeName: string): JointRuntime | null {
    return this.joints.get(nodeName) ?? null;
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

/** Persistent physical counterbalance for the authored moving cab tree, excluding riders. */
export function applyElevatorCounterweight(
  liftBody: RAPIER.RigidBody,
  bundle: KhrAssetBundle,
  gravityMps2 = 9.81,
): () => void {
  const byName = new Map(bundle.bodies.map((body) => [body.nodeName, body]));
  const moving = new Set<string>(["elevator_lift"]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const body of bundle.bodies) {
      if (body.joint && moving.has(body.joint.connectedNodeName) && !moving.has(body.nodeName)) {
        moving.add(body.nodeName);
        changed = true;
      }
    }
  }
  let movingMassKg = 0;
  for (const name of moving) movingMassKg += byName.get(name)!.mass;
  liftBody.resetForces(false);
  liftBody.addForce({ x: 0, y: movingMassKg * gravityMps2, z: 0 }, true);
  return () => {
    if (liftBody.isValid()) liftBody.resetForces(false);
  };
}

export interface RiderBodyOptions {
  kind: "player" | "luggage";
  position: Vec3;
  massKg: number;
}

/** Dynamic, upright bodies stand in for the same Rapier collision shapes used by the scene. */
export function createRiderBody(world: RAPIER.World, options: RiderBodyOptions): RAPIER.RigidBody {
  if (!(options.massKg > 0) || !Number.isFinite(options.massKg)) throw new RangeError("Rider mass must be finite and positive");
  const body = world.createRigidBody(
    RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(...options.position)
      .setAdditionalMass(options.massKg)
      .setCanSleep(false)
      .setCcdEnabled(true)
      .lockRotations(),
  );
  const collider = options.kind === "player"
    ? RAPIER.ColliderDesc.capsule(0.4, 0.3)
    : RAPIER.ColliderDesc.capsule(0.05, 0.25);
  world.createCollider(collider.setDensity(0).setFriction(0.85).setRestitution(0), body);
  return body;
}

export interface EscalatorRiderAdapterOptions {
  id: string;
  origin: Vec3;
  footOffsetM: number;
}

/**
 * Converts the controller's supported-path displacement into physical body velocity.
 * Rapier still owns gravity, contacts, and final transforms; no rider teleport occurs.
 */
export class EscalatorRiderAdapter {
  private readonly controller: EscalatorController;
  private readonly body: RAPIER.RigidBody;
  private readonly options: EscalatorRiderAdapterOptions;
  private previous: readonly [number, number, number] | null = null;

  constructor(
    controller: EscalatorController,
    body: RAPIER.RigidBody,
    options: EscalatorRiderAdapterOptions,
  ) {
    this.controller = controller;
    this.body = body;
    this.options = options;
  }

  attach(): void {
    const translation = this.body.translation();
    const local: [number, number, number] = [
      translation.x - this.options.origin[0],
      translation.y - this.options.footOffsetM - this.options.origin[1],
      translation.z - this.options.origin[2],
    ];
    this.previous = this.controller.attachRider(this.options.id, local).position;
  }

  update(dtSec: number): void {
    if (!Number.isFinite(dtSec) || dtSec <= 0) throw new RangeError("Rider adapter dt must be finite and positive");
    const rider = this.controller.rider(this.options.id);
    if (!rider) {
      this.previous = null;
      return;
    }
    const previous = this.previous ?? rider.position;
    const translation = this.body.translation();
    const target = [
      rider.position[0] + this.options.origin[0],
      rider.position[1] + this.options.origin[1] + this.options.footOffsetM,
      rider.position[2] + this.options.origin[2],
    ] as const;
    const actual = [translation.x, translation.y, translation.z] as const;
    const correctionGain = 10;
    const velocity = target.map((targetValue, index) => (
      (targetValue - actual[index]) * correctionGain
      + (rider.position[index] - previous[index]) / dtSec
    ));
    this.body.setLinvel({ x: velocity[0], y: velocity[1], z: velocity[2] }, true);
    this.previous = [...rider.position];
  }

  detach(): void {
    this.controller.detachRider(this.options.id);
    this.previous = null;
  }
}

export type UrbanMechanismControl =
  | { mechanism: "elevator"; action: "call" | "selectFloor"; floor: number }
  | { mechanism: "escalator"; action: "direction"; direction: "up" | "down" }
  | { mechanism: "drawbridge"; action: "toggle" };

export function resolveUrbanMechanismControl(name: string): UrbanMechanismControl | null {
  let match = /^call_floor_([0-2])$/.exec(name);
  if (match) return { mechanism: "elevator", action: "call", floor: Number(match[1]) };
  match = /^cab_floor_([0-2])$/.exec(name);
  if (match) return { mechanism: "elevator", action: "selectFloor", floor: Number(match[1]) };
  if (name === "escalator_direction_up" || name === "escalator_direction_down") {
    return { mechanism: "escalator", action: "direction", direction: name.endsWith("_up") ? "up" : "down" };
  }
  if (name === "drawbridge_toggle") return { mechanism: "drawbridge", action: "toggle" };
  return null;
}
