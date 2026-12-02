import test from "node:test";
import assert from "node:assert/strict";
import { latticePose, poseFromJSON, poseToJSON } from "@khr3/c12";
import {
  editNeighborhoodLot,
  generateNeighborhood,
  parseNeighborhoodRecipe,
  scaffoldNeighborhood,
  serializeNeighborhoodRecipe,
  validateNeighborhood,
  type NeighborhoodGenerationInput,
  type NeighborhoodRecipe,
} from "../src/core/neighborhoodGenerator";
import {
  NeighborhoodOperationError,
  NeighborhoodOperationService,
  type NeighborhoodOperationRequest,
  type NeighborhoodSceneTransaction,
} from "../src/core/neighborhoodOperations";
import type { NeighborhoodRuntimeAdapter } from "../src/core/neighborhoodRuntimeAdapter";

const generationInput: NeighborhoodGenerationInput = {
  neighborhoodId: "mixed-use-test",
  seed: "WO-C12-028-deterministic-seed",
  bounds: { minXSteps: -160, maxXSteps: 160, minZSteps: -40, maxZSteps: 440 },
  roadGraph: {
    nodes: [
      { id: "south", xSteps: 0, zSteps: 0 },
      { id: "north", xSteps: 0, zSteps: 384 },
    ],
    edges: [{ id: "main-street", a: "south", b: "north", halfWidthSteps: 12 }],
  },
  rciMix: { residential: 1, commercial: 1, industrial: 1 },
  density: "medium",
  palette: "kolmogorov-daylight",
  skinPack: "rci-kolmogorov-v1",
  buildingCount: 16,
};

class MemoryAdapter implements NeighborhoodRuntimeAdapter {
  revision = 7;
  commits = 0;
  recipes = new Map<string, NeighborhoodRecipe>();
  transactions: NeighborhoodSceneTransaction[] = [];

  getWorldRevision(): number {
    return this.revision;
  }

  readNeighborhood(id: string): NeighborhoodRecipe | null {
    const recipe = this.recipes.get(id);
    return recipe ? structuredClone(recipe) : null;
  }

  commitNeighborhood(transaction: NeighborhoodSceneTransaction): number {
    assert.equal(transaction.expectedWorldRevision, this.revision, "adapter must enforce CAS");
    this.commits += 1;
    this.revision += 1;
    this.recipes.set(transaction.recipe.id, structuredClone(transaction.recipe));
    this.transactions.push(structuredClone(transaction));
    return this.revision;
  }
}

function request(
  operation: "generate_neighborhood" | "scaffold_neighborhood",
  operationId: string,
  expectedWorldRevision = 7,
): NeighborhoodOperationRequest {
  return {
    ...structuredClone(generationInput),
    operation,
    operationId,
    expectedWorldRevision,
  };
}

async function rejectCode(promise: Promise<unknown>, code: string): Promise<void> {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof NeighborhoodOperationError);
    assert.equal(error.code, code);
    return true;
  });
}

test("generate is deterministic, exact, furnished, enterable, and mixed-use", () => {
  const first = generateNeighborhood(generationInput);
  const second = generateNeighborhood(generationInput);
  assert.deepEqual(first, second);
  assert.equal(serializeNeighborhoodRecipe(first), serializeNeighborhoodRecipe(second));
  assert.deepEqual(parseNeighborhoodRecipe(serializeNeighborhoodRecipe(first)), first);

  assert.equal(first.instances.length, 16);
  assert.equal(first.contentMode, "furnished");
  assert.ok(new Set(first.instances.map((lot) => lot.zone)).size >= 2);
  for (const lot of first.instances) {
    assert.equal(lot.enterable, true);
    assert.equal(lot.includeInteriors, true);
    assert.equal(lot.includeFurniture, true);
    assert.ok(lot.furnitureCount > 0, lot.id);
    assert.ok(lot.doors.some((door) => door.access === "front"), lot.id);
    assert.ok(lot.doors.some((door) => door.access === "rear" || door.access === "service"), lot.id);
    assert.ok(lot.doors.every((door) => door.jointId.length > 0 && door.clearHeightMm >= 2100));
    assert.deepEqual(poseToJSON(poseFromJSON(lot.pose)), lot.pose);
    assert.ok(lot.recipeRef.includes(`_${lot.density}`));
  }

  const validation = validateNeighborhood(first);
  assert.equal(validation.ok, true);
  assert.equal(validation.counts.lots, 16);
  assert.ok(validation.counts.functionalDoors >= 32);
  assert.ok(validation.receipts.some((receipt) => receipt.code === "EXACT_POSE_ROUND_TRIP" && receipt.status === "pass"));
  assert.ok(validation.receipts.some((receipt) => receipt.code === "TRAVERSAL_CONTRACT" && receipt.status === "pass"));
});

