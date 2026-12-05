import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import {
  generateNeighborhood,
  parseNeighborhoodRecipe,
  serializeNeighborhoodRecipe,
  validateNeighborhood,
  type NeighborhoodGenerationInput,
  type NeighborhoodRecipe,
  type NeighborhoodResourceCounts,
} from "../src/core/neighborhoodGenerator";
import {
  NeighborhoodOperationService,
  type NeighborhoodOperationRequest,
  type NeighborhoodOperationResult,
  type NeighborhoodSceneTransaction,
} from "../src/core/neighborhoodOperations";
import type { NeighborhoodRuntimeAdapter } from "../src/core/neighborhoodRuntimeAdapter";
import { NEIGHBORHOOD_OPERATION_JSON_SCHEMAS } from "../src/core/neighborhoodOperationSchemas";
import {
  RCI_ASSETS,
  doorsForDensity,
  getRciAsset,
  type RciDensity,
} from "../src/core/neighborhoodRciCatalog";

const runtimeRoot = process.cwd();
const cubicWaveRoot = path.resolve(runtimeRoot, "../CubicWave");
const outputArgument = process.argv.indexOf("--out");
const outputRoot = outputArgument >= 0
  ? path.resolve(process.argv[outputArgument + 1])
  : path.join(cubicWaveRoot, "delivery/neighborhood-mcp");
const densities: RciDensity[] = ["light", "medium", "dense"];

const input: NeighborhoodGenerationInput = {
  neighborhoodId: "wo-c12-028-sixteen",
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

class MeasurementAdapter implements NeighborhoodRuntimeAdapter {
  private revision = 41;
  private readonly recipes = new Map<string, NeighborhoodRecipe>();
  commits = 0;

  getWorldRevision(): number {
    return this.revision;
  }

  readNeighborhood(id: string): NeighborhoodRecipe | null {
    return this.recipes.get(id) ?? null;
  }

  commitNeighborhood(transaction: NeighborhoodSceneTransaction): number {
    if (transaction.expectedWorldRevision !== this.revision) {
      throw new Error(`CAS failure: expected ${transaction.expectedWorldRevision}, actual ${this.revision}`);
    }
    this.revision += 1;
    this.commits += 1;
    this.recipes.set(transaction.recipe.id, structuredClone(transaction.recipe));
    return this.revision;
  }
}

function request(operation: "generate_neighborhood" | "scaffold_neighborhood", operationId: string): NeighborhoodOperationRequest {
  return { ...structuredClone(input), operation, operationId, expectedWorldRevision: 41 };
}

function elapsed(start: number): number {
  return performance.now() - start;
}

function rounded(value: number): number {
  return Number(value.toFixed(6));
}

function summarize(values: number[]): Record<string, number> {
  const sorted = [...values].sort((a, b) => a - b);
  const percentile = (fraction: number): number => sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * fraction) - 1)];
  return {
    samples: values.length,
    minMs: rounded(sorted[0]),
    p50Ms: rounded(percentile(0.5)),
    p95Ms: rounded(percentile(0.95)),
    maxMs: rounded(sorted[sorted.length - 1]),
    meanMs: rounded(values.reduce((sum, value) => sum + value, 0) / values.length),
  };
}

