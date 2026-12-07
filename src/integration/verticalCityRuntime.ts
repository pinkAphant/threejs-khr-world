import { readFile } from "node:fs/promises";
import path from "node:path";
import * as THREE from "three";
import RAPIER from "@dimforge/rapier3d-compat";
import {
  Ex,
  poseFromJSON,
  poseToFloat,
  yawStepToQuaternion,
  type PiecePoseJSON,
} from "@khr3/c12";
import {
  applyRapierBodyMass,
  buildJointRuntime,
  cloneKhrBundle,
  createRapierImpulseJoint,
  disposeKhrBundle,
  loadKhrGlb,
  openTargetForLimits,
  planAssembly,
  type JointRuntime,
  type KhrAssetBundle,
  type KhrColliderSpec,
} from "@khr3/core";
import { ElevatorController } from "../core/elevatorController";
import { ESCALATOR_PATH_LENGTH_M, EscalatorController } from "../core/escalatorController";
import { HotelEntranceController, type HotelEntranceJoint } from "../core/hotelEntranceController";
import {
  EscalatorRiderAdapter,
  HeadlessKhrAssembly,
  applyElevatorCounterweight,
  createRiderBody,
} from "./urbanMechanisms/runtime";
import type {
  VerticalCityMechanism,
  VerticalCityModule,
  VerticalCityRecipe,
  VerticalExactScalar,
} from "./verticalCityRecipe";

const DT = 1 / 120;
type Vec3 = readonly [number, number, number];
type Quat = readonly [number, number, number, number];

export interface VerticalCityResourceCounts {
  geometries: number;
  materials: number;
  textures: number;
}

export interface VerticalCityInstance {
  id: string;
  asset: string;
  bundle: KhrAssetBundle;
  assembly: VerticalCityStaticAssembly | HeadlessKhrAssembly;
  source: "authored" | "rci";
}

export interface LoadedVerticalCity {
  recipe: VerticalCityRecipe;
  scene: THREE.Group;
  world: RAPIER.World;
  templates: Map<string, KhrAssetBundle>;
  instances: VerticalCityInstance[];
  mechanisms: Map<string, HeadlessKhrAssembly>;
  resourceCounts: VerticalCityResourceCounts;
  counts: {
    authoredModules: number;
    rciLots: number;
    instances: number;
    uniqueGlbs: number;
    meshes: number;
    bodies: number;
    colliders: number;
    joints: number;
  };
  dispose(): void;
}

export interface VerticalCityLoadOptions {
  recipe: VerticalCityRecipe;
  assetDirectory: string;
  rapier: typeof RAPIER;
}

function quaternion(tuple: Quat): RAPIER.Quaternion {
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
  position: Vec3,
  rotation: Quat,
): RAPIER.Collider {
  const shape = spec.shape;
  let desc: RAPIER.ColliderDesc;
  switch (shape.type) {
    case "box": desc = RAPIER.ColliderDesc.cuboid(shape.size[0] / 2, shape.size[1] / 2, shape.size[2] / 2); break;
    case "sphere": desc = RAPIER.ColliderDesc.ball(shape.radius); break;
    case "cylinder": desc = RAPIER.ColliderDesc.cylinder(shape.height / 2, shape.radiusTop); break;
    case "capsule": desc = RAPIER.ColliderDesc.capsule(shape.height / 2, shape.radiusTop); break;
    case "convexHull": {
      const convex = RAPIER.ColliderDesc.convexHull(shape.vertices);
      if (!convex) throw new Error(`Invalid convex hull collider ${shape.meshNodeName}`);
      desc = convex;
      break;
    }
    case "trimesh": desc = RAPIER.ColliderDesc.trimesh(shape.vertices, shape.indices, 144); break;
    case "plane": desc = RAPIER.ColliderDesc.cuboid(1000, 0.05, 1000); break;
    default: throw new Error(`Unsupported collider shape: ${(shape as { type: string }).type}`);
  }
  desc.setTranslation(...position).setRotation(quaternion(rotation)).setDensity(0);
  if (spec.friction !== undefined) desc.setFriction(spec.friction);
  if (spec.restitution !== undefined) desc.setRestitution(spec.restitution);
  const frictionRule = combineRule(spec.frictionCombine);
  const restitutionRule = combineRule(spec.restitutionCombine);
  if (frictionRule !== undefined) desc.setFrictionCombineRule(frictionRule);
  if (restitutionRule !== undefined) desc.setRestitutionCombineRule(restitutionRule);
  if (spec.collisionGroups !== undefined) desc.setCollisionGroups(spec.collisionGroups).setSolverGroups(spec.collisionGroups);
  return world.createCollider(desc, body);
}

