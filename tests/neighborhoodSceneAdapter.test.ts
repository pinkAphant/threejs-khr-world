import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { readFile } from "node:fs/promises";
import { poseFromJSON, poseToFloat } from "@khr3/c12";
import {
  generateNeighborhood,
  neighborhoodAssetRefs,
  scaffoldNeighborhood,
  type NeighborhoodGenerationInput,
} from "../src/core/neighborhoodGenerator";
import {
  NeighborhoodOperationError,
  NeighborhoodOperationService,
  type NeighborhoodOperationRequest,
} from "../src/core/neighborhoodOperations";
import type { NeighborhoodSceneTransaction } from "../src/core/neighborhoodRuntimeAdapter";
import {
  NeighborhoodThreeSceneAdapter,
} from "../src/core/neighborhoodThreeSceneAdapter";

const assetRoot = path.resolve(process.cwd(), "../CubicWave/out_sand3d");

const input: NeighborhoodGenerationInput = {
  neighborhoodId: "wo-c12-028-scene-test",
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
  furnishingLevel: "full",
  palette: "kolmogorov-daylight",
  skinPack: "rci-kolmogorov-v1",
  buildingCount: 16,
};

function request(
  operation: "generate_neighborhood" | "scaffold_neighborhood",
  operationId: string,
  expectedWorldRevision = 0,
): NeighborhoodOperationRequest {
  return { ...structuredClone(input), operation, operationId, expectedWorldRevision };
}

async function generate(adapter = new NeighborhoodThreeSceneAdapter({ assetRoot })) {
  const service = new NeighborhoodOperationService(adapter);
  const result = await service.execute(request("generate_neighborhood", `generate-${crypto.randomUUID()}`));
  return { adapter, service, result };
}

async function rejectCode(promise: Promise<unknown>, code: string): Promise<void> {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof NeighborhoodOperationError);
    assert.equal(error.code, code);
    return true;
  });
}

test("real GLBs create a 16-lot Three scene with eight templates and exact joints", async () => {
  const { adapter, result } = await generate();
  try {
    assert.equal(result.committed, true);
    assert.equal(adapter.scene.type, "Scene");
    assert.equal(adapter.scene.children.length, 16);
    assert.equal(adapter.getWorldRevision(), 1);
    const resources = adapter.getResourceSnapshot();
    assert.equal(resources.templateCount, 8);
    assert.equal(resources.lotBundleCount, 16);
    assert.equal(resources.sceneLotCount, 16);
    assert.ok(resources.uniqueGeometryCount > 0);
    assert.ok(resources.uniqueMaterialCount > 0);
    assert.ok(Number.isSafeInteger(resources.uniqueTextureObjectCount) && resources.uniqueTextureObjectCount >= 0);

    const inspection = adapter.inspectNeighborhood(input.neighborhoodId);
    assert.equal(inspection.ok, true, inspection.problems.join("\n"));
    assert.equal(inspection.lotCount, 16);
    assert.equal(inspection.articulatedJointCount, 54);
    assert.equal(inspection.revoluteJointCount, 51);
    assert.equal(inspection.prismaticJointCount, 3);
    assert.equal(inspection.physicsJointSweepProven, false);
    assert.equal(inspection.playerTraversalProven, false);

    for (const lot of result.recipe.instances) {
      const root = adapter.getLotRoot(lot.id)!;
      const pose = poseToFloat(poseFromJSON(lot.pose));
      assert.deepEqual(root.position.toArray(), pose.position, lot.id);
      assert.deepEqual(root.quaternion.toArray(), pose.quaternion, lot.id);
      for (const door of lot.doors) assert.ok(root.getObjectByName(door.jointId), `${lot.id}: ${door.jointId}`);
    }

    const metrics = adapter.getOperationMetrics();
    assert.equal(metrics.length, 1);
    assert.equal(metrics[0].fileCount, 8);
    assert.equal(metrics[0].parsedGlbCount, 8);
    assert.equal(metrics[0].cloneCount, 16);
    assert.ok(metrics[0].bytesRead > 0);
    assert.ok(metrics[0].fileReadMs >= 0);
    assert.ok(metrics[0].khrParseMs >= 0);
    assert.ok(metrics[0].cloneAttachMs >= 0);
    assert.ok(metrics[0].totalSceneReadyMs >= metrics[0].fileReadMs + metrics[0].khrParseMs);
  } finally {
    adapter.dispose();
  }
});

