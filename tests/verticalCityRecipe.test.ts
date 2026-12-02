import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type { NeighborhoodRecipe } from "../src/core/neighborhoodGenerator";
import {
  NeighborhoodOperationService,
  type NeighborhoodSceneTransaction,
} from "../src/core/neighborhoodOperations";
import type { NeighborhoodRuntimeAdapter } from "../src/core/neighborhoodRuntimeAdapter";
import {
  VERTICAL_CITY_GENERATION_INPUT,
  VERTICAL_CITY_SOURCE_REFS,
  composeVerticalCityRecipe,
  parseVerticalCityRecipe,
  serializeVerticalCityRecipe,
  type VerticalCitySourceRecipes,
} from "../src/integration/verticalCityRecipe";

const cubicWave = fileURLToPath(new URL("../../CubicWave/", import.meta.url));

async function readSource(ref: string): Promise<unknown> {
  return JSON.parse(await readFile(new URL(ref, `file://${cubicWave}`), "utf8"));
}

async function sources(): Promise<VerticalCitySourceRecipes> {
  const [tower, hotel, guestFloor, court, street] = await Promise.all([
    readSource(VERTICAL_CITY_SOURCE_REFS.tower),
    readSource(VERTICAL_CITY_SOURCE_REFS.hotel),
    readSource(VERTICAL_CITY_SOURCE_REFS.guestFloor),
    readSource(VERTICAL_CITY_SOURCE_REFS.court),
    readSource(VERTICAL_CITY_SOURCE_REFS.street),
  ]);
  return { tower, hotel, guestFloor, court, street } as VerticalCitySourceRecipes;
}

class MemoryAdapter implements NeighborhoodRuntimeAdapter {
  revision = 41;
  commits = 0;
  recipe: NeighborhoodRecipe | null = null;
  transactions: NeighborhoodSceneTransaction[] = [];

  getWorldRevision(): number {
    return this.revision;
  }

  readNeighborhood(id: string): NeighborhoodRecipe | null {
    return this.recipe?.id === id ? structuredClone(this.recipe) : null;
  }

  commitNeighborhood(transaction: NeighborhoodSceneTransaction): number {
    assert.equal(transaction.expectedWorldRevision, this.revision);
    this.commits += 1;
    this.revision += 1;
    this.recipe = structuredClone(transaction.recipe);
    this.transactions.push(structuredClone(transaction));
    return this.revision;
  }
}

async function composed() {
  const adapter = new MemoryAdapter();
  const service = new NeighborhoodOperationService(adapter);
  const sourceRecipes = await sources();
  const recipe = await composeVerticalCityRecipe({
    service,
    sourceRecipes,
    expectedWorldRevision: adapter.revision,
    operationId: "wo-c12-029-test-generation",
  });
  return { adapter, recipe, sourceRecipes };
}

test("the real neighborhood operation executes once and commits four furnished enterable infill lots", async () => {
  const { adapter, recipe } = await composed();
  assert.equal(adapter.commits, 1);
  assert.equal(adapter.transactions.length, 1);
  assert.equal(adapter.transactions[0].kind, "generate");
  assert.equal(adapter.transactions[0].operationId, "wo-c12-029-test-generation");
  assert.equal(recipe.generationPath.operation, "generate_neighborhood");
  assert.equal(recipe.generationPath.service, "NeighborhoodOperationService");
  assert.equal(recipe.generationPath.operationId, "wo-c12-029-test-generation");
  assert.equal(recipe.generationPath.expectedWorldRevision, 41);
  assert.equal(recipe.generationPath.committedWorldRevision, 42);
  assert.equal(recipe.generationPath.composedCityExpansion, "authored-c12-assemblies");
  assert.deepEqual(recipe.neighborhood, adapter.recipe);
  assert.equal(recipe.neighborhood.instances.length, 4);
  assert.equal(recipe.rciLots.length, 4);
  for (const lot of recipe.rciLots) {
    assert.equal(lot.enterable, true);
    assert.equal(lot.includeInteriors, true);
    assert.equal(lot.includeFurniture, true);
    assert.ok(lot.furnitureCount > 0);
  }
  assert.deepEqual(VERTICAL_CITY_GENERATION_INPUT.roadGraph.nodes.map((node) => node.xSteps), [-288, 192]);
});