test("scaffold preserves the plan but emits structure only", () => {
  const generated = generateNeighborhood(generationInput);
  const scaffold = scaffoldNeighborhood(generationInput);
  assert.equal(scaffold.contentMode, "structure");
  assert.equal(scaffold.instances.length, generated.instances.length);
  assert.deepEqual(
    scaffold.instances.map((lot) => ({ id: lot.id, assetId: lot.assetId, pose: lot.pose })),
    generated.instances.map((lot) => ({ id: lot.id, assetId: lot.assetId, pose: lot.pose })),
  );
  for (const lot of scaffold.instances) {
    assert.equal(lot.enterable, false);
    assert.equal(lot.includeInteriors, false);
    assert.equal(lot.includeFurniture, false);
    assert.equal(lot.furnitureCount, 0);
    assert.equal(lot.doors.length, 0);
  }
  assert.equal(validateNeighborhood(scaffold).ok, true);
});

test("editing one lot preserves every unrelated lot byte-for-byte", () => {
  const original = generateNeighborhood(generationInput);
  const target = original.instances[3];
  const replacement = target.assetId === "c12_rci_cottage_6x6" ? "c12_rci_shop_6x9" : "c12_rci_cottage_6x6";
  const edited = editNeighborhoodLot(original, target.id, { assetId: replacement });
  const beforeById = new Map(original.instances.map((lot) => [lot.id, lot]));
  for (const lot of edited.instances) {
    if (lot.id === target.id) {
      assert.equal(lot.assetId, replacement);
      assert.deepEqual(lot.pose, target.pose);
    } else {
      assert.deepEqual(lot, beforeById.get(lot.id));
    }
  }
  assert.equal(validateNeighborhood(edited).ok, true);
});

test("generate commits once and an exact operation replay is idempotent", async () => {
  const adapter = new MemoryAdapter();
  const service = new NeighborhoodOperationService(adapter);
  const input = request("generate_neighborhood", "generate-replay-1");
  const first = await service.execute(input);
  adapter.revision = 99;
  const replay = await service.execute(input);
  assert.deepEqual(replay, first);
  assert.equal(adapter.commits, 1);
  assert.equal(adapter.recipes.get(generationInput.neighborhoodId)?.instances.length, 16);
});

test("reusing an operation ID for different input is rejected without mutation", async () => {
  const adapter = new MemoryAdapter();
  const service = new NeighborhoodOperationService(adapter);
  await service.execute(request("generate_neighborhood", "generate-reuse-1"));
  const commits = adapter.commits;
  await rejectCode(service.execute({
    ...request("generate_neighborhood", "generate-reuse-1", 8),
    seed: "different-seed",
  }), "OPERATION_ID_REUSED");
  assert.equal(adapter.commits, commits);
});

test("stale edits cannot overwrite newer work", async () => {
  const adapter = new MemoryAdapter();
  const service = new NeighborhoodOperationService(adapter);
  const generated = await service.execute(request("generate_neighborhood", "generate-for-stale-edit"));
  const before = adapter.readNeighborhood(generationInput.neighborhoodId)!;
  adapter.revision = 12;
  await rejectCode(service.execute({
    operation: "edit_neighborhood",
    operationId: "stale-edit",
    expectedWorldRevision: generated.worldRevision,
    neighborhoodId: generationInput.neighborhoodId,
    lotId: before.instances[0].id,
    patch: { palette: "new-palette" },
  }), "STALE_WORLD_REVISION");
  assert.equal(adapter.commits, 1);
  assert.deepEqual(adapter.readNeighborhood(generationInput.neighborhoodId), before);
});