test("one-lot edit replaces one root and preserves the other fifteen identities", async () => {
  const { adapter, service, result } = await generate();
  try {
    const beforeRoots = new Map(result.recipe.instances.map((lot) => [lot.id, adapter.getLotRoot(lot.id)!]));
    const target = result.recipe.instances[3];
    const replacement = target.assetId === "c12_rci_cottage_6x6" ? "c12_rci_shop_6x9" : "c12_rci_cottage_6x6";
    const edited = await service.execute({
      operation: "edit_neighborhood",
      operationId: "edit-one-real-lot",
      expectedWorldRevision: result.worldRevision,
      neighborhoodId: result.recipe.id,
      lotId: target.id,
      patch: { assetId: replacement, palette: "kolmogorov-edited-lot" },
    });
    assert.equal(edited.committed, true);
    assert.equal(edited.worldRevision, 2);
    assert.equal(adapter.scene.children.length, 16);
    for (const lot of edited.recipe.instances) {
      const root = adapter.getLotRoot(lot.id)!;
      if (lot.id === target.id) {
        assert.notEqual(root, beforeRoots.get(lot.id));
        assert.equal(root.userData.assetId, replacement);
      } else {
        assert.equal(root, beforeRoots.get(lot.id), lot.id);
      }
    }
    const inspection = adapter.inspectNeighborhood(result.recipe.id);
    assert.equal(inspection.ok, true, inspection.problems.join("\n"));
    assert.equal(inspection.lotCount, 16);
    assert.equal(adapter.getOperationMetrics().length, 2);
    assert.equal(adapter.getOperationMetrics()[1].cloneCount, 1);
  } finally {
    adapter.dispose();
  }
});

test("stale, unknown-asset, and overlapping edits preserve the actual scene", async () => {
  const { adapter, service, result } = await generate();
  try {
    const roots = result.recipe.instances.map((lot) => adapter.getLotRoot(lot.id)!);
    const recipe = adapter.readNeighborhood(result.recipe.id);
    const revision = adapter.getWorldRevision();
    const metrics = adapter.getOperationMetrics().length;

    await rejectCode(service.execute({
      operation: "edit_neighborhood",
      operationId: "stale-real-scene-edit",
      expectedWorldRevision: revision - 1,
      neighborhoodId: result.recipe.id,
      lotId: result.recipe.instances[0].id,
      patch: { palette: "stale-edit" },
    }), "STALE_WORLD_REVISION");
    await rejectCode(service.execute({
      operation: "edit_neighborhood",
      operationId: "unknown-real-scene-asset",
      expectedWorldRevision: revision,
      neighborhoodId: result.recipe.id,
      lotId: result.recipe.instances[0].id,
      patch: { assetId: "c12_rci_not_a_real_building" },
    }), "ASSET_REF_INVALID");
    await rejectCode(service.execute({
      operation: "edit_neighborhood",
      operationId: "overlap-real-scene-edit",
      expectedWorldRevision: revision,
      neighborhoodId: result.recipe.id,
      lotId: result.recipe.instances[1].id,
      patch: { pose: result.recipe.instances[0].pose },
    }), "LOT_OVERLAP");

    assert.equal(adapter.getWorldRevision(), revision);
    assert.deepEqual(adapter.readNeighborhood(result.recipe.id), recipe);
    assert.deepEqual(adapter.scene.children, roots);
    assert.equal(adapter.getOperationMetrics().length, metrics);
  } finally {
    adapter.dispose();
  }
});

test("a GLB read failure during preparation leaves roots and recipes untouched", async () => {
  const singleInput: NeighborhoodGenerationInput = {
    ...input,
    neighborhoodId: "atomic-load-failure",
    seed: "single-cottage",
    rciMix: { residential: 1, commercial: 0, industrial: 0 },
    buildingCount: 1,
  };
  const recipe = generateNeighborhood(singleInput);
  recipe.instances[0].assetId = "c12_rci_cottage_6x6";
  recipe.instances[0].recipeRef = "delivery/rci-shape-grammar/recipes/residential-expanded.json#c12_rci_cottage_6x6_medium";
  recipe.instances[0].zone = "residential";
  recipe.instances[0].footprintMm = [6000, 6000];
  recipe.instances[0].furnitureCount = 4;
  recipe.instances[0].stairCount = 0;
  recipe.instances[0].doors = generateNeighborhood({
    ...singleInput,
    neighborhoodId: "door-source",
    seed: "WO-C12-028-deterministic-seed",
    buildingCount: 5,
  }).instances.find((lot) => lot.assetId === "c12_rci_cottage_6x6")!.doors;

  let failShop = false;
  const adapter = new NeighborhoodThreeSceneAdapter({
    assetRoot,
    readFile: async (file) => {
      if (failShop && file.endsWith("c12_rci_shop_6x9.glb")) throw new Error("injected GLB read failure");
      return new Uint8Array(await readFile(file));
    },
  });
  try {
    const transaction: NeighborhoodSceneTransaction = {
      kind: "generate",
      operationId: "atomic-generate",
      expectedWorldRevision: 0,
      neighborhoodId: recipe.id,
      previousRecipe: null,
      recipe,
      assetRefs: neighborhoodAssetRefs(recipe),
      validationReceipts: [],
    };
    assert.equal(await adapter.commitNeighborhood(transaction), 1);
    const root = adapter.getLotRoot(recipe.instances[0].id)!;
    const previous = adapter.readNeighborhood(recipe.id);
    const edited = structuredClone(recipe);
    edited.instances[0].assetId = "c12_rci_shop_6x9";
    edited.instances[0].recipeRef = "delivery/rci-shape-grammar/recipes/commercial-expanded.json#c12_rci_shop_6x9_medium";
    edited.instances[0].zone = "commercial";
    edited.instances[0].doors = edited.instances[0].doors.map((door, index) => ({
      ...door,
      id: ["front_door", "rear_service_door", "stock_door"][index],
      jointId: ["shop_6x9_front_door_hinge", "shop_6x9_rear_service_door_hinge", "shop_6x9_stock_door_hinge"][index],
      access: (["front", "service", "interior"] as const)[index],
    }));
    failShop = true;
    await assert.rejects(adapter.commitNeighborhood({
      ...transaction,
      kind: "edit",
      operationId: "atomic-edit-failure",
      expectedWorldRevision: 1,
      previousRecipe: previous,
      recipe: edited,
      assetRefs: neighborhoodAssetRefs(edited),
    }), /injected GLB read failure/);
    assert.equal(adapter.getWorldRevision(), 1);
    assert.equal(adapter.getLotRoot(recipe.instances[0].id), root);
    assert.deepEqual(adapter.readNeighborhood(recipe.id), previous);
    assert.equal(adapter.scene.children.length, 1);
  } finally {
    adapter.dispose();
  }
});

