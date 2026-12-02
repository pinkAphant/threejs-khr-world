import {
  Ex,
  ZERO,
  latticePose,
  mApply,
  poseFromJSON,
  poseToJSON,
  rotY,
  vAdd,
  vec,
  wrapYaw,
  type Exact,
  type ExactVec3,
  type PiecePoseJSON,
} from "@khr3/c12";
import {
  parseNeighborhoodRecipe,
  type NeighborhoodGenerationInput,
  type NeighborhoodLot,
  type NeighborhoodRecipe,
} from "../core/neighborhoodGenerator";
import type {
  NeighborhoodOperationResult,
  NeighborhoodOperationService,
} from "../core/neighborhoodOperations";

export const VERTICAL_CITY_RECIPE_FORMAT = "khr3.c12.vertical-city-recipe" as const;
export const VERTICAL_CITY_RECIPE_VERSION = 1 as const;
export const VERTICAL_CITY_WORK_ORDER = "WO-C12-029" as const;

export const VERTICAL_CITY_SOURCE_REFS = {
  tower: "sand3d/recipes/skyscraper/tower-12-storey.json",
  hotel: "sand3d/recipes/hotel/chain-hotel.json",
  guestFloor: "sand3d/recipes/hotel/guest-floor.json",
  court: "sand3d/recipes/sports/basketball_half_court.json",
  street: "sand3d/recipes/sports/street_sports_dressing.json",
  elevator: "sand3d/recipes/vertical/glassElevator.json",
  escalator: "sand3d/recipes/vertical/escalator3x9.json",
} as const;

export const VERTICAL_CITY_GENERATION_INPUT: NeighborhoodGenerationInput = {
  neighborhoodId: "vertical-city-infill",
  seed: "WO-C12-029-vertical-city-seed",
  bounds: { minXSteps: -320, maxXSteps: 240, minZSteps: -160, maxZSteps: 160 },
  roadGraph: {
    nodes: [
      { id: "west", xSteps: -288, zSteps: 0 },
      { id: "east", xSteps: 192, zSteps: 0 },
    ],
    edges: [{ id: "main-road", a: "west", b: "east", halfWidthSteps: 12 }],
  },
  rciMix: { residential: 2, commercial: 2, industrial: 1 },
  density: "medium",
  furnishingLevel: "full",
  palette: "vertical-city-daylight",
  skinPack: "rci-kolmogorov-v1",
  buildingCount: 4,
};

export interface VerticalExactScalar {
  a: number | string;
  b: number | string;
  k: number;
}

export interface VerticalExactVec3 {
  x: VerticalExactScalar;
  up: VerticalExactScalar;
  z_ground: VerticalExactScalar;
}

export interface VerticalSourceModule {
  asset: string;
  instanceKey?: string;
  role: string;
  storey?: number;
  pose_mm: {
    x_mm: number;
    up_mm: number;
    z_ground_mm: number;
    yaw: number;
  };
  pose_mm_exact: VerticalExactVec3;
}

export interface VerticalComposedSource {
  id: string;
  modules: VerticalSourceModule[];
  storeyCount?: number;
  storeyHeightMm?: number;
  traversal?: Record<string, unknown>;
  routes?: Array<{
    id: string;
    covered?: boolean;
    clearHeightMm?: number;
    points_mm?: [number, number, number][];
  }>;
  roomSchedule?: Array<{
    room: number;
    variant: string;
    curtain: string;
    bathroomDoor: boolean;
    entryFlushAtMm: number;
    windowWidthMm: number;
  }>;
}

export interface VerticalPlacementSource {
  name: string;
  placements: Array<{
    asset: string;
    glb?: string;
    role: string;
    pose: { xMm: number; upMm: number; zGroundMm: number; yaw: number };
  }>;
}

export interface VerticalCitySourceRecipes {
  tower: VerticalComposedSource;
  hotel: VerticalComposedSource;
  guestFloor: VerticalComposedSource;
  court: VerticalPlacementSource;
  street: VerticalPlacementSource;
}

