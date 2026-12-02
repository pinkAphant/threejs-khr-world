import { readFile as readFileBytes } from "node:fs/promises";
import path from "node:path";
import { performance } from "node:perf_hooks";
import {
  BufferGeometry,
  Group,
  Material,
  Mesh,
  Scene,
  Texture,
  Vector3,
  type Object3D,
} from "three";
import {
  cloneKhrBundle,
  disposeKhrBundle,
  ensureHeadlessFileReader,
  loadKhrGlb,
  type KhrAssetBundle,
  type KhrBodySpec,
} from "@khr3/core";
import { poseFromJSON, poseToFloat } from "@khr3/c12";
import {
  NeighborhoodRecipeError,
  assertValidRecipe,
  canonicalNeighborhoodJson,
  type NeighborhoodLot,
  type NeighborhoodRecipe,
} from "./neighborhoodGenerator";
import type {
  NeighborhoodRuntimeAdapter,
  NeighborhoodSceneTransaction,
} from "./neighborhoodRuntimeAdapter";

export interface NeighborhoodThreeSceneAdapterOptions {
  assetRoot?: string;
  readFile?: (filename: string) => Promise<Uint8Array>;
  initialWorldRevision?: number;
  now?: () => number;
}

export interface NeighborhoodSceneOperationMetrics {
  operationId: string;
  kind: NeighborhoodSceneTransaction["kind"];
  fileReadMs: number;
  khrParseMs: number;
  cloneAttachMs: number;
  totalSceneReadyMs: number;
  bytesRead: number;
  fileCount: number;
  parsedGlbCount: number;
  cloneCount: number;
  attachedLotCount: number;
  replacedLotCount: number;
}

export interface NeighborhoodSceneResourceSnapshot {
  templateCount: number;
  lotBundleCount: number;
  sceneLotCount: number;
  uniqueGeometryCount: number;
  uniqueMaterialCount: number;
  /** Unique Three.js texture objects. Node uses loader stubs, not decoded-image/GPU-upload proof. */
  uniqueTextureObjectCount: number;
}

export interface NeighborhoodSceneInspection {
  neighborhoodId: string;
  ok: boolean;
  problems: string[];
  lotCount: number;
  articulatedJointCount: number;
  revoluteJointCount: number;
  prismaticJointCount: number;
  furnitureMeshCount: number;
  structuralMeshCount: number;
  physicsJointSweepProven: false;
  playerTraversalProven: false;
}

interface LotInstance {
  root: Group;
  bundle: KhrAssetBundle;
}

interface NeighborhoodInstance {
  recipe: NeighborhoodRecipe;
  lots: Map<string, LotInstance>;
}

interface MutableMetrics {
  fileReadMs: number;
  khrParseMs: number;
  cloneAttachMs: number;
  bytesRead: number;
  fileCount: number;
  parsedGlbCount: number;
  cloneCount: number;
}

/**
 * The source exporter gives furniture generic mesh names rather than semantic
 * extras. This explicit projection removes furniture and all articulated door
 * groups for structure-only recipes; it does not relabel a full GLB as a scaffold.
 */
const FURNITURE_NODE = /^(?:bed_base|mattress|headboard|pillow|sofa_|booth_|carcass|top(?:_|$)|leg(?:_|$)|upright|back(?:_|$)|drawer|seat(?:_|$)|shelf|lower_shelf|table_pedestal|pallet_|pegboard|door_panel)/;

function isFurnitureNode(name: string): boolean {
  return FURNITURE_NODE.test(name);
}

function finiteVector(vector: Vector3): boolean {
  return Number.isFinite(vector.x) && Number.isFinite(vector.y) && Number.isFinite(vector.z);
}

function isDescendant(object: Object3D, root: Object3D): boolean {
  let current: Object3D | null = object;
  while (current) {
    if (current === root) return true;
    current = current.parent;
  }
  return false;
}

function cloneRecipe(recipe: NeighborhoodRecipe): NeighborhoodRecipe {
  return structuredClone(recipe);
}