test("scaffold commits real structure without furniture or articulated groups", async () => {
  const adapter = new NeighborhoodThreeSceneAdapter({ assetRoot });
  const service = new NeighborhoodOperationService(adapter);
  try {
    const result = await service.execute(request("scaffold_neighborhood", "real-structure-scaffold"));
    assert.equal(result.recipe.contentMode, "structure");
    const inspection = adapter.inspectNeighborhood(result.recipe.id);
    assert.equal(inspection.ok, true, inspection.problems.join("\n"));
    assert.equal(inspection.articulatedJointCount, 0);
    assert.equal(inspection.furnitureMeshCount, 0);
    assert.ok(inspection.structuralMeshCount > 0);
    assert.equal(adapter.scene.children.length, 16);
    const forbidden = /^(bed_base|mattress|headboard|pillow|sofa_|booth_|mattress|drawer|shelf|leg(?:_|$)|top(?:_|$)|upright|back(?:_|$)|carcass)/;
    adapter.scene.traverse((object) => assert.equal(forbidden.test(object.name), false, object.name));
  } finally {
    adapter.dispose();
  }
});

test("validate_neighborhood never commits or loads scene assets", async () => {
  const adapter = new NeighborhoodThreeSceneAdapter({ assetRoot });
  const service = new NeighborhoodOperationService(adapter);
  try {
    const recipe = generateNeighborhood(input);
    const result = await service.execute({
      operation: "validate_neighborhood",
      operationId: "validate-without-real-scene",
      expectedWorldRevision: 0,
      recipe,
    });
    assert.equal(result.ok, true);
    assert.equal(result.committed, false);
    assert.equal(adapter.scene.children.length, 0);
    assert.equal(adapter.getWorldRevision(), 0);
    assert.equal(adapter.getOperationMetrics().length, 0);
  } finally {
    adapter.dispose();
  }
});

test("dispose and reload cycles keep unique resource counts bounded and empty the registry", async () => {
  const snapshots = [];
  for (let cycle = 0; cycle < 3; cycle += 1) {
    const { adapter } = await generate();
    const resources = adapter.getResourceSnapshot();
    snapshots.push({
      templateCount: resources.templateCount,
      uniqueGeometryCount: resources.uniqueGeometryCount,
      uniqueMaterialCount: resources.uniqueMaterialCount,
      uniqueTextureObjectCount: resources.uniqueTextureObjectCount,
    });
    adapter.dispose();
    assert.deepEqual(adapter.getResourceSnapshot(), {
      templateCount: 0,
      lotBundleCount: 0,
      sceneLotCount: 0,
      uniqueGeometryCount: 0,
      uniqueMaterialCount: 0,
      uniqueTextureObjectCount: 0,
    });
    assert.equal(adapter.scene.children.length, 0);
  }
  assert.deepEqual(snapshots[1], snapshots[0]);
  assert.deepEqual(snapshots[2], snapshots[0]);
});

test("the deterministic scaffold plan remains independent from scene loading", () => {
  const generated = generateNeighborhood(input);
  const scaffold = scaffoldNeighborhood(input);
  assert.equal(scaffold.instances.length, generated.instances.length);
  assert.deepEqual(scaffold.instances.map((lot) => lot.pose), generated.instances.map((lot) => lot.pose));
});
