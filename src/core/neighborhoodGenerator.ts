import {
  Ex,
  ZERO,
  latticePose,
  mApply,
  poseFromJSON,
  poseToJSON,
  rotY,
  steps,
  vAdd,
  vDot,
  vFromJSON,
  vScale,
  vToJSON,
  vec,
  wrapYaw,
  yawForward,
  yawLeft,
  type Exact,
  type ExactVec3,
  type ExactVec3JSON,
  type PiecePose,
  type PiecePoseJSON,
} from "@khr3/c12";
import {
  RCI_ASSETS,
  RCI_DENSITIES,
  RCI_ZONES,
  doorsForDensity,
  expandedRciRecipeRef,
  getRciAsset,
  neighborhoodAssetRef,
  rciAssetsForZone,
  type DoorAccess,
  type DoorKind,
  type NeighborhoodAssetRef,
  type RciAssetDefinition,
  type RciDensity,
  type RciZone,
} from "./neighborhoodRciCatalog";

export const NEIGHBORHOOD_RECIPE_FORMAT = "khr3.c12.neighborhood-recipe" as const;
export const NEIGHBORHOOD_RECIPE_VERSION = 1 as const;

export type FurnishingLevel = "none" | "full";
export type NeighborhoodContentMode = "furnished" | "structure";

export interface NeighborhoodBounds {
  minXSteps: number;
  maxXSteps: number;
  minZSteps: number;
  maxZSteps: number;
}

export interface NeighborhoodRoadNode {
  id: string;
  /** Integer 0.25 m lattice form for axis-aligned segments. */
  xSteps?: number;
  zSteps?: number;
  /** Exact metre form for any C12 heading, including irrational sqrt(3) coordinates. */
  position?: ExactVec3JSON;
}

export interface NeighborhoodRoadEdge {
  id: string;
  a: string;
  b: string;
  halfWidthSteps?: number;
}

export interface NeighborhoodRoadGraph {
  nodes: NeighborhoodRoadNode[];
  edges: NeighborhoodRoadEdge[];
}

export type RciMix = Readonly<Record<RciZone, number>>;

export interface NeighborhoodGenerationInput {
  neighborhoodId: string;
  seed: string;
  bounds: NeighborhoodBounds;
  roadGraph: NeighborhoodRoadGraph;
  rciMix: RciMix;
  density: RciDensity;
  furnishingLevel?: FurnishingLevel;
  palette: string;
  skinPack: string;
  buildingCount?: number;
}

export interface NeighborhoodDoor {
  id: string;
  jointId: string;
  kind: DoorKind;
  access: DoorAccess;
  clearWidthMm: number;
  clearHeightMm: number;
}

export interface NeighborhoodLot {
  id: string;
  assetId: string;
  recipeRef: string;
  zone: RciZone;
  density: RciDensity;
  furnishingLevel: FurnishingLevel;
  palette: string;
  skinPack: string;
  pose: PiecePoseJSON;
  footprintMm: readonly [number, number];
  access: { roadEdgeId: string; side: "left" | "right" };
  enterable: boolean;
  includeInteriors: boolean;
  includeFurniture: boolean;
  furnitureCount: number;
  stairCount: number;
  doors: NeighborhoodDoor[];
}

export interface NeighborhoodRecipe {
  format: typeof NEIGHBORHOOD_RECIPE_FORMAT;
  version: typeof NEIGHBORHOOD_RECIPE_VERSION;
  id: string;
  seed: string;
  bounds: NeighborhoodBounds;
  roadGraph: NeighborhoodRoadGraph;
  rciMix: RciMix;
  density: RciDensity;
  palette: string;
  skinPack: string;
  contentMode: NeighborhoodContentMode;
  instances: NeighborhoodLot[];
}

export interface NeighborhoodLotPatch {
  assetId?: string;
  density?: RciDensity;
  furnishingLevel?: FurnishingLevel;
  palette?: string;
  skinPack?: string;
  pose?: PiecePoseJSON;
}

export interface ValidationReceipt {
  code: string;
  status: "pass" | "fail";
  message: string;
  lotIds?: string[];
}

export interface NeighborhoodWarning {
  code: "SOURCE_ASSETS_NOT_RELOADED" | "STATIC_TRAVERSAL_CONTRACT";
  message: string;
}

export interface NeighborhoodResourceCounts {
  lots: number;
  uniqueAssetRefs: number;
  functionalDoors: number;
  furnitureItems: number;
  stairs: number;
  triangleBudget: number;
}

export interface NeighborhoodValidation {
  ok: boolean;
  receipts: ValidationReceipt[];
  warnings: NeighborhoodWarning[];
  counts: NeighborhoodResourceCounts;
  liveTraversalProven: false;
  glbReloadProven: false;
}