test("invalid asset references fail before scene mutation", async () => {
  const adapter = new MemoryAdapter();
  const service = new NeighborhoodOperationService(adapter);
  const generated = await service.execute(request("generate_neighborhood", "generate-for-invalid-ref"));
  const commits = adapter.commits;
  await rejectCode(service.execute({
    operation: "edit_neighborhood",
    operationId: "invalid-asset-edit",
    expectedWorldRevision: generated.worldRevision,
    neighborhoodId: generationInput.neighborhoodId,
    lotId: generated.recipe.instances[0].id,
    patch: { assetId: "c12_rci_not_a_real_building" },
  }), "ASSET_REF_INVALID");
  assert.equal(adapter.commits, commits);
});

test("overlapping lot edits fail before scene mutation", async () => {
  const adapter = new MemoryAdapter();
  const service = new NeighborhoodOperationService(adapter);
  const generated = await service.execute(request("generate_neighborhood", "generate-for-overlap"));
  const commits = adapter.commits;
  const [first, second] = generated.recipe.instances;
  await rejectCode(service.execute({
    operation: "edit_neighborhood",
    operationId: "overlapping-edit",
    expectedWorldRevision: generated.worldRevision,
    neighborhoodId: generationInput.neighborhoodId,
    lotId: second.id,
    patch: { pose: first.pose },
  }), "LOT_OVERLAP");
  assert.equal(adapter.commits, commits);
});

test("a no-op edit returns the current recipe without another commit", async () => {
  const adapter = new MemoryAdapter();
  const service = new NeighborhoodOperationService(adapter);
  const generated = await service.execute(request("generate_neighborhood", "generate-for-noop"));
  const target = generated.recipe.instances[0];
  const edited = await service.execute({
    operation: "edit_neighborhood",
    operationId: "noop-edit",
    expectedWorldRevision: generated.worldRevision,
    neighborhoodId: generationInput.neighborhoodId,
    lotId: target.id,
    patch: { palette: target.palette },
  });
  assert.equal(edited.committed, false);
  assert.deepEqual(edited.recipe, generated.recipe);
  assert.equal(adapter.commits, 1);
});

test("validate_neighborhood reports access and traversal-contract failures", async () => {
  const adapter = new MemoryAdapter();
  const service = new NeighborhoodOperationService(adapter);
  const broken = generateNeighborhood(generationInput);
  broken.instances[0].doors = broken.instances[0].doors.filter((door) => door.access !== "rear" && door.access !== "service");
  const result = await service.execute({
    operation: "validate_neighborhood",
    operationId: "validate-broken-access",
    expectedWorldRevision: 7,
    recipe: broken,
  });
  assert.equal(result.ok, false);
  assert.ok(result.validationReceipts.some((receipt) => receipt.code === "SERVICE_ACCESS" && receipt.status === "fail"));
  assert.equal(adapter.commits, 0);
});

test("validate_neighborhood rejects invalid references and duplicate poses", async () => {
  const adapter = new MemoryAdapter();
  const service = new NeighborhoodOperationService(adapter);
  const invalidRef = generateNeighborhood(generationInput);
  invalidRef.instances[0].assetId = "missing-asset";
  const invalid = await service.execute({
    operation: "validate_neighborhood",
    operationId: "validate-invalid-ref",
    expectedWorldRevision: 7,
    recipe: invalidRef,
  });
  assert.equal(invalid.ok, false);
  assert.ok(invalid.validationReceipts.some((receipt) => receipt.code === "ASSET_REF_INVALID"));

  const overlap = generateNeighborhood(generationInput);
  overlap.instances[1].pose = overlap.instances[0].pose;
  const overlapping = await service.execute({
    operation: "validate_neighborhood",
    operationId: "validate-overlap",
    expectedWorldRevision: 7,
    recipe: overlap,
  });
  assert.equal(overlapping.ok, false);
  assert.ok(overlapping.validationReceipts.some((receipt) => receipt.code === "LOT_OVERLAP"));
  assert.equal(adapter.commits, 0);
});