/** Yaw-capable fixed-root counterpart used for composed static and door-bearing city modules. */
export class VerticalCityStaticAssembly {
  readonly bodies = new Map<string, RAPIER.RigidBody>();
  readonly joints = new Map<string, JointRuntime>();
  private disposed = false;

  constructor(private readonly options: {
    rapier: typeof RAPIER;
    world: RAPIER.World;
    bundle: KhrAssetBundle;
    position: Vec3;
    rotation: Quat;
  }) {
    const { rapier, world, bundle } = options;
    const offset = new THREE.Vector3(...options.position);
    const offsetRotation = new THREE.Quaternion(...options.rotation).normalize();
    for (const plan of planAssembly(bundle)) {
      const rootRotation = offsetRotation.clone().multiply(new THREE.Quaternion(...plan.spec.localQuaternion)).normalize();
      const rootPosition = new THREE.Vector3(...plan.spec.localPosition).applyQuaternion(offsetRotation).add(offset);
      const rootDesc = plan.spec.isKinematic ? RAPIER.RigidBodyDesc.fixed() : RAPIER.RigidBodyDesc.dynamic();
      rootDesc.setTranslation(rootPosition.x, rootPosition.y, rootPosition.z)
        .setRotation(quaternion([rootRotation.x, rootRotation.y, rootRotation.z, rootRotation.w])).setCanSleep(false);
      if (plan.spec.gravityFactor !== undefined) rootDesc.setGravityScale(plan.spec.gravityFactor);
      const rootBody = world.createRigidBody(rootDesc);
      this.bodies.set(plan.spec.nodeName, rootBody);
      for (const collider of plan.colliders) createCollider(world, rootBody, collider.spec, collider.position, collider.quaternion);
      if (plan.lumpedMass) applyRapierBodyMass(rootBody, plan.lumpedMass, world);
      for (const part of plan.parts) {
        const parent = part.parent ? this.bodies.get(part.parent.spec.nodeName) : rootBody;
        if (!parent) throw new Error(`Missing parent body for ${part.spec.nodeName}`);
        const partPosition = new THREE.Vector3(...part.restRelRootPos).applyQuaternion(offsetRotation).add(rootPosition);
        const partRotation = offsetRotation.clone().multiply(new THREE.Quaternion(...part.restRelRootQuat)).normalize();
        const desc = part.spec.isKinematic ? RAPIER.RigidBodyDesc.kinematicPositionBased() : RAPIER.RigidBodyDesc.dynamic();
        desc.setTranslation(partPosition.x, partPosition.y, partPosition.z)
          .setRotation(quaternion([partRotation.x, partRotation.y, partRotation.z, partRotation.w])).setCanSleep(false);
        if (part.spec.gravityFactor !== undefined) desc.setGravityScale(part.spec.gravityFactor);
        const body = world.createRigidBody(desc);
        this.bodies.set(part.spec.nodeName, body);
        for (const collider of part.colliders) createCollider(world, body, collider.spec, collider.position, collider.quaternion);
        if (part.lumpedMass) applyRapierBodyMass(body, part.lumpedMass, world);
        const rapierJoint = createRapierImpulseJoint(
          rapier, world, parent, body, part.joint, part.restRelParentPos, [0, 0, 0],
          part.axisParent, part.axisChild, part.restRelParentQuat,
        );
        this.joints.set(part.spec.nodeName, buildJointRuntime({
          rapier, world, nodeName: part.spec.nodeName, role: part.joint.role, kind: part.joint.kind,
          object: part.spec.object, axisParent: part.axisParent, anchorParent: part.restRelParentPos,
          limits: part.joint.limits, drive: part.joint.drive, breakaway: part.spec.breakaway,
          rapierJoint, parentBody: parent, childBody: body,
        }));
      }
    }
  }

  joint(name: string): JointRuntime | null { return this.joints.get(name) ?? null; }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const body of this.bodies.values()) if (body.isValid()) this.options.world.removeRigidBody(body);
    this.joints.clear();
    this.bodies.clear();
  }
}

function exactFloat(scalar: VerticalExactScalar): number {
  return Ex.toFloat(Ex.exact(BigInt(scalar.a), BigInt(scalar.b), scalar.k));
}