test("all authored tower modules and exact local poses survive composition without dyadic-metre loss", async () => {
  const { recipe, sourceRecipes } = await composed();
  const tower = recipe.modules.filter((module) => module.assemblyId === "tower");
  assert.equal(tower.length, sourceRecipes.tower.modules.length);
  assert.equal(recipe.assemblies.find((assembly) => assembly.id === "tower")?.storeyCount, 12);
  assert.equal(new Set(tower.map((module) => module.storey).filter((storey) => storey !== undefined && storey < 12)).size, 12);
  for (const [index, module] of tower.entries()) {
    assert.equal(module.sourceModuleIndex, index);
    assert.equal(module.asset, sourceRecipes.tower.modules[index].asset);
    assert.equal(module.role, sourceRecipes.tower.modules[index].role);
    assert.deepEqual(module.localPoseMmExact, sourceRecipes.tower.modules[index].pose_mm_exact);
    assert.equal(module.yaw, sourceRecipes.tower.modules[index].pose_mm.yaw);
  }
  assert.ok(tower.some((module) => module.localPoseMmExact.up.a === 200 && module.localPoseMmExact.up.k === 0));
  assert.ok(tower.some((module) => module.asset === "c12_roof_urban_access_3x3"));
  for (let storey = 2; storey < 12; storey += 1) {
    assert.ok(tower.some((module) => module.role === "deterministic-furniture"
      && module.storey === storey
      && module.localPoseMmExact.x.a === -3000
      && module.localPoseMmExact.up.a === 200 + storey * 3000
      && module.localPoseMmExact.z_ground.a === 3000), `Missing corrected upper-storey pack at storey ${storey}`);
  }
  const podiumPacks = tower.filter((module) => module.role === "deterministic-furniture" && module.storey! < 2);
  assert.deepEqual(podiumPacks.map((module) => [
    module.localPoseMmExact.x.a,
    module.localPoseMmExact.up.a,
    module.localPoseMmExact.z_ground.a,
  ]), [[-3800, 200, 3000], [800, 200, 3000], [-3800, 3200, 3000], [800, 3200, 3000]]);
  assert.ok(podiumPacks.every((module) => module.localPoseMmExact.x.a !== 4500
    || ![-4500, -1500, 1500].includes(Number(module.localPoseMmExact.z_ground.a))));
  assert.equal(recipe.routes.find((route) => route.id === "tower-roof-stair-route")?.status, "runtimeContract");
});