test("invalid road graph references fail before generation or mutation", async () => {
  const adapter = new MemoryAdapter();
  const service = new NeighborhoodOperationService(adapter);
  const malformed = request("generate_neighborhood", "invalid-road-graph") as any;
  malformed.roadGraph.edges[0].b = "missing-node";
  await rejectCode(service.execute(malformed), "ROAD_REF_INVALID");
  assert.equal(adapter.commits, 0);
});

test("exactly requested building count is bounded and a full plan fails cleanly", () => {
  assert.throws(() => generateNeighborhood({ ...generationInput, buildingCount: 0 }), /buildingCount/);
  assert.throws(() => generateNeighborhood({
    ...generationInput,
    bounds: { minXSteps: -20, maxXSteps: 20, minZSteps: 0, maxZSteps: 40 },
    buildingCount: 16,
  }), /CAPACITY|BOUNDS|ROAD_CLEARANCE/);
});

test("validation never upgrades static access checks to live traversal proof", () => {
  const validation = validateNeighborhood(generateNeighborhood(generationInput));
  const receipt = validation.receipts.find((item) => item.code === "TRAVERSAL_CONTRACT");
  assert.ok(receipt);
  assert.match(receipt.message, /not runtime physics|not live traversal/i);
  assert.equal(validation.liveTraversalProven, false);
  assert.equal(validation.glbReloadProven, false);
});


test("recipe parsing rejects a non-C12 yaw instead of silently rotating it", () => {
  const recipe = generateNeighborhood({ ...generationInput, buildingCount: 1 });
  recipe.instances[0].pose = [recipe.instances[0].pose[0], 17];
  assert.throws(() => validateNeighborhood(recipe), /yaw|EXACT_POSE/i);
});

test("road clearance uses the declared segment rather than twice its length", () => {
  const shortRoad: NeighborhoodGenerationInput = {
    ...generationInput,
    buildingCount: 1,
    bounds: { minXSteps: -100, maxXSteps: 100, minZSteps: -40, maxZSteps: 100 },
    roadGraph: {
      nodes: [{ id: "a", xSteps: 0, zSteps: 0 }, { id: "b", xSteps: 0, zSteps: 48 }],
      edges: [{ id: "short", a: "a", b: "b", halfWidthSteps: 12 }],
    },
  };
  const recipe = generateNeighborhood(shortRoad);
  recipe.instances[0].pose = poseToJSON(latticePose(0, 60, 3));
  const validation = validateNeighborhood(recipe);
  const clearance = validation.receipts.find((item) => item.code === "ROAD_CLEARANCE");
  assert.equal(clearance?.status, "pass", clearance?.message);
});


test("exact road-node positions support 30-degree frontage without approximate snapping", () => {
  const angled: NeighborhoodGenerationInput = {
    ...generationInput,
    buildingCount: 16,
    bounds: { minXSteps: -240, maxXSteps: 320, minZSteps: -40, maxZSteps: 400 },
    roadGraph: {
      nodes: [
        { id: "south", xSteps: 0, zSteps: 0 },
        { id: "north", position: [["48", "0", 0], ["0", "0", 0], ["0", "48", 0]] },
      ],
      edges: [{ id: "main-street", a: "south", b: "north", halfWidthSteps: 12 }],
    },
  };
  const recipe = generateNeighborhood(angled);
  assert.equal(recipe.instances.length, 16);
  assert.deepEqual([...new Set(recipe.instances.map((lot) => lot.pose[1]))].sort((a, b) => a - b), [4, 10]);
  for (const lot of recipe.instances) assert.deepEqual(poseToJSON(poseFromJSON(lot.pose)), lot.pose);
  assert.equal(validateNeighborhood(recipe).ok, true);
});