export class NeighborhoodRecipeError extends Error {
  readonly code: string;
  readonly receipts: ValidationReceipt[];

  constructor(code: string, message: string, receipts: ValidationReceipt[] = []) {
    super(message);
    this.name = "NeighborhoodRecipeError";
    this.code = code;
    this.receipts = receipts;
  }
}

interface RectPrism {
  id: string;
  pose: PiecePose;
  halfWidth: Exact;
  halfDepth: Exact;
}

interface RoadFrame {
  edge: NeighborhoodRoadEdge;
  yaw: number;
  length: Exact;
  lengthSteps: number;
  center: ExactVec3;
  halfWidthSteps: number;
}

const warnings = (): NeighborhoodWarning[] => [
  {
    code: "SOURCE_ASSETS_NOT_RELOADED",
    message: "References resolve to authored RCI source recipes; shipped GLB reload was not run by this module.",
  },
  {
    code: "STATIC_TRAVERSAL_CONTRACT",
    message: "Door and route checks are static contracts, not runtime physics or live traversal proof.",
  },
];

function fail(code: string, message: string): never {
  throw new NeighborhoodRecipeError(code, message);
}

function object(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail("SCHEMA_INVALID", `${label} must be an object`);
  return value as Record<string, unknown>;
}

function string(value: unknown, label: string, max = 160): string {
  if (typeof value !== "string" || value.trim().length < 1 || value.length > max) {
    fail("SCHEMA_INVALID", `${label} must contain 1..${max} characters`);
  }
  return value;
}

function id(value: unknown, label: string): string {
  const clean = string(value, label, 80);
  if (!/^[a-zA-Z0-9_-]+$/.test(clean)) fail("SCHEMA_INVALID", `${label} contains unsupported characters`);
  return clean;
}

function integer(value: unknown, label: string, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) {
    fail("SCHEMA_INVALID", `${label} must be an integer in [${min}, ${max}]`);
  }
  return value;
}

function validateBounds(value: unknown): NeighborhoodBounds {
  const raw = object(value, "bounds");
  const bounds = {
    minXSteps: integer(raw.minXSteps, "bounds.minXSteps", -1_048_576, 1_048_576),
    maxXSteps: integer(raw.maxXSteps, "bounds.maxXSteps", -1_048_576, 1_048_576),
    minZSteps: integer(raw.minZSteps, "bounds.minZSteps", -1_048_576, 1_048_576),
    maxZSteps: integer(raw.maxZSteps, "bounds.maxZSteps", -1_048_576, 1_048_576),
  };
  if (bounds.minXSteps >= bounds.maxXSteps || bounds.minZSteps >= bounds.maxZSteps) {
    fail("BOUNDS_INVALID", "Bounds must have positive width and depth");
  }
  return bounds;
}

function validateRoadGraph(value: unknown): NeighborhoodRoadGraph {
  const raw = object(value, "roadGraph");
  if (!Array.isArray(raw.nodes) || raw.nodes.length < 2 || raw.nodes.length > 512) {
    fail("ROAD_GRAPH_INVALID", "roadGraph.nodes must contain 2..512 nodes");
  }
  if (!Array.isArray(raw.edges) || raw.edges.length < 1 || raw.edges.length > 512) {
    fail("ROAD_GRAPH_INVALID", "roadGraph.edges must contain 1..512 edges");
  }
  const nodeIds = new Set<string>();
  const nodes = raw.nodes.map((node, index): NeighborhoodRoadNode => {
    const item = object(node, `roadGraph.nodes[${index}]`);
    const nodeId = id(item.id, `Road node ${index} id`);
    if (nodeIds.has(nodeId)) fail("ROAD_GRAPH_INVALID", `Duplicate road node ${nodeId}`);
    nodeIds.add(nodeId);
    if (item.position !== undefined) {
      if (item.xSteps !== undefined || item.zSteps !== undefined) {
        fail("ROAD_GRAPH_INVALID", `Road node ${nodeId} must use either lattice steps or exact position, not both`);
      }
      if (!Array.isArray(item.position)) fail("ROAD_GRAPH_INVALID", `Road node ${nodeId} position must be an exact vector`);
      return { id: nodeId, position: vToJSON(vFromJSON(item.position as unknown as ExactVec3JSON)) };
    }
    return {
      id: nodeId,
      xSteps: integer(item.xSteps, `Road node ${nodeId} xSteps`, -1_048_576, 1_048_576),
      zSteps: integer(item.zSteps, `Road node ${nodeId} zSteps`, -1_048_576, 1_048_576),
    };
  });
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const edgeIds = new Set<string>();
  const edges = raw.edges.map((edge, index): NeighborhoodRoadEdge => {
    const item = object(edge, `roadGraph.edges[${index}]`);
    const edgeId = id(item.id, `Road edge ${index} id`);
    if (edgeIds.has(edgeId)) fail("ROAD_GRAPH_INVALID", `Duplicate road edge ${edgeId}`);
    edgeIds.add(edgeId);
    const a = id(item.a, `Road edge ${edgeId} a`);
    const b = id(item.b, `Road edge ${edgeId} b`);
    if (!byId.has(a) || !byId.has(b)) fail("ROAD_REF_INVALID", `Road edge ${edgeId} references an unknown node`);
    if (a === b) fail("ROAD_GRAPH_INVALID", `Road edge ${edgeId} has zero length`);
    const halfWidthSteps = item.halfWidthSteps === undefined
      ? 12
      : integer(item.halfWidthSteps, `Road edge ${edgeId} halfWidthSteps`, 4, 96);
    return { id: edgeId, a, b, halfWidthSteps };
  });
  return { nodes, edges };
}