async function sourceCrosscheck(): Promise<Record<string, unknown>> {
  const queue = JSON.parse(await readFile(path.join(cubicWaveRoot, "sand3d/queue_fragments/WO-C12-011.json"), "utf8")) as any[];
  const queueById = new Map(queue.map((entry) => [entry.id, entry]));
  const expandedByZone = new Map<string, any[]>();
  for (const zone of ["residential", "commercial", "industrial"]) {
    expandedByZone.set(zone, JSON.parse(await readFile(
      path.join(cubicWaveRoot, `delivery/rci-shape-grammar/recipes/${zone}-expanded.json`),
      "utf8",
    )) as any[]);
  }
  const problems: string[] = [];
  let expandedRecipeCount = 0;
  let doorContractCount = 0;
  for (const asset of RCI_ASSETS) {
    const queueEntry = queueById.get(asset.id) as any;
    if (!queueEntry) problems.push(`${asset.id}: missing queue entry`);
    else {
      if (queueEntry.family !== `rci_${asset.zone}`) problems.push(`${asset.id}: queue family mismatch`);
      if (queueEntry.tri_budget !== asset.triangleBudget) problems.push(`${asset.id}: triangle budget mismatch`);
    }
    const recipes = expandedByZone.get(asset.zone)!;
    for (const density of densities) {
      const recipe = recipes.find((candidate) => candidate.id === `${asset.id}_${density}`);
      expandedRecipeCount += 1;
      if (!recipe) {
        problems.push(`${asset.id}_${density}: missing expanded recipe`);
        continue;
      }
      if (JSON.stringify(recipe.size_mm) !== JSON.stringify(asset.sizeMm)) problems.push(`${recipe.id}: size mismatch`);
      if (recipe.furniture.length !== asset.furnitureCounts[density]) problems.push(`${recipe.id}: furniture count mismatch`);
      if (recipe.stairs.length !== asset.stairCounts[density]) problems.push(`${recipe.id}: stair count mismatch`);
      const sourceDoors = [...Object.values(recipe.exterior), ...recipe.partitions].flatMap((wall: any) => wall.openings)
        .filter((opening: any) => opening.kind === "door" || opening.kind === "rollup");
      const projectedDoors = doorsForDensity(asset, density);
      doorContractCount += sourceDoors.length;
      if (sourceDoors.length !== projectedDoors.length) problems.push(`${recipe.id}: door count mismatch`);
      for (const opening of sourceDoors) {
        const projected = projectedDoors.find((door) => door.id === opening.id);
        if (!projected) {
          problems.push(`${recipe.id}: missing projected door ${opening.id}`);
          continue;
        }
        if (projected.widthMm !== opening.width_mm || projected.heightMm !== opening.height_mm) {
          problems.push(`${recipe.id}: aperture mismatch ${opening.id}`);
        }
        const expectedJoint = `${asset.shapeId}_${opening.id}_${opening.kind === "rollup" ? "raise" : "hinge"}`;
        if (density === "medium" && queueEntry && !queueEntry.joints.includes(expectedJoint)) {
          problems.push(`${recipe.id}: queue missing joint ${expectedJoint}`);
        }
      }
    }
  }
  if (queue.filter((entry) => entry.socketType === "building").length !== 14) problems.push("Expected 14 standalone queue buildings");
  return {
    status: problems.length === 0 ? "PASS" : "FAIL",
    standaloneAssetCount: RCI_ASSETS.length,
    expandedRecipeCount,
    doorContractCount,
    queueReadOnly: true,
    recipesReadOnly: true,
    problems,
  };
}

async function timedRun(operationId: string): Promise<{
  recipeGenerationMs: number;
  sceneReadyPlanMs: number;
  recipeSha256: string;
  counts: NeighborhoodResourceCounts;
}> {
  const generationStart = performance.now();
  const recipe = generateNeighborhood(input);
  const recipeGenerationMs = elapsed(generationStart);
  const serialized = serializeNeighborhoodRecipe(recipe);
  const recipeSha256 = createHash("sha256").update(serialized).digest("hex");

  const adapter = new MeasurementAdapter();
  const service = new NeighborhoodOperationService(adapter);
  const readyStart = performance.now();
  const result = await service.execute(request("generate_neighborhood", operationId));
  parseNeighborhoodRecipe(serializeNeighborhoodRecipe(result.recipe));
  const sceneReadyPlanMs = elapsed(readyStart);
  if (!result.ok || adapter.commits !== 1) throw new Error("Measurement handoff failed");
  return { recipeGenerationMs, sceneReadyPlanMs, recipeSha256, counts: result.resourceCounts };
}

async function example(
  operation: "generate_neighborhood" | "scaffold_neighborhood",
): Promise<{ request: NeighborhoodOperationRequest; response: NeighborhoodOperationResult }> {
  const service = new NeighborhoodOperationService(new MeasurementAdapter());
  const operationRequest = request(operation, `example-${operation}`);
  const response = await service.execute(operationRequest);
  return { request: operationRequest, response };
}