function emptyMetrics(): MutableMetrics {
  return {
    fileReadMs: 0,
    khrParseMs: 0,
    cloneAttachMs: 0,
    bytesRead: 0,
    fileCount: 0,
    parsedGlbCount: 0,
    cloneCount: 0,
  };
}

/** Real isolated Three.js scene boundary for neighborhood recipes. No ECS or Rapier world is created. */
export class NeighborhoodThreeSceneAdapter implements NeighborhoodRuntimeAdapter {
  readonly scene = new Scene();

  private readonly assetRoot: string;
  private readonly readFile: (filename: string) => Promise<Uint8Array>;
  private readonly now: () => number;
  private readonly templates = new Map<string, KhrAssetBundle>();
  private readonly neighborhoods = new Map<string, NeighborhoodInstance>();
  private readonly geometries = new Set<BufferGeometry>();
  private readonly materials = new Set<Material>();
  private readonly textures = new Set<Texture>();
  private readonly metrics: NeighborhoodSceneOperationMetrics[] = [];
  private revision: number;
  private commitTail: Promise<unknown> = Promise.resolve();

  constructor(options: NeighborhoodThreeSceneAdapterOptions = {}) {
    ensureHeadlessFileReader();
    this.assetRoot = options.assetRoot ?? path.resolve(process.cwd(), "../CubicWave/out_sand3d");
    this.readFile = options.readFile ?? (async (filename) => new Uint8Array(await readFileBytes(filename)));
    this.now = options.now ?? (() => performance.now());
    this.revision = options.initialWorldRevision ?? 0;
    this.scene.name = "NeighborhoodThreeSceneAdapter";
  }

  getWorldRevision(): number {
    return this.revision;
  }

  readNeighborhood(id: string): NeighborhoodRecipe | null {
    const neighborhood = this.neighborhoods.get(id);
    return neighborhood ? cloneRecipe(neighborhood.recipe) : null;
  }

  getLotRoot(lotId: string, neighborhoodId?: string): Group | null {
    if (neighborhoodId !== undefined) return this.neighborhoods.get(neighborhoodId)?.lots.get(lotId)?.root ?? null;
    for (const neighborhood of this.neighborhoods.values()) {
      const root = neighborhood.lots.get(lotId)?.root;
      if (root) return root;
    }
    return null;
  }

  getOperationMetrics(): NeighborhoodSceneOperationMetrics[] {
    return this.metrics.map((metric) => ({ ...metric }));
  }

  getResourceSnapshot(): NeighborhoodSceneResourceSnapshot {
    let lotBundleCount = 0;
    for (const neighborhood of this.neighborhoods.values()) lotBundleCount += neighborhood.lots.size;
    return {
      templateCount: this.templates.size,
      lotBundleCount,
      sceneLotCount: this.scene.children.length,
      uniqueGeometryCount: this.geometries.size,
      uniqueMaterialCount: this.materials.size,
      uniqueTextureObjectCount: this.textures.size,
    };
  }

  commitNeighborhood(transaction: NeighborhoodSceneTransaction): Promise<number> {
    const run = () => this.commitPrepared(transaction);
    const result = this.commitTail.then(run, run);
    this.commitTail = result.catch(() => undefined);
    return result;
  }