function nodePosition(node: NeighborhoodRoadNode): ExactVec3 {
  if (node.position) return vFromJSON(node.position);
  return latticePose(node.xSteps!, node.zSteps!).pos;
}

function validateMix(value: unknown): RciMix {
  const raw = object(value, "rciMix");
  const mix = Object.fromEntries(RCI_ZONES.map((zone) => [
    zone,
    integer(raw[zone], `rciMix.${zone}`, 0, 1_000_000),
  ])) as unknown as RciMix;
  if (RCI_ZONES.every((zone) => mix[zone] === 0)) fail("RCI_MIX_INVALID", "At least one RCI weight must be positive");
  return mix;
}

function validateGenerationInput(input: NeighborhoodGenerationInput): Required<NeighborhoodGenerationInput> {
  const raw = object(input, "generation input");
  const density = string(raw.density, "density", 16) as RciDensity;
  if (!RCI_DENSITIES.includes(density)) fail("DENSITY_INVALID", `Unsupported density ${String(raw.density)}`);
  const furnishingLevel = raw.furnishingLevel === undefined ? "full" : string(raw.furnishingLevel, "furnishingLevel", 16);
  if (furnishingLevel !== "none" && furnishingLevel !== "full") fail("FURNISHING_INVALID", "furnishingLevel must be none or full");
  return {
    neighborhoodId: id(raw.neighborhoodId, "neighborhoodId"),
    seed: string(raw.seed, "seed", 256),
    bounds: validateBounds(raw.bounds),
    roadGraph: validateRoadGraph(raw.roadGraph),
    rciMix: validateMix(raw.rciMix),
    density,
    furnishingLevel,
    palette: id(raw.palette, "palette"),
    skinPack: id(raw.skinPack, "skinPack"),
    buildingCount: raw.buildingCount === undefined ? 16 : integer(raw.buildingCount, "buildingCount", 1, 256),
  };
}