function modulePose(module: VerticalCityModule): { position: [number, number, number]; rotation: Quat } {
  return {
    position: [
      exactFloat(module.worldPoseMmExact.x) / 1000,
      exactFloat(module.worldPoseMmExact.up) / 1000,
      exactFloat(module.worldPoseMmExact.z_ground) / 1000,
    ],
    rotation: yawStepToQuaternion(module.worldYaw),
  };
}

function resourceCounts(scene: THREE.Object3D): VerticalCityResourceCounts & { meshes: number } {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();
  let meshes = 0;
  scene.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    meshes += 1;
    geometries.add(object.geometry);
    for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
      materials.add(material);
      for (const value of Object.values(material)) if (value instanceof THREE.Texture) textures.add(value);
    }
  });
  return { geometries: geometries.size, materials: materials.size, textures: textures.size, meshes };
}

export async function loadVerticalCity(options: VerticalCityLoadOptions): Promise<LoadedVerticalCity> {
  const { recipe, assetDirectory, rapier } = options;
  const rciAssets = recipe.rciLots.map((lot) => ({ lot, glb: `${lot.assetId}.glb` }));
  const required = new Map<string, string>();
  for (const module of recipe.modules) required.set(module.glb, module.glb);
  for (const { glb } of rciAssets) required.set(glb, glb);
  const templates = new Map<string, KhrAssetBundle>();
  const instances: VerticalCityInstance[] = [];
  const mechanisms = new Map<string, HeadlessKhrAssembly>();
  const scene = new THREE.Group();
  scene.name = "vertical-city-from-serialized-recipe";
  const world = new rapier.World({ x: 0, y: -9.81, z: 0 });
  world.timestep = DT;
  let disposed = false;
  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    for (const instance of instances) {
      instance.assembly.dispose();
      disposeKhrBundle(instance.bundle);
    }
    for (const bundle of templates.values()) disposeKhrBundle(bundle);
    scene.clear();
    instances.length = 0;
    mechanisms.clear();
  };
  try {
    for (const glb of required.keys()) {
      templates.set(glb, await loadKhrGlb(await readFile(path.join(assetDirectory, glb))));
    }
    const add = (id: string, asset: string, glb: string, bundle: KhrAssetBundle, position: Vec3, rotation: Quat, source: "authored" | "rci", mechanism?: VerticalCityMechanism): void => {
      const assembly = mechanism
        ? new HeadlessKhrAssembly({ rapier, world, bundle, fixedRoot: true, position })
        : new VerticalCityStaticAssembly({ rapier, world, bundle, position, rotation });
      bundle.scene.position.set(...position);
      bundle.scene.quaternion.set(...rotation);
      bundle.scene.updateMatrixWorld(true);
      scene.add(bundle.scene);
      instances.push({ id, asset, bundle, assembly, source });
      if (mechanism) mechanisms.set(mechanism.id, assembly as HeadlessKhrAssembly);
    };
    for (const module of recipe.modules) {
      const mechanism = recipe.liveMechanisms.find((candidate) => candidate.assemblyId === module.assemblyId);
      const pose = modulePose(module);
      add(module.id, module.asset, module.glb, cloneKhrBundle(templates.get(module.glb)!), pose.position, pose.rotation, "authored", mechanism);
    }
    for (const { lot, glb } of rciAssets) {
      const pose = poseToFloat(poseFromJSON(lot.pose));
      add(lot.id, lot.assetId, glb, cloneKhrBundle(templates.get(glb)!), pose.position, pose.quaternion, "rci");
    }
    const resources = resourceCounts(scene);
    return {
      recipe, scene, world, templates, instances, mechanisms,
      resourceCounts: { geometries: resources.geometries, materials: resources.materials, textures: resources.textures },
      counts: {
        authoredModules: recipe.modules.length,
        rciLots: recipe.rciLots.length,
        instances: instances.length,
        uniqueGlbs: templates.size,
        meshes: resources.meshes,
        bodies: world.bodies.len(),
        colliders: world.colliders.len(),
        joints: world.impulseJoints.len(),
      },
      dispose,
    };
  } catch (error) {
    dispose();
    throw error;
  }
}

interface CheckBase {
  recipe: VerticalCityRecipe;
  assetDirectory: string;
  rapier: typeof RAPIER;
}

export interface VerticalCityCheckResult {
  id: string;
  status: "run" | "failedDependent";
  error?: string;
}

export interface ElevatorCheckResult extends VerticalCityCheckResult {
  visitedFloors: number[];
  maxFloorErrorM: number;
  maxRiderErrorM: number;
  maxUnsafeMovingFrames: number;
}