  inspectNeighborhood(id: string): NeighborhoodSceneInspection {
    const problems: string[] = [];
    const neighborhood = this.neighborhoods.get(id);
    let articulatedJointCount = 0;
    let revoluteJointCount = 0;
    let prismaticJointCount = 0;
    let furnitureMeshCount = 0;
    let structuralMeshCount = 0;
    if (!neighborhood) {
      return {
        neighborhoodId: id,
        ok: false,
        problems: [`Unknown neighborhood ${id}`],
        lotCount: 0,
        articulatedJointCount,
        revoluteJointCount,
        prismaticJointCount,
        furnitureMeshCount,
        structuralMeshCount,
        physicsJointSweepProven: false,
        playerTraversalProven: false,
      };
    }

    try {
      assertValidRecipe(neighborhood.recipe);
    } catch (error) {
      problems.push(error instanceof Error ? error.message : String(error));
    }
    if (neighborhood.lots.size !== neighborhood.recipe.instances.length) {
      problems.push(`Recipe has ${neighborhood.recipe.instances.length} lots but scene registry has ${neighborhood.lots.size}`);
    }

    for (const lot of neighborhood.recipe.instances) {
      const instance = neighborhood.lots.get(lot.id);
      if (!instance) {
        problems.push(`${lot.id}: missing lot instance`);
        continue;
      }
      const { root, bundle } = instance;
      if (root.parent !== this.scene) problems.push(`${lot.id}: lot root is not attached to the isolated scene`);
      if (root.userData.assetId !== lot.assetId) problems.push(`${lot.id}: root asset does not match recipe`);
      const pose = poseToFloat(poseFromJSON(lot.pose));
      if (root.position.toArray().some((value, index) => Math.abs(value - pose.position[index]) > 1e-10)) {
        problems.push(`${lot.id}: position differs from exact C12 pose`);
      }
      if (root.quaternion.toArray().some((value, index) => Math.abs(value - pose.quaternion[index]) > 1e-12)) {
        problems.push(`${lot.id}: quaternion differs from exact C12 yaw`);
      }

      root.traverse((object) => {
        if (!finiteVector(object.position)
          || !finiteVector(object.scale)
          || ![object.quaternion.x, object.quaternion.y, object.quaternion.z, object.quaternion.w].every(Number.isFinite)
          || !object.matrix.elements.every(Number.isFinite)) {
          problems.push(`${lot.id}: non-finite transform at ${object.name || object.type}`);
        }
        if (object instanceof Mesh) {
          if (isFurnitureNode(object.name)) furnitureMeshCount += 1;
          else structuralMeshCount += 1;
        }
      });

      const actualJoints = new Map<string, KhrBodySpec>();
      for (const body of bundle.bodies) {
        if (!body.joint || !isDescendant(body.object, bundle.scene)) continue;
        articulatedJointCount += 1;
        const joint = body.joint;
        actualJoints.set(joint.nodeName, body);
        if (joint.kind === "revolute") revoluteJointCount += 1;
        if (joint.kind === "prismatic") prismaticJointCount += 1;
        if (!joint.axis.every(Number.isFinite) || Math.abs(Math.hypot(...joint.axis) - 1) > 1e-10) {
          problems.push(`${lot.id}: ${joint.nodeName} axis is not finite and unit length`);
        }
        if (!joint.limits || !joint.limits.every(Number.isFinite) || joint.limits[0] > joint.limits[1]) {
          problems.push(`${lot.id}: ${joint.nodeName} limits are not finite and ordered`);
        }
        if (root.getObjectByName(joint.nodeName) !== body.object) {
          problems.push(`${lot.id}: ${joint.nodeName} body object is not bound to its scene node`);
        }
      }
      for (const door of lot.doors) {
        const body = actualJoints.get(door.jointId);
        if (!body?.joint) {
          problems.push(`${lot.id}: missing joint ${door.jointId}`);
          continue;
        }
        const expectedKind = door.kind === "rollup" ? "prismatic" : "revolute";
        if (body.joint.kind !== expectedKind) {
          problems.push(`${lot.id}: ${door.jointId} is ${body.joint.kind}, expected ${expectedKind}`);
        }
      }
      for (const jointName of actualJoints.keys()) {
        if (!lot.doors.some((door) => door.jointId === jointName)) problems.push(`${lot.id}: unexpected joint ${jointName}`);
      }
      if (neighborhood.recipe.contentMode === "structure" && actualJoints.size !== 0) {
        problems.push(`${lot.id}: structure-only lot contains articulated groups`);
      }
    }

    if (neighborhood.recipe.contentMode === "structure" && furnitureMeshCount !== 0) {
      problems.push(`Structure-only neighborhood contains ${furnitureMeshCount} furniture meshes`);
    }
    return {
      neighborhoodId: id,
      ok: problems.length === 0,
      problems,
      lotCount: neighborhood.lots.size,
      articulatedJointCount,
      revoluteJointCount,
      prismaticJointCount,
      furnitureMeshCount,
      structuralMeshCount,
      physicsJointSweepProven: false,
      playerTraversalProven: false,
    };
  }