export interface VerticalCityAssembly {
  id: string;
  sourceRecipe: string;
  origin: PiecePoseJSON;
  role: "tower" | "hotel" | "guest-floor" | "court" | "street" | "vertical-transport";
  enterable: boolean;
  storeyCount?: number;
}

export interface VerticalCityModule {
  id: string;
  assemblyId: string;
  sourceRecipe: string;
  sourceModuleIndex: number;
  asset: string;
  glb: string;
  role: string;
  storey?: number;
  localPoseMmExact: VerticalExactVec3;
  worldPoseMmExact: VerticalExactVec3;
  yaw: number;
  worldYaw: number;
}

export interface VerticalCityMechanism {
  id: string;
  assemblyId: string;
  kind: "elevator" | "escalator";
  asset: "c12_elevator_3x3" | "c12_escalator_3x9";
  sourceRecipe: string;
  origin: PiecePoseJSON;
  yaw: 0;
  floors?: number[];
  travelM?: [number, number];
  lowerWalkingSurfaceM?: number;
  upperWalkingSurfaceM?: number;
}

export interface VerticalCityRoute {
  id: string;
  assemblyId: string;
  status: "staticOnly" | "runtimeContract";
  covered?: boolean;
  clearHeightMm?: number;
  instanceId?: string;
  doorJointNames?: string[];
  pointsMmExact: VerticalExactVec3[];
}

export interface VerticalCityRecipe {
  format: typeof VERTICAL_CITY_RECIPE_FORMAT;
  version: typeof VERTICAL_CITY_RECIPE_VERSION;
  id: "vertical-city";
  workOrder: typeof VERTICAL_CITY_WORK_ORDER;
  seed: string;
  generationPath: {
    operation: "generate_neighborhood";
    service: "NeighborhoodOperationService";
    operationId: string;
    expectedWorldRevision: number;
    committedWorldRevision: number;
    composedCityExpansion: "authored-c12-assemblies";
  };
  neighborhood: NeighborhoodRecipe;
  assemblies: VerticalCityAssembly[];
  modules: VerticalCityModule[];
  rciLots: NeighborhoodLot[];
  liveMechanisms: VerticalCityMechanism[];
  guestRooms: NonNullable<VerticalComposedSource["roomSchedule"]>;
  routes: VerticalCityRoute[];
  verification: {
    liveTraversalProven: false;
    glbReloadProven: false;
    staticContractsOnly: string[];
  };
}

export interface ComposeVerticalCityOptions {
  service: NeighborhoodOperationService;
  sourceRecipes: VerticalCitySourceRecipes;
  operationId?: string;
  expectedWorldRevision?: number;
}

function scalar(value: number | string | bigint, b: number | string | bigint = 0, k = 0): VerticalExactScalar {
  return { a: typeof value === "bigint" ? value.toString() : value, b: typeof b === "bigint" ? b.toString() : b, k };
}