function mechanismPosition(mechanism: VerticalCityMechanism): [number, number, number] {
  return poseToFloat(poseFromJSON(mechanism.origin)).position;
}

async function mechanismBundle(options: CheckBase, asset: string): Promise<KhrAssetBundle> {
  return loadKhrGlb(await readFile(path.join(options.assetDirectory, `${asset}.glb`)));
}

export async function runVerticalCityElevatorCheck(options: CheckBase & { mechanismId: string }): Promise<ElevatorCheckResult> {
  const mechanism = options.recipe.liveMechanisms.find((candidate) => candidate.id === options.mechanismId && candidate.kind === "elevator");
  if (!mechanism) throw new Error(`Unknown city elevator ${options.mechanismId}`);
  const result: ElevatorCheckResult = { id: mechanism.id, status: "failedDependent", visitedFloors: [], maxFloorErrorM: 0, maxRiderErrorM: 0, maxUnsafeMovingFrames: 0 };
  const world = new options.rapier.World({ x: 0, y: -9.81, z: 0 });
  world.timestep = DT;
  let bundle: KhrAssetBundle | undefined;
  try {
    bundle = await mechanismBundle(options, mechanism.asset);
    const position = mechanismPosition(mechanism);
    const assembly = new HeadlessKhrAssembly({ rapier: options.rapier, world, bundle, fixedRoot: true, position });
    applyElevatorCounterweight(assembly.body("elevator_lift")!, bundle);
    const controller = new ElevatorController((name) => assembly.joint(name), { dwellSec: 1 });
    const step = (): void => { controller.update(DT); world.step(); };
    for (let index = 0; index < 10 / DT; index++) step();
    const lift = assembly.body("elevator_lift")!;
    const rider = createRiderBody(world, { kind: "player", position: [position[0] - 0.25, position[1] + lift.translation().y + 0.75, position[2] + 0.15], massKg: 75 });
    // lift.translation() is already world-space; correct the initial local offset explicitly.
    rider.setTranslation({ x: position[0] - 0.25, y: lift.translation().y + 0.75, z: position[2] + 0.15 }, true);
    const initialRiderY = rider.translation().y;
    result.visitedFloors.push(0);
    let unsafeFrames = 0;
    const waitFor = (predicate: () => boolean, seconds: number, label: string): void => {
      for (let index = 0; index < seconds / DT; index++) {
        step();
        const snapshot = controller.snapshot();
        if (snapshot.phase === "moving" && Object.values(snapshot.doors).some((door) => !door.closed)) {
          unsafeFrames += 1;
          result.maxUnsafeMovingFrames = Math.max(result.maxUnsafeMovingFrames, unsafeFrames);
        } else unsafeFrames = 0;
        if (predicate()) return;
      }
      throw new Error(`${label} timed out: ${JSON.stringify(controller.snapshot())}`);
    };
    for (const floor of [2, 1, 0]) {
      if (!controller.selectFloor(floor)) throw new Error(`Elevator rejected floor ${floor}`);
      waitFor(() => controller.snapshot().phase === "open" && controller.snapshot().currentFloor === floor, 100, `Floor ${floor}`);
      const snapshot = controller.snapshot();
      result.visitedFloors.push(floor);
      result.maxFloorErrorM = Math.max(result.maxFloorErrorM, Math.abs(snapshot.liftCoordinate - controller.floorsM[floor]));
      waitFor(() => Math.abs(rider.linvel().y) < 0.08, 20, `Rider settling at ${floor}`);
      result.maxRiderErrorM = Math.max(result.maxRiderErrorM, Math.abs(rider.translation().y - initialRiderY - controller.floorsM[floor]));
    }
    if (result.maxFloorErrorM > 0.035 || result.maxRiderErrorM >= 0.18 || result.maxUnsafeMovingFrames > 1) {
      throw new Error(`Elevator measurements exceeded contract: ${JSON.stringify(result)}`);
    }
    result.status = "run";
    assembly.dispose();
    world.removeRigidBody(rider);
    return result;
  } catch (error) {
    result.error = error instanceof Error ? error.stack ?? error.message : String(error);
    return result;
  } finally {
    world.free();
    if (bundle) disposeKhrBundle(bundle);
  }
}

export interface EscalatorCheckResult extends VerticalCityCheckResult {
  upCompleted: boolean;
  downCompleted: boolean;
  maxSupportErrorM: number;
  supportRayHits: number;
}

