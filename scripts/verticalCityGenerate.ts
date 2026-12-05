import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import type { NeighborhoodRecipe } from "../src/core/neighborhoodGenerator";
import { NeighborhoodOperationService, type NeighborhoodSceneTransaction } from "../src/core/neighborhoodOperations";
import type { NeighborhoodRuntimeAdapter } from "../src/core/neighborhoodRuntimeAdapter";
import {
  VERTICAL_CITY_GENERATION_INPUT,
  VERTICAL_CITY_SOURCE_REFS,
  composeVerticalCityRecipe,
  parseVerticalCityRecipe,
  serializeVerticalCityRecipe,
  type VerticalCitySourceRecipes,
} from "../src/integration/verticalCityRecipe";

const runtimeRoot = fileURLToPath(new URL("../", import.meta.url));
const cubicWaveRoot = path.resolve(runtimeRoot, "../CubicWave");
const sourceOutput = path.join(cubicWaveRoot, "sand3d/recipes/vertical-city/vertical-city.json");
const deliveryDirectory = path.join(cubicWaveRoot, "delivery/vertical-city");
const deliveryOutput = path.join(deliveryDirectory, "vertical-city.json");

class GenerationAdapter implements NeighborhoodRuntimeAdapter {
  private revision = 0;
  private recipe: NeighborhoodRecipe | null = null;
  getWorldRevision(): number { return this.revision; }
  readNeighborhood(id: string): NeighborhoodRecipe | null {
    return this.recipe?.id === id ? structuredClone(this.recipe) : null;
  }
  commitNeighborhood(transaction: NeighborhoodSceneTransaction): number {
    if (transaction.expectedWorldRevision !== this.revision) throw new Error("Generation CAS failed");
    this.recipe = structuredClone(transaction.recipe);
    this.revision += 1;
    return this.revision;
  }
}

async function readSource(ref: string): Promise<unknown> {
  return JSON.parse(await readFile(path.join(cubicWaveRoot, ref), "utf8"));
}

const loadStarted = performance.now();
const [tower, hotel, guestFloor, court, street] = await Promise.all([
  readSource(VERTICAL_CITY_SOURCE_REFS.tower),
  readSource(VERTICAL_CITY_SOURCE_REFS.hotel),
  readSource(VERTICAL_CITY_SOURCE_REFS.guestFloor),
  readSource(VERTICAL_CITY_SOURCE_REFS.court),
  readSource(VERTICAL_CITY_SOURCE_REFS.street),
]);
const sourceRecipes = { tower, hotel, guestFloor, court, street } as VerticalCitySourceRecipes;
const sourceLoadMs = performance.now() - loadStarted;
const generationStarted = performance.now();
const adapter = new GenerationAdapter();
const recipe = await composeVerticalCityRecipe({
  service: new NeighborhoodOperationService(adapter),
  sourceRecipes,
  expectedWorldRevision: 0,
  operationId: "wo-c12-029-generate-vertical-city",
});
const serialized = serializeVerticalCityRecipe(recipe);
const generationMs = performance.now() - generationStarted;
await mkdir(path.dirname(sourceOutput), { recursive: true });
await mkdir(deliveryDirectory, { recursive: true });
await Promise.all([writeFile(sourceOutput, serialized), writeFile(deliveryOutput, serialized)]);
const [sourceBytes, deliveryBytes] = await Promise.all([readFile(sourceOutput, "utf8"), readFile(deliveryOutput, "utf8")]);
if (sourceBytes !== serialized || deliveryBytes !== serialized) throw new Error("Serialized output files differ");
const reloadStarted = performance.now();
const reloaded = parseVerticalCityRecipe(deliveryBytes);
if (serializeVerticalCityRecipe(reloaded) !== serialized) throw new Error("Delivery recipe reload is not byte-identical");
const reloadMs = performance.now() - reloadStarted;
const sha256 = createHash("sha256").update(serialized).digest("hex");
const report = {
  workOrder: "WO-C12-029",
  generatedAt: new Date().toISOString(),
  generationPath: recipe.generationPath,
  sourceLoadMs,
  generationMs,
  reloadMs,
  bytes: Buffer.byteLength(serialized),
  sha256,
  counts: {
    assemblies: recipe.assemblies.length,
    authoredModules: recipe.modules.length,
    uniqueModuleGlbs: new Set(recipe.modules.map((module) => module.glb)).size,
    rciLots: recipe.rciLots.length,
    guestRooms: recipe.guestRooms.length,
    elevators: recipe.liveMechanisms.filter((mechanism) => mechanism.kind === "elevator").length,
    escalators: recipe.liveMechanisms.filter((mechanism) => mechanism.kind === "escalator").length,
  },
  rciLots: recipe.rciLots.map((lot) => ({ id: lot.id, assetId: lot.assetId, recipeRef: lot.recipeRef, pose: lot.pose })),
  neighborhoodSeed: VERTICAL_CITY_GENERATION_INPUT.seed,
  sourceRecipe: sourceOutput,
  deliveryRecipe: deliveryOutput,
};
await writeFile(path.join(deliveryDirectory, "generation-report.json"), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report, null, 2));