  dispose(): void {
    for (const neighborhood of this.neighborhoods.values()) {
      for (const instance of neighborhood.lots.values()) disposeKhrBundle(instance.bundle);
    }
    for (const template of this.templates.values()) disposeKhrBundle(template, { disposeTemplate: true });
    this.scene.clear();
    this.neighborhoods.clear();
    this.templates.clear();
    this.geometries.clear();
    this.materials.clear();
    this.textures.clear();
  }

  private async commitPrepared(transaction: NeighborhoodSceneTransaction): Promise<number> {
    this.assertRevision(transaction.expectedWorldRevision);
    assertValidRecipe(transaction.recipe);
    if (transaction.neighborhoodId !== transaction.recipe.id) {
      throw new NeighborhoodRecipeError("NEIGHBORHOOD_ID_MISMATCH", "Transaction and recipe neighborhood IDs differ");
    }
    const existing = this.neighborhoods.get(transaction.neighborhoodId);
    if (transaction.kind === "edit") {
      if (!existing || !transaction.previousRecipe) {
        throw new NeighborhoodRecipeError("NEIGHBORHOOD_NOT_FOUND", `Unknown neighborhood ${transaction.neighborhoodId}`);
      }
      if (canonicalNeighborhoodJson(existing.recipe) !== canonicalNeighborhoodJson(transaction.previousRecipe)) {
        throw new NeighborhoodRecipeError("PREVIOUS_RECIPE_MISMATCH", "Edit previousRecipe does not match the committed scene recipe");
      }
    } else if (existing || transaction.previousRecipe !== null) {
      throw new NeighborhoodRecipeError("NEIGHBORHOOD_EXISTS", `Neighborhood ${transaction.neighborhoodId} already exists`);
    }

    const started = this.now();
    const mutable = emptyMetrics();
    const newTemplateIds: string[] = [];
    const prepared = new Map<string, LotInstance>();
    let replacedLotCount = 0;
    try {
      const previousLots = new Map(existing?.recipe.instances.map((lot) => [lot.id, lot]) ?? []);
      for (const lot of transaction.recipe.instances) {
        const previous = previousLots.get(lot.id);
        if (previous && canonicalNeighborhoodJson(previous) === canonicalNeighborhoodJson(lot)) continue;
        const template = await this.ensureTemplate(lot.assetId, mutable, newTemplateIds);
        const cloneStarted = this.now();
        const bundle = cloneKhrBundle(template);
        mutable.cloneCount += 1;
        if (!lot.includeFurniture && !lot.includeInteriors && lot.doors.length === 0) this.applyStructureOnly(bundle);
        const root = new Group();
        root.name = `${transaction.neighborhoodId}/${lot.id}`;
        root.userData.neighborhoodId = transaction.neighborhoodId;
        root.userData.lotId = lot.id;
        root.userData.assetId = lot.assetId;
        root.userData.contentMode = transaction.recipe.contentMode;
        const pose = poseToFloat(poseFromJSON(lot.pose));
        root.position.fromArray(pose.position);
        root.quaternion.fromArray(pose.quaternion);
        root.add(bundle.scene);
        root.updateMatrixWorld(true);
        prepared.set(lot.id, { root, bundle });
        mutable.cloneAttachMs += this.now() - cloneStarted;
        if (previous) replacedLotCount += 1;
      }

      // CAS is repeated after every awaited preparation step, immediately before mutation.
      this.assertRevision(transaction.expectedWorldRevision);
      const previousChildren = [...this.scene.children];
      const oldReplaced = new Map<string, LotInstance>();
      try {
        const attachStarted = this.now();
        if (transaction.kind === "edit" && existing) {
          for (const [lotId, instance] of prepared) {
            const old = existing.lots.get(lotId);
            if (old) {
              oldReplaced.set(lotId, old);
              this.scene.remove(old.root);
            }
            existing.lots.set(lotId, instance);
            this.scene.add(instance.root);
          }
          existing.recipe = cloneRecipe(transaction.recipe);
        } else {
          const neighborhood: NeighborhoodInstance = { recipe: cloneRecipe(transaction.recipe), lots: new Map() };
          for (const lot of transaction.recipe.instances) {
            const instance = prepared.get(lot.id);
            if (!instance) throw new Error(`Missing prepared lot ${lot.id}`);
            neighborhood.lots.set(lot.id, instance);
            this.scene.add(instance.root);
          }
          this.neighborhoods.set(neighborhood.recipe.id, neighborhood);
        }
        mutable.cloneAttachMs += this.now() - attachStarted;
      } catch (error) {
        for (const instance of prepared.values()) this.scene.remove(instance.root);
        this.scene.clear();
        this.scene.add(...previousChildren);
        if (existing) {
          for (const [lotId, old] of oldReplaced) existing.lots.set(lotId, old);
        } else {
          this.neighborhoods.delete(transaction.neighborhoodId);
        }
        throw error;
      }

      for (const old of oldReplaced.values()) disposeKhrBundle(old.bundle);
      this.revision += 1;
      this.rebuildResourceRegistry();
      this.metrics.push({
        operationId: transaction.operationId,
        kind: transaction.kind,
        ...mutable,
        totalSceneReadyMs: this.now() - started,
        attachedLotCount: prepared.size,
        replacedLotCount,
      });
      return this.revision;
    } catch (error) {
      for (const instance of prepared.values()) disposeKhrBundle(instance.bundle);
      for (const assetId of newTemplateIds) {
        const template = this.templates.get(assetId);
        if (template) disposeKhrBundle(template, { disposeTemplate: true });
        this.templates.delete(assetId);
      }
      this.rebuildResourceRegistry();
      throw error;
    }
  }