export async function runVerticalCityEscalatorCheck(options: CheckBase & { mechanismId: string }): Promise<EscalatorCheckResult> {
  const mechanism = options.recipe.liveMechanisms.find((candidate) => candidate.id === options.mechanismId && candidate.kind === "escalator");
  if (!mechanism) throw new Error(`Unknown city escalator ${options.mechanismId}`);
  const result: EscalatorCheckResult = { id: mechanism.id, status: "failedDependent", upCompleted: false, downCompleted: false, maxSupportErrorM: 0, supportRayHits: 0 };
  const world = new options.rapier.World({ x: 0, y: -9.81, z: 0 });
  world.timestep = DT;
  let bundle: KhrAssetBundle | undefined;
  try {
    bundle = await mechanismBundle(options, mechanism.asset);
    const position = mechanismPosition(mechanism);
    const assembly = new HeadlessKhrAssembly({ rapier: options.rapier, world, bundle, fixedRoot: true, position });
    world.step();
    const origin = [position[0], position[1] + 0.22, position[2] - 4.5] as const;
    for (const horizontal of [0.4, 4.5, 8.6]) {
      const expectedSupport = horizontal < 1.901923788646368 ? 0 : horizontal > 7.098076211353632 ? 3 : (horizontal - 1.901923788646368) * Math.tan(Math.PI / 6);
      const ray = new options.rapier.Ray({ x: origin[0], y: origin[1] + expectedSupport + 1, z: origin[2] + horizontal }, { x: 0, y: -1, z: 0 });
      const hit = world.castRay(ray, 2, true);
      if (!hit || Math.abs(ray.origin.y - hit.timeOfImpact - origin[1] - expectedSupport) >= 0.03) throw new Error(`Missing escalator support at ${horizontal}`);
      result.supportRayHits += 1;
    }
    const controller = new EscalatorController({ speedMps: 0.75, maxRiderStepM: 0.05, direction: "up" });
    const rider = createRiderBody(world, { kind: "player", position: [origin[0] - 0.3, origin[1] + 0.7, origin[2] + 0.35], massKg: 75 });
    const adapter = new EscalatorRiderAdapter(controller, rider, { id: "player", origin, footOffsetM: 0.7 });
    adapter.attach();
    const ride = (end: "atUpperEnd" | "atLowerEnd"): void => {
      for (let index = 0; index < 35 / DT; index++) {
        controller.update(DT);
        adapter.update(DT);
        world.step();
        const snapshot = controller.rider("player")!;
        result.maxSupportErrorM = Math.max(result.maxSupportErrorM, Math.abs(rider.translation().y - 0.7 - origin[1] - snapshot.position[1]));
        if (snapshot[end]) return;
      }
      throw new Error(`Escalator ${end} timed out: ${JSON.stringify(controller.snapshot())}`);
    };
    ride("atUpperEnd");
    result.upCompleted = true;
    if (Math.abs(controller.rider("player")!.distance - ESCALATOR_PATH_LENGTH_M) > 1e-9) throw new Error("Escalator did not complete its full path");
    rider.setTranslation({ x: origin[0] - 0.3, y: origin[1] + 3.7, z: origin[2] + 8.65 }, true);
    rider.setLinvel({ x: 0, y: 0, z: 0 }, true);
    adapter.attach();
    controller.setDirection("down");
    ride("atLowerEnd");
    result.downCompleted = true;
    if (result.maxSupportErrorM >= 0.16) throw new Error(`Escalator support error ${result.maxSupportErrorM}`);
    result.status = "run";
    adapter.detach();
    assembly.dispose();
    world.removeRigidBody(rider);
    return result;
  } catch (error) {
    result.error = error instanceof Error ? error.stack ?? error.message : String(error);
    return result;
  } finally {
    world.free();
    if (bundle) disposeKhrBundle(bundle);
  }
}

export interface HotelEntranceCheckResult extends VerticalCityCheckResult {
  opened: boolean;
  closedAfterDeparture: boolean;
  maxLeftTravelM: number;
  maxRightTravelM: number;
}