async function main(): Promise<void> {
  const crosscheck = await sourceCrosscheck();
  if (crosscheck.status !== "PASS") throw new Error(`RCI source crosscheck failed: ${JSON.stringify(crosscheck)}`);

  const warmupStart = performance.now();
  const warmup = await timedRun("benchmark-warmup");
  const warmupMs = elapsed(warmupStart);
  const runs = [] as Awaited<ReturnType<typeof timedRun>>[];
  for (let index = 0; index < 12; index += 1) runs.push(await timedRun(`benchmark-warm-${index}`));
  if (new Set(runs.map((run) => run.recipeSha256)).size !== 1 || runs[0].recipeSha256 !== warmup.recipeSha256) {
    throw new Error("Measured recipes were not deterministic");
  }

  const generateExample = await example("generate_neighborhood");
  const scaffoldExample = await example("scaffold_neighborhood");
  const editAdapter = new MeasurementAdapter();
  const editService = new NeighborhoodOperationService(editAdapter);
  const generated = await editService.execute(request("generate_neighborhood", "example-edit-base"));
  const target = generated.recipe.instances[0];
  const replacement = target.assetId === "c12_rci_cottage_6x6" ? "c12_rci_shop_6x9" : "c12_rci_cottage_6x6";
  const editRequest: NeighborhoodOperationRequest = {
    operation: "edit_neighborhood",
    operationId: "example-edit-one-lot",
    expectedWorldRevision: generated.worldRevision,
    neighborhoodId: generated.recipe.id,
    lotId: target.id,
    patch: { assetId: replacement, palette: "kolmogorov-edited-lot" },
  };
  const editResponse = await editService.execute(editRequest);
  const validateRequest: NeighborhoodOperationRequest = {
    operation: "validate_neighborhood",
    operationId: "example-validate-edited",
    expectedWorldRevision: editResponse.worldRevision,
    recipe: editResponse.recipe,
  };
  const validateResponse = await editService.execute(validateRequest);

  await mkdir(path.join(outputRoot, "examples"), { recursive: true });
  await mkdir(path.join(outputRoot, "schemas"), { recursive: true });
  await mkdir(path.join(outputRoot, "receipts"), { recursive: true });
  const examples = {
    "generate_neighborhood": generateExample,
    "scaffold_neighborhood": scaffoldExample,
    "edit_neighborhood": { request: editRequest, response: editResponse },
    "validate_neighborhood": { request: validateRequest, response: validateResponse },
  };
  for (const [name, value] of Object.entries(examples)) {
    await writeFile(path.join(outputRoot, `examples/${name}.json`), `${JSON.stringify(value, null, 2)}\n`);
  }
  for (const [name, schema] of Object.entries(NEIGHBORHOOD_OPERATION_JSON_SCHEMAS)) {
    await writeFile(path.join(outputRoot, `schemas/${name}.schema.json`), `${JSON.stringify(schema, null, 2)}\n`);
  }

  const validation = validateNeighborhood(generateExample.response.recipe);
  const report = {
    workOrder: "WO-C12-028",
    measuredAt: new Date().toISOString(),
    machine: {
      platform: process.platform,
      arch: process.arch,
      cpuModel: os.cpus()[0]?.model ?? "unknown",
      logicalCpuCount: os.cpus().length,
      totalMemoryBytes: os.totalmem(),
      nodeVersion: process.version,
    },
    methodology: {
      cacheState: "warm process after module load and one complete warm-up",
      warmupMs: rounded(warmupMs),
      warmRunCount: runs.length,
      recipeGenerationScope: "generateNeighborhood only",
      sceneReadyScope: "operation validation, exact recipe generation, reference resolution, and in-memory CAS adapter commit, followed by exact serialize/parse round trip",
      excludedFromSceneReady: ["GLB I/O", "GPU upload", "rendering", "protected ECS/world mutation", "physics traversal"],
    },
    timings: {
      recipeGenerationMs: runs.map((run) => rounded(run.recipeGenerationMs)),
      sceneReadyPlanMs: runs.map((run) => rounded(run.sceneReadyPlanMs)),
      recipeGenerationSummary: summarize(runs.map((run) => run.recipeGenerationMs)),
      sceneReadyPlanSummary: summarize(runs.map((run) => run.sceneReadyPlanMs)),
    },
    deterministicRecipeSha256: runs[0].recipeSha256,
    resourceCounts: runs[0].counts,
    zoneCounts: Object.fromEntries(["residential", "commercial", "industrial"].map((zone) => [
      zone,
      generateExample.response.recipe.instances.filter((lot) => lot.zone === zone).length,
    ])),
    validation: {
      ok: validation.ok,
      receipts: validation.receipts,
      liveTraversalProven: validation.liveTraversalProven,
      glbReloadProven: validation.glbReloadProven,
    },
    sourceCrosscheck: crosscheck,
    claimsNotMade: [
      "instant generation",
      "live scene mutation",
      "GLB reload or GPU resource counts",
      "render proof or before/after edit renders",
      "runtime physics or live traversal",
    ],
  };
  await writeFile(path.join(outputRoot, "16-building-report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await writeFile(path.join(outputRoot, "receipts/source-crosscheck.json"), `${JSON.stringify(crosscheck, null, 2)}\n`);
  console.log(JSON.stringify({
    outputRoot,
    report: path.join(outputRoot, "16-building-report.json"),
    counts: report.resourceCounts,
    zoneCounts: report.zoneCounts,
    timings: report.timings,
    sourceCrosscheck: crosscheck.status,
  }, null, 2));
}

await main();