  private assertRevision(expected: number): void {
    if (expected !== this.revision) {
      throw new NeighborhoodRecipeError(
        "STALE_WORLD_REVISION",
        `Expected world revision ${expected}, actual ${this.revision}; isolated scene was not mutated`,
      );
    }
  }

  private async ensureTemplate(assetId: string, metrics: MutableMetrics, newTemplateIds: string[]): Promise<KhrAssetBundle> {
    const existing = this.templates.get(assetId);
    if (existing) return existing;
    const filename = path.join(this.assetRoot, `${assetId}.glb`);
    const readStarted = this.now();
    const bytes = await this.readFile(filename);
    metrics.fileReadMs += this.now() - readStarted;
    metrics.bytesRead += bytes.byteLength;
    metrics.fileCount += 1;
    const parseStarted = this.now();
    const bundle = await loadKhrGlb(bytes);
    metrics.khrParseMs += this.now() - parseStarted;
    metrics.parsedGlbCount += 1;
    this.templates.set(assetId, bundle);
    newTemplateIds.push(assetId);
    return bundle;
  }

  private applyStructureOnly(bundle: KhrAssetBundle): void {
    const removals = new Set<Object3D>();
    for (const body of bundle.bodies) if (body.joint) removals.add(body.object);
    bundle.scene.traverse((object) => {
      if (object instanceof Mesh && isFurnitureNode(object.name)) removals.add(object);
    });
    for (const object of removals) object.removeFromParent();
    bundle.bodies = bundle.bodies.filter((body) => isDescendant(body.object, bundle.scene));
    bundle.scene.userData.neighborhoodStructureOnly = true;
  }

  private rebuildResourceRegistry(): void {
    this.geometries.clear();
    this.materials.clear();
    this.textures.clear();
    const collect = (root: Object3D): void => {
      root.traverse((object) => {
        if (!(object instanceof Mesh)) return;
        this.geometries.add(object.geometry);
        const objectMaterials = Array.isArray(object.material) ? object.material : [object.material];
        for (const material of objectMaterials) {
          this.materials.add(material);
          for (const value of Object.values(material)) {
            if (value instanceof Texture) this.textures.add(value);
          }
        }
      });
    };
    for (const template of this.templates.values()) collect(template.scene);
    for (const neighborhood of this.neighborhoods.values()) {
      for (const instance of neighborhood.lots.values()) collect(instance.bundle.scene);
    }
  }
}