export async function runVerticalCityHotelEntranceCheck(options: CheckBase): Promise<HotelEntranceCheckResult> {
  const module = options.recipe.modules.find((candidate) => candidate.asset === "c12_hotel_entrance_auto_6x3");
  if (!module) throw new Error("Serialized city has no hotel entrance module");
  const result: HotelEntranceCheckResult = { id: "hotel-covered-arrival", status: "failedDependent", opened: false, closedAfterDeparture: false, maxLeftTravelM: 0, maxRightTravelM: 0 };
  const world = new options.rapier.World({ x: 0, y: -9.81, z: 0 });
  world.timestep = DT;
  let bundle: KhrAssetBundle | undefined;
  try {
    bundle = await mechanismBundle(options, module.asset);
    const pose = modulePose(module);
    const assembly = new HeadlessKhrAssembly({ rapier: options.rapier, world, bundle, fixedRoot: true, position: pose.position });
    const entranceJoint = (name: string): HotelEntranceJoint => {
      const joint = assembly.joint(name);
      if (!joint) throw new Error(`Missing real entrance joint ${name}`);
      return {
        configureMotorPosition: (target) => joint.applyTarget(target === 0 ? 0 : openTargetForLimits(joint.limits!)),
        translation: () => joint.getCoordinate(),
      };
    };
    const controller = new HotelEntranceController({ joints: { left: entranceJoint("hotel_entry_left"), right: entranceJoint("hotel_entry_right") } });
    const approaching = [{ position: { x: 0, y: 0.2, z: -1.2 } }];
    for (let index = 0; index < 12 / DT; index++) {
      controller.update(DT, approaching);
      world.step();
      const snapshot = controller.snapshot();
      result.maxLeftTravelM = Math.max(result.maxLeftTravelM, Math.abs(snapshot.leftTravelMeters));
      result.maxRightTravelM = Math.max(result.maxRightTravelM, Math.abs(snapshot.rightTravelMeters));
    }
    result.opened = controller.snapshot().fullyOpen && result.maxLeftTravelM > 1.1 && result.maxRightTravelM > 1.1;
    if (!result.opened) throw new Error(`Hotel entrance did not open: ${JSON.stringify(controller.snapshot())}`);
    for (let index = 0; index < 12 / DT; index++) { controller.update(DT, []); world.step(); }
    const closed = controller.snapshot();
    result.closedAfterDeparture = closed.phase === "closed" && Math.abs(closed.leftTravelMeters) < 0.02 && Math.abs(closed.rightTravelMeters) < 0.02;
    if (!result.closedAfterDeparture) throw new Error(`Hotel entrance did not close: ${JSON.stringify(closed)}`);
    result.status = "run";
    assembly.dispose();
    return result;
  } catch (error) {
    result.error = error instanceof Error ? error.stack ?? error.message : String(error);
    return result;
  } finally {
    world.free();
    if (bundle) disposeKhrBundle(bundle);
  }
}

export interface CurtainCheckResult extends VerticalCityCheckResult {
  joints: string[];
  maxOpenErrorM: number;
  maxHalfErrorM: number;
  maxClosedErrorM: number;
}

/** Exercises every authored curtain pair inside the fully assembled city. */
export async function runVerticalCityCurtainChecks(options: CheckBase): Promise<CurtainCheckResult[]> {
  const city = await loadVerticalCity(options);
  const records = options.recipe.modules.filter((module) => module.role === "working-window-curtains").map((module) => {
    const instance = city.instances.find((candidate) => candidate.id === module.id);
    if (!instance) throw new Error(`Missing assembled curtain ${module.id}`);
    const joints = [...instance.assembly.joints.values()].filter((joint) => joint.limits);
    if (joints.length !== 2) throw new Error(`${module.id} has ${joints.length} powered curtain joints, expected 2`);
    return {
      module,
      joints,
      targets: joints.map((joint) => openTargetForLimits(joint.limits!)),
      result: {
        id: module.id, status: "failedDependent", joints: joints.map((joint) => joint.nodeName),
        maxOpenErrorM: 0, maxHalfErrorM: 0, maxClosedErrorM: 0,
      } as CurtainCheckResult,
    };
  });
  try {
    for (const [phase, fraction, key] of [
      ["open", 1, "maxOpenErrorM"],
      ["half", 0.5, "maxHalfErrorM"],
      ["closed", 0, "maxClosedErrorM"],
    ] as const) {
      for (const record of records) {
        record.joints.forEach((joint, index) => joint.applyTarget(record.targets[index] * fraction));
      }
      for (let frame = 0; frame < 10 / DT; frame++) city.world.step();
      for (const record of records) {
        record.joints.forEach((joint, index) => {
          const error = Math.abs(joint.getCoordinate() - record.targets[index] * fraction);
          record.result[key] = Math.max(record.result[key], error);
        });
      }
    }
    for (const record of records) {
      const errors = [record.result.maxOpenErrorM, record.result.maxHalfErrorM, record.result.maxClosedErrorM];
      if (errors.some((error) => error >= 0.025)) {
        record.result.error = `Curtain motor errors exceed 25 mm: ${JSON.stringify(record.result)}`;
      } else record.result.status = "run";
    }
    return records.map((record) => record.result);
  } finally {
    city.dispose();
  }
}