test("hotel, furnished rooms, transport, curtains, court, and street content are all present", async () => {
  const { recipe, sourceRecipes } = await composed();
  const assets = new Set(recipe.modules.map((module) => module.asset));
  for (const asset of [
    "c12_hotel_entrance_auto_6x3",
    "c12_hotel_porte_cochere_9x9",
    "c12_hotel_reception_6x3",
    "c12_hotel_lounge_6x6",
    "c12_hotel_restroom_3x3",
    "c12_hotel_luggage_cart",
    "c12_elevator_3x3",
    "c12_escalator_3x9",
    "c12_roof_urban_access_3x3",
    "c12_curtain_blackout_3m",
    "c12_curtain_sheer_3m",
    "court_basketball_hoop",
    "urban_light_pole",
  ]) assert.ok(assets.has(asset), asset);

  const rooms = recipe.modules.filter((module) => module.role === "furnished-guest-room");
  assert.equal(rooms.length, 6);
  assert.equal(recipe.guestRooms.length, 6);
  assert.deepEqual(recipe.guestRooms.map((room) => room.room), [101, 102, 103, 104, 105, 106]);
  assert.equal(recipe.modules.filter((module) => module.role === "working-window-curtains").length, 6);
  assert.equal(recipe.liveMechanisms.filter((mechanism) => mechanism.kind === "elevator").length, 2);
  assert.equal(recipe.liveMechanisms.filter((mechanism) => mechanism.kind === "escalator").length, 2);
  assert.ok(recipe.liveMechanisms.every((mechanism) => mechanism.yaw === 0));
  assert.ok(recipe.liveMechanisms.filter((mechanism) => mechanism.kind === "elevator").every((mechanism) => mechanism.asset === "c12_elevator_3x3"));
  assert.deepEqual(recipe.liveMechanisms.find((mechanism) => mechanism.id === "tower-elevator")?.floors, [0, 1, 2]);
  assert.equal(recipe.modules.filter((module) => module.assemblyId === "court").length, sourceRecipes.court.placements.length);
  assert.equal(recipe.modules.filter((module) => module.assemblyId === "street").length, 11);
  assert.equal(recipe.assemblies.find((assembly) => assembly.id === "court")?.origin[1], 6);
  assert.equal(recipe.routes.find((route) => route.id === "hotel-covered-arrival")?.covered, true);
  assert.equal(recipe.routes.length, 13);
  for (const [index, room] of recipe.guestRooms.entries()) {
    const guestRoute = recipe.routes.find((route) => route.id === `guest-room-${room.room}`);
    assert.equal(guestRoute?.status, "runtimeContract");
    assert.equal(guestRoute?.instanceId, rooms[index].id);
    assert.deepEqual(guestRoute?.doorJointNames, ["hotel_room_entry"]);
  }
  const expectedGuestStarts = [
    [10200, 3200, 26500],
    [16200, 3200, 26500],
    [22200, 3200, 26500],
    [13800, 3200, 9500],
    [19800, 3200, 9500],
    [25800, 3200, 9500],
  ];
  for (const [index, expected] of expectedGuestStarts.entries()) {
    const start = recipe.routes.find((route) => route.id === `guest-room-${101 + index}`)?.pointsMmExact[0];
    assert.deepEqual(start && [start.x, start.up, start.z_ground], expected.map((a) => ({ a: String(a), b: "0", k: 0 })));
  }
  assert.deepEqual(recipe.routes.find((route) => route.id === "tower-roof-stair-route")?.doorJointNames, ["roof_access_door"]);
  for (const lot of recipe.rciLots) {
    const rciRoute = recipe.routes.find((route) => route.id === `${lot.id}-interior`);
    assert.equal(rciRoute?.status, "runtimeContract");
    assert.equal(rciRoute?.instanceId, lot.id);
    assert.ok(rciRoute && rciRoute.pointsMmExact.length >= 3);
    assert.ok(rciRoute.doorJointNames && rciRoute.doorJointNames.length >= 1);
  }
});

test("every exact module pose and the complete recipe survive serialization and byte-identical reload", async () => {
  const { recipe } = await composed();
  const serialized = serializeVerticalCityRecipe(recipe);
  const reloaded = parseVerticalCityRecipe(serialized);
  assert.deepEqual(reloaded, recipe);
  assert.equal(serializeVerticalCityRecipe(reloaded), serialized);
  assert.equal(reloaded.modules.length, recipe.modules.length);
  for (const [index, module] of reloaded.modules.entries()) {
    assert.deepEqual(module.localPoseMmExact, recipe.modules[index].localPoseMmExact);
    assert.deepEqual(module.worldPoseMmExact, recipe.modules[index].worldPoseMmExact);
    assert.deepEqual(module.worldPoseMmExact, reloaded.modules[index].worldPoseMmExact);
  }
  assert.equal(new Set(recipe.modules.map((module) => module.id)).size, recipe.modules.length);
});

test("invalid yaw and missing required enterable content are rejected", async () => {
  const { recipe } = await composed();
  const badYaw = structuredClone(recipe);
  (badYaw.assemblies.find((assembly) => assembly.id === "tower")!.origin as unknown as [unknown, number])[1] = 1.5;
  assert.throws(() => parseVerticalCityRecipe(serializeVerticalCityRecipe(badYaw)), /yaw/i);

  const noGuestRooms = structuredClone(recipe);
  noGuestRooms.modules = noGuestRooms.modules.filter((module) => module.role !== "furnished-guest-room");
  assert.throws(() => parseVerticalCityRecipe(serializeVerticalCityRecipe(noGuestRooms)), /guest-room/i);

  const noEntrance = structuredClone(recipe);
  noEntrance.modules = noEntrance.modules.filter((module) => module.asset !== "c12_hotel_entrance_auto_6x3");
  assert.throws(() => parseVerticalCityRecipe(serializeVerticalCityRecipe(noEntrance)), /entrance/i);
});