function exact(value: VerticalExactScalar): Exact {
  if (!value || !Number.isSafeInteger(value.k) || value.k < 0) throw new Error("Invalid exact millimetre scalar exponent");
  try {
    return Ex.exact(BigInt(value.a), BigInt(value.b), value.k);
  } catch (error) {
    throw new Error(`Invalid exact millimetre scalar: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function exactVec(value: VerticalExactVec3): ExactVec3 {
  if (!value || typeof value !== "object") throw new Error("Invalid exact millimetre vector");
  return vec(exact(value.x), exact(value.up), exact(value.z_ground));
}

function exactVecJson(value: ExactVec3): VerticalExactVec3 {
  return {
    x: scalar(value.x.a, value.x.b, value.x.k),
    up: scalar(value.y.a, value.y.b, value.y.k),
    z_ground: scalar(value.z.a, value.z.b, value.z.k),
  };
}

function integerVec(x: number, up: number, z: number): VerticalExactVec3 {
  return { x: scalar(x), up: scalar(up), z_ground: scalar(z) };
}

function assertYaw(yaw: unknown, label: string): asserts yaw is number {
  if (!Number.isSafeInteger(yaw) || (yaw as number) < 0 || (yaw as number) > 11) {
    throw new Error(`${label} yaw must be an exact C12 integer in 0..11`);
  }
}

function origin(xSteps: number, zSteps: number, yaw = 0, upMetres = 0): PiecePoseJSON {
  const pose = latticePose(xSteps, zSteps, yaw);
  return poseToJSON({ pos: vec(pose.pos.x, Ex.fromInt(upMetres), pose.pos.z), yaw });
}

function originMm(pose: PiecePoseJSON): ExactVec3 {
  const parsed = poseFromJSON(pose);
  return vec(Ex.scale(parsed.pos.x, 1000), Ex.scale(parsed.pos.y, 1000), Ex.scale(parsed.pos.z, 1000));
}

function worldPoint(assemblyOrigin: PiecePoseJSON, local: VerticalExactVec3): VerticalExactVec3 {
  const parsed = poseFromJSON(assemblyOrigin);
  return exactVecJson(vAdd(mApply(rotY(parsed.yaw), exactVec(local)), originMm(assemblyOrigin)));
}

function moduleRecord(
  assembly: VerticalCityAssembly,
  sourceModuleIndex: number,
  asset: string,
  role: string,
  localPoseMmExact: VerticalExactVec3,
  yaw: number,
  storey?: number,
): VerticalCityModule {
  assertYaw(yaw, `${assembly.id} module ${sourceModuleIndex}`);
  const assemblyYaw = poseFromJSON(assembly.origin).yaw;
  return {
    id: `${assembly.id}-${String(sourceModuleIndex).padStart(4, "0")}`,
    assemblyId: assembly.id,
    sourceRecipe: assembly.sourceRecipe,
    sourceModuleIndex,
    asset,
    glb: `${asset}.glb`,
    role,
    ...(storey === undefined ? {} : { storey }),
    localPoseMmExact,
    worldPoseMmExact: worldPoint(assembly.origin, localPoseMmExact),
    yaw,
    worldYaw: wrapYaw(assemblyYaw + yaw),
  };
}

function composedModules(assembly: VerticalCityAssembly, source: VerticalComposedSource): VerticalCityModule[] {
  return source.modules.map((module, index) => moduleRecord(
    assembly,
    index,
    module.asset,
    module.role,
    module.pose_mm_exact,
    module.pose_mm.yaw,
    module.storey,
  ));
}

function placementModules(assembly: VerticalCityAssembly, source: VerticalPlacementSource): VerticalCityModule[] {
  return source.placements.map((placement, index) => moduleRecord(
    assembly,
    index,
    placement.asset,
    placement.role,
    integerVec(placement.pose.xMm, placement.pose.upMm, placement.pose.zGroundMm),
    placement.pose.yaw,
  ));
}

function route(
  id: string,
  assembly: Pick<VerticalCityAssembly, "id" | "origin">,
  points: [number, number, number][],
  status: VerticalCityRoute["status"],
  covered?: boolean,
  clearHeightMm?: number,
  contract: Pick<VerticalCityRoute, "instanceId" | "doorJointNames"> = {},
): VerticalCityRoute {
  return {
    id,
    assemblyId: assembly.id,
    status,
    ...(covered === undefined ? {} : { covered }),
    ...(clearHeightMm === undefined ? {} : { clearHeightMm }),
    ...contract,
    pointsMmExact: points.map(([x, up, z]) => worldPoint(assembly.origin, integerVec(x, up, z))),
  };
}

function stairRoutePoints(): [number, number, number][] {
  const points: [number, number, number][] = [[-5100, 500, -3150]];
  for (let storey = 0; storey < 12; storey += 1) {
    for (let step = 0; step < 10; step += 1) {
      points.push([-5100, storey * 3000 + (step + 1) * 300 + 200, -3150 - step * 300]);
    }
    const roofUp = (storey + 1) * 3000 + 200;
    points.push([-3750, roofUp, -5850]);
    if (storey < 11) points.push([-3750, roofUp, -3150]);
    else points.push([-3750, roofUp, -5400], [-2250, roofUp, -5400]);
  }
  return points;
}

function operationResultPath(result: NeighborhoodOperationResult, operationId: string, expectedWorldRevision: number) {
  if (!result.committed || result.operation !== "generate_neighborhood") {
    throw new Error("Vertical city generation did not commit a generate_neighborhood operation");
  }
  return {
    operation: "generate_neighborhood" as const,
    service: "NeighborhoodOperationService" as const,
    operationId,
    expectedWorldRevision,
    committedWorldRevision: result.worldRevision,
    composedCityExpansion: "authored-c12-assemblies" as const,
  };
}

export async function composeVerticalCityRecipe(options: ComposeVerticalCityOptions): Promise<VerticalCityRecipe> {
  const operationId = options.operationId ?? "wo-c12-029-generate-vertical-city";
  const expectedWorldRevision = options.expectedWorldRevision ?? 0;
  const generated = await options.service.execute({
    ...structuredClone(VERTICAL_CITY_GENERATION_INPUT),
    operation: "generate_neighborhood",
    operationId,
    expectedWorldRevision,
  });

  const tower: VerticalCityAssembly = {
    id: "tower", sourceRecipe: VERTICAL_CITY_SOURCE_REFS.tower,
    origin: origin(-60, 72), role: "tower", enterable: true, storeyCount: 12,
  };
  const hotel: VerticalCityAssembly = {
    id: "hotel", sourceRecipe: VERTICAL_CITY_SOURCE_REFS.hotel,
    origin: origin(72, 72), role: "hotel", enterable: true,
  };
  const guestFloor: VerticalCityAssembly = {
    id: "guest-floor", sourceRecipe: VERTICAL_CITY_SOURCE_REFS.guestFloor,
    origin: origin(72, 72, 0, 3), role: "guest-floor", enterable: true, storeyCount: 1,
  };
  const court: VerticalCityAssembly = {
    id: "court", sourceRecipe: VERTICAL_CITY_SOURCE_REFS.court,
    origin: origin(72, -72, 6), role: "court", enterable: true,
  };
  const street: VerticalCityAssembly = {
    id: "street", sourceRecipe: VERTICAL_CITY_SOURCE_REFS.street,
    origin: origin(0, 0, 3), role: "street", enterable: false,
  };
  const towerElevator: VerticalCityAssembly = {
    id: "tower-elevator", sourceRecipe: VERTICAL_CITY_SOURCE_REFS.elevator,
    origin: origin(-66, 54), role: "vertical-transport", enterable: true,
  };
  const hotelElevator: VerticalCityAssembly = {
    id: "hotel-elevator", sourceRecipe: VERTICAL_CITY_SOURCE_REFS.elevator,
    origin: origin(114, 72), role: "vertical-transport", enterable: true,
  };
  const towerEscalator: VerticalCityAssembly = {
    id: "tower-escalator", sourceRecipe: VERTICAL_CITY_SOURCE_REFS.escalator,
    origin: origin(-42, 66), role: "vertical-transport", enterable: true,
  };
  const hotelEscalator: VerticalCityAssembly = {
    id: "hotel-escalator", sourceRecipe: VERTICAL_CITY_SOURCE_REFS.escalator,
    origin: origin(114, 48), role: "vertical-transport", enterable: true,
  };
  const assemblies = [tower, hotel, guestFloor, court, street, towerElevator, hotelElevator, towerEscalator, hotelEscalator];
  const modules = [
    ...composedModules(tower, options.sourceRecipes.tower),
    ...composedModules(hotel, options.sourceRecipes.hotel),
    ...composedModules(guestFloor, options.sourceRecipes.guestFloor),
    ...placementModules(court, options.sourceRecipes.court),
    ...placementModules(street, options.sourceRecipes.street),
    ...[towerElevator, hotelElevator].map((assembly) => moduleRecord(assembly, 0, "c12_elevator_3x3", "live-elevator", integerVec(0, 0, 0), 0)),
    ...[towerEscalator, hotelEscalator].map((assembly) => moduleRecord(assembly, 0, "c12_escalator_3x9", "live-escalator", integerVec(0, 0, 0), 0)),
  ];
  const arrival = options.sourceRecipes.hotel.routes?.find((candidate) => candidate.id === "covered-guest-arrival");
  if (!arrival?.points_mm) throw new Error("Authored hotel covered-guest-arrival route is missing");
  // The authored route reaches the lift lobby from the west. Rapier contact
  // checks reject both that side wall and the closed negative-Z shaft back;
  // enter through the authored positive-Z lift-service landing instead.
  const arrivalPoints: [number, number, number][] = [
    ...arrival.points_mm.slice(0, -1),
    [9000, 200, 3000],
    [10500, 200, 3000],
    arrival.points_mm[arrival.points_mm.length - 1],
  ];
  const roomModules = modules.filter((module) => module.role === "furnished-guest-room");
  const guestRoutes = roomModules.map((module, index) => {
    const localPoints = ([[-1800, 0, 4000], [-1800, 0, 3700], [-1800, 0, 3400]] as [number, number, number][])
      .map(([x, up, z]) => exactVecJson(vAdd(
        mApply(rotY(module.yaw), exactVec(integerVec(x, up, z))),
        exactVec(module.localPoseMmExact),
      )));
    return {
      ...route(
        `guest-room-${options.sourceRecipes.guestFloor.roomSchedule?.[index]?.room ?? index + 101}`,
        guestFloor,
        [],
        "runtimeContract",
        undefined,
        undefined,
        { instanceId: module.id, doorJointNames: ["hotel_room_entry"] },
      ),
      pointsMmExact: localPoints.map((point) => worldPoint(guestFloor.origin, point)),
    };
  });
  const roofAccess = modules.find((module) => module.asset === "c12_roof_urban_access_3x3");
  if (!roofAccess) throw new Error("Corrected tower has no roof-access module");
  const rciRoutes = generated.recipe.instances.map((lot) => {
    const common = { id: lot.id, origin: lot.pose };
    if (lot.assetId === "c12_rci_loot_house_6x9") return route(
      `${lot.id}-interior`, common,
      [[-1800, 200, 4000], [-1800, 200, 2500], [-1800, 200, 0], [-1800, 200, -2500]],
      "runtimeContract", undefined, undefined,
      { instanceId: lot.id, doorJointNames: ["loot_house_6x9_front_door_hinge", "loot_house_6x9_bedroom_door_hinge"] },
    );
    if (lot.assetId === "c12_rci_office_floor_12x12") return route(
      `${lot.id}-interior`, common,
      [[-4500, 200, 5400], [-4500, 200, 4000], [-4500, 200, 0], [-4500, 200, -2000]],
      "runtimeContract", undefined, undefined,
      { instanceId: lot.id, doorJointNames: ["office_floor_12x12_front_door_hinge", "office_floor_12x12_reception_door_hinge"] },
    );
    return route(
      `${lot.id}-interior`, common,
      [[-1800, 200, 1000], [-1800, 200, 0], [-600, 200, 0], [1200, 200, 0]],
      "runtimeContract", undefined, undefined,
      { instanceId: lot.id, doorJointNames: ["service_frontage_6x3_front_door_hinge", "service_frontage_6x3_service_inner_door_hinge"] },
    );
  });
  const routes = [
    route("hotel-covered-arrival", hotel, arrivalPoints, "runtimeContract", true),
    route("court-road-access", court, [[0, 122, -12000], [0, 122, -7500], [0, 122, 0]], "runtimeContract"),
    ...guestRoutes,
    route("tower-roof-stair-route", tower, stairRoutePoints(), "runtimeContract", undefined, undefined,
      { instanceId: roofAccess.id, doorJointNames: ["roof_access_door"] }),
    ...rciRoutes,
  ];
  const mechanism = (assembly: VerticalCityAssembly, kind: "elevator" | "escalator"): VerticalCityMechanism => kind === "elevator"
    ? {
      id: assembly.id, assemblyId: assembly.id, kind, asset: "c12_elevator_3x3",
      sourceRecipe: assembly.sourceRecipe, origin: assembly.origin, yaw: 0, floors: [0, 1, 2], travelM: [0, 6],
    }
    : {
      id: assembly.id, assemblyId: assembly.id, kind, asset: "c12_escalator_3x9",
      sourceRecipe: assembly.sourceRecipe, origin: assembly.origin, yaw: 0,
      lowerWalkingSurfaceM: 0.22, upperWalkingSurfaceM: 3.22,
    };
  const recipe: VerticalCityRecipe = {
    format: VERTICAL_CITY_RECIPE_FORMAT,
    version: VERTICAL_CITY_RECIPE_VERSION,
    id: "vertical-city",
    workOrder: VERTICAL_CITY_WORK_ORDER,
    seed: VERTICAL_CITY_GENERATION_INPUT.seed,
    generationPath: operationResultPath(generated, operationId, expectedWorldRevision),
    neighborhood: generated.recipe,
    assemblies,
    modules,
    rciLots: structuredClone(generated.recipe.instances),
    liveMechanisms: [
      mechanism(towerElevator, "elevator"), mechanism(hotelElevator, "elevator"),
      mechanism(towerEscalator, "escalator"), mechanism(hotelEscalator, "escalator"),
    ],
    guestRooms: structuredClone(options.sourceRecipes.guestFloor.roomSchedule ?? []),
    routes,
    verification: {
      liveTraversalProven: false,
      glbReloadProven: false,
      staticContractsOnly: [],
    },
  };
  return assertVerticalCityRecipe(recipe);
}

function requireCondition(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

export function assertVerticalCityRecipe(input: unknown): VerticalCityRecipe {
  requireCondition(input && typeof input === "object" && !Array.isArray(input), "Vertical city recipe must be an object");
  const recipe = input as VerticalCityRecipe;
  requireCondition(recipe.format === VERTICAL_CITY_RECIPE_FORMAT, "Invalid vertical city recipe format");
  requireCondition(recipe.version === VERTICAL_CITY_RECIPE_VERSION, "Invalid vertical city recipe version");
  requireCondition(recipe.id === "vertical-city" && recipe.workOrder === VERTICAL_CITY_WORK_ORDER, "Invalid vertical city identity");
  requireCondition(recipe.generationPath?.operation === "generate_neighborhood", "Vertical city must record generate_neighborhood");
  requireCondition(recipe.generationPath.service === "NeighborhoodOperationService", "Vertical city must use NeighborhoodOperationService");
  requireCondition(Array.isArray(recipe.assemblies) && Array.isArray(recipe.modules), "Vertical city assemblies and modules are required");
  requireCondition(Array.isArray(recipe.rciLots) && recipe.rciLots.length === 4, "Vertical city requires four RCI lots");
  requireCondition(recipe.rciLots.every((lot) => lot.enterable && lot.includeInteriors && lot.includeFurniture), "Every RCI infill lot must be furnished and enterable");
  const assemblyIds = new Set<string>();
  for (const assembly of recipe.assemblies) {
    requireCondition(typeof assembly.id === "string" && !assemblyIds.has(assembly.id), `Duplicate or invalid assembly ${assembly.id}`);
    assemblyIds.add(assembly.id);
    const parsed = poseFromJSON(assembly.origin);
    assertYaw(assembly.origin[1], `Assembly ${assembly.id}`);
    requireCondition(parsed.yaw === assembly.origin[1], `Assembly ${assembly.id} has an invalid exact origin`);
  }
  const moduleIds = new Set<string>();
  for (const module of recipe.modules) {
    requireCondition(typeof module.id === "string" && !moduleIds.has(module.id), `Duplicate or invalid module ${module.id}`);
    moduleIds.add(module.id);
    requireCondition(assemblyIds.has(module.assemblyId), `Module ${module.id} references an unknown assembly`);
    requireCondition(typeof module.asset === "string" && module.glb === `${module.asset}.glb`, `Module ${module.id} has an invalid GLB reference`);
    assertYaw(module.yaw, `Module ${module.id}`);
    assertYaw(module.worldYaw, `Module ${module.id} world`);
    exactVec(module.localPoseMmExact);
    exactVec(module.worldPoseMmExact);
  }
  requireCondition(recipe.modules.filter((module) => module.role === "furnished-guest-room").length === 6, "Six furnished-guest-room modules are required");
  requireCondition(recipe.guestRooms?.length === 6, "Six guest-room schedule entries are required");
  requireCondition(recipe.modules.some((module) => module.asset === "c12_hotel_entrance_auto_6x3"), "The real hotel entrance is required");
  requireCondition(recipe.modules.some((module) => module.asset === "c12_hotel_porte_cochere_9x9"), "The porte-cochere is required");
  requireCondition(recipe.modules.some((module) => module.asset === "c12_roof_urban_access_3x3"), "Tower roof access is required");
  requireCondition(recipe.modules.filter((module) => module.role === "working-window-curtains").length === 6, "Six working curtain placements are required");
  requireCondition(recipe.liveMechanisms?.filter((mechanism) => mechanism.kind === "elevator").length === 2, "Two elevators are required");
  requireCondition(recipe.liveMechanisms.filter((mechanism) => mechanism.kind === "escalator").length === 2, "Two escalators are required");
  for (const mechanism of recipe.liveMechanisms) {
    requireCondition(mechanism.yaw === 0 && mechanism.origin[1] === 0, `Live mechanism ${mechanism.id} must retain yaw zero`);
    if (mechanism.kind === "elevator") requireCondition(mechanism.asset === "c12_elevator_3x3" && JSON.stringify(mechanism.floors) === "[0,1,2]", `Elevator ${mechanism.id} must use the compact three-landing asset`);
  }
  requireCondition(recipe.routes?.some((candidate) => candidate.id === "hotel-covered-arrival" && candidate.covered), "Covered hotel arrival route is required");
  requireCondition(recipe.routes.some((candidate) => candidate.id === "tower-roof-stair-route" && candidate.status === "runtimeContract"), "Roof route must be a runtime contract");
  requireCondition(recipe.routes.filter((candidate) => candidate.id.startsWith("guest-room-") && candidate.status === "runtimeContract").length === 6, "Six guest-room runtime routes are required");
  requireCondition(recipe.routes.filter((candidate) => candidate.id.startsWith("lot-") && candidate.id.endsWith("-interior") && candidate.status === "runtimeContract").length === 4, "Four RCI runtime routes are required");
  for (const candidate of recipe.routes) {
    requireCondition(candidate.pointsMmExact.length >= 2, `Route ${candidate.id} needs at least two points`);
    if (candidate.instanceId) {
      requireCondition(recipe.modules.some((module) => module.id === candidate.instanceId)
        || recipe.rciLots.some((lot) => lot.id === candidate.instanceId), `Route ${candidate.id} references an unknown instance`);
    }
    requireCondition(candidate.doorJointNames?.every((name) => typeof name === "string" && name.length > 0) ?? true, `Route ${candidate.id} has an invalid door contract`);
  }
  requireCondition(recipe.verification?.liveTraversalProven === false && recipe.verification.glbReloadProven === false, "Static recipe cannot claim live runtime proof");
  // Reuse the protected neighborhood parser so a composed recipe cannot carry an invalid committed RCI plan.
  parseNeighborhoodRecipe(JSON.stringify(recipe.neighborhood));
  return recipe;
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

export function canonicalVerticalCityJson(value: unknown): string {
  return JSON.stringify(canonicalValue(value));
}

export function serializeVerticalCityRecipe(recipe: VerticalCityRecipe): string {
  return `${JSON.stringify(canonicalValue(assertVerticalCityRecipe(recipe)), null, 2)}\n`;
}

export function parseVerticalCityRecipe(json: string): VerticalCityRecipe {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch (error) {
    throw new Error(`Invalid vertical city recipe JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  return assertVerticalCityRecipe(value);
}