export interface VerticalCityTraversalResult extends VerticalCityCheckResult {
  completedWaypoints: number;
  totalWaypoints: number;
  maxVerticalErrorM: number;
  elapsedSimSeconds: number;
  entranceOpened?: boolean;
  openedDoorJoints?: string[];
  maxDoorErrorRad?: number;
  highestStoreyReached?: number;
  finalPosition?: [number, number, number];
}

/** Drives real dynamic capsules through the reloaded, fully assembled Rapier city. */
export async function runVerticalCityTraversalChecks(options: CheckBase): Promise<VerticalCityTraversalResult[]> {
  const city = await loadVerticalCity(options);
  const results: VerticalCityTraversalResult[] = [];
  try {
    const entranceModule = options.recipe.modules.find((module) => module.asset === "c12_hotel_entrance_auto_6x3")!;
    const entranceInstance = city.instances.find((instance) => instance.id === entranceModule.id)!;
    const entranceAssembly = entranceInstance.assembly;
    const entrancePosition = modulePose(entranceModule).position;
    const rawJoint = (name: string): HotelEntranceJoint => {
      const joint = entranceAssembly.joint(name);
      if (!joint) throw new Error(`Assembled city is missing ${name}`);
      return {
        configureMotorPosition: (target) => joint.applyTarget(target === 0 ? 0 : openTargetForLimits(joint.limits!)),
        translation: () => joint.getCoordinate(),
      };
    };
    const entrance = new HotelEntranceController({ joints: {
      left: rawJoint("hotel_entry_left"), right: rawJoint("hotel_entry_right"),
    } });
    const hotelLiftAssembly = city.mechanisms.get("hotel-elevator")!;
    const hotelLiftBundle = city.instances.find((instance) => instance.id === "hotel-elevator-0000")!.bundle;
    applyElevatorCounterweight(hotelLiftAssembly.body("elevator_lift")!, hotelLiftBundle);
    const hotelLift = new ElevatorController((name) => hotelLiftAssembly.joint(name), { dwellSec: 60 });
    hotelLift.openDoors(0);
    for (const route of options.recipe.routes) {
      const routeId = route.id;
      const points = route.pointsMmExact.map((point): [number, number, number] => [
        exactFloat(point.x) / 1000, exactFloat(point.up) / 1000, exactFloat(point.z_ground) / 1000,
      ]);
      const result: VerticalCityTraversalResult = {
        id: routeId, status: "failedDependent", completedWaypoints: 1, totalWaypoints: points.length,
        maxVerticalErrorM: 0, elapsedSimSeconds: 0,
        openedDoorJoints: [],
        ...(route.doorJointNames?.length ? { maxDoorErrorRad: 0 } : {}),
        ...(routeId === "tower-roof-stair-route" ? { highestStoreyReached: 0 } : {}),
        ...(routeId === "hotel-covered-arrival" ? { entranceOpened: false } : {}),
      };
      results.push(result);
      let rider: RAPIER.RigidBody | undefined;
      try {
        const doorTargets: { name: string; joint: JointRuntime; target: number }[] = [];
        if (route.doorJointNames?.length) {
          const instance = city.instances.find((candidate) => candidate.id === route.instanceId);
          if (!instance) throw new Error(`${routeId} has no loaded door instance ${route.instanceId}`);
          for (const name of route.doorJointNames) {
            const joint = instance.assembly.joint(name);
            if (!joint?.limits) throw new Error(`${routeId} is missing limited real joint ${name}`);
            const target = openTargetForLimits(joint.limits);
            joint.applyTarget(target);
            doorTargets.push({ name, joint, target });
          }
          for (let frame = 0; frame < 8 / DT; frame++) {
            city.world.step();
            result.elapsedSimSeconds += DT;
          }
          for (const { name, joint, target } of doorTargets) {
            const error = Math.abs(joint.getCoordinate() - target);
            result.maxDoorErrorRad = Math.max(result.maxDoorErrorRad ?? 0, error);
            if (error >= 0.05) throw new Error(`${routeId} door ${name} did not open: coordinate=${joint.getCoordinate()}, target=${target}, error=${error}`);
            result.openedDoorJoints!.push(name);
          }
        }
        rider = createRiderBody(city.world, {
          kind: "player", position: [points[0][0], points[0][1] + 0.7, points[0][2]], massKg: 75,
        });
        const routeBudgetSeconds = routeId === "tower-roof-stair-route" ? 600 : ["hotel-covered-arrival", "court-road-access"].includes(routeId) ? 60 : 40;
        let targetIndex = 1;
        for (let frame = 0; frame < routeBudgetSeconds / DT; frame++) {
          const current = rider.translation();
          const velocity = rider.linvel();
          if (routeId === "hotel-covered-arrival") {
            const actor = {
              position: { x: current.x - entrancePosition[0], y: current.y - entrancePosition[1], z: current.z - entrancePosition[2] },
              velocity: { x: velocity.x, y: velocity.y, z: velocity.z },
            };
            const snapshot = entrance.update(DT, [actor]);
            hotelLift.update(DT);
            if (snapshot.fullyOpen) result.entranceOpened = true;
          }
          for (const { joint, target } of doorTargets) {
            result.maxDoorErrorRad = Math.max(result.maxDoorErrorRad ?? 0, Math.abs(joint.getCoordinate() - target));
          }
          const target = points[targetIndex];
          const desired: [number, number, number] = [
            target[0], target[1] + (routeId === "tower-roof-stair-route" ? 0.9 : 0.7), target[2],
          ];
          const dx = desired[0] - current.x;
          const dz = desired[2] - current.z;
          const horizontal = Math.hypot(dx, dz);
          const verticalError = Math.abs(desired[1] - current.y);
          result.maxVerticalErrorM = Math.max(result.maxVerticalErrorM, verticalError);
          if (horizontal < 0.28 && verticalError < 0.45) {
            result.completedWaypoints = targetIndex + 1;
            if (routeId === "tower-roof-stair-route" && Math.abs((target[1] - 0.2) % 3) < 1e-6) {
              result.highestStoreyReached = Math.max(result.highestStoreyReached ?? 0, Math.round((target[1] - 0.2) / 3));
            }
            targetIndex += 1;
            if (targetIndex >= points.length) {
              result.finalPosition = [current.x, current.y, current.z];
              break;
            }
          }
          const speed = Math.min(1.5, horizontal * 3);
          const inverse = horizontal > 1e-6 ? 1 / horizontal : 0;
          rider.setLinvel({
            x: dx * inverse * speed,
            y: Math.max(-2, Math.min(4, (desired[1] - current.y) * 8)),
            z: dz * inverse * speed,
          }, true);
          city.world.step();
          result.elapsedSimSeconds += DT;
        }
        const final = rider.translation();
        result.finalPosition = [final.x, final.y, final.z];
        if (targetIndex < points.length) {
          const contacts: unknown[] = [];
          city.world.contactPairsWith(rider.collider(0), (other) => {
            contacts.push(city.instances.flatMap((instance) => [...instance.assembly.bodies.entries()]
              .filter(([, body]) => body.handle === other.parent()?.handle)
              .map(([node]) => ({ instance: instance.id, node, collider: other.handle }))));
          });
          const stalledTarget = points[targetIndex];
          throw new Error(`${routeId} stalled at targetIndex=${targetIndex}, target=${JSON.stringify(stalledTarget)}, waypoint ${result.completedWaypoints}/${result.totalWaypoints}: ${JSON.stringify(result.finalPosition)}; contacts=${JSON.stringify(contacts)}; lift=${JSON.stringify(hotelLift.snapshot())}`);
        }
        if (routeId === "hotel-covered-arrival" && !result.entranceOpened) throw new Error("Hotel route completed without opening the real entrance");
        if (result.maxVerticalErrorM >= 0.5) throw new Error(`${routeId} vertical support error ${result.maxVerticalErrorM}`);
        if ((result.maxDoorErrorRad ?? 0) >= 0.05) throw new Error(`${routeId} door motion error ${result.maxDoorErrorRad}`);
        if (routeId === "tower-roof-stair-route" && result.highestStoreyReached !== 12) {
          throw new Error(`${routeId} reached storey ${result.highestStoreyReached}, not the exterior roof at storey 12`);
        }
        result.status = "run";
      } catch (error) {
        result.error = error instanceof Error ? error.stack ?? error.message : String(error);
      } finally {
        if (rider) city.world.removeRigidBody(rider);
      }
    }
    return results;
  } finally {
    city.dispose();
  }
}
