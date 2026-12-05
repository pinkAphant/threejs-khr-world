import { createHash } from "node:crypto";
import { mkdir, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import {
  serializeNeighborhoodRecipe,
  type NeighborhoodGenerationInput,
  type NeighborhoodRecipe,
} from "../src/core/neighborhoodGenerator";
import {
  NeighborhoodOperationService,
  type NeighborhoodOperationRequest,
} from "../src/core/neighborhoodOperations";
import {
  NeighborhoodThreeSceneAdapter,
  type NeighborhoodSceneOperationMetrics,
  type NeighborhoodSceneResourceSnapshot,
} from "../src/core/neighborhoodThreeSceneAdapter";

const runtimeRoot = process.cwd();
const cubicWaveRoot = path.resolve(runtimeRoot, "../CubicWave");
const outputArgument = process.argv.indexOf("--out");
const outputRoot = outputArgument >= 0
  ? path.resolve(process.argv[outputArgument + 1])
  : path.join(cubicWaveRoot, "delivery/neighborhood-mcp");
const assetRoot = path.join(cubicWaveRoot, "out_sand3d");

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

function request(operationId: string): NeighborhoodOperationRequest {
  return {
    ...structuredClone(input),
    operation: "generate_neighborhood",
    operationId,
    expectedWorldRevision: 0,
  };
}

function recipeHash(recipe: NeighborhoodRecipe): string {
  return createHash("sha256").update(serializeNeighborhoodRecipe(recipe)).digest("hex");
}

function rounded(value: number): number {
  return Number(value.toFixed(6));
}

function roundMetrics(metrics: NeighborhoodSceneOperationMetrics): Record<string, number | string> {
  return {
    ...metrics,
    fileReadMs: rounded(metrics.fileReadMs),
    khrParseMs: rounded(metrics.khrParseMs),
    cloneAttachMs: rounded(metrics.cloneAttachMs),
    totalSceneReadyMs: rounded(metrics.totalSceneReadyMs),
  };
}

function summarize(values: number[]): Record<string, number> {
  const sorted = [...values].sort((a, b) => a - b);
  return {
    samples: values.length,
    minMs: rounded(sorted[0]),
    meanMs: rounded(values.reduce((sum, value) => sum + value, 0) / values.length),
    maxMs: rounded(sorted[sorted.length - 1]),
  };
}

async function generate(operationId: string) {
  const adapter = new NeighborhoodThreeSceneAdapter({ assetRoot });
  const service = new NeighborhoodOperationService(adapter);
  const started = performance.now();
  const result = await service.execute(request(operationId));
  const endToEndMs = performance.now() - started;
  return { adapter, service, result, endToEndMs };
}

function assertBounded(snapshot: NeighborhoodSceneResourceSnapshot): void {
  if (snapshot.templateCount !== 8 || snapshot.lotBundleCount !== 16 || snapshot.sceneLotCount !== 16) {
    throw new Error(`Unexpected scene bounds ${JSON.stringify(snapshot)}`);
  }
  if (snapshot.uniqueGeometryCount < 1 || snapshot.uniqueMaterialCount < 1 || snapshot.uniqueTextureObjectCount < 0) {
    throw new Error(`Invalid resource registry ${JSON.stringify(snapshot)}`);
  }
}

async function main(): Promise<void> {
  const cold = await generate("real-scene-proof-cold-generate");
  const beforeRecipe = cold.result.recipe;
  const beforeInspection = cold.adapter.inspectNeighborhood(beforeRecipe.id);
  if (!beforeInspection.ok) throw new Error(beforeInspection.problems.join("\n"));
  const beforeResources = cold.adapter.getResourceSnapshot();
  assertBounded(beforeResources);
  const beforeRoots = new Map(beforeRecipe.instances.map((lot) => [lot.id, cold.adapter.getLotRoot(lot.id)!]));
  const coldMetrics = cold.adapter.getOperationMetrics()[0];

  const target = beforeRecipe.instances[3];
  const replacement = target.assetId === "c12_rci_cottage_6x6" ? "c12_rci_shop_6x9" : "c12_rci_cottage_6x6";
  const editStarted = performance.now();
  const edited = await cold.service.execute({
    operation: "edit_neighborhood",
    operationId: "real-scene-proof-one-lot-edit",
    expectedWorldRevision: cold.result.worldRevision,
    neighborhoodId: beforeRecipe.id,
    lotId: target.id,
    patch: { assetId: replacement, palette: "kolmogorov-edited-lot" },
  });
  const editEndToEndMs = performance.now() - editStarted;
  const afterRecipe = edited.recipe;
  const afterInspection = cold.adapter.inspectNeighborhood(afterRecipe.id);
  if (!afterInspection.ok) throw new Error(afterInspection.problems.join("\n"));
  const afterResources = cold.adapter.getResourceSnapshot();
  assertBounded(afterResources);
  const preservedRootIds = afterRecipe.instances
    .filter((lot) => lot.id !== target.id && cold.adapter.getLotRoot(lot.id) === beforeRoots.get(lot.id))
    .map((lot) => lot.id);
  if (preservedRootIds.length !== 15 || cold.adapter.getLotRoot(target.id) === beforeRoots.get(target.id)) {
    throw new Error("One-lot edit did not preserve exactly fifteen root identities");
  }
  const editMetrics = cold.adapter.getOperationMetrics()[1];

  const validation = await cold.service.execute({
    operation: "validate_neighborhood",
    operationId: "real-scene-proof-validate-only",
    expectedWorldRevision: edited.worldRevision,
    recipe: afterRecipe,
  });
  if (validation.committed || cold.adapter.getWorldRevision() !== edited.worldRevision) {
    throw new Error("Validation unexpectedly committed the scene");
  }

  const uniqueAssetIds = [...new Set(beforeRecipe.instances.map((lot) => lot.assetId))].sort();
  const assetFiles = await Promise.all(uniqueAssetIds.map(async (assetId) => {
    const filename = path.join(assetRoot, `${assetId}.glb`);
    const info = await stat(filename);
    return { assetId, filename, bytes: info.size };
  }));
  const beforeHash = recipeHash(beforeRecipe);
  const afterHash = recipeHash(afterRecipe);
  cold.adapter.dispose();
  const afterDispose = cold.adapter.getResourceSnapshot();
  if (Object.values(afterDispose).some((value) => value !== 0) || cold.adapter.scene.children.length !== 0) {
    throw new Error(`Dispose left resources ${JSON.stringify(afterDispose)}`);
  }

  const reloads = [] as Array<{
    cycle: number;
    endToEndMs: number;
    metrics: NeighborhoodSceneOperationMetrics;
    resources: NeighborhoodSceneResourceSnapshot;
    afterDispose: NeighborhoodSceneResourceSnapshot;
    recipeSha256: string;
  }>;
  for (let cycle = 1; cycle <= 3; cycle += 1) {
    const run = await generate(`real-scene-proof-reload-${cycle}`);
    const inspection = run.adapter.inspectNeighborhood(run.result.recipe.id);
    if (!inspection.ok) throw new Error(inspection.problems.join("\n"));
    const resources = run.adapter.getResourceSnapshot();
    assertBounded(resources);
    if (JSON.stringify(resources) !== JSON.stringify(beforeResources)) {
      throw new Error(`Reload ${cycle} resource counts differ: ${JSON.stringify(resources)} vs ${JSON.stringify(beforeResources)}`);
    }
    const hash = recipeHash(run.result.recipe);
    if (hash !== beforeHash) throw new Error(`Reload ${cycle} recipe hash differs`);
    const metrics = run.adapter.getOperationMetrics()[0];
    run.adapter.dispose();
    const disposed = run.adapter.getResourceSnapshot();
    if (Object.values(disposed).some((value) => value !== 0)) throw new Error(`Reload ${cycle} disposal failed`);
    reloads.push({ cycle, endToEndMs: run.endToEndMs, metrics, resources, afterDispose: disposed, recipeSha256: hash });
  }

  await mkdir(path.join(outputRoot, "receipts"), { recursive: true });
  await mkdir(path.join(outputRoot, "recipes"), { recursive: true });
  await writeFile(path.join(outputRoot, "recipes/before-edit.json"), `${serializeNeighborhoodRecipe(beforeRecipe)}\n`);
  await writeFile(path.join(outputRoot, "recipes/after-edit.json"), `${serializeNeighborhoodRecipe(afterRecipe)}\n`);

  const report = {
    workOrder: "WO-C12-028",
    proof: "real-isolated-three-scene",
    measuredAt: new Date().toISOString(),
    machine: {
      platform: process.platform,
      arch: process.arch,
      cpuModel: os.cpus()[0]?.model ?? "unknown",
      logicalCpuCount: os.cpus().length,
      totalMemoryBytes: os.totalmem(),
      nodeVersion: process.version,
    },
    loader: {
      package: "@khr3/core",
      entryPoints: ["ensureHeadlessFileReader", "loadKhrGlb", "cloneKhrBundle", "disposeKhrBundle"],
      byteReader: "node:fs/promises.readFile",
      assetRoot,
      coldDefinition: "First adapter and GLB reads in this proof process; OS file-cache temperature is not claimed",
      reloadDefinition: "New adapter and fresh real GLB reads in the same process after complete disposal",
    },
    before: {
      recipeSha256: beforeHash,
      endToEndMs: rounded(cold.endToEndMs),
      metrics: roundMetrics(coldMetrics),
      resources: beforeResources,
      inspection: beforeInspection,
    },
    edit: {
      lotId: target.id,
      previousAssetId: target.assetId,
      replacementAssetId: replacement,
      endToEndMs: rounded(editEndToEndMs),
      metrics: roundMetrics(editMetrics),
      preservedRootIds,
      preservedRootCount: preservedRootIds.length,
      replacedRootCount: 1,
      afterRecipeSha256: afterHash,
      afterResources,
      afterInspection,
      validateOnlyCommitted: validation.committed,
    },
    reloads: reloads.map((reload) => ({
      ...reload,
      endToEndMs: rounded(reload.endToEndMs),
      metrics: roundMetrics(reload.metrics),
    })),
    timingSummary: {
      actualSceneReadyMs: summarize([coldMetrics, ...reloads.map((reload) => reload.metrics)].map((metric) => metric.totalSceneReadyMs)),
      actualFileReadMs: summarize([coldMetrics, ...reloads.map((reload) => reload.metrics)].map((metric) => metric.fileReadMs)),
      actualKhrParseMs: summarize([coldMetrics, ...reloads.map((reload) => reload.metrics)].map((metric) => metric.khrParseMs)),
      actualCloneAttachMs: summarize([coldMetrics, ...reloads.map((reload) => reload.metrics)].map((metric) => metric.cloneAttachMs)),
      actualEndToEndMs: summarize([cold.endToEndMs, ...reloads.map((reload) => reload.endToEndMs)]),
      separateFromPriorInMemoryPlanBenchmark: true,
    },
    assetFiles,
    afterDispose,
    textureCountSemantics: "Unique Three.js texture objects only. These used GLBs may produce zero; no decoded-image or GPU-upload claim is made.",
    scope: {
      realThreeScene: true,
      realShippedGlbLoading: true,
      exactC12PosesChecked: true,
      jointMetadataAndAxesLimitsChecked: true,
      atomicRollbackCheckedByTests: true,
      protectedEcsIntegrationProven: false,
      gpuUploadProven: false,
      physicsJointSweepProven: false,
      playerTraversalProven: false,
    },
  };
  const reportPath = path.join(outputRoot, "receipts/real-scene-proof.json");
  await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify({
    reportPath,
    beforeHash,
    afterHash,
    beforeMetrics: report.before.metrics,
    editMetrics: report.edit.metrics,
    timingSummary: report.timingSummary,
    resources: beforeResources,
    joints: {
      before: beforeInspection.articulatedJointCount,
      after: afterInspection.articulatedJointCount,
    },
    preservedRootCount: preservedRootIds.length,
    reloadCount: reloads.length,
  }, null, 2));
}

await main();