function hashSeed(value: string): number {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function randomSource(seed: string): () => number {
  let state = hashSeed(seed);
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function chooseAsset(random: () => number, mix: RciMix): RciAssetDefinition {
  const total = RCI_ZONES.reduce((sum, zone) => sum + mix[zone], 0);
  let zoneRoll = random() * total;
  let zone: RciZone = "industrial";
  for (const candidate of RCI_ZONES) {
    zoneRoll -= mix[candidate];
    if (zoneRoll < 0) {
      zone = candidate;
      break;
    }
  }
  const assets = rciAssetsForZone(zone);
  return assets[Math.min(assets.length - 1, Math.floor(random() * assets.length))];
}

function roadFrame(edge: NeighborhoodRoadEdge, nodes: ReadonlyMap<string, NeighborhoodRoadNode>): RoadFrame {
  const a = nodes.get(edge.a)!;
  const b = nodes.get(edge.b)!;
  const aPos = nodePosition(a);
  const bPos = nodePosition(b);
  const dx = Ex.sub(bPos.x, aPos.x);
  const dz = Ex.sub(bPos.z, aPos.z);
  for (let yaw = 0; yaw < 12; yaw += 1) {
    const forward = yawForward(yaw);
    const cross = Ex.sub(Ex.mul(dx, forward.z), Ex.mul(dz, forward.x));
    if (!Ex.isZero(cross)) continue;
    const length = Ex.add(Ex.mul(dx, forward.x), Ex.mul(dz, forward.z));
    if (Ex.sign(length) <= 0) continue;
    return {
      edge,
      yaw,
      length,
      lengthSteps: Ex.toFloat(length) * 4,
      center: vec(Ex.half(Ex.add(aPos.x, bPos.x)), ZERO, Ex.half(Ex.add(aPos.z, bPos.z))),
      halfWidthSteps: edge.halfWidthSteps ?? 12,
    };
  }
  return fail("ROAD_HEADING_INVALID", `Road edge ${edge.id} is not aligned to an exact C12 yaw`);
}

function roadFrames(graph: NeighborhoodRoadGraph): RoadFrame[] {
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  return graph.edges.map((edge) => roadFrame(edge, nodes));
}

function rectCorners(rect: RectPrism): ExactVec3[] {
  const rotation = rotY(rect.pose.yaw);
  const corners: ExactVec3[] = [];
  for (const [x, z] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
    const local = vec(Ex.scale(rect.halfWidth, x), ZERO, Ex.scale(rect.halfDepth, z));
    corners.push(vAdd(rect.pose.pos, mApply(rotation, local)));
  }
  return corners;
}

function rectForLot(lot: NeighborhoodLot): RectPrism {
  return {
    id: lot.id,
    pose: poseFromJSON(lot.pose),
    halfWidth: steps(lot.footprintMm[0] / 500),
    halfDepth: steps(lot.footprintMm[1] / 500),
  };
}

function rectForRoad(road: RoadFrame): RectPrism {
  return {
    id: road.edge.id,
    pose: { pos: road.center, yaw: road.yaw },
    halfWidth: steps(road.halfWidthSteps),
    halfDepth: Ex.half(road.length),
  };
}

function overlaps(a: RectPrism, b: RectPrism): boolean {
  const aCorners = rectCorners(a);
  const bCorners = rectCorners(b);
  for (const axis of [yawLeft(a.pose.yaw), yawForward(a.pose.yaw), yawLeft(b.pose.yaw), yawForward(b.pose.yaw)]) {
    const aProjections = aCorners.map((corner) => vDot(corner, axis));
    const bProjections = bCorners.map((corner) => vDot(corner, axis));
    const aMin = aProjections.reduce((left, right) => Ex.min(left, right));
    const aMax = aProjections.reduce((left, right) => Ex.max(left, right));
    const bMin = bProjections.reduce((left, right) => Ex.min(left, right));
    const bMax = bProjections.reduce((left, right) => Ex.max(left, right));
    if (Ex.cmp(aMax, bMin) <= 0 || Ex.cmp(bMax, aMin) <= 0) return false;
  }
  return true;
}

function outOfBounds(rect: RectPrism, bounds: NeighborhoodBounds): boolean {
  return rectCorners(rect).some((corner) =>
    Ex.cmp(corner.x, steps(bounds.minXSteps)) < 0
    || Ex.cmp(corner.x, steps(bounds.maxXSteps)) > 0
    || Ex.cmp(corner.z, steps(bounds.minZSteps)) < 0
    || Ex.cmp(corner.z, steps(bounds.maxZSteps)) > 0);
}

function makeDoors(asset: RciAssetDefinition, density: RciDensity): NeighborhoodDoor[] {
  return doorsForDensity(asset, density).map((door) => ({
    id: door.id,
    jointId: `${asset.shapeId}_${door.id}_${door.kind === "rollup" ? "raise" : "hinge"}`,
    kind: door.kind,
    access: door.access,
    clearWidthMm: door.widthMm,
    clearHeightMm: door.heightMm,
  }));
}

function makeLot(
  index: number,
  asset: RciAssetDefinition,
  density: RciDensity,
  furnishingLevel: FurnishingLevel,
  palette: string,
  skinPack: string,
  pose: PiecePose,
  road: RoadFrame,
  side: "left" | "right",
  structureOnly: boolean,
): NeighborhoodLot {
  const includeFurniture = !structureOnly && furnishingLevel === "full";
  return {
    id: `lot-${String(index).padStart(3, "0")}`,
    assetId: asset.id,
    recipeRef: expandedRciRecipeRef(asset, density),
    zone: asset.zone,
    density,
    furnishingLevel: structureOnly ? "none" : furnishingLevel,
    palette,
    skinPack,
    pose: poseToJSON(pose),
    footprintMm: [...asset.sizeMm],
    access: { roadEdgeId: road.edge.id, side },
    enterable: !structureOnly,
    includeInteriors: !structureOnly,
    includeFurniture,
    furnitureCount: includeFurniture ? asset.furnitureCounts[density] : 0,
    stairCount: structureOnly ? 0 : asset.stairCounts[density],
    doors: structureOnly ? [] : makeDoors(asset, density),
  };
}

function planNeighborhood(input: NeighborhoodGenerationInput, structureOnly: boolean): NeighborhoodRecipe {
  const clean = validateGenerationInput(input);
  const random = randomSource(clean.seed);
  const roads = roadFrames(clean.roadGraph);
  const lots: NeighborhoodLot[] = [];
  const gapSteps = clean.density === "light" ? 12 : clean.density === "medium" ? 8 : 4;
  const setbackSteps = 4;
  const endMarginSteps = 8;

  for (const road of roads) {
    const a = clean.roadGraph.nodes.find((node) => node.id === road.edge.a)!;
    const root = nodePosition(a);
    for (const side of ["left", "right"] as const) {
      let cursor = endMarginSteps;
      let attempts = 0;
      while (lots.length < clean.buildingCount && cursor < road.lengthSteps && attempts < 4096) {
        attempts += 1;
        const asset = chooseAsset(random, clean.rciMix);
        const widthSteps = asset.sizeMm[0] / 250;
        const depthSteps = asset.sizeMm[1] / 250;
        const along = cursor + widthSteps / 2;
        if (along + widthSteps / 2 + endMarginSteps > road.lengthSteps) break;
        const across = (road.halfWidthSteps + setbackSteps + depthSteps / 2) * (side === "left" ? 1 : -1);
        const offset = vAdd(
          vScale(yawForward(road.yaw), steps(along)),
          vScale(yawLeft(road.yaw), steps(across)),
        );
        const yaw = wrapYaw(road.yaw + (side === "left" ? 3 : 9));
        const pose = { pos: vAdd(root, offset), yaw };
        const candidate = makeLot(
          lots.length,
          asset,
          clean.density,
          clean.furnishingLevel,
          clean.palette,
          clean.skinPack,
          pose,
          road,
          side,
          structureOnly,
        );
        const candidateRect = rectForLot(candidate);
        const invalid = outOfBounds(candidateRect, clean.bounds)
          || roads.some((other) => overlaps(candidateRect, rectForRoad(other)))
          || lots.some((other) => overlaps(candidateRect, rectForLot(other)));
        if (invalid) {
          cursor += 12;
          continue;
        }
        lots.push(candidate);
        cursor += widthSteps + gapSteps;
      }
      if (lots.length >= clean.buildingCount) break;
    }
    if (lots.length >= clean.buildingCount) break;
  }

  if (lots.length !== clean.buildingCount) {
    fail("CAPACITY_EXCEEDED", `CAPACITY_EXCEEDED: requested ${clean.buildingCount} buildings but only ${lots.length} non-overlapping accessible lots fit`);
  }
  const recipe: NeighborhoodRecipe = {
    format: NEIGHBORHOOD_RECIPE_FORMAT,
    version: NEIGHBORHOOD_RECIPE_VERSION,
    id: clean.neighborhoodId,
    seed: clean.seed,
    bounds: clean.bounds,
    roadGraph: clean.roadGraph,
    rciMix: clean.rciMix,
    density: clean.density,
    palette: clean.palette,
    skinPack: clean.skinPack,
    contentMode: structureOnly ? "structure" : "furnished",
    instances: lots,
  };
  assertValidRecipe(recipe);
  return recipe;
}

export function generateNeighborhood(input: NeighborhoodGenerationInput): NeighborhoodRecipe {
  return planNeighborhood(input, false);
}

export function scaffoldNeighborhood(input: NeighborhoodGenerationInput): NeighborhoodRecipe {
  return planNeighborhood(input, true);
}

export function editNeighborhoodLot(
  recipeInput: NeighborhoodRecipe,
  lotId: string,
  patch: NeighborhoodLotPatch,
): NeighborhoodRecipe {
  const recipe = assertRecipeShape(recipeInput);
  const index = recipe.instances.findIndex((lot) => lot.id === lotId);
  if (index < 0) fail("LOT_NOT_FOUND", `Unknown lot ${lotId}`);
  const previous = recipe.instances[index];
  const assetId = patch.assetId ?? previous.assetId;
  const asset = getRciAsset(assetId);
  if (!asset) fail("ASSET_REF_INVALID", `Unknown RCI asset ${assetId}`);
  const density = patch.density ?? previous.density;
  if (!RCI_DENSITIES.includes(density)) fail("DENSITY_INVALID", `Unsupported density ${density}`);
  const furnishingLevel = patch.furnishingLevel ?? previous.furnishingLevel;
  if (furnishingLevel !== "none" && furnishingLevel !== "full") fail("FURNISHING_INVALID", "furnishingLevel must be none or full");
  let pose = previous.pose;
  if (patch.pose !== undefined) {
    if (!Array.isArray(patch.pose) || !Number.isSafeInteger(patch.pose[1]) || patch.pose[1] < 0 || patch.pose[1] > 11) {
      fail("EXACT_POSE_INVALID", `Lot ${lotId} pose must contain an exact C12 yaw in 0..11`);
    }
    pose = poseToJSON(poseFromJSON(patch.pose));
  }
  const structureOnly = recipe.contentMode === "structure";
  const effectiveFurnishing = structureOnly ? "none" : furnishingLevel;
  const includeFurniture = !structureOnly && effectiveFurnishing === "full";
  const edited: NeighborhoodLot = {
    ...previous,
    assetId: asset.id,
    recipeRef: expandedRciRecipeRef(asset, density),
    zone: asset.zone,
    density,
    furnishingLevel: effectiveFurnishing,
    palette: patch.palette === undefined ? previous.palette : id(patch.palette, `Lot ${lotId} palette`),
    skinPack: patch.skinPack === undefined ? previous.skinPack : id(patch.skinPack, `Lot ${lotId} skinPack`),
    pose,
    footprintMm: [...asset.sizeMm],
    includeFurniture,
    furnitureCount: includeFurniture ? asset.furnitureCounts[density] : 0,
    stairCount: structureOnly ? 0 : asset.stairCounts[density],
    doors: structureOnly ? [] : makeDoors(asset, density),
  };
  const instances = [...recipe.instances];
  instances[index] = edited;
  return { ...recipe, instances };
}

function receipt(code: string, failures: string[], passMessage: string, failMessage: string): ValidationReceipt {
  return failures.length > 0
    ? { code, status: "fail", message: `${failMessage}: ${failures.join(", ")}`, lotIds: failures }
    : { code, status: "pass", message: passMessage };
}

export function neighborhoodAssetRefs(recipe: NeighborhoodRecipe): NeighborhoodAssetRef[] {
  const seen = new Set<string>();
  const refs: NeighborhoodAssetRef[] = [];
  for (const lot of recipe.instances) {
    if (seen.has(lot.assetId)) continue;
    seen.add(lot.assetId);
    const asset = getRciAsset(lot.assetId);
    if (asset) refs.push(neighborhoodAssetRef(asset));
  }
  return refs;
}

export function validateNeighborhood(recipeInput: NeighborhoodRecipe): NeighborhoodValidation {
  const recipe = assertRecipeShape(recipeInput);
  const invalidRefs: string[] = [];
  const invalidPoses: string[] = [];
  const boundsFailures: string[] = [];
  const roadClearanceFailures: string[] = [];
  const overlapFailures: string[] = [];
  const roadAccessFailures: string[] = [];
  const serviceAccessFailures: string[] = [];
  const doorFailures: string[] = [];
  const furnishingFailures: string[] = [];
  const rects = new Map<string, RectPrism>();
  const roads = roadFrames(recipe.roadGraph);
  const roadIds = new Set(recipe.roadGraph.edges.map((edge) => edge.id));
  const lotIds = new Set<string>();
  const duplicateIds: string[] = [];

  for (const lot of recipe.instances) {
    if (lotIds.has(lot.id)) duplicateIds.push(lot.id);
    lotIds.add(lot.id);
    const asset = getRciAsset(lot.assetId);
    if (!asset || lot.recipeRef !== expandedRciRecipeRef(asset, lot.density)) invalidRefs.push(lot.id);
    try {
      const rect = rectForLot(lot);
      rects.set(lot.id, rect);
      if (outOfBounds(rect, recipe.bounds)) boundsFailures.push(lot.id);
      for (const road of roads) {
        if (overlaps(rect, rectForRoad(road))) roadClearanceFailures.push(lot.id);
      }
    } catch {
      invalidPoses.push(lot.id);
    }
    if (!roadIds.has(lot.access.roadEdgeId)) roadAccessFailures.push(lot.id);
    if (recipe.contentMode === "furnished") {
      if (!lot.enterable || !lot.doors.some((door) => door.access === "front")) roadAccessFailures.push(lot.id);
      if (!lot.doors.some((door) => door.access === "rear" || door.access === "service")) serviceAccessFailures.push(lot.id);
      if (lot.doors.some((door) => !door.jointId || door.clearWidthMm < 900 || door.clearHeightMm < 2100)) doorFailures.push(lot.id);
      if (!lot.includeInteriors || (lot.furnishingLevel === "full" && (!lot.includeFurniture || lot.furnitureCount < 1))) {
        furnishingFailures.push(lot.id);
      }
    } else if (lot.enterable || lot.includeInteriors || lot.includeFurniture || lot.furnitureCount !== 0 || lot.doors.length !== 0) {
      furnishingFailures.push(lot.id);
    }
  }

  const ordered = recipe.instances.filter((lot) => rects.has(lot.id));
  for (let left = 0; left < ordered.length; left += 1) {
    for (let right = left + 1; right < ordered.length; right += 1) {
      if (overlaps(rects.get(ordered[left].id)!, rects.get(ordered[right].id)!)) {
        overlapFailures.push(`${ordered[left].id}+${ordered[right].id}`);
      }
    }
  }

  const receipts = [
    receipt("ASSET_REF_INVALID", invalidRefs, "All lot asset IDs and expanded recipe references resolve.", "Invalid asset references"),
    receipt("EXACT_POSE_ROUND_TRIP", invalidPoses, "Every lot pose round-trips through @khr3/c12 exact serialization.", "Invalid exact poses"),
    receipt("DUPLICATE_LOT", duplicateIds, "Every lot ID is unique.", "Duplicate lot IDs"),
    receipt("BOUNDS", boundsFailures, "Every exact footprint is inside the requested bounds.", "Lots outside bounds"),
    receipt("ROAD_CLEARANCE", roadClearanceFailures, "No building footprint intersects a declared road prism.", "Lots intersect roads"),
    receipt("LOT_OVERLAP", overlapFailures, "No pair of exact building footprints overlaps.", "Overlapping lots"),
    receipt("ROAD_ACCESS", [...new Set(roadAccessFailures)], "Every lot has a road-edge reference and generated lots have front access.", "Road/front access missing"),
    receipt("SERVICE_ACCESS", serviceAccessFailures, "Every generated lot has rear or service access.", "Rear/service access missing"),
    receipt("FUNCTIONAL_DOORS", doorFailures, "Generated doors have authored joint IDs and clear apertures; scaffold has no door claim.", "Door contract incomplete"),
    receipt("FURNISHING_CONTRACT", furnishingFailures, "Content mode, interiors, furniture, and stair metadata agree.", "Content contract mismatch"),
  ];
  const blocking = receipts.some((item) => item.status === "fail");
  receipts.push({
    code: "TRAVERSAL_CONTRACT",
    status: blocking ? "fail" : "pass",
    message: blocking
      ? "Static access/traversal contract is incomplete; this is not runtime physics or live traversal."
      : "Static front/rear/service door and route metadata passes; this is not runtime physics or live traversal.",
    lotIds: blocking ? receipts.filter((item) => item.status === "fail").flatMap((item) => item.lotIds ?? []) : undefined,
  });
  const refs = neighborhoodAssetRefs(recipe);
  return {
    ok: receipts.every((item) => item.status === "pass"),
    receipts,
    warnings: warnings(),
    counts: {
      lots: recipe.instances.length,
      uniqueAssetRefs: refs.length,
      functionalDoors: recipe.instances.reduce((sum, lot) => sum + lot.doors.length, 0),
      furnitureItems: recipe.instances.reduce((sum, lot) => sum + lot.furnitureCount, 0),
      stairs: recipe.instances.reduce((sum, lot) => sum + lot.stairCount, 0),
      triangleBudget: recipe.instances.reduce((sum, lot) => sum + (getRciAsset(lot.assetId)?.triangleBudget ?? 0), 0),
    },
    liveTraversalProven: false,
    glbReloadProven: false,
  };
}

export function assertValidRecipe(recipe: NeighborhoodRecipe): NeighborhoodValidation {
  const validation = validateNeighborhood(recipe);
  if (!validation.ok) {
    const first = validation.receipts.find((item) => item.status === "fail")!;
    throw new NeighborhoodRecipeError(first.code, first.message, validation.receipts);
  }
  return validation;
}

export function assertRecipeShape(input: unknown): NeighborhoodRecipe {
  const raw = object(input, "Neighborhood recipe");
  if (raw.format !== NEIGHBORHOOD_RECIPE_FORMAT) fail("SCHEMA_INVALID", `Expected ${NEIGHBORHOOD_RECIPE_FORMAT}`);
  if (raw.version !== NEIGHBORHOOD_RECIPE_VERSION) fail("SCHEMA_INVALID", "Unsupported neighborhood recipe version");
  if (!Array.isArray(raw.instances) || raw.instances.length < 1 || raw.instances.length > 256) {
    fail("SCHEMA_INVALID", "Neighborhood recipe must contain 1..256 lots");
  }
  const contentMode = string(raw.contentMode, "contentMode", 16);
  if (contentMode !== "furnished" && contentMode !== "structure") fail("SCHEMA_INVALID", "Invalid contentMode");
  const density = string(raw.density, "density", 16) as RciDensity;
  if (!RCI_DENSITIES.includes(density)) fail("DENSITY_INVALID", "Invalid recipe density");
  const instances = raw.instances.map((value, index): NeighborhoodLot => {
    const lot = object(value, `instances[${index}]`);
    const lotId = id(lot.id, `Lot ${index} id`);
    const lotDensity = string(lot.density, `Lot ${lotId} density`, 16) as RciDensity;
    if (!RCI_DENSITIES.includes(lotDensity)) fail("DENSITY_INVALID", `Invalid density for ${lotId}`);
    const furnishingLevel = string(lot.furnishingLevel, `Lot ${lotId} furnishingLevel`, 16);
    if (furnishingLevel !== "none" && furnishingLevel !== "full") fail("FURNISHING_INVALID", `Invalid furnishing for ${lotId}`);
    const zone = string(lot.zone, `Lot ${lotId} zone`, 16) as RciZone;
    if (!RCI_ZONES.includes(zone)) fail("SCHEMA_INVALID", `Invalid zone for ${lotId}`);
    if (!Array.isArray(lot.footprintMm) || lot.footprintMm.length !== 2) fail("SCHEMA_INVALID", `Invalid footprint for ${lotId}`);
    const footprintMm = [
      integer(lot.footprintMm[0], `Lot ${lotId} width`, 250, 100_000),
      integer(lot.footprintMm[1], `Lot ${lotId} depth`, 250, 100_000),
    ] as const;
    if (!Array.isArray(lot.pose)) fail("EXACT_POSE_INVALID", `Missing pose for ${lotId}`);
    if (!Number.isSafeInteger(lot.pose[1]) || lot.pose[1] < 0 || lot.pose[1] > 11) {
      fail("EXACT_POSE_INVALID", `Lot ${lotId} yaw must be an exact C12 integer in 0..11`);
    }
    const pose = poseToJSON(poseFromJSON(lot.pose as unknown as PiecePoseJSON));
    const access = object(lot.access, `Lot ${lotId} access`);
    const side = string(access.side, `Lot ${lotId} access side`, 8);
    if (side !== "left" && side !== "right") fail("SCHEMA_INVALID", `Invalid access side for ${lotId}`);
    if (!Array.isArray(lot.doors)) fail("SCHEMA_INVALID", `Missing doors for ${lotId}`);
    const doors = lot.doors.map((valueDoor, doorIndex): NeighborhoodDoor => {
      const door = object(valueDoor, `Lot ${lotId} door ${doorIndex}`);
      const kind = string(door.kind, `Lot ${lotId} door kind`, 8);
      if (kind !== "door" && kind !== "rollup") fail("SCHEMA_INVALID", `Invalid door kind for ${lotId}`);
      const doorAccess = string(door.access, `Lot ${lotId} door access`, 16) as DoorAccess;
      if (!["front", "rear", "service", "interior"].includes(doorAccess)) fail("SCHEMA_INVALID", `Invalid door access for ${lotId}`);
      return {
        id: id(door.id, `Lot ${lotId} door id`),
        jointId: string(door.jointId, `Lot ${lotId} jointId`),
        kind,
        access: doorAccess,
        clearWidthMm: integer(door.clearWidthMm, `Lot ${lotId} clearWidthMm`, 1, 100_000),
        clearHeightMm: integer(door.clearHeightMm, `Lot ${lotId} clearHeightMm`, 1, 100_000),
      };
    });
    return {
      id: lotId,
      assetId: id(lot.assetId, `Lot ${lotId} assetId`),
      recipeRef: string(lot.recipeRef, `Lot ${lotId} recipeRef`, 512),
      zone,
      density: lotDensity,
      furnishingLevel,
      palette: id(lot.palette, `Lot ${lotId} palette`),
      skinPack: id(lot.skinPack, `Lot ${lotId} skinPack`),
      pose,
      footprintMm,
      access: { roadEdgeId: id(access.roadEdgeId, `Lot ${lotId} roadEdgeId`), side },
      enterable: lot.enterable === true,
      includeInteriors: lot.includeInteriors === true,
      includeFurniture: lot.includeFurniture === true,
      furnitureCount: integer(lot.furnitureCount, `Lot ${lotId} furnitureCount`, 0, 100_000),
      stairCount: integer(lot.stairCount, `Lot ${lotId} stairCount`, 0, 1000),
      doors,
    };
  });
  return {
    format: NEIGHBORHOOD_RECIPE_FORMAT,
    version: NEIGHBORHOOD_RECIPE_VERSION,
    id: id(raw.id, "Recipe id"),
    seed: string(raw.seed, "Recipe seed", 256),
    bounds: validateBounds(raw.bounds),
    roadGraph: validateRoadGraph(raw.roadGraph),
    rciMix: validateMix(raw.rciMix),
    density,
    palette: id(raw.palette, "Recipe palette"),
    skinPack: id(raw.skinPack, "Recipe skinPack"),
    contentMode,
    instances,
  };
}

function canonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>)
      .filter(([, child]) => child !== undefined)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, child]) => [key, canonicalValue(child)]));
  }
  return value;
}

export function canonicalNeighborhoodJson(value: unknown): string {
  return JSON.stringify(canonicalValue(value));
}

export function serializeNeighborhoodRecipe(recipe: NeighborhoodRecipe): string {
  return `${JSON.stringify(canonicalValue(assertRecipeShape(recipe)), null, 2)}\n`;
}

export function parseNeighborhoodRecipe(json: string): NeighborhoodRecipe {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch (error) {
    throw new NeighborhoodRecipeError("SCHEMA_INVALID", `Invalid neighborhood recipe JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  return assertRecipeShape(value);
}

export const RCI_BUILDING_ASSET_COUNT = RCI_ASSETS.length;
